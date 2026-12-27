import { v } from "convex/values";
import { ProjectPermission } from "../../lib/authz/permissions";
import type { Id } from "../_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { hasProjectAccess } from "../lib/access/permissions";
import { checkMinSupportedCliVersion, MIN_SUPPORTED_CLI_VERSION, parseRegisterAvailableClis } from "../lib/http/registerBody";
import { listPendingPrechecks } from "./lib/cliPrechecksRepo";
import { getActiveProfileByIdentity, getCliProfileById, setProfileOnDemand } from "./lib/cliProfilesRepo";
import { listPendingWorktreeOpsByProfile } from "./lib/cliWorktreeOpsRepo";
import { findEnvironmentByApiKeyId, startsProjectsOnDemand, type UserEnvironment } from "./lib/environmentsRepo";
import { forgetDefaultKeyUsageLimits, reloggedRuntimes } from "./lib/keyUsageLimits";
import { deleteOnDemandWorkByProfile, listOldestOnDemandWork, repairOnDemandWork } from "./lib/onDemandWorkRepo";
import { findValidAgentKey } from "./lib/permissions";
import { upsertRegisteredProfile } from "./lib/profiles/lifecycle";
import { findSetupRequest } from "./lib/setupRequestsRepo";
import { isRunnableThread, takePendingThreadsByProfile } from "./threads/lib/cliThreadsRepo";

/** What Desktop's profile keys start with (`desktopProfileKey` in the CLI, which derives the rest). */
const DESKTOP_KEY_PREFIX = "desktop-";
/** One waiting item is enough to start the worker, which reads the queues itself; a longer queue is repaired over several runs. */
const REPAIR_ITEMS = 256;

/** The Desktop computer the key belongs to. */
async function findDesktopEnvironment(ctx: QueryCtx, apiKey: string): Promise<UserEnvironment | null> {
  const key = await findValidAgentKey(ctx, apiKey);
  const environment = key && await findEnvironmentByApiKeyId(ctx, key._id);
  return environment && startsProjectsOnDemand(environment) ? environment : null;
}

/**
 * The service took over a Desktop project's folder and starts its worker when work arrives: a registration without a
 * session. Safe to repeat. Spec: docs/specs/cli-user-environments.md#on-demand-projects
 */
export const publishByKey = mutation({
  args: {
    apiKey: v.string(),
    instanceId: v.string(),
    projectId: v.id("projects"),
    profileKey: v.string(),
    hostname: v.optional(v.string()),
    name: v.optional(v.string()),
    paths: v.array(v.object({ path: v.string(), label: v.optional(v.string()), gitRemoteUrl: v.optional(v.string()) })),
    // Read as a registration's: a newer CLI may send fields this backend does not know.
    availableClis: v.array(v.any()),
    appVersion: v.string(),
    /** The profile an earlier publish of this service made: deleted since, it stays deleted. */
    refreshes: v.optional(v.id("cliProfiles")),
    /** With `refreshes`: its keys or folder changed too, so its known usage limits may be another key's. */
    configChanged: v.optional(v.boolean()),
  },
  returns: v.union(
    v.object({ status: v.literal("ok"), profileId: v.id("cliProfiles") }),
    // Another service holds the environment, or this one's heartbeat is not in yet.
    v.object({ status: v.literal("not_accepted") }),
    // Not a project this service may start on demand; its worker registers the ordinary way.
    v.object({ status: v.literal("unsupported") })
  ),
  handler: async (ctx, args) => {
    const environment = await findDesktopEnvironment(ctx, args.apiKey);
    const runtimes = parseRegisterAvailableClis(args.availableClis, args.appVersion);
    const canRun = runtimes.success && Boolean(runtimes.value?.length) && checkMinSupportedCliVersion(args.appVersion, MIN_SUPPORTED_CLI_VERSION).success;
    const oneFolder = args.paths.length === 1 && args.paths[0].path.trim() !== "";
    if (!environment || !runtimes.success || !canRun || !oneFolder || !args.profileKey.startsWith(DESKTOP_KEY_PREFIX)) return { status: "unsupported" as const };
    if (!environment.isOnline || environment.serviceInstanceId !== args.instanceId) return { status: "not_accepted" as const };
    const { userId } = environment;
    if (!await hasProjectAccess(ctx, userId, args.projectId, ProjectPermission.CLI_THREAD)) return { status: "unsupported" as const };
    const existing = await getActiveProfileByIdentity(ctx, { userId, projectId: args.projectId, profileKey: args.profileKey });
    if (existing && existing.environmentId !== environment._id) return { status: "unsupported" as const };
    if (args.refreshes && !existing) return { status: "ok" as const, profileId: args.refreshes };

    const advertised = runtimes.value ?? [];
    const { profileId } = await upsertRegisteredProfile(ctx, {
      userId,
      projectId: args.projectId,
      profileKey: args.profileKey,
      hostname: args.hostname,
      name: args.name,
      incomingPaths: args.paths,
      advertised,
      keyUsageLimits: args.refreshes && !args.configChanged
        ? forgetDefaultKeyUsageLimits(existing?.keyUsageLimits, reloggedRuntimes(existing?.lastKnownClis, advertised))
        : undefined,
      environmentId: environment._id,
      setupRequest: await findSetupRequest(ctx, environment._id, args.projectId, userId),
      onDemand: { instanceId: args.instanceId, appVersion: args.appVersion },
    });
    await repairWork(ctx, profileId, args.instanceId);
    return { status: "ok" as const, profileId };
  },
});

/** The queues are the truth: adds rows for work queued before the profile was on demand, and drops any that no longer wait. */
async function repairWork(ctx: MutationCtx, profileId: Id<"cliProfiles">, instanceId: string): Promise<void> {
  const threads = await takePendingThreadsByProfile(ctx, profileId, REPAIR_ITEMS);
  const prechecks = await listPendingPrechecks(ctx, profileId, REPAIR_ITEMS);
  const operations = await listPendingWorktreeOpsByProfile(ctx, profileId, REPAIR_ITEMS);
  const complete = [threads, prechecks, operations].every((queue) => queue.length < REPAIR_ITEMS);
  await repairOnDemandWork(ctx, { profileId, instanceId }, [...threads.filter(isRunnableThread), ...prechecks, ...operations].map(({ _id }) => _id), complete);
}

/** The service's hourly check of a project it published. It writes work rows only: the worker may have newer runtimes and usage limits. */
export const repairWorkByKey = mutation({
  args: { apiKey: v.string(), instanceId: v.string(), profileId: v.id("cliProfiles") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const environment = await findDesktopEnvironment(ctx, args.apiKey);
    if (!environment || environment.serviceInstanceId !== args.instanceId) return null;
    const profile = await getCliProfileById(ctx, args.profileId);
    if (!profile || profile.isDeleted || profile.environmentId !== environment._id || profile.onDemand?.instanceId !== args.instanceId) return null;
    await repairWork(ctx, profile._id, args.instanceId);
    return null;
  },
});

/** The project left this computer's service: without a session it reads as offline again. */
export const withdrawByKey = mutation({
  args: { apiKey: v.string(), instanceId: v.string(), projectId: v.id("projects"), profileKey: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const environment = await findDesktopEnvironment(ctx, args.apiKey);
    if (!environment) return null;
    // Named by its registration: the service may never have received the profile id.
    const profile = await getActiveProfileByIdentity(ctx, { userId: environment.userId, projectId: args.projectId, profileKey: args.profileKey });
    if (profile?.environmentId !== environment._id || profile.onDemand?.instanceId !== args.instanceId) return null;
    await setProfileOnDemand(ctx, profile._id, undefined);
    await deleteOnDemandWorkByProfile(ctx, profile._id);
    return null;
  },
});

/** The profiles with work for this service, each once with the time its oldest item was queued. Never the work itself. */
export const listWorkByKey = query({
  args: { apiKey: v.string(), instanceId: v.string() },
  returns: v.array(v.object({ profileId: v.id("cliProfiles"), queuedAt: v.number() })),
  handler: async (ctx, args) => {
    const environment = await findDesktopEnvironment(ctx, args.apiKey);
    if (!environment?.isOnline || environment.serviceInstanceId !== args.instanceId) return [];
    const work = await listOldestOnDemandWork(ctx, environment._id, args.instanceId);
    // Checked on every read: a worker woken after a lost role could not register, and would be woken again.
    const allowed = await Promise.all(work.map((row) => hasProjectAccess(ctx, environment.userId, row.projectId, ProjectPermission.CLI_THREAD)));
    return work.filter((_, index) => allowed[index]).map((row) => ({ profileId: row.profileId, queuedAt: row._creationTime }));
  },
});
