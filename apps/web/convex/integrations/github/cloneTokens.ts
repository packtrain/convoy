import { ConvexError, v } from "convex/values";
import { action, internalQuery } from "../../_generated/server";
import { internal } from "../../_generated/api";
import { errors } from "./errors";
import { isAccessLoss, mintCloneToken, requireConfig, toUserError } from "./lib/github";
import { GITHUB_HOST } from "./lib/constants";
import { getRepositoryById } from "./lib/integrationRepositoriesRepo";
import { cloneFolders } from "./lib/naming";
import { listActiveRepositoryLinksForProject } from "./lib/integrationRepositoryLinksRepo";

/** GitHub refusing the token is a message the setup shows, naming the repository when there may be several; other failures keep their own. */
async function mintOrExplain(installationId: number, providerRepositoryId: number, repository?: string) {
  try {
    return await mintCloneToken(requireConfig(), installationId, providerRepositoryId);
  } catch (error) {
    throw isAccessLoss(error) ? new ConvexError(repository ? errors.cloneTokenRefusedFor(repository) : errors.CLONE_TOKEN_REFUSED) : toUserError(error);
  }
}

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
    return { token: (await mintOrExplain(repository.installationId, repository.providerRepositoryId)).token };
  },
});

/**
 * Every repository the project links, at the workspace root when there is one, else each in a subfolder named after it.
 * Spec: docs/specs/cli-team-environments.md#cloning-the-projects-repositories
 */
export const projectCloneRepositories = internalQuery({
  args: { projectId: v.id("projects") },
  returns: v.array(v.object({ installationId: v.number(), providerRepositoryId: v.number(), url: v.string(), folder: v.string() })),
  handler: async (ctx, args) => {
    const linked = [];
    for (const link of await listActiveRepositoryLinksForProject(ctx, args.projectId)) {
      const repository = await getRepositoryById(ctx, link.repositoryId);
      if (repository?.host === GITHUB_HOST) linked.push({ link, repository });
    }
    const folders = cloneFolders(linked.map(({ repository }) => repository));
    return linked.map(({ link, repository: { owner, name, providerRepositoryId } }, index) =>
      ({ installationId: link.github.installationId, providerRepositoryId, url: `https://${GITHUB_HOST}/${owner}/${name}.git`, folder: folders[index] }));
  },
});

/**
 * A team setup's clones: each repository the project links, with a token for it alone, read-only, an hour long.
 * Null when the machine may not run the request. Spec: docs/specs/cli-team-environments.md#cloning-the-projects-repositories
 */
export const mintTeamByKey = action({
  args: { apiKey: v.string(), requestId: v.id("setupRequests") },
  returns: v.union(v.array(v.object({ url: v.string(), folder: v.string(), token: v.string() })), v.null()),
  handler: async (ctx, args): Promise<Array<{ url: string; folder: string; token: string }> | null> => {
    const projectId = await ctx.runQuery(internal.cli.setupRequests.teamCloneProjectByKey, args);
    if (!projectId) return null;
    const repositories = await ctx.runQuery(internal.integrations.github.cloneTokens.projectCloneRepositories, { projectId });
    // ponytail: one GitHub call per repository, all at once; a project links at most 100.
    return Promise.all(repositories.map(async ({ installationId, providerRepositoryId, url, folder }) =>
      ({ url, folder, token: (await mintOrExplain(installationId, providerRepositoryId, url.replace(/^https:\/\/[^/]+\/|\.git$/g, ""))).token })));
  },
});
