import { ConvexError, v } from "convex/values";
import { action, internalQuery } from "../../_generated/server";
import { internal } from "../../_generated/api";
import { AGENT_OR_PROJECT_RUN, getOptionalAuthenticatedAccess } from "../../lib/access/auth";
import { checkProjectRunGrant, hasProjectAccess, projectRunRepositoryId } from "../../lib/access/permissions";
import { ProjectPermission } from "../../../lib/authz/permissions";
import { getThreadById } from "../../cli/threads/lib/cliThreadsRepo";
import { findLinkedRepository } from "./lib/integrationRepositoriesRepo";
import { listActiveRepositoryLinksForProject } from "./lib/integrationRepositoryLinksRepo";
import { GITHUB_HOST } from "./lib/constants";
import { isAccessLoss, mintCloneToken, requireConfig, toUserError } from "./lib/github";
import { errors } from "./errors";

/** The linked repository a Space's running turn asks git credentials for; null for any other caller or repository. */
export const runRepository = internalQuery({
  args: { apiKey: v.string(), owner: v.string(), name: v.string() },
  returns: v.union(v.object({ installationId: v.number(), providerRepositoryId: v.number() }), v.null()),
  handler: async (ctx, args) => {
    // Only a Space's agent credential, on its live turn: the worker key and personal keys prove no run.
    const access = await getOptionalAuthenticatedAccess(ctx, args.apiKey, AGENT_OR_PROJECT_RUN);
    const run = access?.principal.teamWorker?.run;
    const thread = run ? await getThreadById(ctx, run.threadId) : null;
    if (!access || !thread || !(await hasProjectAccess(ctx, access.principal, thread.projectId, ProjectPermission.CLI_THREAD))) return null;
    // A project run reads its pull request's repository alone, under its Automation's grant (docs/specs/automations.md#run-as-project).
    if (access.principal.serviceProjectId && (await checkProjectRunGrant(ctx, thread, { kind: "repository_read", owner: args.owner, name: args.name }))) return null;
    const linked = await findLinkedRepository(ctx, await listActiveRepositoryLinksForProject(ctx, thread.projectId), args);
    if (!linked || linked.repository.host !== GITHUB_HOST) return null;
    // A project run's token is for its Guide's repository by id, never another one renamed to that slug.
    if (access.principal.serviceProjectId && linked.repository._id !== (await projectRunRepositoryId(ctx, thread))) return null;
    return { installationId: linked.link.github.installationId, providerRepositoryId: linked.repository.providerRepositoryId };
  },
});

/**
 * `convoy git-credential` in a Space: a token for one repository the thread's project links, read-only and an hour
 * long, asked again on every git command. Spec: docs/specs/cli-team-environments.md#git-in-a-space
 */
export const mintForRun = action({
  args: { apiKey: v.string(), owner: v.string(), name: v.string() },
  returns: v.union(v.object({ token: v.string(), expiresAt: v.optional(v.number()) }), v.null()),
  handler: async (ctx, args): Promise<{ token: string; expiresAt?: number } | null> => {
    const repository = await ctx.runQuery(internal.integrations.github.credentials.runRepository, args);
    if (!repository) return null;
    try {
      return await mintCloneToken(requireConfig(), repository.installationId, repository.providerRepositoryId);
    } catch (error) {
      // An uninstalled or suspended app: the helper prints why git can't fetch.
      throw isAccessLoss(error) ? new ConvexError(errors.cloneTokenRefusedFor(`${args.owner}/${args.name}`)) : toUserError(error);
    }
  },
});
