import { ConvexError, v } from "convex/values";
import { query, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { getAuthenticatedAccess, getAuthenticatedUser } from "../lib/access/auth";
import { getAccessibleProjectsById, hasOrgPermission, hasProjectAccess, requireAuthorizedProject } from "../lib/access/permissions";
import { OrgPermission, ProjectPermission } from "../../lib/authz/permissions";
import { environmentLoadLevelValidator, environmentLoadTotalsValidator, environmentModeValidator, toEnvironmentLoadTotals } from "../lib/contracts/validators";
import { getProjectById } from "../projects/lib/projectsRepo";
import { errors } from "./errors";
import {
  allowsProject,
  getEnvironmentById,
  getEnvironmentHeartbeat,
  isConnectedTeamEnvironment,
  listSessionsByEnvironment,
  listUsableEnvironments,
} from "./lib/environmentsRepo";
import { listOldestOnDemandWork } from "./lib/onDemandWorkRepo";
import { listPendingThreadsByProfile, listThreadsClaimedBySession } from "./threads/lib/cliThreadsRepo";

// Both queries are read once, never subscribed. Spec: docs/specs/cli-environment-load.md#queries

/** Threads the environment runs, by project, and those waiting for it. By session and waiting work, not profile: a profile document can be near 1 MiB. */
async function countThreads(ctx: QueryCtx, { _id: environmentId, serviceInstanceId }: Doc<"environments">) {
  const [sessions, work] = await Promise.all([
    listSessionsByEnvironment(ctx, environmentId),
    // A sleeping project has no session.
    serviceInstanceId ? listOldestOnDemandWork(ctx, environmentId, serviceInstanceId) : [],
  ]);
  const runningByProject = new Map<Id<"projects">, number>();
  let running = 0;
  await Promise.all(sessions.map(async ({ _id, projectId }) => {
    const count = (await listThreadsClaimedBySession(ctx, _id)).filter((thread) => !thread.isDeleted && thread.processingState !== "idle").length;
    running += count;
    if (projectId && count > 0) runningByProject.set(projectId, (runningByProject.get(projectId) ?? 0) + count);
  }));
  const profileIds = [...new Set([...sessions, ...work].map((row) => row.profileId))];
  const pending = await Promise.all(profileIds.map((profileId) => listPendingThreadsByProfile(ctx, profileId)));
  return { running, runningByProject, queued: pending.flat().filter((thread) => thread.processingState === "idle").length };
}

/** `convoy environment list` and the composer's open menu: the environments the caller can use in a project. */
export const listByProject = query({
  args: { projectId: v.id("projects"), apiKey: v.optional(v.string()) },
  returns: v.array(v.object({
    _id: v.id("environments"),
    name: v.string(),
    mode: environmentModeValidator,
    scope: v.union(v.literal("user"), v.literal("team")),
    isOnline: v.boolean(),
    level: v.optional(environmentLoadLevelValidator),
    running: v.number(),
    queued: v.number(),
    totals: v.optional(environmentLoadTotalsValidator),
    sampledAt: v.optional(v.number()),
  })),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const { project } = await requireAuthorizedProject(ctx, principal, args.projectId, ProjectPermission.CLI_THREAD);
    const environments = await listUsableEnvironments(ctx, user._id, project);
    return Promise.all(environments.map(async (environment) => {
      const [heartbeat, { running, queued }] = await Promise.all([getEnvironmentHeartbeat(ctx, environment._id), countThreads(ctx, environment)]);
      return {
        _id: environment._id, name: environment.name, mode: environment.mode, scope: environment.scope,
        isOnline: environment.isOnline === true, level: environment.loadLevel, running, queued,
        totals: heartbeat?.load && toEnvironmentLoadTotals(heartbeat.load), sampledAt: heartbeat?.loadSampledAt,
      };
    }));
  },
});

/** Everyone with access to the environment: its owner; on a team one, who may run threads on it or manage it. */
async function requireLoadAccess(ctx: QueryCtx, userId: Id<"users">, environmentId: Id<"environments">, projectId: Id<"projects"> | undefined) {
  const environment = await getEnvironmentById(ctx, environmentId);
  // Someone without access can't tell the id from any other.
  if (!environment || environment.isDeleted) throw new ConvexError(errors.ENVIRONMENT_NOT_FOUND);
  if (environment.scope === "user") {
    if (environment.userId !== userId) throw new ConvexError(errors.ENVIRONMENT_NOT_FOUND);
    return environment;
  }
  if (await hasOrgPermission(ctx, userId, environment.organizationId, OrgPermission.ENVIRONMENTS_MANAGE)) return environment;
  const project = projectId ? await getProjectById(ctx, projectId) : null;
  const allowed = project !== null && (
    (isConnectedTeamEnvironment(environment, project._id) && await hasProjectAccess(ctx, userId, project, ProjectPermission.CLI_THREAD)) ||
    (allowsProject(environment, project) && await hasProjectAccess(ctx, userId, project, ProjectPermission.ENVIRONMENTS_MANAGE)));
  if (!allowed) throw new ConvexError(errors.ENVIRONMENT_NOT_FOUND);
  return environment;
}

type Usage = { memoryBytes?: number; cpuCores?: number; running: number };
const usageFields = { memoryBytes: v.optional(v.number()), cpuCores: v.optional(v.number()), running: v.number() };

/** Adds two numbers, either of which may be missing. */
const plus = (a: number | undefined, b: number | undefined) => (a === undefined ? b : b === undefined ? a : a + b);
const sum = (rows: Usage[]): Usage => rows.reduce<Usage>((total, row) => ({
  memoryBytes: plus(total.memoryBytes, row.memoryBytes), cpuCores: plus(total.cpuCores, row.cpuCores), running: total.running + row.running,
}), { running: 0 });
/** What the environment uses beyond its projects; never below zero, since resident sizes count shared pages twice. */
const rest = (used: number | undefined, projects: number | undefined) => (used === undefined || projects === undefined ? undefined : Math.max(0, used - projects));

/** The Load popover: the last sample, the thread counts, and a row per project the viewer may see. */
export const get = query({
  args: { environmentId: v.id("environments"), projectId: v.optional(v.id("projects")) },
  returns: v.object({
    level: v.optional(environmentLoadLevelValidator),
    running: v.number(),
    queued: v.number(),
    totals: v.optional(environmentLoadTotalsValidator),
    sampledAt: v.optional(v.number()),
    projects: v.array(v.object({ projectId: v.id("projects"), name: v.string(), ...usageFields })),
    // Projects the viewer can't see, added up.
    otherProjects: v.optional(v.object({ count: v.number(), ...usageFields })),
    // The environment's total minus every project.
    other: v.optional(v.object({ memoryBytes: v.optional(v.number()), cpuCores: v.optional(v.number()) })),
  }),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const environment = await requireLoadAccess(ctx, user._id, args.environmentId, args.projectId);
    const [heartbeat, { running, queued, runningByProject }] = await Promise.all([getEnvironmentHeartbeat(ctx, environment._id), countThreads(ctx, environment)]);
    const totals = heartbeat?.load && toEnvironmentLoadTotals(heartbeat.load);
    const sampled = heartbeat?.load?.projects ?? [];
    const measured = new Map(sampled.map((row) => [row.projectId, row]));
    const projectIds = [...new Set([...measured.keys(), ...runningByProject.keys()])];
    const visible = await getAccessibleProjectsById(ctx, user._id, projectIds, ProjectPermission.TASK_VIEW);
    const rows = projectIds.map((projectId) => ({
      projectId, memoryBytes: measured.get(projectId)?.memoryBytes, cpuCores: measured.get(projectId)?.cpuCores, running: runningByProject.get(projectId) ?? 0,
    }));
    const hidden = rows.filter((row) => !visible.has(row.projectId));
    const all = sum(rows);
    const other = sampled.length > 0 ? {
      memoryBytes: rest(totals?.environment.memory?.used, all.memoryBytes), cpuCores: rest(totals?.environment.cpu?.used, all.cpuCores),
    } : undefined;
    return {
      level: environment.loadLevel, running, queued, totals, sampledAt: heartbeat?.loadSampledAt,
      projects: rows.flatMap((row) => {
        const project = visible.get(row.projectId);
        return project ? [{ ...row, name: project.name }] : [];
      }).sort((a, b) => (b.memoryBytes ?? 0) - (a.memoryBytes ?? 0) || a.name.localeCompare(b.name)),
      otherProjects: hidden.length > 0 ? { count: hidden.length, ...sum(hidden) } : undefined,
      other,
    };
  },
});
