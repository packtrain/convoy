import { ConvexError, v, type Infer } from "convex/values";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { getAuthenticatedUser } from "../lib/access/auth";
import { API_KEY_USAGE_MIN_INTERVAL_MS, hashApiKey } from "../lib/access/apiKeys";
import { hasOrgPermission, hasProjectAccess, requireAuthorizedProject, requireOrgPermission } from "../lib/access/permissions";
import { isThreadContextEnabled } from "../lib/access/threadContext";
import { OrgPermission, ProjectPermission } from "../../lib/authz/permissions";
import { getProjectById, getProjectsByIds } from "../projects/lib/projectsRepo";
import { getMessageById } from "./lib/cliMessagesRepo";
import { getUserById, getUsersByIds } from "../users/lib/usersRepo";
import { generateEnrollmentToken } from "./lib/login/codes";
import { CLI_LOGIN_CLEANUP_GRACE_MS, TEAM_ENROLLMENT_TOKEN_TTL_MS } from "./lib/login/constants";
import { deleteLoginRequestIfExists, insertTeamEnrollmentRequest, listTeamEnrollmentRequests } from "./lib/login/requestsRepo";
import { getOrgMembership } from "../lib/accessRepo";
import { cliTypeValidator } from "./lib/runtimes/validators";
import { environmentLoadLevelValidator, environmentModeValidator, environmentWorktreeCleanupValidator, setupRequestStatusValidator, toWorktreeCleanup } from "../lib/contracts/validators";
import { getAppUrlBase } from "../lib/shared/appUrl";
import { ensure } from "../lib/shared/ensure";
import { deleteApiKey, touchLastUsedAtIfStale } from "../apiKeys/lib/apiKeysRepo";
import { findValidAgentKey } from "./lib/permissions";
import { ONLINE_THRESHOLD_MS, STREAM_ENVIRONMENT_DELETED_REASON, STREAM_SESSION_REPLACED_REASON, WORKTREE_CLEANUP_MAX_IDLE_DAYS } from "./lib/constants";
import { errors } from "./errors";
import { listSetupRequestsByEnvironment, listSetupRequestsByStatus } from "./lib/setupRequestsRepo";
import { disconnectProjects, endSpaces, removeMemberSpaces as removeMemberSpacesInProject, removeSpace as removeMemberSpace } from "./lib/profiles/lifecycle";
import { disconnectSession } from "./lib/disconnectSession";
import { listThreadsClaimedBySession } from "./threads/lib/cliThreadsRepo";
import {
  allowsProject,
  findEnvironmentByApiKeyId,
  getEnvironmentById,
  getEnvironmentHeartbeat,
  insertTeamEnvironment,
  listActiveEnvironmentsByOrganization,
  listActiveEnvironmentsByUser,
  listActiveProfilesByEnvironment,
  listSessionsByEnvironment,
  listsProject,
  patchEnvironment,
  softDeleteEnvironment,
  startsProjectsOnDemand,
  touchEnvironmentHeartbeat,
  type TeamEnvironment,
} from "./lib/environmentsRepo";

const MAX_NAME_LENGTH = 100;
/** Team environments per organization; the settings list reads them all. */
export const MAX_TEAM_ENVIRONMENTS = 100;
/** Projects one environment's selection names; more means allowing all of them. */
const MAX_TEAM_ENVIRONMENT_PROJECTS = 100;
const MAX_INSTANCE_ID_LENGTH = 100;

// Worktrees cleanup left because their changes are too large to save: a count and size, never paths.
const oversizedSummaryValidator = v.object({ count: v.number(), bytes: v.number() });

function toOversizedSummary(profiles: Doc<"cliProfiles">[]): Infer<typeof oversizedSummaryValidator> | undefined {
  const worktrees = profiles.flatMap((profile) => profile.oversizedWorktrees ?? []);
  return worktrees.length > 0 ? { count: worktrees.length, bytes: worktrees.reduce((sum, worktree) => sum + worktree.bytes, 0) } : undefined;
}

/** Settings → Environments: the caller's environments across all organizations. */
export const listMine = query({
  args: {},
  returns: v.array(
    v.object({
      _id: v.id("environments"),
      name: v.string(),
      hostname: v.optional(v.string()),
      mode: environmentModeValidator,
      isOnline: v.boolean(),
      loadLevel: v.optional(environmentLoadLevelValidator),
      lastSeenAt: v.optional(v.number()),
      projectCount: v.number(),
      failedCount: v.number(),
      worktreeCleanup: environmentWorktreeCleanupValidator,
      oversizedWorktrees: v.optional(oversizedSummaryValidator),
      createdAt: v.number(),
    })
  ),
  handler: async (ctx) => {
    const user = await getAuthenticatedUser(ctx);
    const environments = await listActiveEnvironmentsByUser(ctx, user._id);
    return Promise.all(
      environments.map(async (environment) => {
        const profiles = await listActiveProfilesByEnvironment(ctx, environment._id);
        return {
          _id: environment._id,
          name: environment.name,
          hostname: environment.hostname,
          mode: environment.mode,
          isOnline: environment.isOnline === true,
          loadLevel: environment.loadLevel,
          lastSeenAt: environment.lastSeenAt,
          projectCount: new Set(profiles.map((p) => p.projectId)).size,
          failedCount: (await listSetupRequestsByStatus(ctx, environment._id, "failed")).length,
          worktreeCleanup: toWorktreeCleanup(environment),
          oversizedWorktrees: toOversizedSummary(profiles),
          createdAt: environment.createdAt,
        };
      })
    );
  },
});

function normalizeName(value: string): string {
  const name = value.trim();
  ensure(name).notEq("", errors.ENVIRONMENT_NAME_REQUIRED);
  ensure(name.length).lte(MAX_NAME_LENGTH, errors.ENVIRONMENT_NAME_TOO_LONG);
  return name;
}

/** Rename and Delete: a user environment's owner, or an organization admin for a team one. */
async function requireManageableEnvironment(ctx: MutationCtx, userId: Id<"users">, environmentId: Id<"environments">) {
  const environment = await ensure(getEnvironmentById(ctx, environmentId)).notDeleted(errors.ENVIRONMENT_NOT_FOUND);
  if (environment.scope === "user") ensure(environment.userId).eq(userId, errors.ENVIRONMENT_NOT_FOUND);
  else {
    // A stranger can't tell a team environment's id from any other.
    await ensure(getOrgMembership(ctx, userId, environment.organizationId)).notNull(errors.ENVIRONMENT_NOT_FOUND);
    await requireEnvironmentsManage(ctx, userId, environment.organizationId);
  }
  return environment;
}

function requireEnvironmentsManage(ctx: QueryCtx | MutationCtx, userId: Id<"users">, organizationId: Id<"organizations">) {
  return requireOrgPermission(ctx, userId, organizationId, OrgPermission.ENVIRONMENTS_MANAGE, { convexErrorMessage: errors.ENVIRONMENTS_MANAGE_REQUIRED });
}

export const rename = mutation({
  args: { environmentId: v.id("environments"), name: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const environment = await requireManageableEnvironment(ctx, user._id, args.environmentId);
    await patchEnvironment(ctx, environment._id, { name: normalizeName(args.name) });
    return null;
  },
});

/** Idle worktree cleanup, by the people who may rename it. Spec: docs/specs/cli-worktrees.md#automatic-cleanup */
export const setWorktreeCleanup = mutation({
  args: { environmentId: v.id("environments"), enabled: v.boolean(), idleDays: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const environment = await requireManageableEnvironment(ctx, user._id, args.environmentId);
    ensure(Number.isInteger(args.idleDays) && args.idleDays >= 1 && args.idleDays <= WORKTREE_CLEANUP_MAX_IDLE_DAYS).isTrue(errors.WORKTREE_CLEANUP_IDLE_DAYS_INVALID);
    await patchEnvironment(ctx, environment._id, { worktreeCleanup: { enabled: args.enabled, idleDays: args.idleDays } });
    return null;
  },
});

/**
 * Delete an environment: its key and keys sourced from it, its sessions (streaming turns fail
 * with "Environment deleted"), and its profiles. Files on the machine stay.
 */
export const remove = mutation({
  args: { environmentId: v.id("environments") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    await deleteEnvironment(ctx, await requireManageableEnvironment(ctx, user._id, args.environmentId));
    return null;
  },
});

/** `convoy environment unenroll`: Delete, authorized by the environment's own key. */
export const removeByKey = mutation({
  args: { apiKey: v.string() },
  returns: v.union(v.object({ status: v.literal("ok") }), v.object({ status: v.literal("not_found") }), v.object({ status: v.literal("unauthorized") })),
  handler: async (ctx, args) => {
    const key = await findValidAgentKey(ctx, args.apiKey);
    if (!key) return { status: "unauthorized" as const };
    const environment = await findEnvironmentByApiKeyId(ctx, key._id);
    if (!environment) return { status: "not_found" as const };
    await deleteEnvironment(ctx, environment);
    return { status: "ok" as const };
  },
});

async function desktopEnvironment(ctx: QueryCtx, apiKey: string) {
  const key = await findValidAgentKey(ctx, apiKey);
  const environment = key && await findEnvironmentByApiKeyId(ctx, key._id);
  if (environment?.scope !== "user" || environment.mode !== "shared") throw new ConvexError(errors.ENVIRONMENT_NOT_FOUND);
  return environment;
}

export const updateDesktopByKey = mutation({
  args: { apiKey: v.string(), name: v.optional(v.string()), location: v.optional(v.string()), preferredAgent: v.optional(cliTypeValidator) },
  returns: v.null(),
  handler: async (ctx, { apiKey, name, location, preferredAgent }) => {
    const environment = await desktopEnvironment(ctx, apiKey);
    if (name !== undefined) await patchEnvironment(ctx, environment._id, { name: normalizeName(name) });
    if (location !== undefined) {
      ensure(location.length).lte(4096, errors.ENVIRONMENT_NAME_TOO_LONG);
      await patchEnvironment(ctx, environment._id, { desktopLocation: location });
    }
    if (preferredAgent) await patchEnvironment(ctx, environment._id, { preferredAgent });
    return null;
  },
});

export const desktopByKey = query({
  args: { apiKey: v.string() },
  returns: v.object({
    name: v.string(), email: v.optional(v.string()), preferredAgent: v.optional(cliTypeValidator),
    /** The web app Desktop opens; a computer enrolled with the CLI saved none. */
    appUrl: v.optional(v.string()),
    runs: v.array(v.object({
      threadId: v.id("cliThreads"), projectId: v.id("projects"), title: v.string(),
      agent: cliTypeValidator, started: v.number(), runId: v.optional(v.string()),
    })),
  }),
  handler: async (ctx, { apiKey }) => {
    const environment = await desktopEnvironment(ctx, apiKey);
    const user = await getUserById(ctx, environment.userId);
    const runs = [];
    for (const session of await listSessionsByEnvironment(ctx, environment._id)) {
      for (const thread of await listThreadsClaimedBySession(ctx, session._id)) {
        if (!failsOnDisconnect(thread) || thread.userId !== environment.userId || !thread.activeAssistantMessageId) continue;
        const message = await getMessageById(ctx, thread.activeAssistantMessageId);
        if (message?.status !== "streaming") continue;
        runs.push({ threadId: thread._id, projectId: thread.projectId, title: thread.title,
          agent: thread.cliType, started: message._creationTime, runId: message.runId });
      }
    }
    return { name: environment.name, email: user?.email, preferredAgent: environment.preferredAgent, appUrl: getAppUrlBase(), runs };
  },
});

/** Convoy Desktop turns on managed setup for its own shared user environment. Spec: docs/specs/cli-user-environments.md#managed-setup */
export const enableManagedSetupByKey = mutation({
  args: { apiKey: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const key = await findValidAgentKey(ctx, args.apiKey);
    const environment = key && await findEnvironmentByApiKeyId(ctx, key._id);
    if (environment?.scope !== "user" || environment.mode !== "shared" || environment.managedSetup) return null;
    await patchEnvironment(ctx, environment._id, { managedSetup: true });
    return null;
  },
});

/** Spec: docs/specs/cli-user-environments.md#deleting */
async function deleteEnvironment(ctx: MutationCtx, environment: Doc<"environments">) {
  await endSpaces(ctx, environment, "all", STREAM_ENVIRONMENT_DELETED_REASON);
  // A disconnected Desktop project has no profile left to end, but its last turn may still run.
  if (environment.scope === "user") {
    for (const profileId of new Set((await listSessionsByEnvironment(ctx, environment._id)).map((session) => session.profileId))) {
      await ctx.scheduler.runAfter(0, internal.cli.profiles.cleanupDeletedProfileSessions, { profileId, reason: STREAM_ENVIRONMENT_DELETED_REASON });
    }
  }
  await revokeEnrollmentTokens(ctx, environment._id);
  // A team environment whose machine never enrolled has no key; its unused tokens die with it.
  if (environment.apiKeyId) {
    await deleteApiKey(ctx, environment.apiKeyId);
    await ctx.scheduler.runAfter(0, internal.apiKeys.core.deleteWorkersOfSource, { sourceKeyId: environment.apiKeyId });
  }
  await softDeleteEnvironment(ctx, environment._id);
}

/** Organization settings → Environments, for owners and admins. Spec: docs/specs/cli-team-environments.md */
export const listTeam = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(
    v.object({
      _id: v.id("environments"),
      name: v.string(),
      hostname: v.optional(v.string()),
      isOnline: v.boolean(),
      loadLevel: v.optional(environmentLoadLevelValidator),
      lastSeenAt: v.optional(v.number()),
      // False until the machine exchanges its token.
      enrolled: v.boolean(),
      // New command works until the first heartbeat.
      connected: v.boolean(),
      // Every project of the organization, including ones added later; `projects` then lists the connected ones (OS-2690).
      allProjects: v.boolean(),
      projects: v.array(v.object({ _id: v.id("projects"), name: v.string(), alias: v.string(), connected: v.boolean() })),
      // Runtimes the machine has a team default key for; absent until it reports.
      teamKeyRuntimes: v.optional(v.array(cliTypeValidator)),
      createdByName: v.optional(v.string()),
      worktreeCleanup: environmentWorktreeCleanupValidator,
      createdAt: v.number(),
    })
  ),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    await requireEnvironmentsManage(ctx, user._id, args.organizationId);
    const environments = await listActiveEnvironmentsByOrganization(ctx, args.organizationId);
    const projectIds = [...new Set(environments.flatMap((environment) => [...environment.projectIds, ...environment.connectedProjectIds ?? []]))];
    const creatorIds = [...new Set(environments.map((environment) => environment.createdBy))];
    const projects = new Map((await getProjectsByIds(ctx, projectIds)).flatMap((project) => (project && !project.isDeleted ? [[project._id, project] as const] : [])));
    const creators = new Map((await getUsersByIds(ctx, creatorIds)).filter((creator) => creator !== null).map((creator) => [creator._id, creator]));
    return environments
      .map((environment) => {
        const connected = new Set(environment.connectedProjectIds);
        return {
        _id: environment._id,
        name: environment.name,
        hostname: environment.hostname,
        isOnline: environment.isOnline === true,
        loadLevel: environment.loadLevel,
        lastSeenAt: environment.lastSeenAt,
        enrolled: environment.apiKeyId !== undefined,
        connected: hasConnected(environment),
        allProjects: environment.projectIds.length === 0,
        projects: (environment.projectIds.length === 0 ? [...connected] : environment.projectIds).flatMap((id) => {
          const project = projects.get(id);
          return project === undefined ? [] : [{ _id: id, name: project.name, alias: project.alias, connected: connected.has(id) }];
        }),
        teamKeyRuntimes: environment.teamKeyRuntimes,
        createdByName: creators.get(environment.createdBy)?.name,
        worktreeCleanup: toWorktreeCleanup(environment),
        createdAt: environment.createdAt,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** Whether agents on team environments can use GitHub and Convoy; never the secret. Spec: docs/specs/cli-team-environments.md#missing-server-setting */
export const hasThreadContextSecret = query({
  args: { organizationId: v.id("organizations") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    await requireEnvironmentsManage(ctx, user._id, args.organizationId);
    return isThreadContextEnabled();
  },
});

/** Project settings → Environments: the team environments the organization allows here. Spec: docs/specs/cli-team-environments.md */
export const listForProject = query({
  args: { projectId: v.id("projects") },
  returns: v.array(
    v.object({
      _id: v.id("environments"),
      name: v.string(),
      isOnline: v.boolean(),
      loadLevel: v.optional(environmentLoadLevelValidator),
      lastSeenAt: v.optional(v.number()),
      enrolled: v.boolean(),
      connected: v.boolean(),
    })
  ),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const { project } = await requireProjectEnvironmentsManage(ctx, user._id, args.projectId);
    const environments = await listActiveEnvironmentsByOrganization(ctx, project.organizationId);
    return environments
      .filter((environment) => allowsProject(environment, project))
      .map((environment) => ({
        _id: environment._id,
        name: environment.name,
        isOnline: environment.isOnline === true,
        loadLevel: environment.loadLevel,
        lastSeenAt: environment.lastSeenAt,
        enrolled: environment.apiKeyId !== undefined,
        connected: (environment.connectedProjectIds ?? []).includes(project._id),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** Connect: members with CLI_THREAD see the environment from now on. Nothing is set up on the machine until first use. */
export const connectProject = mutation({
  args: { environmentId: v.id("environments"), projectId: v.id("projects") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const { project } = await requireProjectEnvironmentsManage(ctx, user._id, args.projectId);
    const environment = await ensure(getEnvironmentById(ctx, args.environmentId)).notDeleted(errors.ENVIRONMENT_NOT_FOUND);
    // Another organization's environment reads as missing.
    if (environment.scope !== "team" || environment.organizationId !== project.organizationId) throw new ConvexError(errors.ENVIRONMENT_NOT_FOUND);
    ensure(allowsProject(environment, project)).isTrue(errors.TEAM_ENVIRONMENT_NOT_ALLOWED);
    const connected = environment.connectedProjectIds ?? [];
    if (!connected.includes(project._id)) await patchEnvironment(ctx, environment._id, { connectedProjectIds: [...connected, project._id] });
    return null;
  },
});

/** Disconnect: every Space of the project on it goes, and members no longer see it there. Spec: docs/specs/cli-team-environments.md#disconnecting-a-project */
export const disconnectProject = mutation({
  args: { environmentId: v.id("environments"), projectId: v.id("projects") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    await requireProjectEnvironmentsManage(ctx, user._id, args.projectId);
    await disconnectOne(ctx, args, user._id);
    return null;
  },
});

/** Not connected, twice disconnected, or another organization's: nothing to do. A machine still to enroll can be connected. */
async function disconnectOne(ctx: MutationCtx, { environmentId, projectId }: { environmentId: Id<"environments">; projectId: Id<"projects"> }, disconnectedBy: Id<"users">): Promise<void> {
  const environment = await getEnvironmentById(ctx, environmentId);
  if (environment?.scope !== "team" || environment.isDeleted || !environment.connectedProjectIds?.includes(projectId)) return;
  await disconnectProjects(ctx, environment, new Set([projectId]), disconnectedBy);
}

/** One environment of an archived or deleted project, scheduled by projects/core.ts. Unarchived meanwhile, it still goes: unarchiving reconnects none. */
export const disconnectGoneProject = internalMutation({
  args: { environmentId: v.id("environments"), projectId: v.id("projects"), disconnectedBy: v.id("users") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await disconnectOne(ctx, args, args.disconnectedBy);
    return null;
  },
});

/** A turn waiting for its user ends without failing, unless a message is queued behind it (resolveRunWindDown). */
function failsOnDisconnect(thread: Doc<"cliThreads">): boolean {
  return !thread.isDeleted && thread.processingState === "streaming" && thread.activeAssistantMessageId !== undefined && (!thread.hasPendingInteraction || thread.hasPendingUserMessages);
}

/** Running threads by project, which a disconnect fails, for its confirmation: the web reads it once, when the admin asks. */
export const countRunningThreads = query({
  args: { environmentId: v.id("environments"), projectId: v.optional(v.id("projects")) },
  returns: v.array(v.object({ projectId: v.id("projects"), running: v.number() })),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const environment = await requireSpacesManage(ctx, user._id, args.environmentId, args.projectId);
    const counts = new Map<Id<"projects">, number>();
    // By session, not profile: a profile's worktree list can be large, and an offline session may still hold a turn.
    for (const { _id, projectId } of await listSessionsByEnvironment(ctx, environment._id)) {
      if (!projectId || (args.projectId !== undefined && projectId !== args.projectId)) continue;
      const running = (await listThreadsClaimedBySession(ctx, _id)).filter(failsOnDisconnect).length;
      if (running > 0) counts.set(projectId, (counts.get(projectId) ?? 0) + running);
    }
    return [...counts].map(([projectId, running]) => ({ projectId, running }));
  },
});

function requireProjectEnvironmentsManage(ctx: QueryCtx | MutationCtx, userId: Id<"users">, projectId: Id<"projects">) {
  return requireAuthorizedProject(ctx, userId, projectId, ProjectPermission.ENVIRONMENTS_MANAGE, { convexErrorMessage: errors.PROJECT_ENVIRONMENTS_MANAGE_REQUIRED });
}

/** A project admin of a project the environment allows; the project is read once. */
async function allowsProjectAdmin(ctx: QueryCtx | MutationCtx, userId: Id<"users">, environment: TeamEnvironment, projectId: Id<"projects">) {
  const project = await getProjectById(ctx, projectId);
  return project !== null && allowsProject(environment, project) && hasProjectAccess(ctx, userId, project, ProjectPermission.ENVIRONMENTS_MANAGE);
}

/**
 * Inspect and remove members' Spaces: an org admin on any project, a project admin on their own. Admin rights here
 * reach who has a Space and its setup state, never its files or threads. Spec: docs/specs/cli-team-environments.md#inspecting-and-removing-spaces
 */
async function requireSpacesManage(ctx: QueryCtx | MutationCtx, userId: Id<"users">, environmentId: Id<"environments">, projectId?: Id<"projects">) {
  const environment = await getEnvironmentById(ctx, environmentId);
  // A stranger can't tell a team environment's id from any other.
  if (environment?.scope !== "team" || environment.isDeleted || !(await getOrgMembership(ctx, userId, environment.organizationId))) {
    throw new ConvexError(errors.ENVIRONMENT_NOT_FOUND);
  }
  const allowed = await hasOrgPermission(ctx, userId, environment.organizationId, OrgPermission.ENVIRONMENTS_MANAGE) ||
    (projectId !== undefined && await allowsProjectAdmin(ctx, userId, environment, projectId));
  ensure(allowed).isTrue(errors.SPACES_MANAGE_REQUIRED);
  return environment;
}

/** Organization and Project settings → Environments → Workspaces: each member's Space with its setup state. */
export const listSpaces = query({
  args: { environmentId: v.id("environments"), projectId: v.optional(v.id("projects")) },
  returns: v.array(v.object({
    userId: v.id("users"),
    userName: v.optional(v.string()),
    userEmail: v.optional(v.string()),
    projectId: v.id("projects"),
    projectName: v.string(),
    // Absent once the project is gone.
    projectAlias: v.optional(v.string()),
    // `ready` once registered, else the setup request's status.
    state: v.union(v.literal("ready"), setupRequestStatusValidator),
    // The machine's setup error, written before the member's agent ever runs there.
    error: v.optional(v.string()),
    isOnline: v.boolean(),
    lastConnectedAt: v.optional(v.number()),
    oversizedWorktrees: v.optional(oversizedSummaryValidator),
    // The project's service account's Space, which its Run as Project automations use.
    isProjectAccount: v.optional(v.literal(true)),
  })),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const environment = await requireSpacesManage(ctx, user._id, args.environmentId, args.projectId);
    const inScope = (projectId: Id<"projects">) => args.projectId === undefined || projectId === args.projectId;
    const profiles = (await listActiveProfilesByEnvironment(ctx, environment._id)).filter((profile) => inScope(profile.projectId));
    const online = new Set((await listSessionsByEnvironment(ctx, environment._id)).filter((session) => session.isOnline).map((session) => session.profileId));
    const ready = new Set(profiles.map((profile) => `${profile.userId}:${profile.projectId}`));
    const requests = (await listSetupRequestsByEnvironment(ctx, environment._id))
      .filter((request) => inScope(request.projectId) && !ready.has(`${request.userId}:${request.projectId}`));
    const spaces = [
      ...profiles.map((profile) => ({
        userId: profile.userId, projectId: profile.projectId, state: "ready" as const, error: undefined, isOnline: online.has(profile._id), lastConnectedAt: profile.lastConnectedAt,
        oversizedWorktrees: toOversizedSummary([profile]),
      })),
      ...requests.map((request) => ({ userId: request.userId, projectId: request.projectId, state: request.status, error: request.error, isOnline: false, lastConnectedAt: undefined, oversizedWorktrees: undefined })),
    ];
    const users = new Map((await getUsersByIds(ctx, [...new Set(spaces.map((space) => space.userId))])).filter((member) => member !== null).map((member) => [member._id, member]));
    const projects = new Map((await getProjectsByIds(ctx, [...new Set(spaces.map((space) => space.projectId))])).filter((project) => project !== null && !project.isDeleted).map((project) => [project!._id, project!]));
    return spaces
      .map((space) => {
        const member = users.get(space.userId);
        const project = projects.get(space.projectId);
        return { ...space, userName: member?.name, userEmail: member?.email, projectName: project?.name ?? "Deleted workspace", projectAlias: project?.alias,
          ...(member?.serviceProjectId ? { isProjectAccount: true as const } : {}) };
      })
      .sort((a, b) => a.projectName.localeCompare(b.projectName) || (a.userName ?? a.userEmail ?? "").localeCompare(b.userName ?? b.userEmail ?? ""));
  },
});

/** Remove one member's Space; their next use sets it up again, checking access as a first use does. */
export const removeSpace = mutation({
  args: { environmentId: v.id("environments"), projectId: v.id("projects"), userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const environment = await requireSpacesManage(ctx, user._id, args.environmentId, args.projectId);
    await removeMemberSpace(ctx, environment, args.projectId, args.userId, user._id);
    return null;
  },
});

/** A member left the project: each of their Spaces in it goes, as by Remove, unless they may still run threads there. */
export const removeMemberSpaces = internalMutation({
  args: { userId: v.id("users"), projectId: v.id("projects"), removedBy: v.id("users") },
  returns: v.null(),
  handler: async (ctx, args) => {
    // Added back with a role that runs threads: setup would allow them again.
    if (await hasProjectAccess(ctx, args.userId, args.projectId, ProjectPermission.CLI_THREAD)) return null;
    await removeMemberSpacesInProject(ctx, args.userId, args.projectId, args.removedBy);
    return null;
  },
});

const enrollmentTokenValidator = v.object({ token: v.string(), expiresAt: v.number() });

async function revokeEnrollmentTokens(ctx: MutationCtx, environmentId: Id<"environments">) {
  for (const request of await listTeamEnrollmentRequests(ctx, environmentId)) await deleteLoginRequestIfExists(ctx, request._id);
}

/** The one live token, bound to the environment and approved by the admin's form; the poll exchanges it once. */
async function issueEnrollmentToken(ctx: MutationCtx, environmentId: Id<"environments">, userId: Id<"users">) {
  await revokeEnrollmentTokens(ctx, environmentId);
  const { challengeId, verifier, token } = generateEnrollmentToken();
  const expiresAt = Date.now() + TEAM_ENROLLMENT_TOKEN_TTL_MS;
  const requestId = await insertTeamEnrollmentRequest(ctx, {
    challengeId,
    verifierHash: await hashApiKey(verifier),
    expiresAt,
    environmentId,
    approvedByUserId: userId,
  });
  await ctx.scheduler.runAfter(TEAM_ENROLLMENT_TOKEN_TTL_MS + CLI_LOGIN_CLEANUP_GRACE_MS, internal.cli.login.cleanup, { requestId });
  return { token, expiresAt };
}

/** "all" allows every project of the organization, including ones added later (OS-2690). */
const projectSelectionValidator = v.union(v.literal("all"), v.array(v.id("projects")));

/**
 * The `projectIds` to store. All is stored empty, the same convention as an API key's scope, so an empty selection is
 * refused. A project in `current` may stay while archived; no archived one is added.
 */
async function requireProjectSelection(ctx: MutationCtx, organizationId: Id<"organizations">, projects: Infer<typeof projectSelectionValidator>, current: Id<"projects">[] = []): Promise<Id<"projects">[]> {
  if (projects === "all") return [];
  const projectIds = [...new Set(projects)];
  ensure(projectIds.length).gt(0, errors.TEAM_ENVIRONMENT_PROJECT_INVALID);
  ensure(projectIds.length).lte(MAX_TEAM_ENVIRONMENT_PROJECTS, errors.TEAM_ENVIRONMENT_PROJECTS_LIMIT);
  for (const project of await getProjectsByIds(ctx, projectIds)) {
    const allowed = project !== null && !project.isDeleted && project.organizationId === organizationId && (!project.isArchived || current.includes(project._id));
    ensure(allowed).isTrue(errors.TEAM_ENVIRONMENT_PROJECT_INVALID);
  }
  return projectIds;
}

/** Add environment: the row exists from here, so a lost token costs a new command, not a new environment. */
export const createTeam = mutation({
  args: { organizationId: v.id("organizations"), name: v.string(), projects: projectSelectionValidator },
  returns: v.object({ environmentId: v.id("environments"), enrollment: enrollmentTokenValidator }),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    await requireEnvironmentsManage(ctx, user._id, args.organizationId);
    const name = normalizeName(args.name);
    const projectIds = await requireProjectSelection(ctx, args.organizationId, args.projects);
    const existing = await listActiveEnvironmentsByOrganization(ctx, args.organizationId);
    ensure(existing.length).lt(MAX_TEAM_ENVIRONMENTS, errors.TEAM_ENVIRONMENTS_LIMIT);
    const environmentId = await insertTeamEnvironment(ctx, { organizationId: args.organizationId, projectIds, createdBy: user._id, name });
    return { environmentId, enrollment: await issueEnrollmentToken(ctx, environmentId, user._id) };
  },
});

/** Edit projects: allowing one only lets its admin connect it; a connected project left out is disconnected. */
export const setProjects = mutation({
  // The connections the admin confirmed losing: one made since the form loaded is never dropped unasked.
  args: { environmentId: v.id("environments"), projects: projectSelectionValidator, disconnect: v.array(v.id("projects")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const environment = await requireManageableEnvironment(ctx, user._id, args.environmentId);
    if (environment.scope !== "team") throw new ConvexError(errors.ENVIRONMENT_NOT_FOUND);
    const connected = environment.connectedProjectIds ?? [];
    const projectIds = await requireProjectSelection(ctx, environment.organizationId, args.projects, [...environment.projectIds, ...connected]);
    const dropped = new Set(connected.filter((projectId) => !listsProject({ projectIds }, projectId)));
    ensure([...dropped].every((projectId) => args.disconnect.includes(projectId))).isTrue(errors.TEAM_ENVIRONMENT_CONNECTIONS_CHANGED);
    await patchEnvironment(ctx, environment._id, { projectIds });
    if (dropped.size > 0) await disconnectProjects(ctx, environment, dropped, user._id);
    return null;
  },
});

/**
 * New command, until the machine first connects. It replaces the earlier token, and revokes a key whose machine never
 * heartbeated, so a lost key costs a command, not an environment. A first heartbeat in the same instant conflicts and retries.
 */
export const createEnrollmentToken = mutation({
  args: { environmentId: v.id("environments") },
  returns: enrollmentTokenValidator,
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const environment = await requireManageableEnvironment(ctx, user._id, args.environmentId);
    ensure(environment.scope).eq("team", errors.ENVIRONMENT_NOT_FOUND);
    ensure(hasConnected(environment)).isFalse(errors.TEAM_ENVIRONMENT_ENROLLED);
    if (environment.apiKeyId) {
      await deleteApiKey(ctx, environment.apiKeyId);
      await ctx.scheduler.runAfter(0, internal.apiKeys.core.deleteWorkersOfSource, { sourceKeyId: environment.apiKeyId });
      await patchEnvironment(ctx, environment._id, { apiKeyId: undefined, serviceInstanceId: undefined });
    }
    return issueEnrollmentToken(ctx, environment._id, user._id);
  },
});

/** A heartbeat was accepted at least once. */
function hasConnected(environment: Doc<"environments">) {
  return environment.isOnline === true || environment.lastSeenAt !== undefined;
}

/**
 * The service's 30 s heartbeat for one enrollment: one call, stamping only `environmentHeartbeats`
 * unless its presence, holder or load level changed (OS-2549, OS-2551). A different live service on the key is a conflict unless it names this one as its predecessor.
 */
export const heartbeatByKey = mutation({
  args: {
    apiKey: v.string(),
    instanceId: v.string(),
    previousInstanceId: v.optional(v.string()),
    // Sent only after an `ok` with `acceptsLoad`. Checked where it is stored, so a report that doesn't fit is dropped
    // instead of failing the heartbeat (docs/specs/cli-environment-load.md#heartbeat).
    load: v.optional(v.any()),
  },
  returns: v.union(
    // `apiKeyId`: the environment key now, so the service can tell which worker keys a re-enroll replaced (OS-2669).
    // `teamKeyRuntimes` on a team environment: what the machine last reported, null before it has; it reports a change (OS-2690).
    v.object({ status: v.literal("ok"), environmentId: v.id("environments"), name: v.string(), apiKeyId: v.id("apiKeys"), acceptsLoad: v.literal(true),
      teamKeyRuntimes: v.optional(v.union(v.null(), v.array(cliTypeValidator))) }),
    v.object({ status: v.literal("conflict"), hostname: v.optional(v.string()) }),
    v.object({ status: v.literal("not_found") }),
    v.object({ status: v.literal("unauthorized") })
  ),
  handler: async (ctx, args) => {
    const key = await findValidAgentKey(ctx, args.apiKey);
    if (!key) return { status: "unauthorized" as const };
    ensure(args.instanceId.length).gt(0, errors.ENVIRONMENT_INSTANCE_ID_INVALID);
    ensure(args.instanceId.length).lte(MAX_INSTANCE_ID_LENGTH, errors.ENVIRONMENT_INSTANCE_ID_INVALID);
    const environment = await findEnvironmentByApiKeyId(ctx, key._id);
    if (!environment) return { status: "not_found" as const };

    const heartbeat = await getEnvironmentHeartbeat(ctx, environment._id);
    const holder = environment.serviceInstanceId;
    const sameService = holder === undefined || holder === args.instanceId || holder === args.previousInstanceId;
    const holderLive = heartbeat !== null && heartbeat.lastHeartbeatAt > Date.now() - ONLINE_THRESHOLD_MS;
    if (!sameService && holderLive) return { status: "conflict" as const, hostname: environment.hostname };

    // The earlier service's workers would claim again in their old folders once their computer wakes.
    if (!sameService && startsProjectsOnDemand(environment)) {
      for (const session of await listSessionsByEnvironment(ctx, environment._id)) {
        await disconnectSession(ctx, session._id, STREAM_SESSION_REPLACED_REASON);
      }
    }
    await touchEnvironmentHeartbeat(ctx, environment, heartbeat, args.instanceId, args.load);
    await touchLastUsedAtIfStale(ctx, key, API_KEY_USAGE_MIN_INTERVAL_MS);
    return { status: "ok" as const, environmentId: environment._id, name: environment.name, apiKeyId: key._id, acceptsLoad: true as const,
      ...(environment.scope === "team" ? { teamKeyRuntimes: environment.teamKeyRuntimes ?? null } : {}) };
  },
});

/** The machine's team default keys, by runtime, for Organization settings. Sent only when they differ from the heartbeat's (OS-2690). */
export const reportTeamKeysByKey = mutation({
  args: { apiKey: v.string(), runtimes: v.array(cliTypeValidator) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const key = await findValidAgentKey(ctx, args.apiKey);
    const environment = key ? await findEnvironmentByApiKeyId(ctx, key._id) : null;
    if (environment?.scope !== "team") throw new ConvexError(errors.ENVIRONMENT_NOT_FOUND);
    const runtimes = [...new Set(args.runtimes)].sort();
    if (JSON.stringify(runtimes) !== JSON.stringify(environment.teamKeyRuntimes)) await patchEnvironment(ctx, environment._id, { teamKeyRuntimes: runtimes });
    return null;
  },
});
