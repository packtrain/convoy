import { ConvexError, v } from "convex/values";
import { action, internalQuery } from "../../_generated/server";
import { internal } from "../../_generated/api";
import { AGENT_OR_PROJECT_RUN, getOptionalAuthenticatedAccess } from "../../lib/access/auth";
import { type AgentRun, checkProjectRunGrant, hasProjectAccess, projectRunRepositoryId } from "../../lib/access/permissions";
import { ProjectPermission } from "../../../lib/authz/permissions";
import { getThreadById } from "../../cli/threads/lib/cliThreadsRepo";
import { findLinkedRepository } from "./lib/integrationRepositoriesRepo";
import { listActiveRepositoryLinksForProject } from "./lib/integrationRepositoryLinksRepo";
import { GITHUB_HOST, readGithubAppConfig } from "./lib/constants";
import { botCommitAuthor } from "./lib/naming";
import { isAccessLoss, mintCloneToken, requireConfig, toUserError } from "./lib/github";
import { errors } from "./errors";
import type { GitAccess } from "../../lib/contracts/attribution";
import { WORKTREE_SETUP_CONTEXT_MIN_CLI_VERSION } from "../../../lib/worktrees/cli-version";

/** The linked repository a Space's running turn asks git credentials for; null for any other caller or repository. */
export const runRepository = internalQuery({
  args: { apiKey: v.string(), owner: v.string(), name: v.string() },
  returns: v.union(v.object({
    installationId: v.number(),
    providerRepositoryId: v.number(),
    /** Why the token only reads; null when it may push. */
    readOnlyReason: v.union(v.string(), v.null()),
  }), v.null()),
  handler: async (ctx, args) => {
    // Only a Space's agent credential, on its live turn: the worker key and personal keys prove no run.
    const access = await getOptionalAuthenticatedAccess(ctx, args.apiKey, AGENT_OR_PROJECT_RUN);
    const run = access?.principal.teamWorker?.run;
    const thread = run ? await getThreadById(ctx, run.threadId) : null;
    if (!access || !run || !thread || !(await hasProjectAccess(ctx, access.principal, thread.projectId, ProjectPermission.CLI_THREAD))) return null;
    // A project run reads its pull request's repository alone, under its Automation's grant (docs/specs/automations.md#run-as-project).
    if (access.principal.serviceProjectId && (await checkProjectRunGrant(ctx, thread, { kind: "repository_read", owner: args.owner, name: args.name }))) return null;
    const linked = await findLinkedRepository(ctx, await listActiveRepositoryLinksForProject(ctx, thread.projectId), args);
    if (!linked || linked.repository.host !== GITHUB_HOST) return null;
    // A project run's token is for its Guide's repository by id, never another one renamed to that slug.
    if (access.principal.serviceProjectId && linked.repository._id !== (await projectRunRepositoryId(ctx, thread))) return null;
    return {
      installationId: linked.link.github.installationId,
      providerRepositoryId: linked.repository.providerRepositoryId,
      readOnlyReason: pushRefusal(run, access.principal.serviceProjectId !== undefined),
    };
  },
});

const READ_ONLY_GIT: Record<Exclude<GitAccess, "write">, string> = {
  setup: errors.PUSH_WORKTREE_SETUP,
  outdatedCli: errors.pushNeedsCliUpdate(WORKTREE_SETUP_CONTEXT_MIN_CLI_VERSION),
};

/** Why a run's git may not push, or null: a member's run whose context grants write, never a setup script or project run. */
function pushRefusal(run: AgentRun, projectRun: boolean): string | null {
  if (projectRun) return errors.PUSH_PROJECT_RUN;
  // Signed before pushing existed, and still live after a deploy.
  if (!run.git) return errors.PUSH_RUN_PREDATES;
  return run.git === "write" ? null : READ_ONLY_GIT[run.git];
}

/**
 * `convoy git-credential` in a Space: a token for one repository the thread's project links, an hour long, asked again
 * on every git command. A member's run pushes; a setup script or project run reads only, and `readOnlyReason` says
 * why. Spec: docs/specs/cli-team-environments.md#pushing-from-a-space
 */
export const mintForRun = action({
  args: { apiKey: v.string(), owner: v.string(), name: v.string() },
  returns: v.union(v.object({ token: v.string(), expiresAt: v.optional(v.number()), readOnlyReason: v.optional(v.string()) }), v.null()),
  handler: async (ctx, args): Promise<{ token: string; expiresAt?: number; readOnlyReason?: string } | null> => {
    const repository = await ctx.runQuery(internal.integrations.github.credentials.runRepository, args);
    if (!repository) return null;
    const { readOnlyReason } = repository;
    try {
      const minted = await mintCloneToken(requireConfig(), repository.installationId, repository.providerRepositoryId, { write: readOnlyReason === null });
      return readOnlyReason === null ? minted : { ...minted, readOnlyReason };
    } catch (error) {
      // An uninstalled or suspended app: the helper prints why git can't fetch.
      throw isAccessLoss(error) ? new ConvexError(errors.cloneTokenRefusedFor(`${args.owner}/${args.name}`)) : toUserError(error);
    }
  },
});

/** The App's bot as a team run's git author, when the deployment sets its id. Spec: docs/specs/cli-team-environments.md#commits-in-a-space */
export function teamCommitAuthor(): { name: string; email: string } | undefined {
  const config = readGithubAppConfig();
  return config?.botUserId ? botCommitAuthor(config.slug, config.botUserId) : undefined;
}
