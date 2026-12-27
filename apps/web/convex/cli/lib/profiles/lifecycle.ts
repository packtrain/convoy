import type { MutationCtx } from "../../../_generated/server";
import type { Doc, Id } from "../../../_generated/dataModel";
import { internal } from "../../../_generated/api";
import { deleteMemberWorkerKeys } from "../../../apiKeys/lib/apiKeysRepo";
import { splitAdvertisedCatalogs } from "../../../lib/contracts/validators";
import { deleteRuntimeCatalogsByProfile, replaceRuntimeCatalogs } from "../cliRuntimeCatalogsRepo";
import { listOnlineSessionsByProfile } from "../cliSessionsRepo";
import { disconnectSession } from "../disconnectSession";
import { getEnvironmentById, listActiveProfilesByEnvironment } from "../environmentsRepo";
import { findOrCreateProfile, listActiveProfilesByUserAndProject, softDeleteCliProfile } from "../cliProfilesRepo";
import { isDesktopProfile } from "../validators";
import { deleteSetupRequest, findSetupRequest, listSetupRequestsByUserAndProject } from "../setupRequestsRepo";
import { listPendingThreadsByProfile, listThreadsClaimedBySession } from "../../threads/lib/cliThreadsRepo";
import { settleGuideRun } from "../../../integrations/github/lib/integrationPullRequestGuidesRepo";
import { getProjectById } from "../../../projects/lib/projectsRepo";
import { getUserById } from "../../../users/lib/usersRepo";
import { STREAM_SPACE_REMOVED_REASON } from "../constants";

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

/** A disconnected Desktop project's worker that still runs a turn: the turn finishes under its claim, then the session goes. */
export async function finishesTurn(ctx: MutationCtx, profile: Doc<"cliProfiles">, session: Doc<"cliSessions">): Promise<boolean> {
  if (!session.isOnline || !isDesktopProfile(profile)) return false;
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
  for (const session of await listOnlineSessionsByProfile(ctx, profile._id)) {
    if (!(await finishesTurn(ctx, profile, session))) await disconnectSession(ctx, session._id, reason);
  }
  // A Space's worker key goes with it, so Delete → Use leaves one (CR OS-2685 round 2 #4).
  const environment = profile.environmentId ? await getEnvironmentById(ctx, profile.environmentId) : null;
  if (environment?.scope === "team" && environment.apiKeyId) await deleteMemberWorkerKeys(ctx, environment.apiKeyId, profile.userId, profile.projectId);
  if (environment && isDesktopProfile(profile)) await cancelReconnect(ctx, environment._id, profile.projectId, profile.userId);
  await deleteRuntimeCatalogsByProfile(ctx, profile._id);
  await softDeleteCliProfile(ctx, profile._id, deletedBy);
  await ctx.scheduler.runAfter(0, internal.cli.profiles.cleanupDeletedProfileSessions, { profileId: profile._id, reason });
}

type TeamEnvironment = Extract<Doc<"environments">, { scope: "team" }>;

/**
 * Remove one member's Space: its worker key, profile and setup request go, its running turns fail, and its worker
 * stops at its next call. Files stay on the machine. Spec: docs/specs/cli-team-environments.md#inspecting-and-removing-spaces
 */
export async function removeSpace(ctx: MutationCtx, environment: TeamEnvironment, projectId: Id<"projects">, userId: Id<"users">, removedBy: Id<"users">): Promise<void> {
  const profiles = (await listActiveProfilesByEnvironment(ctx, environment._id)).filter((profile) => profile.userId === userId && profile.projectId === projectId);
  const projectSpace = (await getUserById(ctx, userId))?.serviceProjectId === projectId;
  // deleteProfile revokes the Space's worker keys.
  for (const profile of profiles) {
    await deleteProfile(ctx, profile, removedBy, STREAM_SPACE_REMOVED_REASON);
    if (projectSpace) await settleRemovedProjectSpace(ctx, profile, STREAM_SPACE_REMOVED_REASON);
  }
  const request = await findSetupRequest(ctx, environment._id, projectId, userId);
  if (request) await deleteSetupRequest(ctx, request._id);
  if (request && projectSpace) await skipQueuedForRemovedSpace(ctx, projectId, environment._id);
  // A key minted for a setup that never registered.
  if (profiles.length === 0 && environment.apiKeyId) await deleteMemberWorkerKeys(ctx, environment.apiKeyId, userId, projectId);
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
 * The project's Space on `environmentId` went: the events that waited for it are skipped, unless the project runs on
 * another environment now (docs/specs/automations.md#run-as-project).
 */
export async function skipQueuedForRemovedSpace(ctx: MutationCtx, projectId: Id<"projects">, environmentId: Id<"environments">) {
  if ((await getProjectById(ctx, projectId))?.serviceEnvironmentId !== environmentId) return;
  await ctx.scheduler.runAfter(0, internal.automations.runs.skipQueued, { projectId, before: Date.now() });
}

/** A project Space's profile went: its queue is skipped and its unclaimed Guides fail, as no worker claims them now. */
export async function settleRemovedProjectSpace(ctx: MutationCtx, profile: Doc<"cliProfiles">, reason: string) {
  if (profile.environmentId) await skipQueuedForRemovedSpace(ctx, profile.projectId, profile.environmentId);
  for (const thread of await listPendingThreadsByProfile(ctx, profile._id)) await settleGuideRun(ctx, thread, reason);
}
