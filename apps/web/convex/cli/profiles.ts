import { cliTypeValidator } from "./lib/runtimes/validators";
import { v } from "convex/values";
import { query, mutation, internalMutation, type MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { authorizeProjectAccess, getAccessibleProjectsById, hasAuthorizedProjectPermission, requireAuthorizedProject } from "../lib/access/permissions";
import { ProjectPermission } from "../../lib/authz/permissions";
import { getAuthenticatedAccess, getAuthenticatedUser, BRIDGE } from "../lib/access/auth";
import {
  memoryPressureValidator,
  availableCliValidator,
  cliKeyUsageLimitValidator,
  cliProfilePathEntryValidator,
  cliRuntimeSummaryValidator,
  toRuntimeSummaries,
  environmentLoadLevelValidator,
  environmentModeValidator,
} from "../lib/contracts/validators";
import { ensure } from "../lib/shared/ensure";
import { STREAM_ENVIRONMENT_DELETED_REASON, STREAM_PROFILE_DELETED_REASON, STREAM_PROJECT_DISCONNECTED_REASON } from "./lib/constants";
import { errors } from "./errors";
import { hasOneFolder, isDesktopProfile, cliRuntimeCatalogValidator, toRuntimeCatalog } from "./lib/validators";
import { listRuntimeCatalogsByProjectAndUser } from "./lib/cliRuntimeCatalogsRepo";
import {
  findOrCreateProfile,
  getCliProfileById,
  listActiveProfilesByUser,
  listActiveProfilesByUserAndProject,
  mergeProfilePaths,
  mergeRepoEntries,
  setProfileName,
  markProfileReposReported,
  setProfilePathsIfChanged,
} from "./lib/cliProfilesRepo";
import { withoutPathCredentials } from "./lib/normalize";
import {
  getOnlineSessionForProfile,
  getOnlineSessionsByProfiles,
  listOnlineSessionsByUser,
  paginateSessionsByProfile,
} from "./lib/cliSessionsRepo";
import { failMovedWorktreeOps } from "./lib/cliWorktreeOpsRepo";
import { disconnectSession } from "./lib/disconnectSession";
import { requireSessionOwnership, isProfileOfKey } from "./lib/permissions";
import { MAX_PROFILE_REPOS } from "./lib/constants";
import { getActiveOrganizationsByIds } from "../organizations/lib/organizationsRepo";
import { getEnvironmentById, getOnDemandEnvironments, isConnectedTeamEnvironment, onDemandVersion, paginateActiveProfilesByEnvironment } from "./lib/environmentsRepo";
import { deleteProfile, endProfile, finishesTurn } from "./lib/profiles/lifecycle";
import { paginateThreadsByProfile } from "./threads/lib/cliThreadsRepo";
import { settleGuideRun } from "../integrations/github/lib/integrationPullRequestGuidesRepo";

const PROFILE_SESSION_CLEANUP_BATCH_SIZE = 100;
/** How often a disconnected project's session is looked at while its last turn runs. */
const FINISHING_TURN_RECHECK_MS = 60_000;

// Validator for a single path entry (shared contract includes worktree fields)
const pathEntryValidator = cliProfilePathEntryValidator;

// Return validator for a single profile with online status
const cliProfileItemValidator = v.object({
  preferredAgent: v.optional(cliTypeValidator),
  _id: v.id("cliProfiles"),
  name: v.string(),
  profileKey: v.optional(v.string()),
  hostname: v.optional(v.string()),
  paths: v.array(pathEntryValidator),
  createdAt: v.number(),
  lastConnectedAt: v.optional(v.number()),
  isOnline: v.boolean(),
  memoryPressure: v.optional(memoryPressureValidator),
  // Online without a session: its worker starts when needed (cli-user-environments.md#on-demand-projects).
  isSleeping: v.optional(v.boolean()),
  sessionStartedAt: v.optional(v.number()),
  availableClis: v.array(availableCliValidator),
  /** Usage limits runs hit on the connection's keys, for the Key and Continue on menus (OS-2974). */
  keyUsageLimits: v.optional(v.array(cliKeyUsageLimitValidator)),
  // @useconvoy/cli version reported by the online session, or by the service that starts one on demand.
  appVersion: v.optional(v.string()),
  // Set when the profile is an environment's setup; the dropdown heads it with the environment
  // (cli-user-environments.md#first-use-in-a-project).
  environmentId: v.optional(v.id("environments")),
  environment: v.optional(v.object({ name: v.string(), mode: environmentModeValidator, scope: v.union(v.literal("user"), v.literal("team")),
    // The machine's own state, for who may see its load; `isOnline` above is this profile's worker.
    isOnline: v.optional(v.boolean()), loadLevel: v.optional(environmentLoadLevelValidator) })),
});

const userProfileItemValidator = v.object({
  _id: v.id("cliProfiles"),
  name: v.string(),
  profileKey: v.optional(v.string()),
  hostname: v.optional(v.string()),
  paths: v.array(pathEntryValidator),
  createdAt: v.number(),
  lastConnectedAt: v.optional(v.number()),
  isOnline: v.boolean(),
  // Online without a session: its worker starts when needed (cli-user-environments.md#on-demand-projects).
  isSleeping: v.optional(v.boolean()),
  sessionStartedAt: v.optional(v.number()),
  appVersion: v.optional(v.string()),
  runtimes: v.array(cliRuntimeSummaryValidator),
  project: v.optional(
    v.object({
      _id: v.id("projects"),
      name: v.string(),
      alias: v.string(),
      isArchived: v.boolean(),
    })
  ),
  organization: v.optional(
    v.object({
      _id: v.id("organizations"),
      name: v.string(),
      slug: v.string(),
      avatarUrl: v.optional(v.string()),
      color: v.optional(v.string()),
    })
  ),
});

// Return validator for syncPaths
const syncPathsResultValidator = v.array(
  v.object({
    id: v.string(),
    path: v.string(),
  })
);

/** Online: a session, or a sleeping worker its service starts on demand. */
function toAvailability(profile: Doc<"cliProfiles">, session: Doc<"cliSessions"> | null | undefined, environments: Awaited<ReturnType<typeof getOnDemandEnvironments>>): { isOnline: boolean; isSleeping?: boolean; appVersion?: string } {
  if (session) return { isOnline: true, appVersion: session.appVersion };
  const appVersion = onDemandVersion(profile, environments);
  return appVersion === undefined ? { isOnline: false } : { isOnline: true, isSleeping: true, appVersion };
}

/** A profile the caller owns and that is still active, else a thrown guard. */
async function requireOwnedActiveProfile(ctx: MutationCtx, profileId: Id<"cliProfiles">, userId: Id<"users">): Promise<Doc<"cliProfiles">> {
  const profile = await ensure(getCliProfileById(ctx, profileId)).notDeleted(errors.PROFILE_NOT_FOUND);
  ensure(profile.userId).eq(userId, errors.PROFILE_NOT_AUTHORIZED);
  return profile;
}

/**
 * Disconnect every session for a profile in the provided page: reconcile any
 * thread claims, then delete the session row.
 */
async function disconnectSessions(ctx: MutationCtx, sessions: Doc<"cliSessions">[], reason: string): Promise<void> {
  for (const session of sessions) {
    await disconnectSession(ctx, session._id, reason);
  }
}

/**
 * Find an existing profile or create a new one.
 * Called from registration when CLI connects.
 * Profile identity is: userId + projectId + profileKey (one profile per combination)
 * Hostname and lastConnectedAt are updated on each connection.
 * Paths are managed separately via syncPaths.
 */
export const findOrCreate = internalMutation({
  args: {
    userId: v.id("users"),
    projectId: v.id("projects"),
    hostname: v.optional(v.string()),
    name: v.optional(v.string()),
    profileKey: v.optional(v.string()),
  },
  returns: v.id("cliProfiles"),
  handler: async (ctx, args) => {
    await requireAuthorizedProject(ctx, args.userId, args.projectId, ProjectPermission.TASK_VIEW);

    const profileId = await findOrCreateProfile(ctx, {
      userId: args.userId,
      projectId: args.projectId,
      profileKey: args.profileKey,
      hostname: args.hostname,
      name: args.name,
    });
    return profileId;
  },
});

/**
 * Bulk-sync paths from CLI.
 * Upserts new paths (matched by path string), updates existing ones,
 * and removes paths not in the incoming list.
 * Returns the full list of { id, path } so CLI can store the mapping.
 */
export const syncPaths = internalMutation({
  args: {
    profileId: v.id("cliProfiles"),
    paths: v.array(
      v.object({
        path: v.string(),
        label: v.optional(v.string()),
        gitRemoteUrl: v.optional(v.string()),
      })
    ),
  },
  returns: syncPathsResultValidator,
  handler: async (ctx, args) => {
    const profile = await ensure(getCliProfileById(ctx, args.profileId)).notDeleted(errors.PROFILE_NOT_FOUND);

    const newPaths = mergeProfilePaths(profile.paths, args.paths);
    await setProfilePathsIfChanged(ctx, profile, newPaths);

    return newPaths.map((p) => ({ id: p.id, path: p.path }));
  },
});

/**
 * CLI: replace the repo entries of one configured path with its latest scan.
 * Called after register and before each run. Spec: docs/specs/cli-multi-repo-projects.md#server
 */
export const syncRepos = mutation({
  args: {
    profileId: v.id("cliProfiles"),
    sessionId: v.id("cliSessions"),
    path: v.string(),
    repos: v.array(
      v.object({
        path: v.string(),
        relativePath: v.string(), // `/`-separated, inside `path`'s folder
        gitRemoteUrl: v.optional(v.string()),
        branch: v.optional(v.string()),
      })
    ),
    apiKey: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey, BRIDGE);
    const session = await requireSessionOwnership(ctx, principal, args.sessionId);
    ensure(session.profileId).eq(args.profileId, errors.SESSION_PROFILE_MISMATCH);
    const profile = await requireOwnedActiveProfile(ctx, args.profileId, user._id);
    await requireAuthorizedProject(ctx, principal, profile.projectId, ProjectPermission.CLI_THREAD);

    const merged = mergeRepoEntries(profile.paths, { parentPath: args.path, repos: args.repos.slice(0, MAX_PROFILE_REPOS) });
    const changed = await setProfilePathsIfChanged(ctx, profile, merged);
    // After a move the repositories' places were assumed; requests on one that isn't there go with it.
    if (changed && hasOneFolder(profile)) await failMovedWorktreeOps(ctx, profile._id, merged);
    // A multi-repository project Space reports its clones after it registers; what queued meanwhile runs now.
    if (principal.serviceProjectId) {
      await markProfileReposReported(ctx, profile);
      await ctx.scheduler.runAfter(0, internal.automations.runs.dispatchQueued, { projectId: profile.projectId });
    }
    return null;
  },
});

/**
 * Get a single profile by ID.
 */
export const get = query({
  args: {
    profileId: v.id("cliProfiles"),
  },
  returns: v.union(cliProfileItemValidator, v.null()),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);

    const profile = await getCliProfileById(ctx, args.profileId);
    if (!profile) {
      return null;
    }

    // Out of reach reads as missing, so a stale subscription is not an error.
    const access = await authorizeProjectAccess(ctx, user._id, profile.projectId, ProjectPermission.TASK_VIEW);
    if (!access || profile.isDeleted) {
      return null;
    }

    const session = await getOnlineSessionForProfile(ctx, profile._id);
    const environments = await getOnDemandEnvironments(ctx, [profile]);

    return {
      _id: profile._id,
      name: profile.name,
      profileKey: profile.profileKey,
      hostname: profile.hostname,
      paths: withoutPathCredentials(profile.paths),
      createdAt: profile.createdAt,
      lastConnectedAt: profile.lastConnectedAt,
      ...toAvailability(profile, session, environments),
      ...(session?.memoryPressure ? { memoryPressure: session.memoryPressure } : {}),
      sessionStartedAt: session?.startedAt,
      availableClis: session?.availableClis ?? profile.lastKnownClis ?? [],
      // Owner only: a teammate viewing a shared thread doesn't see the owner's limits.
      keyUsageLimits: profile.userId === user._id ? profile.keyUsageLimits : undefined,
    };
  },
});

/**
 * List profiles for a project with online status.
 *
 * `apiKey` opens this to MCP/CLI callers (OS-1162); the MCP handler summarizes the
 * runtimes it returns rather than handing an agent every model catalog.
 */
export const listByProject = query({
  args: {
    projectId: v.id("projects"),
    apiKey: v.optional(v.string()),
  },
  returns: v.array(cliProfileItemValidator),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey, BRIDGE);

    // Check project access
    const access = await requireAuthorizedProject(ctx, principal, args.projectId, ProjectPermission.TASK_VIEW);

    const owned = await listActiveProfilesByUserAndProject(ctx, user._id, args.projectId);
    // A team worker key sees only its own Space's profile.
    const reachable = await Promise.all(owned.map((profile) => isProfileOfKey(ctx, principal, profile._id)));
    const profiles = owned.filter((_, index) => reachable[index]);

    // The caller's own profiles only: another member's session changes never re-run this (OS-2549).
    const bestSessionByProfileId = await getOnlineSessionsByProfiles(ctx, profiles.map((profile) => profile._id));
    const environmentIds = [...new Set(profiles.flatMap((profile) => (profile.environmentId ? [profile.environmentId] : [])))];
    const environments = new Map((await Promise.all(environmentIds.map((id) => getEnvironmentById(ctx, id))))
      .flatMap((environment) => (environment && !environment.isDeleted ? [[environment._id, environment] as const] : [])));
    // A demoted member keeps their profile, and a disconnected project its profiles until cleanup; neither sees a team machine's load.
    const runsThreads = hasAuthorizedProjectPermission(access, ProjectPermission.CLI_THREAD);
    const toItemEnvironment = (environment: Doc<"environments">) => {
      const { name, mode, scope, loadLevel } = environment;
      const seesLoad = scope === "user" || (runsThreads && isConnectedTeamEnvironment(environment, access.project._id));
      return { name, mode, scope, ...(seesLoad && { isOnline: environment.isOnline === true, loadLevel }) };
    };

    return profiles.map((profile) => {
      const session = bestSessionByProfileId.get(profile._id);
      const environment = profile.environmentId && environments.get(profile.environmentId);
      return {
        _id: profile._id,
        name: profile.name,
        profileKey: profile.profileKey,
        hostname: profile.hostname,
        paths: withoutPathCredentials(profile.paths),
        createdAt: profile.createdAt,
        lastConnectedAt: profile.lastConnectedAt,
        ...toAvailability(profile, session, environments),
        ...(session?.memoryPressure ? { memoryPressure: session.memoryPressure } : {}),
        sessionStartedAt: session?.startedAt,
        availableClis: session?.availableClis ?? profile.lastKnownClis ?? [],
        keyUsageLimits: profile.keyUsageLimits,
        environmentId: profile.environmentId,
        ...(environment?.scope === "user" && environment.preferredAgent && { preferredAgent: environment.preferredAgent }),
        environment: environment ? toItemEnvironment(environment) : undefined,
      };
    });
  },
});

/**
 * Advertised model catalogs for the caller's profiles in a project — its own
 * subscription so the profile lists stop carrying them (OS-1721). Project-scoped
 * rather than by profile id: the ids are denormalized onto the row, so this reads
 * one index range and no profile document.
 */
export const listRuntimeCatalogs = query({
  args: {
    projectId: v.id("projects"),
    apiKey: v.optional(v.string()),
  },
  returns: v.array(cliRuntimeCatalogValidator),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    await requireAuthorizedProject(ctx, principal, args.projectId, ProjectPermission.TASK_VIEW);

    const catalogs = await listRuntimeCatalogsByProjectAndUser(ctx, {
      projectId: args.projectId,
      userId: user._id,
    });
    return catalogs.map(toRuntimeCatalog);
  },
});

/** List every active profile owned by the current user across projects. */
export const listForUser = query({
  args: {},
  returns: v.array(userProfileItemValidator),
  handler: async (ctx) => {
    const user = await getAuthenticatedUser(ctx);
    const profiles = await listActiveProfilesByUser(ctx, user._id);
    const onlineSessions = await listOnlineSessionsByUser(ctx, user._id);

    const bestSessionByProfileId = new Map<Id<"cliProfiles">, Doc<"cliSessions">>();
    for (const session of onlineSessions) {
      if (!bestSessionByProfileId.has(session.profileId)) {
        bestSessionByProfileId.set(session.profileId, session);
      }
    }

    const environments = await getOnDemandEnvironments(ctx, profiles);
    const uniqueProjectIds = [...new Set(profiles.map((profile) => profile.projectId))];
    const projectsById = await getAccessibleProjectsById(ctx, user._id, uniqueProjectIds, ProjectPermission.PROJECT_VIEW);
    const uniqueOrganizationIds = [...new Set([...projectsById.values()].map((project) => project.organizationId))];
    const organizations = await getActiveOrganizationsByIds(ctx, uniqueOrganizationIds);
    const organizationsById = new Map(
      organizations.filter((organization) => organization !== null).map((organization) => [organization._id, organization])
    );

    return profiles.map((profile) => {
      const session = bestSessionByProfileId.get(profile._id);
      const runtimes = session?.availableClis ?? profile.lastKnownClis ?? [];
      const project = projectsById.get(profile.projectId);
      const organization = project ? organizationsById.get(project.organizationId) : undefined;
      const hasLocation = project !== undefined && organization !== undefined;

      return {
        _id: profile._id,
        name: profile.name,
        profileKey: profile.profileKey,
        hostname: profile.hostname,
        paths: withoutPathCredentials(profile.paths),
        createdAt: profile.createdAt,
        lastConnectedAt: profile.lastConnectedAt,
        ...toAvailability(profile, session, environments),
        sessionStartedAt: session?.startedAt,
        runtimes: toRuntimeSummaries(runtimes),
        project: hasLocation
          ? {
              _id: project._id,
              name: project.name,
              alias: project.alias,
              isArchived: project.isArchived,
            }
          : undefined,
        organization: hasLocation
          ? {
              _id: organization._id,
              name: organization.name,
              slug: organization.slug,
              avatarUrl: organization.avatarUrl,
              color: organization.color,
            }
          : undefined,
      };
    });
  },
});

/**
 * Rename a profile.
 * User can rename their own profiles. `apiKey` is for the CLI and Desktop's computer name.
 */
export const rename = mutation({
  args: {
    profileId: v.id("cliProfiles"),
    name: v.string(),
    apiKey: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const profile = await requireOwnedActiveProfile(ctx, args.profileId, user._id);
    // A signed-in owner may rename a profile whose project they left; a key stays within its scope.
    if (args.apiKey) await requireAuthorizedProject(ctx, principal, profile.projectId, ProjectPermission.TASK_VIEW);

    const normalizedName = args.name.trim();
    if (normalizedName.length > 0) {
      await setProfileName(ctx, profile._id, normalizedName);
      return null;
    }

    const fallbackName = profile.hostname?.trim() || profile.profileKey?.trim();
    const resolvedName = await ensure(fallbackName).notNull(errors.PROFILE_RENAME_NO_FALLBACK);

    await setProfileName(ctx, profile._id, resolvedName);
    return null;
  },
});

export const cleanupDeletedProfileSessions = internalMutation({
  args: {
    profileId: v.id("cliProfiles"),
    cursor: v.optional(v.string()),
    // What a turn still held by an offline session fails with; the profile's own Delete by default.
    reason: v.optional(v.string()),
    // An earlier page has a session whose turn still runs.
    finishing: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const profile = await getCliProfileById(ctx, args.profileId);
    // Reconnected meanwhile: its sessions are the new worker's.
    if (profile && !profile.isDeleted) return null;
    // Delete historical sessions in small batches so profile removal stays bounded.
    const page = await paginateSessionsByProfile(ctx, args.profileId, {
      cursor: args.cursor ?? null,
      numItems: PROFILE_SESSION_CLEANUP_BATCH_SIZE,
    });

    // Its environment was deleted after this was scheduled: that is why the turn ends now.
    const environment = profile?.environmentId ? await getEnvironmentById(ctx, profile.environmentId) : null;
    const reason = environment?.isDeleted ? STREAM_ENVIRONMENT_DELETED_REASON : args.reason ?? STREAM_PROFILE_DELETED_REASON;
    const finishing = await Promise.all(page.page.map((session) => (profile ? finishesTurn(ctx, profile, session) : false)));
    await disconnectSessions(ctx, page.page.filter((_, index) => !finishing[index]), reason);

    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.cli.profiles.cleanupDeletedProfileSessions, {
        profileId: args.profileId,
        cursor: page.continueCursor,
        reason: args.reason,
        finishing: args.finishing || finishing.includes(true),
      });
    } else if (args.finishing || finishing.includes(true)) {
      await ctx.scheduler.runAfter(FINISHING_TURN_RECHECK_MS, internal.cli.profiles.cleanupDeletedProfileSessions, { profileId: args.profileId, reason: args.reason });
    }

    return null;
  },
});

/**
 * Ends the profiles of a disconnected or deleted environment, a few at a time since each can near 1 MiB. Their keys are
 * gone already (docs/specs/cli-team-environments.md#disconnecting-a-project).
 */
export const endEnvironmentProfiles = internalMutation({
  args: {
    environmentId: v.id("environments"),
    // Absent: every project's.
    projectIds: v.optional(v.array(v.id("projects"))),
    before: v.number(),
    reason: v.string(),
    deletedBy: v.optional(v.id("users")),
    cursor: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { cursor, ...args }) => {
    const page = await paginateActiveProfilesByEnvironment(ctx, args.environmentId, args.before, { cursor: cursor ?? null, numItems: 5 });
    for (const profile of page.page) {
      if (!args.projectIds || args.projectIds.includes(profile.projectId)) await endProfile(ctx, profile, args.deletedBy ?? profile.userId, args.reason);
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.cli.profiles.endEnvironmentProfiles, { ...args, cursor: page.continueCursor });
    return null;
  },
});

/**
 * A project's Space went: its Guides still being written fail, the unclaimed and the waiting ones too, as no worker
 * takes them up now. Spec: docs/specs/cli-team-environments.md#disconnecting-a-project
 */
export const settleDeletedProfileGuides = internalMutation({
  args: { profileId: v.id("cliProfiles"), reason: v.string(), cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { cursor, ...args }) => {
    const page = await paginateThreadsByProfile(ctx, args.profileId, { cursor: cursor ?? null, numItems: PROFILE_SESSION_CLEANUP_BATCH_SIZE });
    for (const thread of page.page) await settleGuideRun(ctx, thread, args.reason);
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.cli.profiles.settleDeletedProfileGuides, { ...args, cursor: page.continueCursor });
    return null;
  },
});

/**
 * Soft-delete a profile and disconnect any live sessions for it.
 */
export const remove = mutation({
  args: {
    profileId: v.id("cliProfiles"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const profile = await requireOwnedActiveProfile(ctx, args.profileId, user._id);

    await deleteProfile(ctx, profile, user._id, isDesktopProfile(profile) ? STREAM_PROJECT_DISCONNECTED_REASON : STREAM_PROFILE_DELETED_REASON);

    return null;
  },
});
