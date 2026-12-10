import { ConvexError, v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { action, internalQuery, mutation, query } from "../../_generated/server";
import { errors } from "./errors";
import { fetchIssue } from "./lib/github";
import { getIssueByNumber, paginateIssues } from "./lib/integrationIssuesRepo";
import { listHistoryFloor } from "./lib/integrationRepositoriesRepo";
import { requestHistory } from "./lib/lifecycle";
import { normalizeIssueOverview } from "./lib/parsers";
import { getReadableRepositories, getReadableRepositoryLink, getReadableRepositoryLinks } from "./lib/permissions";
import { issueOverviewValidator, issueSummaryValidator, toIssueSummary, type IssueOverview } from "./lib/validators";
import { readLive } from "./pullRequests";

// Issue reads, stored and live (docs/specs/github-issues.md). Every read needs project membership and the project's own active link.

/**
 * One tab of the project's issues across its connected repositories, or one of them when `repositoryId`
 * is set; newest updated first. Closed stops at the least-covered repository's history, as PRs do.
 */
export const list = query({
  args: {
    projectId: v.id("projects"),
    tab: v.union(v.literal("open"), v.literal("closed")),
    /** From a URL, so any string; only the project's own connected repositories match. */
    repositoryId: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(issueSummaryValidator),
  handler: async (ctx, { projectId, tab, repositoryId, paginationOpts }) => {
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
    const result = await paginateIssues(ctx, repositoryIds, { tab, updatedSince: floor === -Infinity ? undefined : floor }, paginationOpts);
    return { ...result, page: result.page.map(toIssueSummary) };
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

/** The stored row, or `issue: null` for one Convoy never stored (closed, say); null without access. */
export const get = query({
  args: target,
  returns: v.union(v.null(), v.object({ issue: v.union(issueSummaryValidator, v.null()) })),
  handler: async (ctx, args) => {
    const link = await getReadableRepositoryLink(ctx, args.projectId, args.repositoryId);
    if (!link) return null;
    const row = await getIssueByNumber(ctx, link.repositoryId, args.number);
    return { issue: row ? toIssueSummary(row) : null };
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
        if (!overview) throw new ConvexError(errors.ISSUE_NOT_FOUND);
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
