import { v, ConvexError } from "convex/values";
import { mutation, query, internalMutation, type MutationCtx, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { requireAuthorizedProject, type AuthenticatedAccess } from "../lib/access/permissions";
import { internal } from "../_generated/api";
import { getProjectById } from "../projects/lib/projectsRepo";
import { ProjectPermission } from "../../lib/authz/permissions";
import { checkApiKey, getAuthenticatedUser, isOwnedApiKey } from "../lib/access/auth";
import { API_KEY_USAGE_MIN_INTERVAL_MS } from "../lib/access/apiKeys";
import { getApiKeyById, touchLastUsedAtIfStale } from "../apiKeys/lib/apiKeysRepo";
import { findValidAgentKey } from "./lib/permissions";
import {
  apiKeyPrincipalScopeValidator,
  applyRuntimeLogins,
  memoryPressureValidator,
  availableCliValidator,
  cliProfilePathEntryValidator,
} from "../lib/contracts/validators";
import {
  OFFLINE_SWEEP_BATCH,
  ONLINE_THRESHOLD_MS,
  STREAM_DISCONNECT_REASON,
  STREAM_SESSION_REPLACED_REASON,
  VISIBLE_THRESHOLD_MS,
} from "./lib/constants";
import { join } from "../lib/shared/join";
import { getUserById, getUsersByIds } from "../users/lib/usersRepo";
import { errors } from "./errors";
import { getActiveCliProfilesByIds, getActiveProfileByIdentity, getCliProfileById, getDisconnectedProfile, setProfileLastKnownClis } from "./lib/cliProfilesRepo";
import { withoutPathCredentials } from "./lib/normalize";
import { forgetDefaultKeyUsageLimits, reloggedRuntimes } from "./lib/keyUsageLimits";
import {
  getSessionById,
  getSessionByInstanceId,
  insertSession,
  isSessionLive,
  listOnlineSessionsByProfile,
  listOnlineSessionsByUser,
  listSessionsOfflineSince,
  listStaleHeartbeats,
  markSessionOffline,
  sessionSupportsSteeringForCliType,
  setSessionAvailableClis,
  setSessionMemoryPressure,
  touchSessionHeartbeat,
  updateSessionOnReconnect,
} from "./lib/cliSessionsRepo";
import { disconnectSession } from "./lib/disconnectSession";
import { findSetupRequest, isReconnect } from "./lib/setupRequestsRepo";
import { listThreadsClaimedBySession } from "./threads/lib/cliThreadsRepo";
import { requeueClaimedNonStreamingChat } from "./threads/runControl";
import { upsertRegisteredProfile } from "./lib/profiles/lifecycle";
import { findEnvironmentByApiKeyId, findEnvironmentOfWorkerKey, getEnvironmentById, isConnectedTeamEnvironment, sweepOfflineEnvironments } from "./lib/environmentsRepo";
import { ensure } from "../lib/shared/ensure";

// Validator for path entries in the paths array (shared contract includes
// synced worktree fields)
const pathEntryValidator = cliProfilePathEntryValidator;

// Return validator for listByProject
const cliSessionItemValidator = v.object({
  sessionId: v.id("cliSessions"),
  profileId: v.id("cliProfiles"),
  instanceId: v.string(),
  name: v.string(),
  profileKey: v.optional(v.string()),
  userName: v.string(),
  userAvatarUrl: v.optional(v.string()),
  paths: v.array(pathEntryValidator),
  availableClis: v.array(availableCliValidator),
  appVersion: v.optional(v.string()),
  supportsPartialStreaming: v.boolean(),
  supportsInteractiveApprovals: v.boolean(),
  supportsSteering: v.boolean(),
  startedAt: v.number(),
  isOnline: v.boolean(),
});

// Return validator for register (includes profileId for CLI to use)
const registerResultValidator = v.object({
  sessionId: v.id("cliSessions"),
  profileId: v.id("cliProfiles"),
});

/**
 * Resolve a session the caller owns, or null. Null maps to a `false`/no-op
 * result everywhere — that is ownership semantics, not an error.
 *
 * The denormalized `userId` answers ownership on its own, so no `cliProfiles`
 * doc is read: profiles carry an unbounded `paths` array and this runs on the
 * 30s heartbeat loop (OS-1719). Profile deletion disconnects every session for
 * it (`cli.profiles.remove`), so a live session implies a live profile. Rows
 * predating the denormalization still fall back to the profile.
 */
async function resolveOwnedSession(ctx: QueryCtx, sessionId: Id<"cliSessions">, userId: Id<"users">): Promise<Doc<"cliSessions"> | null> {
  const session = await getSessionById(ctx, sessionId);
  if (!session) {
    return null;
  }
  if (session.userId) {
    return session.userId === userId ? session : null;
  }
  const profile = await getCliProfileById(ctx, session.profileId);
  if (!profile || profile.isDeleted || profile.userId !== userId) {
    return null;
  }
  return session;
}

/**
 * A Space registers only on the worker key minted for its pending request, or onto its own profile, while the member
 * may run threads in a connected project; no other key takes a Space's profile, nor a Space key another profile.
 * Spec: docs/specs/cli-team-environments.md#spaces
 */
async function requireTeamRegistration(ctx: MutationCtx, args: {
  principal: AuthenticatedAccess; projectId: Id<"projects">; apiKeyId: Id<"apiKeys">; profileKey?: string;
  environment: Doc<"environments"> | null; setupRequest: Doc<"setupRequests"> | null;
}): Promise<void> {
  const { userId, serviceProjectId } = args.principal;
  const existing = await getActiveProfileByIdentity(ctx, { userId, projectId: args.projectId, profileKey: args.profileKey });
  const existingEnvironment = existing?.environmentId ? await getEnvironmentById(ctx, existing.environmentId) : null;
  if (args.environment?.scope !== "team") {
    // The service account runs only in a team environment's Space.
    ensure(existingEnvironment?.scope === "team" || serviceProjectId !== undefined).isFalse(errors.PROFILE_OF_OTHER_ENVIRONMENT);
    return;
  }
  if (existing) ensure(existing.environmentId).eq(args.environment._id, errors.PROFILE_OF_OTHER_ENVIRONMENT);
  else {
    const request = args.setupRequest;
    // The request's identity matches the key's owner: a member's request never registers the account, nor the reverse.
    const sameKind = (request?.executionKind === "project") === (serviceProjectId !== undefined);
    ensure(request?.workerKeyId === args.apiKeyId && request.profileKey === args.profileKey && sameKind).isTrue(errors.SETUP_REQUEST_NOT_FOUND);
  }
  await requireAuthorizedProject(ctx, args.principal, args.projectId, ProjectPermission.CLI_THREAD);
  ensure(isConnectedTeamEnvironment(args.environment, args.projectId)).isTrue(errors.TEAM_ENVIRONMENT_NOT_CONNECTED);
}

/** A process reconnects onto its own session; a Space's session keeps its key and profile (CR OS-2685 round 2 #2). */
async function mayReconnect(ctx: MutationCtx, session: Doc<"cliSessions">, next: {
  userId: Id<"users">; apiKeyId: Id<"apiKeys">; profileId: Id<"cliProfiles">; team: boolean;
}): Promise<boolean> {
  // A legacy row names its owner only through its profile.
  const owner = session.userId ?? (await getCliProfileById(ctx, session.profileId))?.userId;
  if (owner !== next.userId) return false;
  const wasTeam = session.environmentId ? (await getEnvironmentById(ctx, session.environmentId))?.scope === "team" : false;
  return !(next.team || wasTeam) || (session.apiKeyId === next.apiKeyId && session.profileId === next.profileId);
}

/**
 * Register a new CLI session or update existing one.
 * Called from HTTP route when CLI connects.
 * Returns the session ID and profile ID.
 * Profile identity is: userId + projectId + profileKey (one profile per combination)
 */
export const register = internalMutation({
  args: {
    instanceId: v.string(), // UUID generated by CLI - uniquely identifies each CLI process
    userId: v.id("users"),
    apiKeyId: v.id("apiKeys"),
    apiKeyScope: v.optional(apiKeyPrincipalScopeValidator),
    projectId: v.id("projects"),
    hostname: v.optional(v.string()), // Machine hostname
    name: v.optional(v.string()), // Connection name (defaults to hostname)
    profileKey: v.optional(v.string()), // TOML profile key (e.g. "os-local")
    paths: v.optional(
      v.array(
        v.object({
          path: v.string(),
          label: v.optional(v.string()),
          gitRemoteUrl: v.optional(v.string()),
        })
      )
    ),
    availableClis: v.optional(v.array(availableCliValidator)),
    appVersion: v.optional(v.string()), // @useconvoy/cli package version
    supportsPartialStreaming: v.optional(v.boolean()), // CLI streams partial (delta) events
    supportsInteractiveApprovals: v.optional(v.boolean()), // CLI answers interactive approval requests
    supportsSteering: v.optional(v.boolean()), // CLI injects steer-requested messages into active runs
    steeringCliTypes: v.optional(v.array(v.string())), // Per-runtime steering capability (CLI >= 0.8.0)
    force: v.optional(v.boolean()), // Force disconnect existing sessions
    serviceInstanceId: v.optional(v.string()), // The background service that runs this worker
    oneFolder: v.optional(v.boolean()), // The workspace has one folder, which may have moved
  },
  returns: registerResultValidator,
  handler: async (ctx, args) => {
    const { instanceId, userId, apiKeyId, projectId } = args;
    const force = args.force ?? false;
    const now = Date.now();
    // The HTTP route checked the key in another transaction; a cancel since then revokes it (CR OS-2685 round 2 #3).
    const key = await getApiKeyById(ctx, apiKeyId);
    ensure((await checkApiKey(ctx, key)).valid && key?.userId === userId).isTrue(errors.API_KEY_REVOKED);

    // A project's service account registers its own project's Space alone (docs/specs/cli-team-environments.md#the-projects-service-account).
    const serviceProjectId = (await getUserById(ctx, userId))?.serviceProjectId;
    const principal = { userId, apiKeyScope: args.apiKeyScope ?? { kind: "unscoped" as const }, ...(serviceProjectId && { serviceProjectId }) };
    // Check project access
    await requireAuthorizedProject(ctx, principal, projectId, ProjectPermission.TASK_VIEW);

    // An environment key, or an isolated worker key it minted, stamps its environment on the profile and session.
    const environment = await findEnvironmentByApiKeyId(ctx, apiKeyId) ?? await findEnvironmentOfWorkerKey(ctx, apiKeyId);
    const environmentId = environment?._id;
    // Another service holds the environment now: this worker's computer woke up before its own service noticed.
    if (args.serviceInstanceId && environment?.scope === "user" && environment.serviceInstanceId !== args.serviceInstanceId) {
      throw new ConvexError({ code: "SESSION_CONFLICT", message: errors.SESSION_CONFLICT, activeSessionCount: 1 });
    }
    const setupRequest = environmentId ? await findSetupRequest(ctx, environmentId, projectId, userId) : null;
    // A worker that was on its way when the project was disconnected: only a set-up request brings it back.
    if (!isReconnect(setupRequest) && await getDisconnectedProfile(ctx, { userId, projectId, profileKey: args.profileKey, environmentId })) {
      throw new ConvexError({ code: "PROJECT_DISCONNECTED", message: errors.PROJECT_DISCONNECTED });
    }
    await requireTeamRegistration(ctx, { principal, projectId, apiKeyId, profileKey: args.profileKey, environment, setupRequest });
    // Events that came in while the project's Space set up run now, on the environment the project runs on (docs/specs/automations.md#run-as-project).
    if (serviceProjectId && environmentId && (await getProjectById(ctx, projectId))?.serviceEnvironmentId === environmentId) {
      await ctx.scheduler.runAfter(0, internal.automations.runs.dispatchQueued, { projectId });
    }

    const { profileId, runtimes: availableClis } = await upsertRegisteredProfile(ctx, {
      userId,
      projectId,
      profileKey: args.profileKey,
      hostname: args.hostname,
      name: args.name,
      incomingPaths: args.paths,
      advertised: args.availableClis ?? [],
      environmentId,
      oneFolder: args.oneFolder,
      setupRequest,
    });

    const supportsPartialStreaming = args.supportsPartialStreaming ?? false;
    const supportsInteractiveApprovals = args.supportsInteractiveApprovals ?? false;
    const supportsSteering = args.supportsSteering ?? false;
    const steeringCliTypes = args.steeringCliTypes;

    // Same instanceId reconnecting - always allowed (upsert behavior)
    const existingByInstance = await getSessionByInstanceId(ctx, instanceId);

    if (existingByInstance) {
      ensure(await mayReconnect(ctx, existingByInstance, { userId, apiKeyId, profileId, team: environment?.scope === "team" })).isTrue(errors.SESSION_OF_OTHER_KEY);
      // Update existing session (same CLI process reconnecting)
      await updateSessionOnReconnect(ctx, existingByInstance, {
        profileId, // Update in case profile changed
        apiKeyId,
        userId,
        projectId,
        availableClis,
        appVersion: args.appVersion,
        supportsPartialStreaming,
        supportsInteractiveApprovals,
        supportsSteering,
        steeringCliTypes,
        environmentId,
      });
      return { sessionId: existingByInstance._id, profileId };
    }

    // Conflict only with sessions that heartbeated recently; one the sweep has not flipped yet is already dead.
    const onlineSessions = await listOnlineSessionsByProfile(ctx, profileId);
    const live = await Promise.all(onlineSessions.map((session) => isSessionLive(ctx, session._id, now)));
    const activeSessionCount = live.filter(Boolean).length;

    if (activeSessionCount > 0 && !force) {
      throw new ConvexError({
        code: "SESSION_CONFLICT",
        message: errors.SESSION_CONFLICT,
        activeSessionCount,
      });
    }

    // Force replaces the live ones; the dead ones go either way.
    for (const session of onlineSessions) {
      await disconnectSession(ctx, session._id, STREAM_SESSION_REPLACED_REASON);
    }

    // Create new session
    const sessionId = await insertSession(ctx, {
      profileId,
      instanceId,
      apiKeyId,
      userId,
      projectId,
      availableClis,
      appVersion: args.appVersion,
      supportsPartialStreaming,
      supportsInteractiveApprovals,
      supportsSteering,
      steeringCliTypes,
      environmentId,
    });
    return { sessionId, profileId };
  },
});

/**
 * The CLI's 30 s heartbeat over its WebSocket client: one call where the removed HTTP
 * route cost four (OS-2551). A status, not a throw, so the CLI can tell exit from retry.
 */
export const heartbeatByKey = mutation({
  args: {
    sessionId: v.id("cliSessions"),
    apiKey: v.string(),
  },
  returns: v.union(v.literal("ok"), v.literal("session_not_found"), v.literal("unauthorized")),
  handler: async (ctx, args) => {
    // MCP OAuth keys are audience-bound to the MCP endpoint, as in `withAgentAuth`.
    const key = await findValidAgentKey(ctx, args.apiKey);
    const teamWorker = key?.teamWorker;
    if (!isOwnedApiKey(key)) {
      return "unauthorized";
    }

    const session = await resolveOwnedSession(ctx, args.sessionId, key.userId);
    // A team worker key heartbeats only the session it registered (cli-team-environments.md#spaces).
    if (!session || (teamWorker && session.apiKeyId !== key._id)) {
      return "session_not_found";
    }

    await touchSessionHeartbeat(ctx, session);
    await touchLastUsedAtIfStale(ctx, key, API_KEY_USAGE_MIN_INTERVAL_MS);
    return "ok";
  },
});

export const updateMemoryPressureByKey = mutation({
  args: {
    sessionId: v.id("cliSessions"),
    apiKey: v.string(),
    pressure: v.union(memoryPressureValidator, v.null()),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const key = await findValidAgentKey(ctx, args.apiKey);
    if (!isOwnedApiKey(key)) return false;
    const session = await resolveOwnedSession(ctx, args.sessionId, key.userId);
    if (!session || session.apiKeyId !== key._id || !session.isOnline) return false;
    const pressure = args.pressure ?? undefined;
    if (session.memoryPressure !== pressure) await setSessionMemoryPressure(ctx, session._id, pressure);
    return true;
  },
});

/**
 * A shared worker reports which runtimes are logged out (OS-2654). Writes only on
 * change. Spec: docs/specs/cli-shared-environments.md#runtimes-and-logins
 */
export const updateRuntimeLoginByKey = mutation({
  args: {
    sessionId: v.id("cliSessions"),
    apiKey: v.string(),
    // Strings, not runtime literals, so a newer CLI's runtime does not fail validation.
    signedOut: v.array(v.string()),
  },
  returns: v.union(v.literal("ok"), v.literal("session_not_found"), v.literal("unauthorized")),
  handler: async (ctx, args) => {
    const key = await findValidAgentKey(ctx, args.apiKey);
    const teamWorker = key?.teamWorker;
    if (!isOwnedApiKey(key)) {
      return "unauthorized";
    }
    const session = await resolveOwnedSession(ctx, args.sessionId, key.userId);
    // A team worker key heartbeats only the session it registered (cli-team-environments.md#spaces).
    if (!session || (teamWorker && session.apiKeyId !== key._id)) {
      return "session_not_found";
    }

    const live = applyRuntimeLogins(session.availableClis, args.signedOut);
    if (live.changed) await setSessionAvailableClis(ctx, session._id, live.clis);
    const profile = await getCliProfileById(ctx, session.profileId);
    const snapshot = profile?.lastKnownClis && applyRuntimeLogins(profile.lastKnownClis, args.signedOut);
    if (profile && snapshot?.changed) {
      const relogged = reloggedRuntimes(profile.lastKnownClis, snapshot.clis);
      await setProfileLastKnownClis(ctx, profile._id, snapshot.clis, forgetDefaultKeyUsageLimits(profile.keyUsageLimits, relogged));
    }
    return "ok";
  },
});

/**
 * Disconnect a CLI session.
 * Called when CLI cleanly shuts down.
 */
export const disconnect = internalMutation({
  args: {
    sessionId: v.id("cliSessions"),
    userId: v.id("users"),
    apiKeyId: v.id("apiKeys"),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const session = await resolveOwnedSession(ctx, args.sessionId, args.userId);
    // Re-checked here, as the HTTP check ran in another transaction; a team worker key disconnects only its own session.
    const key = await getApiKeyById(ctx, args.apiKeyId);
    const { valid, teamWorker } = await checkApiKey(ctx, key);
    if (!session || !valid || key?.userId !== args.userId || (teamWorker && session.apiKeyId !== args.apiKeyId)) {
      return false;
    }

    await disconnectSession(ctx, session._id, STREAM_DISCONNECT_REASON);
    return true;
  },
});

/**
 * The caller's own online CLI sessions in a project.
 * Feeds the thread sidebar's Connected CLIs section; other members' CLIs are never listed (OS-2321).
 */
export const listByProject = query({
  args: {
    projectId: v.id("projects"),
  },
  returns: v.array(cliSessionItemValidator),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);

    // Check project access
    await requireAuthorizedProject(ctx, user._id, args.projectId, ProjectPermission.TASK_VIEW);

    // User index first: the subscription ignores other members' sessions.
    const sessions = (await listOnlineSessionsByUser(ctx, user._id)).filter(
      (session) => session.projectId === args.projectId
    );

    // Inner join on the profile: sessions whose profile is missing or deleted
    // are dropped.
    const sessionsWithProfile = await join(sessions)
      .on((session) => session.profileId)
      .with((profileIds) => getActiveCliProfilesByIds(ctx, profileIds))
      .select((session, profile) => ({ session, profile }));

    // Left join on the session user: missing user falls back to "Unknown".
    return join(sessionsWithProfile)
      .on((row) => row.session.userId)
      .with((userIds) => getUsersByIds(ctx, userIds))
      .selectAll(({ session, profile }, sessionUser) => ({
        sessionId: session._id,
        profileId: session.profileId,
        instanceId: session.instanceId,
        name: profile.name,
        profileKey: profile.profileKey,
        userName: sessionUser?.name ?? "Unknown",
        userAvatarUrl: sessionUser?.avatarUrl,
        paths: withoutPathCredentials(profile.paths),
        availableClis: session.availableClis,
        appVersion: session.appVersion,
        supportsPartialStreaming: session.supportsPartialStreaming ?? false,
        supportsInteractiveApprovals: session.supportsInteractiveApprovals ?? false,
        supportsSteering: session.supportsSteering ?? false,
        startedAt: session.startedAt,
        isOnline: session.isOnline === true,
      }));
  },
});

/**
 * Capabilities of a session, for gating web affordances (e.g. the Steer
 * button) on what the connected CLI actually supports. Kept separate from
 * thread items so thread-list queries never join sessions.
 */
export const getSessionCapabilities = query({
  args: {
    sessionId: v.id("cliSessions"),
    // When provided, `supportsSteering` is resolved for this runtime (codex
    // steers only over app-server connections); otherwise it is the legacy
    // session-level flag.
    cliType: v.optional(v.string()),
  },
  returns: v.union(v.null(), v.object({ supportsSteering: v.boolean() })),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);

    const session = await resolveOwnedSession(ctx, args.sessionId, user._id);
    if (!session) {
      return null;
    }

    return {
      supportsSteering:
        args.cliType !== undefined
          ? sessionSupportsSteeringForCliType(session, args.cliType)
          : (session.supportsSteering ?? false),
    };
  },
});

/**
 * An on-demand worker is replaced at once, and the claims it left would block the new one until their lease ends.
 * Streaming runs keep their own watchdog.
 */
async function releaseOnDemandClaims(ctx: MutationCtx, sessionId: Id<"cliSessions">, now: number): Promise<void> {
  const session = await getSessionById(ctx, sessionId);
  const profile = session && await getCliProfileById(ctx, session.profileId);
  if (!profile?.onDemand) return;
  for (const thread of await listThreadsClaimedBySession(ctx, sessionId)) {
    if (!thread.isDeleted && thread.processingState !== "streaming") await requeueClaimedNonStreamingChat(ctx, thread, now);
  }
}

/**
 * Cron, every 30 s (OS-2549): flip sessions with no heartbeat for ONLINE_THRESHOLD_MS offline,
 * and disconnect sessions offline longer than VISIBLE_THRESHOLD_MS. An idle run reads nothing.
 */
export const sweepOfflineSessions = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now();
    // ponytail: fixed batches per tick; a backlog drains over later ticks.
    for (const heartbeat of await listStaleHeartbeats(ctx, now - ONLINE_THRESHOLD_MS, OFFLINE_SWEEP_BATCH)) {
      await markSessionOffline(ctx, heartbeat, now);
      await releaseOnDemandClaims(ctx, heartbeat.sessionId, now);
    }
    for (const session of await listSessionsOfflineSince(ctx, now - VISIBLE_THRESHOLD_MS, OFFLINE_SWEEP_BATCH)) {
      await disconnectSession(ctx, session._id, STREAM_DISCONNECT_REASON);
    }
    // Environments ride this cron rather than adding a second one.
    await sweepOfflineEnvironments(ctx, now - ONLINE_THRESHOLD_MS, OFFLINE_SWEEP_BATCH);
    return null;
  },
});
