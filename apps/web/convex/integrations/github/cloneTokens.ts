import { ConvexError, v } from "convex/values";
import { action } from "../../_generated/server";
import { internal } from "../../_generated/api";
import { errors } from "./errors";
import { isAccessLoss, mintCloneToken, requireConfig, toUserError } from "./lib/github";

/**
 * An isolated environment's service clones a private repository with this token: read-only, that repository only,
 * an hour long. Null when the project doesn't link it. Spec: docs/specs/cli-user-environments.md#cloning-in-an-isolated-environment
 */
export const mintByKey = action({
  args: { apiKey: v.string(), requestId: v.id("setupRequests") },
  returns: v.union(v.object({ token: v.string() }), v.null()),
  handler: async (ctx, args): Promise<{ token: string } | null> => {
    const repository = await ctx.runQuery(internal.cli.setupRequests.cloneRepositoryByKey, args);
    if (!repository) return null;
    try {
      return { token: await mintCloneToken(requireConfig(), repository.installationId, repository.providerRepositoryId) };
    } catch (error) {
      throw isAccessLoss(error) ? new ConvexError(errors.CLONE_TOKEN_REFUSED) : toUserError(error);
    }
  },
});
