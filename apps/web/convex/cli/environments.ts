import { ConvexError, v, type Infer } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { getAuthenticatedUser } from "../lib/access/auth";
import { API_KEY_USAGE_MIN_INTERVAL_MS, hashApiKey } from "../lib/access/apiKeys";
import { hasOrgPermission, hasProjectAccess, requireAuthorizedProject, requireOrgPermission } from "../lib/access/permissions";
import { OrgPermission, ProjectPermission } from "../../lib/authz/permissions";
import { getProjectById, getProjectsByIds } from "../projects/lib/projectsRepo";
import { settleGuideRun } from "../integrations/github/lib/integrationPullRequestGuidesRepo";
import { listPendingThreadsByProfile } from "./threads/lib/cliThreadsRepo";
import { getUserById, getUsersByIds } from "../users/lib/usersRepo";
import { generateEnrollmentToken } from "./lib/login/codes";
import { CLI_LOGIN_CLEANUP_GRACE_MS, TEAM_ENROLLMENT_TOKEN_TTL_MS } from "./lib/login/constants";
import { deleteLoginRequestIfExists, insertTeamEnrollmentRequest, listTeamEnrollmentRequests } from "./lib/login/requestsRepo";
import { getOrgMembership } from "../lib/accessRepo";
import { environmentModeValidator, environmentWorktreeCleanupValidator, setupRequestStatusValidator, toWorktreeCleanup } from "../lib/contracts/validators";
import { ensure } from "../lib/shared/ensure";
import { deleteApiKey, deleteMemberWorkerKeys, touchLastUsedAtIfStale } from "../apiKeys/lib/apiKeysRepo";
import { findValidAgentKey } from "./lib/permissions";
import { ONLINE_THRESHOLD_MS, STREAM_ENVIRONMENT_DELETED_REASON, STREAM_SPACE_REMOVED_REASON, WORKTREE_CLEANUP_MAX_IDLE_DAYS } from "./lib/constants";
import { errors } from "./errors";
import { deleteRuntimeCatalogsByProfile } from "./lib/cliRuntimeCatalogsRepo";
import { deleteSetupRequest, findSetupRequest, listSetupRequestsByEnvironment, listSetupRequestsByStatus } from "./lib/setupRequestsRepo";
import { deleteProfile } from "./lib/profiles/lifecycle";
import { softDeleteCliProfile } from "./lib/cliProfilesRepo";
import { disconnectSession } from "./lib/disconnectSession";
import {
  findEnvironmentByApiKeyId,
  getEnvironmentById,
  getEnvironmentHeartbeat,
  insertTeamEnvironment,
  listActiveEnvironmentsByOrganization,
  listActiveEnvironmentsByUser,
  listActiveProfilesByEnvironment,
  listSessionsByEnvironment,
  patchEnvironment,
  softDeleteEnvironment,
  touchEnvironmentHeartbeat,
} from "./lib/environmentsRepo";

const MAX_NAME_LENGTH = 100;
/** Team environments per organization; the settings list reads them all. */
export const MAX_TEAM_ENVIRONMENTS = 100;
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

/** Spec: docs/specs/cli-user-environments.md#deleting */
async function deleteEnvironment(ctx: MutationCtx, environment: Doc<"environments">) {
  for (const session of await listSessionsByEnvironment(ctx, environment._id)) {
    await disconnectSession(ctx, session._id, STREAM_ENVIRONMENT_DELETED_REASON);
  }
  for (const profile of await listActiveProfilesByEnvironment(ctx, environment._id)) {
    if ((await getUserById(ctx, profile.userId))?.serviceProjectId === profile.projectId) await settleRemovedProjectSpace(ctx, profile, STREAM_ENVIRONMENT_DELETED_REASON);
    await deleteRuntimeCatalogsByProfile(ctx, profile._id);
    await softDeleteCliProfile(ctx, profile._id, profile.userId);
    await ctx.scheduler.runAfter(0, internal.cli.profiles.cleanupDeletedProfileSessions, { profileId: profile._id });
  }
  for (const request of await listSetupRequestsByEnvironment(ctx, environment._id)) {
    await deleteSetupRequest(ctx, request._id);
    if (request.executionKind === "project") await skipQueuedForRemovedSpace(ctx, request.projectId, environment._id);
  }
  await revokeEnrollmentTokens(ctx, environment._id);
  // A team environment whose machine never enrolled has no key; its unused tokens die with it.
  if (environment.apiKeyId) {
    await deleteApiKey(ctx, environment.apiKeyId);
    await ctx.scheduler.runAfter(0, internal.apiKeys.core.deleteWorkersOfSource, { sourceKeyId: environment.apiKeyId });
  }
  await softDeleteEnvironment(ctx, environment._id);
}

/**
 * The project's Space on `environmentId` went: the events that waited for it are skipped, unless the project runs on
 * another environment now (docs/specs/automations.md#run-as-project).
 */
async function skipQueuedForRemovedSpace(ctx: MutationCtx, projectId: Id<"projects">, environmentId: Id<"environments">) {
  if ((await getProjectById(ctx, projectId))?.serviceEnvironmentId !== environmentId) return;
  await ctx.scheduler.runAfter(0, internal.automations.runs.skipQueued, { projectId, before: Date.now() });
}

/** A project Space's profile went: its queue is skipped and its unclaimed Guides fail, as no worker claims them now. */
async function settleRemovedProjectSpace(ctx: MutationCtx, profile: Doc<"cliProfiles">, reason: string) {
  if (profile.environmentId) await skipQueuedForRemovedSpace(ctx, profile.projectId, profile.environmentId);
  for (const thread of await listPendingThreadsByProfile(ctx, profile._id)) await settleGuideRun(ctx, thread, reason);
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
      lastSeenAt: v.optional(v.number()),
      // False until the machine exchanges its token.
      enrolled: v.boolean(),
      // New command works until the first heartbeat.
      connected: v.boolean(),
      projects: v.array(v.object({ _id: v.id("projects"), name: v.string() })),
      createdByName: v.optional(v.string()),
      worktreeCleanup: environmentWorktreeCleanupValidator,
      createdAt: v.number(),
    })
  ),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    await requireEnvironmentsManage(ctx, user._id, args.organizationId);
    const environments = await listActiveEnvironmentsByOrganization(ctx, args.organizationId);
    const projectIds = [...new Set(environments.flatMap((environment) => environment.projectIds))];
    const creatorIds = [...new Set(environments.map((environment) => environment.createdBy))];
    const projects = new Map((await getProjectsByIds(ctx, projectIds)).flatMap((project) => (project && !project.isDeleted ? [[project._id, project.name] as const] : [])));
    const creators = new Map((await getUsersByIds(ctx, creatorIds)).filter((creator) => creator !== null).map((creator) => [creator._id, creator]));
    return environments
      .map((environment) => ({
        _id: environment._id,
        name: environment.name,
        hostname: environment.hostname,
        isOnline: environment.isOnline === true,
        lastSeenAt: environment.lastSeenAt,
        enrolled: environment.apiKeyId !== undefined,
        connected: hasConnected(environment),
        projects: environment.projectIds.flatMap((id) => {
          const name = projects.get(id);
          return name === undefined ? [] : [{ _id: id, name }];
        }),
        createdByName: creators.get(environment.createdBy)?.name,
        worktreeCleanup: toWorktreeCleanup(environment),
        createdAt: environment.createdAt,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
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
      .filter((environment) => environment.projectIds.includes(project._id))
      .map((environment) => ({
        _id: environment._id,
        name: environment.name,
        isOnline: environment.isOnline === true,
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
    ensure(environment.projectIds.includes(project._id)).isTrue(errors.TEAM_ENVIRONMENT_NOT_ALLOWED);
    const connected = environment.connectedProjectIds ?? [];
    if (!connected.includes(project._id)) await patchEnvironment(ctx, environment._id, { connectedProjectIds: [...connected, project._id] });
    return null;
  },
});

function requireProjectEnvironmentsManage(ctx: QueryCtx | MutationCtx, userId: Id<"users">, projectId: Id<"projects">) {
  return requireAuthorizedProject(ctx, userId, projectId, ProjectPermission.ENVIRONMENTS_MANAGE, { convexErrorMessage: errors.PROJECT_ENVIRONMENTS_MANAGE_REQUIRED });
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
    (projectId !== undefined && environment.projectIds.includes(projectId) && await hasProjectAccess(ctx, userId, projectId, ProjectPermission.ENVIRONMENTS_MANAGE));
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
    const projects = new Map((await getProjectsByIds(ctx, [...new Set(spaces.map((space) => space.projectId))])).filter((project) => project !== null && !project.isDeleted).map((project) => [project!._id, project!.name]));
    return spaces
      .map((space) => {
        const member = users.get(space.userId);
        return { ...space, userName: member?.name, userEmail: member?.email, projectName: projects.get(space.projectId) ?? "Deleted project", ...(member?.serviceProjectId ? { isProjectAccount: true as const } : {}) };
      })
      .sort((a, b) => a.projectName.localeCompare(b.projectName) || (a.userName ?? a.userEmail ?? "").localeCompare(b.userName ?? b.userEmail ?? ""));
  },
});

/**
 * Remove one member's Space: its worker key, profile and setup request go, its running turns fail, and its worker
 * stops at its next call. Files stay on the machine under the member's own identity. Their next use sets it up again,
 * checking access as a first use does.
 */
export const removeSpace = mutation({
  args: { environmentId: v.id("environments"), projectId: v.id("projects"), userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const environment = await requireSpacesManage(ctx, user._id, args.environmentId, args.projectId);
    const profiles = (await listActiveProfilesByEnvironment(ctx, environment._id)).filter((profile) => profile.userId === args.userId && profile.projectId === args.projectId);
    const projectSpace = (await getUserById(ctx, args.userId))?.serviceProjectId === args.projectId;
    // deleteProfile revokes the Space's worker keys.
    for (const profile of profiles) {
      await deleteProfile(ctx, profile, user._id, STREAM_SPACE_REMOVED_REASON);
      if (projectSpace) await settleRemovedProjectSpace(ctx, profile, STREAM_SPACE_REMOVED_REASON);
    }
    const request = await findSetupRequest(ctx, environment._id, args.projectId, args.userId);
    if (request) await deleteSetupRequest(ctx, request._id);
    if (request && projectSpace) await skipQueuedForRemovedSpace(ctx, args.projectId, environment._id);
    // A key minted for a setup that never registered.
    if (profiles.length === 0 && environment.apiKeyId) await deleteMemberWorkerKeys(ctx, environment.apiKeyId, args.userId, args.projectId);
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

/** Add environment: the row exists from here, so a lost token costs a new command, not a new environment. */
export const createTeam = mutation({
  args: { organizationId: v.id("organizations"), name: v.string(), projectId: v.id("projects") },
  returns: v.object({ environmentId: v.id("environments"), enrollment: enrollmentTokenValidator }),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    await requireEnvironmentsManage(ctx, user._id, args.organizationId);
    const name = normalizeName(args.name);
    const project = await getProjectById(ctx, args.projectId);
    ensure(project !== null && !project.isDeleted && !project.isArchived && project.organizationId === args.organizationId).isTrue(errors.TEAM_ENVIRONMENT_PROJECT_INVALID);
    const existing = await listActiveEnvironmentsByOrganization(ctx, args.organizationId);
    ensure(existing.length).lt(MAX_TEAM_ENVIRONMENTS, errors.TEAM_ENVIRONMENTS_LIMIT);
    const environmentId = await insertTeamEnvironment(ctx, { organizationId: args.organizationId, projectIds: [args.projectId], createdBy: user._id, name });
    return { environmentId, enrollment: await issueEnrollmentToken(ctx, environmentId, user._id) };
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
 * (OS-2549, OS-2551). A different live service on the key is a conflict unless it names this one as its predecessor.
 */
export const heartbeatByKey = mutation({
  args: {
    apiKey: v.string(),
    instanceId: v.string(),
    previousInstanceId: v.optional(v.string()),
  },
  returns: v.union(
    // `apiKeyId`: the environment key now, so the service can tell which worker keys a re-enroll replaced (OS-2669).
    v.object({ status: v.literal("ok"), environmentId: v.id("environments"), name: v.string(), apiKeyId: v.id("apiKeys") }),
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

    await touchEnvironmentHeartbeat(ctx, environment, heartbeat, args.instanceId);
    await touchLastUsedAtIfStale(ctx, key, API_KEY_USAGE_MIN_INTERVAL_MS);
    return { status: "ok" as const, environmentId: environment._id, name: environment.name, apiKeyId: key._id };
  },
});
