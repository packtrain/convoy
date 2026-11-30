import { v } from "convex/values";
import { mutation, query, type MutationCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { getAuthenticatedUser } from "../lib/access/auth";
import { API_KEY_USAGE_MIN_INTERVAL_MS } from "../lib/access/apiKeys";
import { environmentModeValidator } from "../lib/contracts/validators";
import { ensure } from "../lib/shared/ensure";
import { deleteApiKey, touchLastUsedAtIfStale } from "../apiKeys/lib/apiKeysRepo";
import { findValidAgentKey } from "./lib/permissions";
import { ONLINE_THRESHOLD_MS, STREAM_ENVIRONMENT_DELETED_REASON } from "./lib/constants";
import { errors } from "./errors";
import { deleteRuntimeCatalogsByProfile } from "./lib/cliRuntimeCatalogsRepo";
import { deleteSetupRequest, listSetupRequestsByEnvironment, listSetupRequestsByStatus } from "./lib/setupRequestsRepo";
import { softDeleteCliProfile } from "./lib/cliProfilesRepo";
import { disconnectSession } from "./lib/disconnectSession";
import {
  findEnvironmentByApiKeyId,
  getEnvironmentById,
  getEnvironmentHeartbeat,
  listActiveEnvironmentsByUser,
  listActiveProfilesByEnvironment,
  listSessionsByEnvironment,
  patchEnvironment,
  softDeleteEnvironment,
  touchEnvironmentHeartbeat,
} from "./lib/environmentsRepo";

const MAX_NAME_LENGTH = 100;
const MAX_INSTANCE_ID_LENGTH = 100;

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
      createdAt: v.number(),
    })
  ),
  handler: async (ctx) => {
    const user = await getAuthenticatedUser(ctx);
    const environments = await listActiveEnvironmentsByUser(ctx, user._id);
    return Promise.all(
      environments.map(async (environment) => ({
        _id: environment._id,
        name: environment.name,
        hostname: environment.hostname,
        mode: environment.mode,
        isOnline: environment.isOnline === true,
        lastSeenAt: environment.lastSeenAt,
        projectCount: new Set((await listActiveProfilesByEnvironment(ctx, environment._id)).map((p) => p.projectId)).size,
        failedCount: (await listSetupRequestsByStatus(ctx, environment._id, "failed")).length,
        createdAt: environment.createdAt,
      }))
    );
  },
});

export const rename = mutation({
  args: { environmentId: v.id("environments"), name: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const environment = await ensure(getEnvironmentById(ctx, args.environmentId)).notDeleted(errors.ENVIRONMENT_NOT_FOUND);
    ensure(environment.userId).eq(user._id, errors.ENVIRONMENT_NOT_FOUND);
    const name = args.name.trim();
    ensure(name).notEq("", errors.ENVIRONMENT_NAME_REQUIRED);
    ensure(name.length).lte(MAX_NAME_LENGTH, errors.ENVIRONMENT_NAME_TOO_LONG);
    await patchEnvironment(ctx, environment._id, { name });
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
    const environment = await ensure(getEnvironmentById(ctx, args.environmentId)).notDeleted(errors.ENVIRONMENT_NOT_FOUND);
    ensure(environment.userId).eq(user._id, errors.ENVIRONMENT_NOT_FOUND);
    await deleteEnvironment(ctx, environment);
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
    await deleteRuntimeCatalogsByProfile(ctx, profile._id);
    await softDeleteCliProfile(ctx, profile._id, environment.userId);
    await ctx.scheduler.runAfter(0, internal.cli.profiles.cleanupDeletedProfileSessions, { profileId: profile._id });
  }
  for (const request of await listSetupRequestsByEnvironment(ctx, environment._id)) {
    await deleteSetupRequest(ctx, request._id);
  }
  await deleteApiKey(ctx, environment.apiKeyId);
  await ctx.scheduler.runAfter(0, internal.apiKeys.core.deleteWorkersOfSource, { sourceKeyId: environment.apiKeyId });
  await softDeleteEnvironment(ctx, environment._id);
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
