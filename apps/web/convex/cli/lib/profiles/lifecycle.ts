import type { MutationCtx } from "../../../_generated/server";
import type { Doc, Id } from "../../../_generated/dataModel";
import { internal } from "../../../_generated/api";
import { deleteMemberWorkerKeys } from "../../../apiKeys/lib/apiKeysRepo";
import { deleteRuntimeCatalogsByProfile } from "../cliRuntimeCatalogsRepo";
import { softDeleteCliProfile } from "../cliProfilesRepo";
import { listOnlineSessionsByProfile } from "../cliSessionsRepo";
import { disconnectSession } from "../disconnectSession";
import { getEnvironmentById } from "../environmentsRepo";

/**
 * Delete a profile: its live sessions end (streaming turns fail with `reason`), a Space's worker keys go with it,
 * and older sessions are cleaned up in the background. Files on the machine stay.
 */
export async function deleteProfile(ctx: MutationCtx, profile: Doc<"cliProfiles">, deletedBy: Id<"users">, reason: string): Promise<void> {
  for (const session of await listOnlineSessionsByProfile(ctx, profile._id)) await disconnectSession(ctx, session._id, reason);
  // A Space's worker key goes with it, so Delete → Use leaves one (CR OS-2685 round 2 #4).
  const environment = profile.environmentId ? await getEnvironmentById(ctx, profile.environmentId) : null;
  if (environment?.scope === "team" && environment.apiKeyId) await deleteMemberWorkerKeys(ctx, environment.apiKeyId, profile.userId, profile.projectId);
  await deleteRuntimeCatalogsByProfile(ctx, profile._id);
  await softDeleteCliProfile(ctx, profile._id, deletedBy);
  await ctx.scheduler.runAfter(0, internal.cli.profiles.cleanupDeletedProfileSessions, { profileId: profile._id, reason });
}
