import type { PaginationResult } from "convex/server";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { toEnvironmentLoadReport, toEnvironmentLoadTotals, type EnvironmentLoad, type EnvironmentLoadReport, type EnvironmentMode } from "../../lib/contracts/validators";
import { getApiKeyById } from "../../apiKeys/lib/apiKeysRepo";
import { LOAD_MAX_AGE_MS } from "./constants";
import { listActiveProfilesByUser } from "./cliProfilesRepo";
import { listSetupRequestsByUser } from "./setupRequestsRepo";

type Ctx = QueryCtx | MutationCtx;

export type UserEnvironment = Extract<Doc<"environments">, { scope: "user" }>;

/** A Desktop computer: only a shared environment with managed setup has projects that sleep until work arrives. */
export function startsProjectsOnDemand(environment: Doc<"environments">): environment is UserEnvironment {
  return environment.scope === "user" && environment.mode === "shared" && environment.managedSetup === true;
}
export type TeamEnvironment = Extract<Doc<"environments">, { scope: "team" }>;

/** The organization allows this project of its own on the environment: listed, or any when none is (OS-2690). */
export function allowsProject(environment: TeamEnvironment, project: Pick<Doc<"projects">, "_id" | "organizationId">): boolean {
  return project.organizationId === environment.organizationId && listsProject(environment, project._id);
}

/** `projectIds` holds this project, or is empty and holds every one. */
export function listsProject(environment: Pick<TeamEnvironment, "projectIds">, projectId: Id<"projects">): boolean {
  return environment.projectIds.length === 0 || environment.projectIds.includes(projectId);
}

/**
 * A team environment members of this project may run threads on: allowed by the organization and connected by the project (OS-2685).
 * Only `connectProject` adds to `connectedProjectIds`, after `allowsProject`, so the organization is checked there.
 */
export function isConnectedTeamEnvironment(environment: Doc<"environments"> | null, projectId: Id<"projects">): environment is TeamEnvironment {
  return environment?.scope === "team" && !environment.isDeleted && environment.apiKeyId !== undefined &&
    listsProject(environment, projectId) && (environment.connectedProjectIds ?? []).includes(projectId);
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

/** The environments a member can use in a project: their own, and the team ones connected to it. */
export async function listUsableEnvironments(ctx: Ctx, userId: Id<"users">, project: Doc<"projects">): Promise<Doc<"environments">[]> {
  const [own, team] = await Promise.all([listActiveEnvironmentsByUser(ctx, userId), listActiveEnvironmentsByOrganization(ctx, project.organizationId)]);
  return [...own, ...team.filter((environment) => isConnectedTeamEnvironment(environment, project._id))];
}

export async function listActiveProfilesByEnvironment(ctx: Ctx, environmentId: Id<"environments">): Promise<Doc<"cliProfiles">[]> {
  return ctx.db
    .query("cliProfiles")
    .withIndex("by_environmentId_and_isDeleted", (q) => q.eq("environmentId", environmentId).eq("isDeleted", false))
    .take(MAX_ENVIRONMENT_FANOUT);
}

/** The environment's active profiles created before `before`, a page at a time. */
export async function paginateActiveProfilesByEnvironment(ctx: Ctx, environmentId: Id<"environments">, before: number, opts: { cursor: string | null; numItems: number }): Promise<PaginationResult<Doc<"cliProfiles">>> {
  return ctx.db
    .query("cliProfiles")
    .withIndex("by_environmentId_and_isDeleted", (q) => q.eq("environmentId", environmentId).eq("isDeleted", false).lt("_creationTime", before))
    .paginate(opts);
}

/**
 * A removed profile with this key on the environment that isn't this member's in this project: a team machine keeps its
 * registration, so the key stays taken (OS-2690). Four indexed point lookups around the caller's own rows.
 */
export async function hasOthersRemovedProfileKey(ctx: Ctx, environmentId: Id<"environments">, profileKey: string, userId: Id<"users">, projectId: Id<"projects">): Promise<boolean> {
  const removed = () => ctx.db.query("cliProfiles");
  const index = "by_environment_profileKey_isDeleted_project_and_user" as const;
  const found = await Promise.all([
    removed().withIndex(index, (q) => q.eq("environmentId", environmentId).eq("profileKey", profileKey).eq("isDeleted", true).lt("projectId", projectId)).first(),
    removed().withIndex(index, (q) => q.eq("environmentId", environmentId).eq("profileKey", profileKey).eq("isDeleted", true).gt("projectId", projectId)).first(),
    removed().withIndex(index, (q) => q.eq("environmentId", environmentId).eq("profileKey", profileKey).eq("isDeleted", true).eq("projectId", projectId).lt("userId", userId)).first(),
    removed().withIndex(index, (q) => q.eq("environmentId", environmentId).eq("profileKey", profileKey).eq("isDeleted", true).eq("projectId", projectId).gt("userId", userId)).first(),
  ]);
  return found.some((profile) => profile !== null);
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
  patch: Partial<Pick<Doc<"environments">, "name" | "hostname" | "apiKeyId" | "serviceInstanceId" | "worktreeCleanup">> | Partial<Pick<TeamEnvironment, "projectIds" | "connectedProjectIds" | "teamKeyRuntimes">> | Partial<Pick<UserEnvironment, "managedSetup" | "preferredAgent" | "desktopLocation">>
): Promise<void> {
  await ctx.db.patch("environments", environmentId, patch);
}

export async function softDeleteEnvironment(ctx: MutationCtx, environmentId: Id<"environments">): Promise<void> {
  const heartbeat = await getEnvironmentHeartbeat(ctx, environmentId);
  if (heartbeat) await ctx.db.delete("environmentHeartbeats", heartbeat._id);
  await ctx.db.patch("environments", environmentId, { isDeleted: true, deletedAt: Date.now(), isOnline: false, loadLevel: undefined });
}

export async function getEnvironmentHeartbeat(ctx: Ctx, environmentId: Id<"environments">): Promise<Doc<"environmentHeartbeats"> | null> {
  return ctx.db
    .query("environmentHeartbeats")
    .withIndex("by_environmentId", (q) => q.eq("environmentId", environmentId))
    .unique();
}

/** The sample to store. */
function toStoredLoad(ctx: Ctx, load: EnvironmentLoadReport): EnvironmentLoad {
  return { ...toEnvironmentLoadTotals(load), projects: load.projects.flatMap((row) => {
    const projectId = ctx.db.normalizeId("projects", row.projectId);
    return projectId ? [{ ...row, projectId }] : [];
  }) };
}

/**
 * Stamp the heartbeat row with the sample; the environment row is written only to go online, change holder or change
 * load level, so a healthy heartbeat re-runs no subscription (OS-2549, OS-2672).
 */
export async function touchEnvironmentHeartbeat(ctx: MutationCtx, environment: Doc<"environments">, heartbeat: Doc<"environmentHeartbeats"> | null, instanceId: string, sent?: unknown): Promise<void> {
  const now = Date.now();
  const load = toEnvironmentLoadReport(sent, (id) => ctx.db.normalizeId("projects", id) !== null);
  const arrived = environment.isOnline !== true || environment.serviceInstanceId !== instanceId;
  // A beat without a sample keeps the last one for a while, but never another service's.
  const dropped = arrived || (heartbeat?.loadSampledAt !== undefined && heartbeat.loadSampledAt < now - LOAD_MAX_AGE_MS);
  const sample = load ? { load: toStoredLoad(ctx, load), loadSampledAt: now } : dropped ? { load: undefined, loadSampledAt: undefined } : {};
  if (heartbeat) {
    await ctx.db.patch("environmentHeartbeats", heartbeat._id, { lastHeartbeatAt: now, ...sample });
  } else {
    await ctx.db.insert("environmentHeartbeats", { environmentId: environment._id, lastHeartbeatAt: now, ...sample });
  }
  const loadLevel = load || dropped ? load?.level : environment.loadLevel;
  if (arrived || loadLevel !== environment.loadLevel) {
    await ctx.db.patch("environments", environment._id, { isOnline: true, serviceInstanceId: instanceId, loadLevel });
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
      await ctx.db.patch("environments", heartbeat.environmentId, { isOnline: false, lastSeenAt: heartbeat.lastHeartbeatAt, loadLevel: undefined });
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
