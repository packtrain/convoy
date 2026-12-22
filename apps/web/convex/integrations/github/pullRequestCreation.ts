import { ConvexError, v, type Infer } from "convex/values";
import { action, internalMutation, internalQuery } from "../../_generated/server";
import { internal } from "../../_generated/api";
import { ProjectPermission } from "../../../lib/authz/permissions";
import { AGENT_OR_PROJECT_RUN, getAuthenticatedAccess, isAgentRunThread } from "../../lib/access/auth";
import { requireAuthorizedProject } from "../../lib/access/permissions";
import { attachedPullRequestName, toAttachedPullRequest } from "../../lib/contracts/github";
import { ensure } from "../../lib/shared/ensure";
import { getAppUrlBase } from "../../lib/shared/appUrl";
import { appRoute } from "../../../lib/navigation/routes";
import { href } from "../../../lib/navigation/target";
import { getThreadById, setThreadAttachedPullRequest } from "../../cli/threads/lib/cliThreadsRepo";
import { getOrganizationById } from "../../organizations/lib/organizationsRepo";
import { errors } from "./errors";
import { withUserToken } from "./accounts";
import { GithubError, githubFetch, repoPath, toUserError } from "./lib/github";
import { list, num, record, str } from "./lib/parsers";
import { findLinkedRepository } from "./lib/integrationRepositoriesRepo";
import { listActiveRepositoryLinksForProject } from "./lib/integrationRepositoryLinksRepo";
import { pushRefusal } from "./lib/permissions";
import { syncContextValidator, toSyncContext } from "./lib/validators";

// `convoy threads create-pr`: the member opens a PR as their Linked GitHub account (docs/specs/github-integration.md#creating-a-pr-from-convoy).

/** GitHub's limit for a PR's body. */
const MAX_BODY_LENGTH = 65_536;

const targetValidator = v.object({
  organizationId: v.id("organizations"),
  repositoryId: v.id("integrationRepositories"),
  repositoryLinkId: v.id("integrationRepositoryLinks"),
  generation: v.number(),
  context: syncContextValidator,
  owner: v.string(),
  name: v.string(),
  organizationSlug: v.string(),
  projectAlias: v.string(),
  /** Whether `watch` would take this thread: not a workflow lane, not Done (`requireWatchTarget`). */
  watchable: v.boolean(),
});
type Target = Infer<typeof targetValidator>;

/** The caller's own thread and the project's link to `owner/name`. A project run is refused: it has no member's account. */
export const getTarget = internalQuery({
  args: { threadId: v.id("cliThreads"), owner: v.string(), name: v.string(), apiKey: v.optional(v.string()) },
  returns: targetValidator,
  handler: async (ctx, args): Promise<Target> => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey, AGENT_OR_PROJECT_RUN);
    if (principal.serviceProjectId !== undefined) throw new ConvexError(errors.CREATE_PR_PROJECT_RUN);
    // A Space's run writes to GitHub only when its context may push: never a setup script (docs/specs/cli-team-environments.md#pushing-from-a-space).
    const run = principal.teamWorker?.run;
    const refusal = run ? pushRefusal(run, false) : null;
    if (refusal) throw new ConvexError(errors.createPullRequestReadOnly(refusal));
    const thread = await getThreadById(ctx, args.threadId);
    if (!thread || thread.isDeleted || thread.userId !== user._id || !isAgentRunThread(principal, args.threadId)) throw new ConvexError(errors.WATCH_THREAD_NOT_FOUND);
    ensure(thread.kind === undefined).isTrue(errors.CREATE_PR_CONTAINER);
    const { project } = await requireAuthorizedProject(ctx, principal, thread.projectId, ProjectPermission.CLI_THREAD);
    const linked = await findLinkedRepository(ctx, await listActiveRepositoryLinksForProject(ctx, thread.projectId), args);
    const { link, repository } = await ensure(linked).notNull(errors.createPullRequestNotConnected(`${args.owner}/${args.name}`));
    const organization = await ensure(getOrganizationById(ctx, project.organizationId)).notNull(errors.CONNECTION_NOT_FOUND);
    return {
      organizationId: link.organizationId,
      repositoryId: repository._id,
      repositoryLinkId: link._id,
      generation: link.generation,
      context: toSyncContext(link, repository),
      owner: repository.owner,
      name: repository.name,
      organizationSlug: organization.slug,
      projectAlias: project.alias,
      watchable: thread.workflowRunId === undefined && thread.statusProjection?.isDone !== true,
    };
  },
});

/** Attaches the PR when the thread has none; returns whether the thread has it attached now. */
export const attachPullRequest = internalMutation({
  args: { threadId: v.id("cliThreads"), owner: v.string(), name: v.string(), number: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { threadId, ...pr }) => {
    const thread = await getThreadById(ctx, threadId);
    const pullRequest = toAttachedPullRequest(pr);
    if (!thread || thread.isDeleted) return false;
    if (thread.attachedPullRequest) return thread.attachedPullRequest.ref === pullRequest.ref;
    await setThreadAttachedPullRequest(ctx, threadId, pullRequest);
    return true;
  },
});

const createdValidator = v.object({
  /** `owner/name#number`. */
  pullRequest: v.string(),
  number: v.number(),
  /** The Convoy PR reader's link, for messages. */
  url: v.string(),
  githubUrl: v.string(),
  base: v.string(),
  draft: v.boolean(),
  /** False when the thread already had another PR attached, or was deleted. */
  attached: v.boolean(),
  /** Attached, and `convoy threads watch-pr` would take the thread. */
  watchable: v.boolean(),
});

/**
 * Opens a PR from `head` as the caller, attaches it to the thread, and syncs it so the list shows it at once.
 * An open PR for the same head and base is attached instead, and named in the error.
 */
export const create = action({
  args: {
    threadId: v.id("cliThreads"),
    /** The repository the CLI's `origin` names. */
    owner: v.string(),
    name: v.string(),
    head: v.string(),
    /** The repository's default branch when absent. */
    base: v.optional(v.string()),
    title: v.string(),
    body: v.optional(v.string()),
    draft: v.optional(v.boolean()),
    apiKey: v.optional(v.string()),
  },
  returns: createdValidator,
  handler: async (ctx, args): Promise<Infer<typeof createdValidator>> => {
    const title = args.title.trim();
    if (!title) throw new ConvexError(errors.CREATE_PR_TITLE_REQUIRED);
    // A branch of the linked repository only: GitHub reads `owner:branch` as a fork's, which Convoy doesn't check.
    const head = args.head.trim();
    if (!head || head.includes(":")) throw new ConvexError(errors.CREATE_PR_HEAD_INVALID);
    const body = args.body ?? "";
    if (body.length > MAX_BODY_LENGTH) throw new ConvexError(errors.CREATE_PR_BODY_TOO_LONG);
    const target: Target = await ctx.runQuery(internal.integrations.github.pullRequestCreation.getTarget, {
      threadId: args.threadId,
      owner: args.owner,
      name: args.name,
      apiKey: args.apiKey,
    });
    const repository = repoPath(target.context);
    const convoyUrl = (number: number) =>
      `${getAppUrlBase()}${href(appRoute.projectPullRequest(target.organizationSlug, target.projectAlias, `${target.owner}/${target.name}`, number))}`;
    const opened = await withUserToken(
      ctx,
      target.organizationId,
      async (token) => {
        const base = args.base ?? str(record(await githubFetch(repository, { token })).default_branch);
        try {
          const pr = record(await githubFetch(`${repository}/pulls`, { token }, { method: "POST", body: { title, body, head, base, draft: args.draft === true } }));
          return { number: num(pr.number), githubUrl: str(pr.html_url), base, draft: pr.draft === true, existing: false };
        } catch (error) {
          if (!(error instanceof GithubError && error.status === 422)) throw error;
          // GitHub says why only in prose, so ask what it would have refused: one open PR per head and base.
          const query = `state=open&head=${encodeURIComponent(`${target.owner}:${head}`)}&base=${encodeURIComponent(base)}&per_page=1&page=1`;
          const [open] = list(await githubFetch(`${repository}/pulls?${query}`, { token }));
          if (open !== undefined) return { number: num(record(open).number), githubUrl: "", base, draft: false, existing: true };
          const hasBranch = (branch: string) =>
            githubFetch(`${repository}/branches/${encodeURIComponent(branch)}`, { token }).then(
              () => true,
              (missing: unknown) => {
                if (missing instanceof GithubError && missing.status === 404) return false;
                throw missing;
              }
            );
          if (!(await hasBranch(head))) throw new ConvexError(errors.createPullRequestBranchNotPushed(head));
          if (!(await hasBranch(base))) throw new ConvexError(errors.createPullRequestBaseNotFound(base));
          throw new ConvexError(errors.createPullRequestFailed(error.detail));
        }
      },
      args.apiKey,
      { agent: true }
    ).catch((error: unknown) => {
      if (error instanceof ConvexError && error.data === errors.GITHUB_ACCOUNT_REQUIRED) throw new ConvexError(errors.CREATE_PR_ACCOUNT_REQUIRED);
      if (error instanceof GithubError && !error.rateLimited && (error.status === 403 || error.status === 404)) throw new ConvexError(errors.CREATE_PR_REFUSED);
      throw toUserError(error);
    });
    // GitHub has the PR: a failure from here on is logged, never reported as a failed create.
    let attached = false;
    try {
      attached = await ctx.runMutation(internal.integrations.github.pullRequestCreation.attachPullRequest, {
        threadId: args.threadId,
        owner: target.owner,
        name: target.name,
        number: opened.number,
      });
    } catch (error) {
      console.error("Could not attach a created pull request", error);
    }
    try {
      await ctx.scheduler.runAfter(0, internal.integrations.github.sync.syncRepository, {
        repositoryId: target.repositoryId,
        repositoryLinkId: target.repositoryLinkId,
        generation: target.generation,
        target: { kind: "pullRequest", number: opened.number },
      });
    } catch (error) {
      console.error("Could not schedule a created pull request's sync", error);
    }
    // An open one, perhaps opened by hand, is attached and synced like a new one, then named.
    if (opened.existing) throw new ConvexError(errors.createPullRequestExists(convoyUrl(opened.number), attached));
    return {
      pullRequest: attachedPullRequestName({ owner: target.owner, name: target.name, number: opened.number }),
      number: opened.number,
      url: convoyUrl(opened.number),
      githubUrl: opened.githubUrl,
      base: opened.base,
      draft: opened.draft,
      attached,
      watchable: attached && target.watchable,
    };
  },
});
