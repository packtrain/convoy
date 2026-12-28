import type { MutationCtx } from "../../../_generated/server";
import type { Doc, Id } from "../../../_generated/dataModel";
import { internal } from "../../../_generated/api";
import { deleteMemberWorkerKeys, deleteProjectWorkerKeys } from "../../../apiKeys/lib/apiKeysRepo";
import { splitAdvertisedCatalogs } from "../../../lib/contracts/validators";
import { deleteRuntimeCatalogsByProfile, replaceRuntimeCatalogs } from "../cliRuntimeCatalogsRepo";
import { listOnlineSessionsByProfile } from "../cliSessionsRepo";
import { disconnectSession } from "../disconnectSession";
import { getEnvironmentById, patchEnvironment, type TeamEnvironment } from "../environmentsRepo";
import { findOrCreateProfile, listActiveProfilesByUserAndProject, softDeleteCliProfile } from "../cliProfilesRepo";
import { isDesktopProfile } from "../validators";
import { deleteSetupRequest, findSetupRequest, listSetupRequestsByEnvironment, listSetupRequestsByUserAndProject } from "../setupRequestsRepo";
import { listThreadsClaimedBySession } from "../../threads/lib/cliThreadsRepo";
import { getProjectById } from "../../../projects/lib/projectsRepo";
import { getUserById } from "../../../users/lib/usersRepo";
import { STREAM_ENVIRONMENT_DELETED_REASON, STREAM_SPACE_REMOVED_REASON } from "../constants";

/**
 * What a registration leaves behind, from a worker's session or a service's publish: the profile with its paths,
 * runtimes and model catalogs. It is a setup's result, so the request goes (cli-user-environments.md#first-use-in-a-project).
 */
export async function upsertRegisteredProfile(
  ctx: MutationCtx,
  { advertised, setupRequest, ...identity }: Omit<Parameters<typeof findOrCreateProfile>[1], "availableClis"> & {
    advertised: Parameters<typeof splitAdvertisedCatalogs>[0];
    setupRequest: Doc<"setupRequests"> | null;
  }
): Promise<{ profileId: Id<"cliProfiles">; runtimes: ReturnType<typeof splitAdvertisedCatalogs>["runtimes"] }> {
  if (setupRequest) await deleteSetupRequest(ctx, setupRequest._id);
  // Model catalogs go to their own table; the hot rows keep `{ type, version, provider }`, in one patch (OS-1721).
  const { runtimes, catalogs } = splitAdvertisedCatalogs(advertised);
  const profileId = await findOrCreateProfile(ctx, { ...identity, availableClis: runtimes });
  // An empty detection advertises nothing and must not wipe the catalogs, like the runtime snapshot.
  if (advertised.length > 0) {
    await replaceRuntimeCatalogs(ctx, { profileId, projectId: identity.projectId, userId: identity.userId, catalogs, now: Date.now() });
  }
  return { profileId, runtimes };
}

/** A disconnected Desktop project's worker that still runs a turn: the turn finishes under its claim, then the session goes. Not on a deleted computer, whose key is gone. */
export async function finishesTurn(ctx: MutationCtx, profile: Doc<"cliProfiles">, session: Doc<"cliSessions">): Promise<boolean> {
  if (!session.isOnline || !isDesktopProfile(profile)) return false;
  const environment = profile.environmentId && await getEnvironmentById(ctx, profile.environmentId);
  if (!environment || environment.isDeleted) return false;
  return (await listThreadsClaimedBySession(ctx, session._id)).some((thread) => !thread.isDeleted && thread.processingState === "streaming");
}

/** A reconnect the computer has not carried out yet, or could not, ends with a disconnect. */
export async function cancelReconnect(ctx: MutationCtx, environmentId: Id<"environments">, projectId: Id<"projects">, userId: Id<"users">): Promise<void> {
  const request = await findSetupRequest(ctx, environmentId, projectId, userId);
  if (request?.source === "managed") await deleteSetupRequest(ctx, request._id);
}

/**
 * Delete a profile: its live sessions end (streaming turns fail with `reason`, except a Desktop project's, which
 * finish), a Space's worker keys go with it, and other sessions are cleaned up in the background. Files on the machine stay.
 */
export async function deleteProfile(ctx: MutationCtx, profile: Doc<"cliProfiles">, deletedBy: Id<"users">, reason: string): Promise<void> {
  // A Space's worker key goes with it, so Delete → Use leaves one (CR OS-2685 round 2 #4).
  const environment = profile.environmentId ? await getEnvironmentById(ctx, profile.environmentId) : null;
  if (environment?.scope === "team" && environment.apiKeyId) await deleteMemberWorkerKeys(ctx, environment.apiKeyId, profile.userId, profile.projectId);
  if (environment && isDesktopProfile(profile)) await cancelReconnect(ctx, environment._id, profile.projectId, profile.userId);
  for (const session of await listOnlineSessionsByProfile(ctx, profile._id)) {
    if (!(await finishesTurn(ctx, profile, session))) await disconnectSession(ctx, session._id, reason);
  }
  await endProfile(ctx, profile, deletedBy, reason);
}

/** Ends the profile now; jobs of its own then end its sessions, whose turns fail with `reason`, and a project's own Space's Guides. */
export async function endProfile(ctx: MutationCtx, profile: Doc<"cliProfiles">, deletedBy: Id<"users">, reason: string): Promise<void> {
  await deleteRuntimeCatalogsByProfile(ctx, profile._id);
  await softDeleteCliProfile(ctx, profile._id, deletedBy);
  await ctx.scheduler.runAfter(0, internal.cli.profiles.cleanupDeletedProfileSessions, { profileId: profile._id, reason });
  if ((await getUserById(ctx, profile.userId))?.serviceProjectId !== profile.projectId) return;
  await ctx.scheduler.runAfter(0, internal.cli.profiles.settleDeletedProfileGuides, { profileId: profile._id, reason });
}

/**
 * End every Space of these projects on the environment, or of all. The caller revokes the keys in the same transaction,
 * so access ends now. Profiles can be large and their turns many, so a job ends them: past a transaction's limits, it
 * would all be undone. Without `deletedBy`, each owner is recorded.
 */
export async function endSpaces(ctx: MutationCtx, environment: Doc<"environments">, projectIds: ReadonlySet<Id<"projects">> | "all", reason: string, deletedBy?: Id<"users">): Promise<void> {
  for (const request of await listSetupRequestsByEnvironment(ctx, environment._id)) {
    if (projectIds === "all" || projectIds.has(request.projectId)) await deleteSetupRequest(ctx, request._id);
  }
  const connected = environment.scope === "team" ? environment.connectedProjectIds ?? [] : [];
  for (const projectId of projectIds === "all" ? connected : projectIds) await skipQueuedForRemovedSpace(ctx, projectId, environment._id);
  // Only what is there now: a Space set up after a reconnect stays. The second covers clock skew, and no setup is that fast.
  const target = { environmentId: environment._id, before: Date.now() + 1_000, ...(projectIds !== "all" && { projectIds: [...projectIds] }) };
  await ctx.scheduler.runAfter(0, internal.cli.profiles.endEnvironmentProfiles, { ...target, reason, deletedBy });
}

/**
 * Remove one member's Space: its worker key, profile and setup request go, its running turns fail, and its worker
 * stops at its next call. Files stay on the machine. Spec: docs/specs/cli-team-environments.md#inspecting-and-removing-spaces
 */
export async function removeSpace(ctx: MutationCtx, environment: TeamEnvironment, projectId: Id<"projects">, userId: Id<"users">, removedBy: Id<"users">): Promise<void> {
  // Also a key minted for a setup that never registered.
  if (environment.apiKeyId) await deleteMemberWorkerKeys(ctx, environment.apiKeyId, userId, projectId);
  const profiles = (await listActiveProfilesByUserAndProject(ctx, userId, projectId)).filter((profile) => profile.environmentId === environment._id);
  for (const profile of profiles) await endProfile(ctx, profile, removedBy, STREAM_SPACE_REMOVED_REASON);
  const request = await findSetupRequest(ctx, environment._id, projectId, userId);
  if (request) await deleteSetupRequest(ctx, request._id);
  if ((profiles.length > 0 || request) && (await getUserById(ctx, userId))?.serviceProjectId === projectId) await skipQueuedForRemovedSpace(ctx, projectId, environment._id);
}

/** A member removed from the project loses each of their Spaces in it, as by an admin's Remove. */
export async function removeMemberSpaces(ctx: MutationCtx, userId: Id<"users">, projectId: Id<"projects">, removedBy: Id<"users">): Promise<void> {
  const environmentIds = new Set([
    ...(await listActiveProfilesByUserAndProject(ctx, userId, projectId)).map((profile) => profile.environmentId),
    ...(await listSetupRequestsByUserAndProject(ctx, userId, projectId)).map((request) => request.environmentId),
  ]);
  for (const environmentId of environmentIds) {
    const environment = environmentId ? await getEnvironmentById(ctx, environmentId) : null;
    if (environment?.scope === "team" && !environment.isDeleted) await removeSpace(ctx, environment, projectId, userId, removedBy);
  }
}

/**
 * Disconnect projects from a team environment: every Space of theirs goes as by Remove, the project's own included, and
 * no new one starts until a project admin connects again. Spec: docs/specs/cli-team-environments.md#disconnecting-a-project
 */
export async function disconnectProjects(ctx: MutationCtx, environment: TeamEnvironment, projectIds: ReadonlySet<Id<"projects">>, disconnectedBy: Id<"users">): Promise<void> {
  await patchEnvironment(ctx, environment._id, { connectedProjectIds: (environment.connectedProjectIds ?? []).filter((id) => !projectIds.has(id)) });
  // One scan for every Space, unfinished setups' keys too.
  if (environment.apiKeyId) await deleteProjectWorkerKeys(ctx, environment.apiKeyId, projectIds);
  await endSpaces(ctx, environment, projectIds, STREAM_ENVIRONMENT_DELETED_REASON, disconnectedBy);
}

/**
 * The project's Space on `environmentId` went: the events that waited for it are skipped, unless the project runs on
 * another environment now (docs/specs/automations.md#run-as-project).
 */
async function skipQueuedForRemovedSpace(ctx: MutationCtx, projectId: Id<"projects">, environmentId: Id<"environments">) {
  if ((await getProjectById(ctx, projectId))?.serviceEnvironmentId !== environmentId) return;
  await ctx.scheduler.runAfter(0, internal.automations.runs.skipQueued, { projectId, before: Date.now() });
}
