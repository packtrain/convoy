import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "../../_generated/server";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { internal } from "../../_generated/api";
import { getProjectById } from "../../lib/accessRepo";
import { normalizedIssueValidator, normalizedPullRequestValidator, type IssueState, type PullRequestState } from "../../lib/contracts/github";
import { GITHUB_HOST, MAX_SYNC_ATTEMPTS, PAGE_SIZE, readGithubAppConfig, syncRetryDelayMs } from "./lib/constants";
import { GithubError, githubFetch, isAccessLoss, mintRepositoryToken, repoPath, requireConfig, syncRetryWaitMs } from "./lib/github";
import { list, normalizeIssue, normalizePullRequest, record, str } from "./lib/parsers";
import {
  getActiveRepositoryLinkForRepository,
  getRepositoryLinkById,
  paginateGithubRepositoryLinksByInstallation,
} from "./lib/integrationRepositoryLinksRepo";
import {
  HISTORIES,
  getRepositoryById,
  paginateRepositories,
  paginateRepositoriesByProviderIdentity,
  updateRepositorySync,
} from "./lib/integrationRepositoriesRepo";
import { markWatchesPushed, pullRequestEvent, issueEvents, refreshLinkedIssues, scheduleWatchEvaluations, startReconcile } from "./lib/lifecycle";
import { emitEvents } from "../../lib/events";
import type { AppEvent } from "../../lib/contracts/appEvents";
import { listWatchesForHead, listWatchesForPullRequest } from "./lib/integrationPullRequestWatchesRepo";
import { getPullRequestByNumber, listOpenPullRequestsByHead, listPullRequestsAfterNumber, markMergeStatusStale, upsertPullRequest } from "./lib/integrationPullRequestsRepo";
import { deleteIssue, listIssuesAfterNumber, upsertIssue } from "./lib/integrationIssuesRepo";
import {
  syncContextValidator,
  syncJobValidator,
  toSyncContext,
  verifiedEventValidator,
  type SyncContext,
  type SyncJob,
  type SyncTarget,
} from "./lib/validators";

// Background sync (docs/specs/github-integration.md#sync-and-fencing): the
// repository lease, the worker that fetches under it, and webhook fan-out.
// The link generation rejects work that outlived a disconnect.

const LEASE_MS = 2 * 60 * 1000;
/** A lease whose recovery never ran (or one claimed before claim times were stored) is free after this. */
const LEASE_ABANDONED_MS = 10 * 60 * 1000;
const BUSY_RETRY_MS = 5 * 1000;
const jobArgs = syncJobValidator.fields;

/** The link and repository when the link still authorizes this generation's work. */
async function getLiveLink(
  ctx: QueryCtx | MutationCtx,
  repositoryLinkId: Id<"integrationRepositoryLinks">,
  generation: number
): Promise<{ link: Doc<"integrationRepositoryLinks">; repository: Doc<"integrationRepositories"> } | null> {
  const link = await getRepositoryLinkById(ctx, repositoryLinkId);
  if (!link || link.status !== "active" || link.generation !== generation) {
    return null;
  }
  const project = await getProjectById(ctx, link.projectId);
  const repository = await getRepositoryById(ctx, link.repositoryId);
  return project && !project.isDeleted && repository ? { link, repository } : null;
}

/**
 * Import pages and reconciliation passes are chains: only the job for the
 * repository's current page or pass continues, so a duplicate chain dies.
 */
function isCurrentTarget(repository: Doc<"integrationRepositories">, target: SyncTarget): boolean {
  if (target.kind === "import") return repository.importPage === target.page;
  if (target.kind === "reconcile") return repository.reconcileStartedAt === target.startedAt;
  if (target.kind === "history" || target.kind === "issueHistory") return HISTORIES[target.kind].request(repository)?.requestedAt === target.requestedAt;
  return true;
}

/** A history job that gives up frees the repository for the next Load more. */
async function releaseHistoryRequest(ctx: MutationCtx, repositoryId: Id<"integrationRepositories">, target: SyncTarget) {
  if (target.kind !== "history" && target.kind !== "issueHistory") return;
  const repository = await getRepositoryById(ctx, repositoryId);
  if (repository && HISTORIES[target.kind].request(repository)?.requestedAt === target.requestedAt) {
    await updateRepositorySync(ctx, repositoryId, HISTORIES[target.kind].setRequest(undefined));
  }
}

/** Open and closed row deltas for a counter pair; any state but open counts as closed, and null is no row. */
function tally<State extends string>() {
  const delta = { open: 0, closed: 0 };
  const shift = (state: State | null, by: 1 | -1) => {
    if (state === null) return;
    if (state === "open") delta.open += by;
    else delta.closed += by;
  };
  return { delta, move: (from: State | null, to: State | null) => (shift(from, -1), shift(to, 1)) };
}

export const getSyncContext = internalQuery({
  args: { repositoryLinkId: v.id("integrationRepositoryLinks"), generation: v.number() },
  returns: v.union(syncContextValidator, v.null()),
  handler: async (ctx, args) => {
    const live = await getLiveLink(ctx, args.repositoryLinkId, args.generation);
    return live ? toSyncContext(live.link, live.repository) : null;
  },
});

export const claimSync = internalMutation({
  args: jobArgs,
  returns: v.union(
    v.object({ kind: v.literal("acquired"), leaseToken: v.string(), context: syncContextValidator }),
    v.object({ kind: v.union(v.literal("busy"), v.literal("obsolete")) })
  ),
  handler: async (ctx, args) => {
    const live = await getLiveLink(ctx, args.repositoryLinkId, args.generation);
    if (!live || live.repository._id !== args.repositoryId || !isCurrentTarget(live.repository, args.target)) {
      await releaseHistoryRequest(ctx, args.repositoryId, args.target);
      return { kind: "obsolete" as const };
    }
    // Busy until commit or recoverSync clears the token, so a crashed job is always retried.
    const { leaseToken: heldToken, leaseClaimedAt } = live.repository;
    if (heldToken !== undefined && leaseClaimedAt !== undefined && Date.now() - leaseClaimedAt < LEASE_ABANDONED_MS) {
      // Keep the request, PR number included, for when the lease frees.
      await ctx.scheduler.runAfter(BUSY_RETRY_MS, internal.integrations.github.sync.syncRepository, args);
      return { kind: "busy" as const };
    }
    const leaseToken = crypto.randomUUID();
    await updateRepositorySync(ctx, args.repositoryId, { leaseToken, leaseClaimedAt: Date.now() });
    await ctx.scheduler.runAfter(LEASE_MS, internal.integrations.github.sync.recoverSync, { ...args, leaseToken });
    return { kind: "acquired" as const, leaseToken, context: toSyncContext(live.link, live.repository) };
  },
});

/** False when the job is out of attempts. */
async function scheduleRetry(ctx: MutationCtx, args: SyncJob, retryAfterMs = 0): Promise<boolean> {
  const attempt = (args.attempt ?? 1) + 1;
  if (attempt > MAX_SYNC_ATTEMPTS) {
    return false;
  }
  await ctx.scheduler.runAfter(Math.max(syncRetryDelayMs(attempt - 1), retryAfterMs), internal.integrations.github.sync.syncRepository, {
    repositoryId: args.repositoryId,
    repositoryLinkId: args.repositoryLinkId,
    generation: args.generation,
    target: args.target,
    attempt,
  });
  return true;
}

/** A worker that never committed (crash, timeout) loses its lease here and retries. */
export const recoverSync = internalMutation({
  args: { ...jobArgs, leaseToken: v.string() },
  returns: v.null(),
  handler: async (ctx, { leaseToken, ...job }) => {
    const repository = await getRepositoryById(ctx, job.repositoryId);
    if (!repository || repository.leaseToken !== leaseToken) {
      return null;
    }
    const retrying = Boolean(await getLiveLink(ctx, job.repositoryLinkId, job.generation)) && (await scheduleRetry(ctx, job));
    if (!retrying) await releaseHistoryRequest(ctx, job.repositoryId, job.target);
    await updateRepositorySync(ctx, job.repositoryId, {
      leaseToken: undefined, leaseClaimedAt: undefined,
      syncStatus: "error",
      error: retrying ? "Sync was interrupted. Retrying" : "Sync was interrupted",
    });
    return null;
  },
});

export const commitSync = internalMutation({
  args: {
    ...jobArgs,
    leaseToken: v.string(),
    pullRequests: v.array(normalizedPullRequestValidator),
    issues: v.optional(v.array(normalizedIssueValidator)),
    /** Issues GitHub no longer has in this repository: deleted or transferred away. */
    removedIssues: v.optional(v.array(v.number())),
    /** A history page's window (it and the page before), all items included: its newest and oldest update times. */
    historyWindow: v.optional(v.object({ newest: v.number(), oldest: v.number() })),
    hasMore: v.boolean(),
    failure: v.optional(
      v.object({
        message: v.string(),
        retryable: v.boolean(),
        checkAccess: v.boolean(),
        retryAfterMs: v.optional(v.number()),
      })
    ),
  },
  returns: v.boolean(),
  handler: async (ctx, { leaseToken, pullRequests, issues, removedIssues, historyWindow, hasMore, failure, ...job }) => {
    const repository = await getRepositoryById(ctx, job.repositoryId);
    if (!repository || repository.leaseToken !== leaseToken) {
      return false;
    }
    await updateRepositorySync(ctx, job.repositoryId, { leaseToken: undefined, leaseClaimedAt: undefined });
    const live = isCurrentTarget(repository, job.target) ? await getLiveLink(ctx, job.repositoryLinkId, job.generation) : null;
    if (!live) {
      await releaseHistoryRequest(ctx, job.repositoryId, job.target);
      return false;
    }
    if (failure) {
      await updateRepositorySync(ctx, job.repositoryId, { syncStatus: "error", error: failure.message });
      if (!(failure.retryable && (await scheduleRetry(ctx, job, failure.retryAfterMs)))) {
        await releaseHistoryRequest(ctx, job.repositoryId, job.target);
      }
      if (failure.checkAccess) {
        await ctx.scheduler.runAfter(0, internal.integrations.github.sync.confirmRepositoryAccess, {
          repositoryLinkId: job.repositoryLinkId,
          expectedGeneration: job.generation,
        });
      }
      return false;
    }
    const target = job.target;
    // A repository from before the counters starts at zero and backfills its existing rows in batches;
    // until then only rows the backfill already passed take deltas here.
    const backfillStarts = repository.openCount === undefined || repository.closedCount === undefined;
    const countedThrough = backfillStarts ? 0 : (repository.countedThroughNumber ?? Infinity);
    const pullRequestCounts = tally<PullRequestState>();
    // Closed history is imported only on request, so reconciliation adds closed PRs only once history
    // started; then it keeps every closed PR updated since the covered time stored.
    const insertClosed = target.kind !== "reconcile" || repository.history !== undefined;
    const events: AppEvent[] = [];
    for (const pullRequest of pullRequests) {
      const result = await upsertPullRequest(ctx, job.repositoryId, pullRequest, { insertClosed });
      if (!result.written) continue;
      if (pullRequest.number <= countedThrough) pullRequestCounts.move(result.previous?.state ?? null, pullRequest.state);
      await refreshLinkedIssues(ctx, job.repositoryId, result.previous, pullRequest);
      const event = pullRequestEvent(result, pullRequest, live.link.projectId, Date.now());
      if (event) events.push(event);
    }
    // Issues count the same way, and add closed rows only once their history started.
    const issueBackfillStarts = repository.issueOpenCount === undefined || repository.issueClosedCount === undefined;
    const issuesCountedThrough = issueBackfillStarts ? 0 : (repository.issueCountedThroughNumber ?? Infinity);
    const issueCounts = tally<IssueState>();
    const insertClosedIssues = target.kind === "issueHistory" || repository.issueHistory !== undefined;
    for (const issue of issues ?? []) {
      const result = await upsertIssue(ctx, job.repositoryId, issue, { insertClosed: insertClosedIssues });
      if (!result.written) continue;
      if (issue.number <= issuesCountedThrough) issueCounts.move(result.previousState, issue.state);
      events.push(...issueEvents(result, issue, live.link.projectId, Date.now()));
    }
    await emitEvents(ctx, events);
    for (const number of removedIssues ?? []) {
      const previous = await deleteIssue(ctx, job.repositoryId, number);
      if (number <= issuesCountedThrough) issueCounts.move(previous, null);
    }
    const counts = {
      openCount: (repository.openCount ?? 0) + pullRequestCounts.delta.open,
      closedCount: (repository.closedCount ?? 0) + pullRequestCounts.delta.closed,
      ...(backfillStarts ? { countedThroughNumber: 0 } : {}),
      issueOpenCount: (repository.issueOpenCount ?? 0) + issueCounts.delta.open,
      issueClosedCount: (repository.issueClosedCount ?? 0) + issueCounts.delta.closed,
      ...(issueBackfillStarts ? { issueCountedThroughNumber: 0 } : {}),
    };
    if (backfillStarts) {
      await ctx.scheduler.runAfter(0, internal.integrations.github.sync.countPullRequests, { repositoryId: job.repositoryId });
    }
    if (issueBackfillStarts) {
      await ctx.scheduler.runAfter(0, internal.integrations.github.sync.countIssues, { repositoryId: job.repositoryId });
    }
    const now = Date.now();
    const next = (nextTarget: SyncTarget) =>
      ctx.scheduler.runAfter(0, internal.integrations.github.sync.syncRepository, {
        repositoryId: job.repositoryId,
        repositoryLinkId: job.repositoryLinkId,
        generation: job.generation,
        target: nextTarget,
      });
    // Recovery clears a refresh's error, but never an unfinished import's.
    const recovered = repository.importPage === undefined ? { syncStatus: "synced" as const, error: undefined } : {};
    if (target.kind === "pullRequest" || target.kind === "issue") {
      await updateRepositorySync(ctx, job.repositoryId, { ...counts, lastSuccessAt: now, ...recovered });
      return true;
    }
    if (target.kind === "history" || target.kind === "issueHistory") {
      const history = HISTORIES[target.kind];
      const covered = history.progress(repository)?.coveredThrough;
      // The window (this page and the one before) is newest updated first. Starting older than the
      // covered time, reopens shifted rows past it: step back a page and read again.
      const gap = target.page > 1 && covered !== undefined && (historyWindow?.newest ?? -Infinity) < covered;
      if (gap) {
        const page = target.page - 1;
        await updateRepositorySync(ctx, job.repositoryId, {
          ...counts,
          ...history.setProgress({ nextPage: page, coveredThrough: covered, complete: false }),
          ...history.setRequest({ page, requestedAt: now }),
        });
        await next({ kind: target.kind, page, requestedAt: now });
        return true;
      }
      // Contiguous with the covered rows, so the window's oldest item extends the coverage.
      const coveredThrough = Math.min(covered ?? Infinity, historyWindow?.oldest ?? Infinity);
      // A window of only PRs shows nothing new, so read on by itself, a few pages at most.
      // ponytail: a window whose re-read previous page held the only issues also shows nothing new; the next Load more reads on.
      const skipped = target.kind === "issueHistory" ? (target.skipped ?? 0) : MAX_SKIPPED_PAGES;
      if (hasMore && (issues ?? []).length === 0 && skipped < MAX_SKIPPED_PAGES) {
        const page = target.page + 1;
        await updateRepositorySync(ctx, job.repositoryId, {
          ...counts,
          ...history.setProgress({ nextPage: page, coveredThrough: Number.isFinite(coveredThrough) ? coveredThrough : 0, complete: false }),
          ...history.setRequest({ page, requestedAt: now }),
        });
        await next({ kind: "issueHistory", page, requestedAt: now, skipped: skipped + 1 });
        return true;
      }
      await updateRepositorySync(ctx, job.repositoryId, {
        ...counts,
        ...history.setProgress({ nextPage: target.page + 1, coveredThrough: Number.isFinite(coveredThrough) ? coveredThrough : 0, complete: !hasMore }),
        ...history.setRequest(undefined),
        lastSuccessAt: now,
        ...recovered,
      });
      return true;
    }
    if (target.kind === "reconcile") {
      // The open phase sees every open PR, so it can check the stored open count.
      const openSeen = target.phase === "open" ? (target.openSeen ?? 0) + pullRequests.length : undefined;
      if (hasMore) {
        await updateRepositorySync(ctx, job.repositoryId, counts);
        await next({ ...target, page: target.page + 1, openSeen });
      } else if (target.phase === "changed") {
        await updateRepositorySync(ctx, job.repositoryId, counts);
        await next({ ...target, phase: "open", page: 1 });
      } else if (target.phase === "issuesChanged" && repository.issuesImportedAt === undefined) {
        // Only a repository whose open issues were never listed needs the full read.
        await updateRepositorySync(ctx, job.repositoryId, counts);
        await next({ ...target, phase: "issuesOpen", page: 1 });
      } else if (target.phase === "open") {
        // A count that disagrees drifted (or raced a change mid-pass): recount it in batches.
        const drifted = countedThrough === Infinity && counts.openCount !== openSeen;
        // The PRs are current, whatever the issue phases meet.
        await updateRepositorySync(ctx, job.repositoryId, {
          ...counts,
          ...(drifted ? { openCount: 0, closedCount: 0, countedThroughNumber: 0 } : {}),
          lastSuccessAt: now,
          ...recovered,
        });
        if (drifted) {
          await ctx.scheduler.runAfter(0, internal.integrations.github.sync.countPullRequests, { repositoryId: job.repositoryId });
        }
        await next({ ...target, phase: "issuesChanged", page: 1, openSeen: undefined });
      } else {
        await updateRepositorySync(ctx, job.repositoryId, {
          ...counts,
          reconcileStartedAt: undefined,
          reconciledAt: target.startedAt,
          ...(target.phase === "issuesOpen" ? { issuesImportedAt: now } : {}),
          // An issue page that failed and then succeeded on retry.
          ...recovered,
        });
      }
      return true;
    }
    // Derived from the page, so a repeated or overlapping page never double counts.
    const importedCount = (target.page - 1) * PAGE_SIZE + pullRequests.length;
    if (hasMore) {
      const page = target.page + 1;
      await updateRepositorySync(ctx, job.repositoryId, { ...counts, syncStatus: "importing", importPage: page, importedCount, error: undefined });
      await next({ kind: "import", page });
    } else {
      await updateRepositorySync(ctx, job.repositoryId, {
        ...counts,
        syncStatus: "synced",
        importPage: undefined,
        importedCount,
        lastSuccessAt: now,
        error: undefined,
      });
      // Covers the PRs changed while the import ran, and imports the issues.
      await startReconcile(ctx, repository, live.link);
    }
    return true;
  },
});

// --- Worker and webhook routing ---

function classifyFailure(error: unknown, message: string) {
  if (error instanceof GithubError) {
    const transient = error.rateLimited || error.status === null || error.status >= 500;
    return {
      message,
      retryable: transient,
      checkAccess: isAccessLoss(error),
      retryAfterMs: error.retryAfterMs ?? undefined,
    };
  }
  return { message, retryable: true, checkAccess: false };
}

/** Closed-issue history pages of only PRs one request reads past before it stops for the next Load more. */
const MAX_SKIPPED_PAGES = 5;

/** Issue pages are cheap rows, so they take GitHub's largest page. */
const ISSUE_PAGE_SIZE = 100;

/** A history window's update times, newest updated first; none for an empty one. */
function windowOf(items: { providerUpdatedAt: number }[]) {
  return items.length ? { newest: items[0].providerUpdatedAt, oldest: Math.min(...items.map((item) => item.providerUpdatedAt)) } : undefined;
}

async function fetchTarget(token: string, context: SyncContext, target: SyncTarget) {
  if (target.kind === "issue") {
    const raw = await githubFetch(`${repoPath(context)}/issues/${target.number}`, { token }).catch((error: unknown) => {
      // 410 is deleted; a transfer redirects to the new repository, where the token reads nothing or another number.
      if (error instanceof GithubError && (error.status === 404 || error.status === 410)) return null;
      throw error;
    });
    const issue = raw === null ? null : normalizeIssue(raw);
    const gone = raw === null || (issue !== null && issue.number !== target.number);
    return { pullRequests: [], issues: issue && !gone ? [issue] : [], removedIssues: gone ? [target.number] : [], hasMore: false };
  }
  if (target.kind === "pullRequest") {
    const raw = await githubFetch(`${repoPath(context)}/pulls/${target.number}`, { token }).catch((error: unknown) => {
      if (error instanceof GithubError && error.status === 404) return null;
      throw error;
    });
    return { pullRequests: raw ? [normalizePullRequest(raw)] : [], hasMore: false };
  }
  if (target.kind === "history") {
    const page = async (number: number) =>
      list(
        await githubFetch(`${repoPath(context)}/pulls?state=closed&sort=updated&direction=desc&per_page=${PAGE_SIZE}&page=${number}`, {
          token,
        })
      );
    // A closed PR reopened since the last page shifts the list up, moving rows onto the page before;
    // re-reading it catches up to 30 such moves, and the commit steps back past more.
    const [previous, raw] = await Promise.all([target.page > 1 ? page(target.page - 1) : [], page(target.page)]);
    const pullRequests = [...previous, ...raw].map(normalizePullRequest);
    return { pullRequests, historyWindow: windowOf(pullRequests), hasMore: raw.length === PAGE_SIZE };
  }
  if (target.kind === "issueHistory") {
    const page = async (number: number) =>
      list(await githubFetch(`${repoPath(context)}/issues?state=closed&sort=updated&direction=desc&per_page=${ISSUE_PAGE_SIZE}&page=${number}`, { token }));
    // As for PRs. The window's PRs still count toward its time range, so a page of only PRs extends the coverage too.
    const [previous, raw] = await Promise.all([target.page > 1 ? page(target.page - 1) : [], page(target.page)]);
    const window = [...previous, ...raw];
    return {
      pullRequests: [],
      issues: window.flatMap((item) => normalizeIssue(item) ?? []),
      historyWindow: windowOf(window.map((item) => ({ providerUpdatedAt: Date.parse(str(record(item).updated_at)) }))),
      hasMore: raw.length === ISSUE_PAGE_SIZE,
    };
  }
  if (target.kind === "reconcile" && (target.phase === "issuesChanged" || target.phase === "issuesOpen")) {
    const query =
      target.phase === "issuesChanged"
        ? `state=all&sort=updated&direction=desc&since=${new Date(target.since).toISOString()}`
        : "state=open&sort=created&direction=asc";
    const page = async (number: number) =>
      list(await githubFetch(`${repoPath(context)}/issues?${query}&per_page=${ISSUE_PAGE_SIZE}&page=${number}`, { token }));
    // The open listing runs once, so an issue closing between pages must not shift another past it:
    // re-reading the page before catches up to 100 such moves.
    const [previous, raw] = await Promise.all([target.phase === "issuesOpen" && target.page > 1 ? page(target.page - 1) : [], page(target.page)]);
    // PRs share the issues list and count toward its pages.
    // ponytail: an issue deleted or transferred while webhooks were missed keeps its row; sweep unseen rows if that shows up.
    return { pullRequests: [], issues: [...previous, ...raw].flatMap((item) => normalizeIssue(item) ?? []), hasMore: raw.length === ISSUE_PAGE_SIZE };
  }
  if (target.kind === "reconcile" && target.phase === "changed") {
    const raw = list(
      await githubFetch(`${repoPath(context)}/pulls?state=all&sort=updated&direction=desc&per_page=${PAGE_SIZE}&page=${target.page}`, {
        token,
      })
    );
    const changed = raw.map(normalizePullRequest).filter((pr) => pr.providerUpdatedAt >= target.since);
    return { pullRequests: changed, hasMore: raw.length === PAGE_SIZE && changed.length === raw.length };
  }
  const raw = list(
    await githubFetch(`${repoPath(context)}/pulls?state=open&sort=created&direction=asc&per_page=${PAGE_SIZE}&page=${target.page}`, {
      token,
    })
  );
  // Page numbers skip a PR when an earlier one closes mid-traversal; the next pass's open phase finds it.
  return { pullRequests: raw.map(normalizePullRequest), hasMore: raw.length === PAGE_SIZE };
}

/** One import page, PR refresh, history page, or reconciliation page under the repository lease. */
export const syncRepository = internalAction({
  args: syncJobValidator.fields,
  returns: v.null(),
  handler: async (ctx, args) => {
    const claim = await ctx.runMutation(internal.integrations.github.sync.claimSync, args);
    if (claim.kind !== "acquired") {
      return null;
    }
    const commit = { ...args, leaseToken: claim.leaseToken };
    try {
      const config = requireConfig();
      const token = await mintRepositoryToken(config, claim.context.installationId, claim.context.providerRepositoryId);
      const fetched = await fetchTarget(token, claim.context, args.target);
      await ctx.runMutation(internal.integrations.github.sync.commitSync, { ...commit, ...fetched });
    } catch (error) {
      const message = error instanceof GithubError ? `GitHub sync failed: ${error.message}` : "GitHub sync failed";
      await ctx.runMutation(internal.integrations.github.sync.commitSync, {
        ...commit,
        pullRequests: [],
        hasMore: false,
        failure: classifyFailure(error, message),
      });
    }
    return null;
  },
});

/**
 * Revocation signals are hints: revoke only when GitHub confirms, for the
 * link's current generation, that the installation lost the repository.
 */
export const confirmRepositoryAccess = internalAction({
  args: { repositoryLinkId: v.id("integrationRepositoryLinks"), expectedGeneration: v.number(), attempt: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const context = await ctx.runQuery(internal.integrations.github.sync.getSyncContext, {
      repositoryLinkId: args.repositoryLinkId,
      generation: args.expectedGeneration,
    });
    const config = readGithubAppConfig();
    if (!context || !config) {
      return null;
    }
    try {
      await mintRepositoryToken(config, context.installationId, context.providerRepositoryId);
    } catch (error) {
      if (isAccessLoss(error)) {
        await ctx.runMutation(internal.integrations.github.core.revoke, {
          repositoryLinkId: args.repositoryLinkId,
          expectedGeneration: args.expectedGeneration,
        });
      } else {
        const attempt = args.attempt ?? 1;
        const waitMs = syncRetryWaitMs(attempt, error);
        if (waitMs !== null) await ctx.scheduler.runAfter(waitMs, internal.integrations.github.sync.confirmRepositoryAccess, { ...args, attempt: attempt + 1 });
      }
    }
    return null;
  },
});

/** Webhook fan-out: up to 30 targets per transaction, continuation scheduled atomically. */
export const fanOutWebhook = internalMutation({
  args: { event: verifiedEventValidator, cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const event = args.event.github;
    const paginationOpts = { numItems: PAGE_SIZE, cursor: args.cursor ?? null };
    let next: { isDone: boolean; continueCursor: string };
    if (event.kind !== "accessChanged") {
      const result = await paginateRepositoriesByProviderIdentity(
        ctx,
        { provider: "github", host: GITHUB_HOST, providerRepositoryId: event.repositoryId },
        paginationOpts
      );
      for (const repository of result.page) {
        const link = await getActiveRepositoryLinkForRepository(ctx, repository._id);
        if (!link || link.github.installationId !== event.installationId) {
          continue;
        }
        if (event.kind === "issue") {
          await ctx.scheduler.runAfter(0, internal.integrations.github.sync.syncRepository, {
            repositoryId: repository._id,
            repositoryLinkId: link._id,
            generation: link.generation,
            target: { kind: "issue", number: event.number },
          });
          continue;
        }
        if (event.kind === "reviewDismissed") {
          const row = await getPullRequestByNumber(ctx, repository._id, event.number);
          if (row) await markMergeStatusStale(ctx, [row]);
          continue;
        }
        if (event.kind === "checks") {
          // Every open PR on that head, watched or not, a fork's too (docs/specs/github-integration.md#merge-status-in-the-sidebar).
          await markMergeStatusStale(ctx, await listOpenPullRequestsByHead(ctx, repository._id, event.headSha));
          // A fork's PR is found by its head alone; GitHub lists no PRs for it.
          const byNumber = await Promise.all(event.numbers.map((number) => listWatchesForPullRequest(ctx, repository._id, number)));
          await scheduleWatchEvaluations(ctx, [...byNumber.flat(), ...(await listWatchesForHead(ctx, repository._id, event.headSha))]);
          // Its own job, so its reads cannot hold back the watches' (docs/specs/automations.md#checks-failed-on-a-branch).
          if (event.failedBranches) {
            await ctx.scheduler.runAfter(0, internal.integrations.github.branchChecks.scheduleEvaluations, { repositoryId: repository._id, branches: event.failedBranches, headSha: event.headSha });
          }
          continue;
        }
        if (event.kind === "pullRequest") {
          await ctx.scheduler.runAfter(0, internal.integrations.github.sync.syncRepository, {
            repositoryId: repository._id,
            repositoryLinkId: link._id,
            generation: link.generation,
            target: { kind: "pullRequest", number: event.number },
          });
        }
        // A PR change or a review can change its merge status; a comment can't.
        if (event.kind === "pullRequest" || (event.kind === "comments" && event.reviewed)) {
          const row = await getPullRequestByNumber(ctx, repository._id, event.number);
          if (row) await markMergeStatusStale(ctx, [row]);
        }
        // A comment only moves the PR's update time, which the reconcile pass picks up, so it schedules no sync.
        const watches = await listWatchesForPullRequest(ctx, repository._id, event.number);
        if (event.kind === "pullRequest" && event.pushed) await markWatchesPushed(ctx, watches);
        await scheduleWatchEvaluations(ctx, watches);
      }
      next = result;
    } else {
      const result = await paginateGithubRepositoryLinksByInstallation(ctx, event.installationId, paginationOpts);
      for (const link of result.page) {
        if (link.status === "active") {
          await ctx.scheduler.runAfter(0, internal.integrations.github.sync.confirmRepositoryAccess, {
            repositoryLinkId: link._id,
            expectedGeneration: link.generation,
          });
        }
      }
      next = result;
    }
    if (!next.isDone) {
      await ctx.scheduler.runAfter(0, internal.integrations.github.sync.fanOutWebhook, { event: args.event, cursor: next.continueCursor });
    }
    return null;
  },
});

/** Counter backfill: adds the next 30 existing rows to the counts, then continues past them. */
export const countPullRequests = internalMutation({
  args: { repositoryId: v.id("integrationRepositories") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const repository = await getRepositoryById(ctx, args.repositoryId);
    if (repository?.countedThroughNumber === undefined) {
      return null;
    }
    const rows = await listPullRequestsAfterNumber(ctx, repository._id, repository.countedThroughNumber, PAGE_SIZE);
    const open = rows.filter((row) => row.state === "open").length;
    const done = rows.length < PAGE_SIZE;
    await updateRepositorySync(ctx, repository._id, {
      openCount: (repository.openCount ?? 0) + open,
      closedCount: (repository.closedCount ?? 0) + rows.length - open,
      countedThroughNumber: done ? undefined : rows[rows.length - 1].number,
    });
    if (!done) {
      await ctx.scheduler.runAfter(0, internal.integrations.github.sync.countPullRequests, args);
    }
    return null;
  },
});

/** The issue counterpart of `countPullRequests`. */
export const countIssues = internalMutation({
  args: { repositoryId: v.id("integrationRepositories") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const repository = await getRepositoryById(ctx, args.repositoryId);
    if (repository?.issueCountedThroughNumber === undefined) return null;
    const rows = await listIssuesAfterNumber(ctx, repository._id, repository.issueCountedThroughNumber, ISSUE_PAGE_SIZE);
    const open = rows.filter((row) => row.state === "open").length;
    const done = rows.length < ISSUE_PAGE_SIZE;
    await updateRepositorySync(ctx, repository._id, {
      issueOpenCount: (repository.issueOpenCount ?? 0) + open,
      issueClosedCount: (repository.issueClosedCount ?? 0) + rows.length - open,
      issueCountedThroughNumber: done ? undefined : rows[rows.length - 1].number,
    });
    if (!done) await ctx.scheduler.runAfter(0, internal.integrations.github.sync.countIssues, args);
    return null;
  },
});

/** A pass this old died without finishing (out of retries); the next tick starts over. */
const RECONCILE_STALE_MS = 60 * 60 * 1000;

/**
 * Cron repair for what webhooks miss (docs/specs/github-integration.md#reconciliation):
 * per repository with an active link, resume an unfinished import or start a
 * reconciliation pass. Visits 30 repositories per transaction.
 */
export const reconcile = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const result = await paginateRepositories(ctx, { numItems: PAGE_SIZE, cursor: args.cursor ?? null });
    const now = Date.now();
    for (const repository of result.page) {
      const link = await getActiveRepositoryLinkForRepository(ctx, repository._id);
      if (!link) {
        continue;
      }
      if (repository.importPage !== undefined) {
        // A duplicate of a running import dies at its commit (isCurrentTarget).
        await ctx.scheduler.runAfter(0, internal.integrations.github.sync.syncRepository, {
          repositoryId: repository._id,
          repositoryLinkId: link._id,
          generation: link.generation,
          target: { kind: "import", page: repository.importPage },
        });
      } else if (repository.reconcileStartedAt === undefined || now - repository.reconcileStartedAt >= RECONCILE_STALE_MS) {
        await startReconcile(ctx, repository, link);
      }
    }
    if (!result.isDone) {
      await ctx.scheduler.runAfter(0, internal.integrations.github.sync.reconcile, { cursor: result.continueCursor });
    }
    return null;
  },
});
