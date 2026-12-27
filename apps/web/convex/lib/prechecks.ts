import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { ensure } from "./shared/ensure";
import { errors } from "../cli/errors";
import { getCliProfileById } from "../cli/lib/cliProfilesRepo";
import { findPrecheck, insertPrecheck } from "../cli/lib/cliPrechecksRepo";
import { getAuthenticatedApiKey } from "./access/auth";

export async function canApprovePrecheck(ctx: MutationCtx, apiKey?: string) {
  return apiKey === undefined || (await getAuthenticatedApiKey(ctx, apiKey)).key.kind !== "mcp-oauth";
}

/** How long an offline CLI has to pick up a check. */
export const PRECHECK_CLAIM_MS = 15 * 60_000;

type Precheck = Pick<Doc<"cliPrechecks">, "profileId" | "pathId" | "script" | "checkTimeoutSeconds" | "env" | "source">;

export async function enqueuePrecheck(ctx: MutationCtx, request: Precheck): Promise<void> {
  if (await findPrecheck(ctx, request.source)) return;
  const profile = await ensure(getCliProfileById(ctx, request.profileId)).notDeleted(errors.PROFILE_NOT_FOUND);
  const entry = await ensure(profile.paths.find((path) => path.id === request.pathId)).notNull(errors.PATH_NOT_FOUND_IN_PROFILE);
  const createdAt = Date.now();
  const expiresAt = createdAt + PRECHECK_CLAIM_MS;
  const opId = await insertPrecheck(ctx, {
    ...request, userId: profile.userId, projectId: profile.projectId, path: entry.path, createdAt, expiresAt,
  });
  await ctx.scheduler.runAt(expiresAt, internal.cli.prechecks.expire, { opId });
}
