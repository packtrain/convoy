import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import type { EnvironmentMode } from "../../lib/contracts/validators";
import { getApiKeyById } from "../../apiKeys/lib/apiKeysRepo";
import { listActiveProfilesByUser } from "./cliProfilesRepo";
import { listSetupRequestsByUser } from "./setupRequestsRepo";

type Ctx = QueryCtx | MutationCtx;

export type UserEnvironment = Extract<Doc<"environments">, { scope: "user" }>;

/** A Desktop computer: only a shared environment with managed setup has projects that sleep until work arrives. */
export function startsProjectsOnDemand(environment: Doc<"environments">): environment is UserEnvironment {
  return environment.scope === "user" && environment.mode === "shared" && environment.managedSetup === true;
}
export type TeamEnvironment = Extract<Doc<"environments">, { scope: "team" }>;

/** A team environment members of this project may run threads on: allowed by the organization and connected by the project (OS-2685). */
export function isConnectedTeamEnvironment(environment: Doc<"environments"> | null, projectId: Id<"projects">): environment is TeamEnvironment {
  return environment?.scope === "team" && !environment.isDeleted && environment.apiKeyId !== undefined &&
    environment.projectIds.includes(projectId) && (environment.connectedProjectIds ?? []).includes(projectId);
}

/** An unbounded profile/session fan-out is capped by the 128-worker limit; this leaves headroom. */
const MAX_ENVIRONMENT_FANOUT = 512;

export async function getEnvironmentById(ctx: Ctx, environmentId: Id<"environments">): Promise<Doc<"environments"> | null> {
  return ctx.db.get("environments", environmentId);
}

export function normalizeEnvironmentId(ctx: Ctx, id: string): Id<"environments"> | null {
  return ctx.db.normalizeId("environments", id);
}

/** The live environment whose key this is, or null. */
export async function findEnvironmentByApiKeyId(ctx: Ctx, apiKeyId: Id<"apiKeys">): Promise<Doc<"environments"> | null> {
  const environment = await ctx.db
    .query("environments")
    .withIndex("by_apiKeyId", (q) => q.eq("apiKeyId", apiKeyId))
    .unique();
  return environment && !environment.isDeleted ? environment : null;
}

/** The environment whose key minted this project-worker key; null for a manual key's worker. */
export async function findEnvironmentOfWorkerKey(ctx: Ctx, apiKeyId: Id<"apiKeys">): Promise<Doc<"environments"> | null> {
  const key = await getApiKeyById(ctx, apiKeyId);
  return key?.kind === "project-worker" && key.sourceKeyId ? findEnvironmentByApiKeyId(ctx, key.sourceKeyId) : null;
}

type EnvironmentsById = ReadonlyMap<Id<"environments">, Doc<"environments">>;

/**
 * An on-demand profile is available without a session while the service that published it holds its environment
 * (docs/specs/cli-user-environments.md#on-demand-projects). Returns that service's CLI version, else undefined.
 */
export function onDemandVersion(profile: Doc<"cliProfiles"> | null | undefined, environments: EnvironmentsById): string | undefined {
  const environment = profile?.environmentId && environments.get(profile.environmentId);
  if (!profile || profile.isDeleted || !environment || environment.isDeleted || !environment.isOnline) return undefined;
  return profile.onDemand?.instanceId === environment.serviceInstanceId ? profile.onDemand?.appVersion : undefined;
}

/** Whether Convoy can run threads on the profile: it has a session, or its service starts one on demand. */
export function isProfileAvailable(profile: Doc<"cliProfiles"> | null | undefined, hasSession: boolean, environments: EnvironmentsById): boolean {
  return hasSession || onDemandVersion(profile, environments) !== undefined;
}

/** The environments of the on-demand profiles among these, for the two above; the rest cost no read. */
export async function getOnDemandEnvironments(ctx: Ctx, profiles: (Doc<"cliProfiles"> | null)[]): Promise<EnvironmentsById> {
  const ids = [...new Set(profiles.flatMap((profile) => (profile?.onDemand && profile.environmentId ? [profile.environmentId] : [])))];
  const environments = await Promise.all(ids.map((id) => getEnvironmentById(ctx, id)));
  return new Map(environments.flatMap((environment) => (environment ? [[environment._id, environment] as const] : [])));
}

export async function listActiveEnvironmentsByUser(ctx: Ctx, userId: Id<"users">): Promise<UserEnvironment[]> {
  const environments = await ctx.db
    .query("environments")
    .withIndex("by_userId_and_isDeleted", (q) => q.eq("userId", userId).eq("isDeleted", false))
    .take(MAX_ENVIRONMENT_FANOUT);
  return environments.filter((environment) => environment.scope === "user");
}

export async function listActiveEnvironmentsByOrganization(ctx: Ctx, organizationId: Id<"organizations">): Promise<TeamEnvironment[]> {
  const environments = await ctx.db
    .query("environments")
    .withIndex("by_organizationId_and_isDeleted", (q) => q.eq("organizationId", organizationId).eq("isDeleted", false))
    .take(MAX_ENVIRONMENT_FANOUT);
  return environments.filter((environment) => environment.scope === "team");
}

export async function listActiveProfilesByEnvironment(ctx: Ctx, environmentId: Id<"environments">): Promise<Doc<"cliProfiles">[]> {
  return ctx.db
    .query("cliProfiles")
    .withIndex("by_environmentId_and_isDeleted", (q) => q.eq("environmentId", environmentId).eq("isDeleted", false))
    .take(MAX_ENVIRONMENT_FANOUT);
}

export async function listSessionsByEnvironment(ctx: Ctx, environmentId: Id<"environments">): Promise<Doc<"cliSessions">[]> {
  return ctx.db
    .query("cliSessions")
    .withIndex("by_environmentId", (q) => q.eq("environmentId", environmentId))
    .take(MAX_ENVIRONMENT_FANOUT);
}

export async function insertEnvironment(
  ctx: MutationCtx,
  props: { userId: Id<"users">; name: string; hostname?: string; mode: EnvironmentMode; apiKeyId: Id<"apiKeys"> }
): Promise<Id<"environments">> {
  return ctx.db.insert("environments", {
    ...props,
    scope: "user",
    availability: "all",
    createdAt: Date.now(),
    isDeleted: false,
  });
}

/** A team environment, before its machine enrolls: no key yet, always isolated. */
export async function insertTeamEnvironment(
  ctx: MutationCtx,
  props: { organizationId: Id<"organizations">; projectIds: Id<"projects">[]; createdBy: Id<"users">; name: string }
): Promise<Id<"environments">> {
  return ctx.db.insert("environments", {
    ...props,
    scope: "team",
    mode: "isolated",
    createdAt: Date.now(),
    isDeleted: false,
  });
}

export async function patchEnvironment(
  ctx: MutationCtx,
  environmentId: Id<"environments">,
  patch: Partial<Pick<Doc<"environments">, "name" | "hostname" | "apiKeyId" | "serviceInstanceId" | "worktreeCleanup">> | Partial<Pick<TeamEnvironment, "connectedProjectIds">> | Pick<UserEnvironment, "managedSetup">
): Promise<void> {
  await ctx.db.patch("environments", environmentId, patch);
}

export async function softDeleteEnvironment(ctx: MutationCtx, environmentId: Id<"environments">): Promise<void> {
  const heartbeat = await getEnvironmentHeartbeat(ctx, environmentId);
  if (heartbeat) await ctx.db.delete("environmentHeartbeats", heartbeat._id);
  await ctx.db.patch("environments", environmentId, { isDeleted: true, deletedAt: Date.now(), isOnline: false });
}

export async function getEnvironmentHeartbeat(ctx: Ctx, environmentId: Id<"environments">): Promise<Doc<"environmentHeartbeats"> | null> {
  return ctx.db
    .query("environmentHeartbeats")
    .withIndex("by_environmentId", (q) => q.eq("environmentId", environmentId))
    .unique();
}

/**
 * Stamp the heartbeat row; the environment row is written only to go online or change holder,
 * so a healthy heartbeat re-runs no subscription (OS-2549).
 */
export async function touchEnvironmentHeartbeat(ctx: MutationCtx, environment: Doc<"environments">, heartbeat: Doc<"environmentHeartbeats"> | null, instanceId: string): Promise<void> {
  const now = Date.now();
  if (heartbeat) {
    await ctx.db.patch("environmentHeartbeats", heartbeat._id, { lastHeartbeatAt: now });
  } else {
    await ctx.db.insert("environmentHeartbeats", { environmentId: environment._id, lastHeartbeatAt: now });
  }
  if (environment.isOnline !== true || environment.serviceInstanceId !== instanceId) {
    await ctx.db.patch("environments", environment._id, { isOnline: true, serviceInstanceId: instanceId });
  }
}

/** The offline sweep's flip for environments silent since `before`. */
export async function sweepOfflineEnvironments(ctx: MutationCtx, before: number, limit: number): Promise<void> {
  const stale = await ctx.db
    .query("environmentHeartbeats")
    .withIndex("by_lastHeartbeatAt", (q) => q.lt("lastHeartbeatAt", before))
    .take(limit);
  for (const heartbeat of stale) {
    await ctx.db.delete("environmentHeartbeats", heartbeat._id);
    if (await ctx.db.get("environments", heartbeat.environmentId)) {
      await ctx.db.patch("environments", heartbeat.environmentId, { isOnline: false, lastSeenAt: heartbeat.lastHeartbeatAt });
    }
  }
}

/**
 * Projects where `userId` has a Space or a setup request on one of the organization's team environments: what
 * `removeMemberSpaces` (`cli/lib/profiles/lifecycle.ts`) removes, so the two must read the same sources.
 */
export async function listProjectsWithMemberSpaces(ctx: Ctx, userId: Id<"users">, organizationId: Id<"organizations">): Promise<Id<"projects">[]> {
  const rows = [...(await listActiveProfilesByUser(ctx, userId)), ...(await listSetupRequestsByUser(ctx, userId))];
  const teamEnvironments = new Set<Id<"environments">>();
  for (const environmentId of new Set(rows.flatMap((row) => (row.environmentId ? [row.environmentId] : [])))) {
    const environment = await getEnvironmentById(ctx, environmentId);
    if (environment?.scope === "team" && !environment.isDeleted && environment.organizationId === organizationId) teamEnvironments.add(environmentId);
  }
  return [...new Set(rows.filter((row) => row.environmentId && teamEnvironments.has(row.environmentId)).map((row) => row.projectId))];
}
