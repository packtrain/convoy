import { ConvexError, v, type Infer } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx } from "../../_generated/server";
import {
  ISSUE_FILTER_MAX_LABELS,
  issueStateValidator,
  LINKED_ISSUES_MAX,
  LINKED_PULL_REQUESTS_MAX,
  linkedPullRequestValidator,
  toAttachedIssue,
  toLinkedPullRequest,
} from "../../lib/contracts/github";
import { cliThreadStatusValidator, cliTypeValidator } from "../../lib/contracts/validators";
import { ProjectPermission } from "../../../lib/authz/permissions";
import { writeAs } from "./accounts";
import { errors } from "./errors";
import { fetchIssue, githubFetch, repoPath } from "./lib/github";
import { insertIssuePullRequest, listLinksForIssue, listLinksForPullRequest } from "./lib/integrationIssuePullRequestsRepo";
import { getIssueByNumber, paginateIssues, patchWrittenIssue, setLinkedPullRequest } from "./lib/integrationIssuesRepo";
import { getPullRequestByNumber } from "./lib/integrationPullRequestsRepo";
import { listActiveRepositoryLinksForProject } from "./lib/integrationRepositoryLinksRepo";
import { listIssueThreads } from "./lib/integrationIssueThreadsRepo";
import { findLinkedRepository, getRepositoryById, listHistoryFloor } from "./lib/integrationRepositoriesRepo";
import { getTrackedIssue } from "./lib/integrationTrackedIssuesRepo";
import { getTaskById } from "../../tasks/lib/tasksRepo";
import { requestHistory } from "./lib/lifecycle";
import { normalizeIssue, normalizeIssueOverview, normalizePullRequest, record, str } from "./lib/parsers";
import {
  authorizeIntegrationProject,
  getReadableRepositories,
  getReadableRepositoryLink,
  getReadableRepositoryLinks,
  getViewerGithubAccount,
} from "./lib/permissions";
import {
  issueOverviewValidator,
  issueSearchHitValidator,
  issueSummaryValidator,
  issueTrackedTaskValidator,
  issueWriteFieldsValidator,
  listOrderValidator,
  listSortValidator,
  searchPageValidator,
  toIssueSummary,
  type IssueOverview,
  type IssueSearchHit,
  type SearchPage,
} from "./lib/validators";
import { readLive, searchGithub } from "./pullRequests";

// Issue reads, stored and live, and title and body edits (docs/specs/github-issues.md). Every call needs project membership and the project's own active link.

/** More labels than a filter takes is refused, never half applied. */
function checkLabels(labels: string[] | undefined) {
  if ((labels?.length ?? 0) > ISSUE_FILTER_MAX_LABELS) throw new ConvexError(errors.TOO_MANY_LABELS);
}

/** The stored list's and live search's shared filters (docs/specs/github-issues.md#page). */
const listFilters = {
  sort: listSortValidator,
  order: listOrderValidator,
  /** Involves: issues the caller's Linked GitHub account opened, or is assigned to; none matches without one. */
  involves: v.optional(v.union(v.literal("author"), v.literal("assignee"))),
  /** Issues carrying every one of these labels. */
  labels: v.optional(v.array(v.string())),
};

/**
 * One tab of the project's issues across its connected repositories, or one of them when `repositoryId`
 * is set, in the chosen sort. Closed stops at the least-covered repository's history, as PRs do.
 */
export const list = query({
  args: {
    projectId: v.id("projects"),
    tab: v.union(v.literal("open"), v.literal("closed")),
    /** From a URL, so any string; only the project's own connected repositories match. */
    repositoryId: v.optional(v.string()),
    ...listFilters,
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(issueSummaryValidator),
  handler: async (ctx, { projectId, tab, repositoryId, sort, order, involves, labels, paginationOpts }) => {
    checkLabels(labels);
    const you = involves ? await getViewerGithubAccount(ctx, projectId) : undefined;
    if (you === null) return { page: [], isDone: true, continueCursor: "" };
    // Only Closed reads the repository docs, for their history floor: sync patches them often, and Open needn't re-run each time.
    let repositoryIds: Id<"integrationRepositories">[];
    let floor = -Infinity;
    if (tab === "closed") {
      const scoped = await getReadableRepositories(ctx, projectId, repositoryId);
      floor = listHistoryFloor(scoped.map(({ repository }) => repository), "issueHistory");
      if (floor === Infinity) return { page: [], isDone: true, continueCursor: "" };
      repositoryIds = scoped.map(({ repository }) => repository._id);
    } else {
      const links = (await getReadableRepositoryLinks(ctx, projectId)) ?? [];
      repositoryIds = links.map((link) => link.repositoryId).filter((id) => repositoryId === undefined || id === repositoryId);
    }
    const result = await paginateIssues(
      ctx,
      repositoryIds,
      {
        tab,
        sort,
        order,
        updatedSince: floor === -Infinity ? undefined : floor,
        involves: involves && you ? { kind: involves, userId: you.userId } : undefined,
        labels,
      },
      paginationOpts
    );
    return { ...result, page: result.page.map((row) => toIssueSummary(row, projectId)) };
  },
});

/** Import closed issue history (`requestHistory`). */
export const loadHistory = mutation({
  args: { projectId: v.id("projects"), repositoryId: v.optional(v.string()), more: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { projectId, repositoryId, more }) => {
    await requestHistory(ctx, await getReadableRepositories(ctx, projectId, repositoryId), "issueHistory", more);
    return null;
  },
});

const target = { projectId: v.id("projects"), repositoryId: v.string(), number: v.number() };

/**
 * The stored row, or `issue: null` for one Convoy never stored (closed, say), and the project's task
 * for it; null without access.
 */
export const get = query({
  args: target,
  returns: v.union(v.null(), v.object({ issue: v.union(issueSummaryValidator, v.null()), trackedTask: v.union(issueTrackedTaskValidator, v.null()) })),
  handler: async (ctx, args) => {
    const link = await getReadableRepositoryLink(ctx, args.projectId, args.repositoryId);
    if (!link) return null;
    const row = await getIssueByNumber(ctx, link.repositoryId, args.number);
    if (!row) {
      // No row to carry the task: read the link (ponytail: subscribes to the hot repository doc, only for unstored issues).
      const repository = await getRepositoryById(ctx, link.repositoryId);
      const tracked = repository ? await getTrackedIssue(ctx, args.projectId, repository, args.number) : null;
      const task = tracked ? await getTaskById(ctx, tracked.taskId) : null;
      return { issue: null, trackedTask: task ? { taskId: task._id, refNumber: task.refNumber } : null };
    }
    const issue = toIssueSummary(row, args.projectId);
    return { issue, trackedTask: issue.trackedTask ?? null };
  },
});

/** An Attached issue's stored title and state, for its pill; null outside the project's connected repositories or before it syncs. */
export const getAttached = query({
  args: { projectId: v.id("projects"), owner: v.string(), name: v.string(), number: v.number() },
  returns: v.union(v.object({ repositoryId: v.id("integrationRepositories"), title: v.string(), state: issueStateValidator }), v.null()),
  handler: async (ctx, args) => {
    const links = await getReadableRepositoryLinks(ctx, args.projectId);
    const linked = links ? await findLinkedRepository(ctx, links, args) : null;
    const row = linked ? await getIssueByNumber(ctx, linked.repository._id, args.number) : null;
    return row ? { repositoryId: row.repositoryId, title: row.title, state: row.state } : null;
  },
});

/**
 * The runs badges of one issue row: every member's threads whose Attached issue it is, newest status change first.
 * One indexed range, never the repository link: the row is only on screen when the list already read it.
 */
export const threads = query({
  args: { projectId: v.id("projects"), owner: v.string(), name: v.string(), number: v.number() },
  returns: v.array(
    v.object({
      threadId: v.id("cliThreads"),
      threadTitle: v.string(),
      userName: v.string(),
      cliType: cliTypeValidator,
      status: cliThreadStatusValidator,
      updatedAt: v.number(),
    })
  ),
  handler: async (ctx, args) => {
    if (!(await authorizeIntegrationProject(ctx, args.projectId, ProjectPermission.PROJECT_VIEW))) return [];
    const rows = await listIssueThreads(ctx, args.projectId, toAttachedIssue(args).ref);
    return rows.map(({ threadId, threadTitle, userName, cliType, status, updatedAt }) => ({ threadId, threadTitle, userName, cliType, status, updatedAt }));
  },
});

/** The stored row's GitHub timestamp, to spot a missed webhook; null when none is stored. */
export const getStoredUpdatedAt = internalQuery({
  args: { repositoryId: v.id("integrationRepositories"), number: v.number() },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, { repositoryId, number }) => (await getIssueByNumber(ctx, repositoryId, number))?.providerUpdatedAt ?? null,
});

/**
 * The reader's GitHub data, read when it opens and on Refresh: the issue, its body, comments, timeline, and milestone.
 * A stored row older than GitHub's copy, or an open issue never stored, missed a webhook and is refreshed.
 */
export const readOverview = action({
  args: target,
  returns: issueOverviewValidator,
  handler: async (ctx, args): Promise<IssueOverview> => {
    const { result, live } = await readLive(
      ctx,
      { ...args, kind: "issue" },
      async (token, context) => {
        const overview = normalizeIssueOverview(await fetchIssue(token, context, args.number));
        // The reader opens the PR reader instead (docs/specs/github-issues.md#reader).
        if (!overview) throw new ConvexError(errors.ISSUE_IS_PULL_REQUEST);
        return overview;
      },
      errors.ISSUE_NOT_FOUND
    );
    const storedAt = await ctx.runQuery(internal.integrations.github.issues.getStoredUpdatedAt, { repositoryId: live.repositoryId, number: args.number });
    if (storedAt === null ? result.issue.state === "open" : storedAt < result.issue.providerUpdatedAt) {
      await ctx.scheduler.runAfter(0, internal.integrations.github.sync.syncRepository, {
        repositoryId: live.repositoryId,
        repositoryLinkId: live.repositoryLinkId,
        generation: live.generation,
        target: { kind: "issue", number: args.number },
      });
    }
    return result;
  },
});

/** Live GitHub search for issues (`is:issue`), in every state; stores nothing (docs/specs/github-issues.md#storage). */
export const search = action({
  args: {
    projectId: v.id("projects"),
    query: v.string(),
    repositoryId: v.optional(v.string()),
    ...listFilters,
    page: v.number(),
  },
  returns: v.object({ issues: v.array(issueSearchHitValidator), ...searchPageValidator.fields }),
  handler: async (ctx, { involves, labels, ...args }): Promise<SearchPage & { issues: IssueSearchHit[] }> => {
    checkLabels(labels);
    // The Involves values are the search's people qualifiers.
    const people = involves ? { [involves]: "me" as const } : {};
    const { hits, ...page } = await searchGithub(ctx, { ...args, ...people, labels }, "issue", normalizeIssue);
    return { issues: hits, ...page };
  },
});

/** A write's answer patched onto the stored row (`patchWrittenIssue`), for `writeAs`'s `store`. */
export const storeWrite = internalMutation({
  args: { repositoryId: v.id("integrationRepositories"), number: v.number(), fields: issueWriteFieldsValidator },
  returns: v.null(),
  handler: async (ctx, { repositoryId, number, fields }) => {
    await patchWrittenIssue(ctx, repositoryId, number, fields);
    return null;
  },
});

/** Edit the title, the body, or both, as the member's Linked GitHub account; returns GitHub's copy of both. */
export const update = action({
  args: { ...target, title: v.optional(v.string()), body: v.optional(v.string()) },
  returns: v.object({ title: v.string(), body: v.string() }),
  handler: async (ctx, { title, body, ...args }): Promise<{ title: string; body: string }> => {
    if (title === undefined && body === undefined) throw new ConvexError(errors.ISSUE_EDIT_EMPTY);
    const answer = record(
      await writeAs(ctx, args, (token, repository) => githubFetch(`${repository}/issues/${args.number}`, { token }, { method: "PATCH", body: { title, body } }), {
        refused: errors.PULL_REQUEST_WRITE_REFUSED,
        refresh: true,
        kind: "issue",
        store: (raw) => {
          const issue = normalizeIssue(raw);
          return issue && { title: issue.title, providerUpdatedAt: issue.providerUpdatedAt };
        },
      })
    );
    return { title: str(answer.title), body: typeof answer.body === "string" ? answer.body : "" };
  },
});

// --- Linked pull requests (docs/specs/github-issues.md#linked-pull-requests) ---

const linkPullRequestArgs = {
  projectId: v.id("projects"),
  issue: v.object({ owner: v.string(), name: v.string(), number: v.number() }),
  pullRequestNumber: v.number(),
  /** The CLI's key, for a caller without a session. */
  apiKey: v.optional(v.string()),
};
const linkPullRequestResultValidator = v.object({
  status: v.union(v.literal("linked"), v.literal("alreadyLinked")),
  pullRequest: linkedPullRequestValidator,
});

/** Schedules a refresh of one PR or issue under the project's link, as a webhook would. */
async function scheduleRefresh(ctx: MutationCtx, link: Doc<"integrationRepositoryLinks">, target: { kind: "pullRequest" | "issue"; number: number }) {
  await ctx.scheduler.runAfter(0, internal.integrations.github.sync.syncRepository, {
    repositoryId: link.repositoryId,
    repositoryLinkId: link._id,
    generation: link.generation,
    target,
  });
}

/**
 * Links a PR to an issue, from the stored PR, or `live` (GitHub's copy) before it syncs; `pullRequestUnstored` asks
 * the action for that copy. An issue Convoy hasn't stored is refreshed, and the caller asked to try again.
 */
export const commitPullRequestLink = internalMutation({
  args: { ...linkPullRequestArgs, live: v.optional(linkedPullRequestValidator) },
  returns: v.union(
    linkPullRequestResultValidator,
    v.object({ status: v.literal("pullRequestUnstored"), repositoryId: v.id("integrationRepositories") }),
    v.object({ status: v.literal("issueUnstored") })
  ),
  handler: async (ctx, { projectId, issue, pullRequestNumber, apiKey, live }) => {
    if (!(await authorizeIntegrationProject(ctx, projectId, ProjectPermission.TASK_CREATE, apiKey))) throw new ConvexError(errors.LINK_PULL_REQUEST_NOT_ALLOWED);
    const linked = await findLinkedRepository(ctx, await listActiveRepositoryLinksForProject(ctx, projectId), issue);
    if (!linked) throw new ConvexError(errors.ISSUE_REPOSITORY_NOT_CONNECTED);
    const repositoryId = linked.repository._id;
    const row = await getIssueByNumber(ctx, repositoryId, issue.number);
    if (!row) {
      // Its webhook may not have landed yet.
      await scheduleRefresh(ctx, linked.link, { kind: "issue", number: issue.number });
      return { status: "issueUnstored" as const };
    }
    // The table is the source of truth; the row's snapshot follows it. Caps refuse before any GitHub read.
    const links = await listLinksForIssue(ctx, repositoryId, issue.number);
    const already = links.some((link) => link.pullRequestNumber === pullRequestNumber);
    if (!already) {
      if (links.length >= LINKED_PULL_REQUESTS_MAX) throw new ConvexError(errors.LINK_PULL_REQUEST_ISSUE_FULL);
      if ((await listLinksForPullRequest(ctx, repositoryId, pullRequestNumber)).length >= LINKED_ISSUES_MAX) throw new ConvexError(errors.LINK_PULL_REQUEST_PR_FULL);
    }
    const stored = await getPullRequestByNumber(ctx, repositoryId, pullRequestNumber);
    const pullRequest = stored ? toLinkedPullRequest(stored) : live;
    if (!pullRequest) return { status: "pullRequestUnstored" as const, repositoryId };
    if (!already) await insertIssuePullRequest(ctx, repositoryId, pullRequestNumber, issue.number);
    // Stored, the PR's sync keeps the snapshot current, also when it closes without a webhook; a re-link restores a lost row.
    if (!stored) await scheduleRefresh(ctx, linked.link, { kind: "pullRequest", number: pullRequestNumber });
    await setLinkedPullRequest(ctx, repositoryId, issue.number, pullRequest);
    return { status: already ? ("alreadyLinked" as const) : ("linked" as const), pullRequest };
  },
});

/** `convoy issues link-pr`: the issue row shows the PR, and PR sync keeps its title and state current. */
export const linkPullRequest = action({
  args: linkPullRequestArgs,
  returns: linkPullRequestResultValidator,
  handler: async (ctx, args): Promise<Infer<typeof linkPullRequestResultValidator>> => {
    const isNumber = (value: number) => Number.isSafeInteger(value) && value > 0;
    if (!isNumber(args.issue.number)) throw new ConvexError(errors.ISSUE_NOT_FOUND);
    if (!isNumber(args.pullRequestNumber)) throw new ConvexError(errors.PULL_REQUEST_NOT_FOUND);
    const first = await ctx.runMutation(internal.integrations.github.issues.commitPullRequestLink, args);
    if (first.status === "issueUnstored") throw new ConvexError(errors.LINK_PULL_REQUEST_ISSUE_NOT_STORED);
    if (first.status !== "pullRequestUnstored") return first;
    // A PR opened a moment ago may not have synced yet.
    const { result } = await readLive(
      ctx,
      { projectId: args.projectId, repositoryId: first.repositoryId, number: args.pullRequestNumber, apiKey: args.apiKey },
      (token, context) => githubFetch(`${repoPath(context)}/pulls/${args.pullRequestNumber}`, { token }),
      errors.PULL_REQUEST_NOT_FOUND
    );
    const live = toLinkedPullRequest(normalizePullRequest(result));
    if (live.number !== args.pullRequestNumber) throw new ConvexError(errors.PULL_REQUEST_NOT_FOUND);
    const second = await ctx.runMutation(internal.integrations.github.issues.commitPullRequestLink, { ...args, live });
    if (second.status === "issueUnstored") throw new ConvexError(errors.LINK_PULL_REQUEST_ISSUE_NOT_STORED);
    if (second.status === "pullRequestUnstored") throw new ConvexError(errors.PULL_REQUEST_NOT_FOUND);
    return second;
  },
});
