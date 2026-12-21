import { v, type Infer } from "convex/values";
import type { Doc, Id } from "../../../_generated/dataModel";
import { cliModelValidator, cliTypeValidator } from "../../../lib/contracts/validators";
import {
  assigneeValidator,
  guideChangesValidator,
  guideStatusValidator,
  guideStepValidator,
  normalizedIssueValidator,
  trackedTaskValidator,
  linkedPullRequestValidator,
  mergeableValidator,
  mergeBlockValidator,
  mergeStatusValidator,
  type NormalizedPullRequest,
  pullRequestStackValidator,
  pullRequestStateValidator,
  repositoryLinkStatusValidator,
  repositorySyncStatusValidator,
  settledReviewThreadValidator,
} from "../../../lib/contracts/github";

/** What a repository-scoped number names: a PR or an issue. */
export const numberKindValidator = v.union(v.literal("pullRequest"), v.literal("issue"));
export type NumberKind = Infer<typeof numberKindValidator>;

/**
 * What a sync job fetches: one page of the open-PR import, one PR or issue, one page
 * of closed history, or one page of a reconciliation pass started at
 * `startedAt`. A pass reads the PRs updated since `since` (phase "changed"),
 * every open PR ("open"), then the same two for issues.
 */
export const syncTargetValidator = v.union(
  v.object({ kind: v.literal("import"), page: v.number() }),
  v.object({ kind: v.literal("pullRequest"), number: v.number() }),
  v.object({ kind: v.literal("issue"), number: v.number() }),
  /** One page of closed history, newest updated first, as `historyRequest` asked for it. */
  v.object({ kind: v.literal("history"), page: v.number(), requestedAt: v.number() }),
  /** The same for closed issues, as `issueHistoryRequest` asked for it; `skipped` counts the pages of only PRs read past so far. */
  v.object({ kind: v.literal("issueHistory"), page: v.number(), requestedAt: v.number(), skipped: v.optional(v.number()) }),
  v.object({
    kind: v.literal("reconcile"),
    phase: v.union(v.literal("changed"), v.literal("open"), v.literal("issuesChanged"), v.literal("issuesOpen")),
    page: v.number(),
    since: v.number(),
    startedAt: v.number(),
    /** Open PRs the open phase has listed so far. */
    openSeen: v.optional(v.number()),
  })
);
export type SyncTarget = Infer<typeof syncTargetValidator>;

/** Arguments of every scheduled sync job; `generation` fences it to one link lifetime. */
export const syncJobValidator = v.object({
  repositoryId: v.id("integrationRepositories"),
  repositoryLinkId: v.id("integrationRepositoryLinks"),
  generation: v.number(),
  target: syncTargetValidator,
  attempt: v.optional(v.number()),
});
export type SyncJob = Infer<typeof syncJobValidator>;

/** A signature-verified webhook reduced to routing data; never the raw payload. */
export const verifiedEventValidator = v.object({
  provider: v.literal("github"),
  github: v.union(
    v.object({
      kind: v.literal("pullRequest"),
      installationId: v.number(),
      repositoryId: v.number(),
      number: v.number(),
      // A push to the PR's branch: its watching threads count as Running until an evaluation reads the new head.
      pushed: v.optional(v.literal(true)),
    }),
    v.object({ kind: v.literal("accessChanged"), installationId: v.number() }),
    // Any change to issue `number`, or a comment on it: its row is read again.
    v.object({ kind: v.literal("issue"), installationId: v.number(), repositoryId: v.number(), number: v.number() }),
    // A new review or comment on PR `number`: its watches care, and a review can change its merge status.
    v.object({ kind: v.literal("comments"), installationId: v.number(), repositoryId: v.number(), number: v.number(), reviewed: v.optional(v.literal(true)) }),
    // A dismissed review on PR `number`: no news for watches, but branch rules may block the merge again.
    v.object({ kind: v.literal("reviewDismissed"), installationId: v.number(), repositoryId: v.number(), number: v.number() }),
    // A check started or finished, or a status changed, on `headSha`; `numbers` lists the PRs GitHub matched, empty for a fork.
    v.object({
      kind: v.literal("checks"),
      installationId: v.number(),
      repositoryId: v.number(),
      headSha: v.string(),
      numbers: v.array(v.number()),
      // The branches whose head this failed check run or status is on, as the payload names them: a routing hint for Checks failed on a branch.
      failedBranches: v.optional(v.array(v.string())),
    })
  ),
});
export type VerifiedEvent = Infer<typeof verifiedEventValidator>;

/** Live link context a sync or diff job needs; null once the link is obsolete. */
export const syncContextValidator = v.object({
  installationId: v.number(),
  providerRepositoryId: v.number(),
});
export type SyncContext = Infer<typeof syncContextValidator>;

export function toSyncContext(link: Doc<"integrationRepositoryLinks">, repository: Doc<"integrationRepositories">): SyncContext {
  return {
    installationId: link.github.installationId,
    providerRepositoryId: repository.providerRepositoryId,
  };
}

export const pullRequestSummaryValidator = v.object({
  _id: v.id("integrationPullRequests"),
  repositoryId: v.id("integrationRepositories"),
  number: v.number(),
  title: v.string(),
  author: v.string(),
  state: pullRequestStateValidator,
  draft: v.boolean(),
  labels: v.array(v.string()),
  /** Assignee logins. */
  assignees: v.array(v.string()),
  headRef: v.string(),
  baseRef: v.string(),
  providerUpdatedAt: v.number(),
  stack: v.optional(pullRequestStackValidator),
  archived: v.boolean(),
  /** GitHub last reported conflicts with the base; unknown until a single-PR refresh. */
  conflicts: v.boolean(),
  /** The last merge status read for this revision; absent before one, or once the PR moved on. */
  mergeStatus: v.optional(mergeStatusValidator.omit("headSha", "baseSha", "checkedAt", "retries")),
  /** When a visible open row asks for its next read (0: now); absent on closed rows. */
  mergeStatusDueAt: v.optional(v.number()),
});
export type PullRequestSummary = Infer<typeof pullRequestSummaryValidator>;

// Merge status timing (docs/specs/github-integration.md#merge-status-in-the-sidebar).
/** A settled read is read again after this, for changes no webhook reports (the base moving). */
export const MERGE_STATUS_TTL_MS = 5 * 60_000;
/** The soonest a row is read again after a stale event, so a burst of check events costs one read. */
export const MERGE_STATUS_MIN_INTERVAL_MS = 10_000;

/** The row's merge status projection; an unsettled read retries after 10s, doubling up to the TTL. */
function toMergeStatusSummary(row: Doc<"integrationPullRequests">): Pick<PullRequestSummary, "mergeStatus" | "mergeStatusDueAt"> {
  const status = row.mergeStatus;
  if (row.state !== "open") return {};
  if (!status) return { mergeStatusDueAt: 0 };
  const { headSha, baseSha, checkedAt, retries, ...signals } = status;
  const superseded = headSha !== row.headSha || baseSha !== row.baseSha;
  const stale = superseded || (row.mergeStatusStaleAt ?? 0) > checkedAt;
  const wait = stale ? MERGE_STATUS_MIN_INTERVAL_MS : retries === undefined ? MERGE_STATUS_TTL_MS : Math.min(10_000 * 2 ** retries, MERGE_STATUS_TTL_MS);
  return { mergeStatus: superseded ? undefined : signals, mergeStatusDueAt: checkedAt + wait };
}

export function toPullRequestSummary(row: Doc<"integrationPullRequests">): PullRequestSummary {
  return {
    _id: row._id,
    repositoryId: row.repositoryId,
    number: row.number,
    title: row.title,
    author: row.author,
    state: row.state,
    draft: row.draft,
    labels: row.labels,
    assignees: row.assignees ?? [],
    headRef: row.headRef,
    baseRef: row.baseRef,
    providerUpdatedAt: row.providerUpdatedAt,
    stack: row.stack,
    archived: row.archived === true,
    conflicts: row.state === "open" && row.conflicts === true,
    ...toMergeStatusSummary(row),
  };
}

/** An Issues page row. */
const issueFields = normalizedIssueValidator.fields;

/** What a write as the member changes on the stored row, from GitHub's answer; `providerUpdatedAt` when the answer carries it. */
export const issueWriteFieldsValidator = v.object({
  title: v.optional(issueFields.title),
  labels: v.optional(issueFields.labels),
  assignees: v.optional(issueFields.assignees),
  assigneeIds: v.optional(issueFields.assigneeIds),
  providerUpdatedAt: v.optional(issueFields.providerUpdatedAt),
});
export type IssueWriteFields = Infer<typeof issueWriteFieldsValidator>;

/** The viewing project's task for a Tracked issue; the ref renders as the project's alias and `refNumber`. */
export const issueTrackedTaskValidator = trackedTaskValidator.omit("projectId");
export type IssueTrackedTask = Infer<typeof issueTrackedTaskValidator>;

export const issueSummaryValidator = v.object({
  _id: v.id("integrationIssues"),
  repositoryId: v.id("integrationRepositories"),
  ...normalizedIssueValidator.fields,
  trackedTask: v.optional(issueTrackedTaskValidator),
  linkedPullRequests: v.optional(v.array(linkedPullRequestValidator)),
});
export type IssueSummary = Infer<typeof issueSummaryValidator>;

/** `projectId`'s entry of the row's trackedTasks, if it tracks the issue. */
export function toIssueTrackedTask(row: Pick<Doc<"integrationIssues">, "trackedTasks">, projectId: Id<"projects">): IssueTrackedTask | undefined {
  const entry = row.trackedTasks?.find((tracked) => tracked.projectId === projectId);
  return entry && { taskId: entry.taskId, refNumber: entry.refNumber };
}

export function toIssueSummary(row: Doc<"integrationIssues">, projectId: Id<"projects">): IssueSummary {
  return {
    trackedTask: toIssueTrackedTask(row, projectId),
    linkedPullRequests: row.linkedPullRequests,
    _id: row._id,
    repositoryId: row.repositoryId,
    number: row.number,
    title: row.title,
    state: row.state,
    author: row.author,
    authorId: row.authorId,
    assigneeIds: row.assigneeIds,
    labels: row.labels,
    assignees: row.assignees,
    commentCount: row.commentCount,
    providerCreatedAt: row.providerCreatedAt,
    providerUpdatedAt: row.providerUpdatedAt,
  };
}

export const pullRequestDetailValidator = pullRequestSummaryValidator.extend({
  description: v.string(),
  headSha: v.string(),
  baseSha: v.string(),
  providerCreatedAt: v.number(),
  syncedAt: v.number(),
});

export function toPullRequestDetail(row: Doc<"integrationPullRequests">): Infer<typeof pullRequestDetailValidator> {
  return {
    ...toPullRequestSummary(row),
    description: row.description,
    headSha: row.headSha,
    baseSha: row.baseSha,
    providerCreatedAt: row.providerCreatedAt,
    syncedAt: row.syncedAt,
  };
}

/** The reader's PR when Convoy never stored it: read live from GitHub, never written. */
export const livePullRequestValidator = pullRequestDetailValidator.omit("_id", "syncedAt");
export type LivePullRequest = Infer<typeof livePullRequestValidator>;

export function toLivePullRequest(repositoryId: Id<"integrationRepositories">, pr: NormalizedPullRequest): LivePullRequest {
  return {
    repositoryId,
    number: pr.number,
    title: pr.title,
    author: pr.author,
    state: pr.state,
    draft: pr.draft,
    labels: pr.labels,
    assignees: pr.assignees ?? [],
    headRef: pr.headRef,
    baseRef: pr.baseRef,
    providerUpdatedAt: pr.providerUpdatedAt,
    stack: pr.stack,
    archived: pr.archived === true,
    conflicts: pr.state === "open" && pr.conflicts === true,
    description: pr.description,
    headSha: pr.headSha,
    baseSha: pr.baseSha,
    providerCreatedAt: pr.providerCreatedAt,
  };
}

/** A live search hit: GitHub's issue shape has no branches or revision. */
export const pullRequestSearchHitValidator = v.object({
  repositoryId: v.id("integrationRepositories"),
  number: v.number(),
  title: v.string(),
  author: v.string(),
  state: pullRequestStateValidator,
  draft: v.boolean(),
  labels: v.array(v.string()),
  providerCreatedAt: v.number(),
  providerUpdatedAt: v.number(),
});
export type PullRequestSearchHit = Infer<typeof pullRequestSearchHitValidator>;

/** A stored list's or a search's order: by last update or creation, newest or oldest first. */
export const listSortValidator = v.union(v.literal("updated"), v.literal("created"));
export type ListSort = Infer<typeof listSortValidator>;
export const listOrderValidator = v.union(v.literal("asc"), v.literal("desc"));
export type ListOrder = Infer<typeof listOrderValidator>;

/** An issue from live search, which Convoy may never have stored: the list fields without `_id`. */
export const issueSearchHitValidator = v.object({ repositoryId: v.id("integrationRepositories"), ...normalizedIssueValidator.fields });
export type IssueSearchHit = Infer<typeof issueSearchHitValidator>;

/** One page of live search, beside its hits. */
export const searchPageValidator = v.object({
  hasMore: v.boolean(),
  /** GitHub timed out or has more hits than it returns, so narrow by repository or date. */
  incomplete: v.boolean(),
  /** Repositories past the fan-out bound, left out of this search. */
  omittedRepositories: v.number(),
  failures: v.array(v.object({ repositories: v.array(v.string()), message: v.string() })),
});
export type SearchPage = Infer<typeof searchPageValidator>;

/** Closed history: some or every page imported, whether a page is on its way, and how far back it reaches. */
const historyStatusValidator = v.object({ started: v.boolean(), complete: v.boolean(), loading: v.boolean(), coveredThrough: v.optional(v.number()) });

function toHistoryStatus(
  history: Doc<"integrationRepositories">["history"],
  request: Doc<"integrationRepositories">["historyRequest"]
): Infer<typeof historyStatusValidator> {
  return { started: history !== undefined, complete: history?.complete === true, loading: request !== undefined, coveredThrough: history?.coveredThrough };
}

export const connectionValidator = v.object({
  repositoryLinkId: v.id("integrationRepositoryLinks"),
  repositoryId: v.id("integrationRepositories"),
  status: repositoryLinkStatusValidator,
  /** Groups links into one Connections row per App installation. */
  installationId: v.number(),
  accountLogin: v.string(),
  connectedAt: v.number(),
  deleteAfter: v.optional(v.number()),
  error: v.optional(v.string()),
  repository: v.object({
    providerRepositoryId: v.number(),
    owner: v.string(),
    name: v.string(),
    isPrivate: v.boolean(),
    htmlUrl: v.string(),
    syncStatus: repositorySyncStatusValidator,
    importedCount: v.optional(v.number()),
    lastSuccessAt: v.optional(v.number()),
    error: v.optional(v.string()),
    openCount: v.number(),
    closedCount: v.number(),
    /** The counts are being backfilled, so they are not complete yet. */
    counting: v.boolean(),
    history: historyStatusValidator,
    /** A pass has listed every open issue, so an empty Issues list is really empty. */
    issuesImported: v.boolean(),
    /** The Issues tabs' counts and closed history, as above for PRs. */
    issues: v.object({ openCount: v.number(), closedCount: v.number(), counting: v.boolean(), history: historyStatusValidator }),
  }),
});
export type Connection = Infer<typeof connectionValidator>;

export function toConnection(link: Doc<"integrationRepositoryLinks">, repository: Doc<"integrationRepositories">): Connection {
  return {
    repositoryLinkId: link._id,
    repositoryId: link.repositoryId,
    status: link.status,
    installationId: link.github.installationId,
    accountLogin: link.github.accountLogin,
    connectedAt: link.connectedAt,
    deleteAfter: link.deleteAfter,
    error: link.error,
    repository: {
      providerRepositoryId: repository.providerRepositoryId,
      owner: repository.owner,
      name: repository.name,
      isPrivate: repository.isPrivate,
      htmlUrl: repository.htmlUrl,
      syncStatus: repository.syncStatus,
      importedCount: repository.importedCount,
      lastSuccessAt: repository.lastSuccessAt,
      error: repository.error,
      openCount: repository.openCount ?? 0,
      closedCount: repository.closedCount ?? 0,
      counting: repository.openCount === undefined || repository.countedThroughNumber !== undefined,
      history: toHistoryStatus(repository.history, repository.historyRequest),
      issuesImported: repository.issuesImportedAt !== undefined,
      issues: {
        openCount: repository.issueOpenCount ?? 0,
        closedCount: repository.issueClosedCount ?? 0,
        counting: repository.issueOpenCount === undefined || repository.issueCountedThroughNumber !== undefined,
        history: toHistoryStatus(repository.issueHistory, repository.issueHistoryRequest),
      },
    },
  };
}

/** A repository the connecting admin can pick, verified against GitHub when connecting. */
export const verifiedRepositoryValidator = v.object({
  providerRepositoryId: v.number(),
  owner: v.string(),
  name: v.string(),
  isPrivate: v.boolean(),
  htmlUrl: v.string(),
  installationId: v.number(),
  accountLogin: v.string(),
});
export type VerifiedRepository = Infer<typeof verifiedRepositoryValidator>;

/** GitHub's check rollup states: any failure wins, then anything still running. */
export const githubCheckStateValidator = v.union(v.literal("success"), v.literal("failure"), v.literal("pending"));

/** The Overview's live GitHub reads (docs/specs/github-integration.md → PR reader). */
/** A conversation comment; `authorId` marks the viewer's own, which they may edit and delete. */
export const pullRequestCommentValidator = v.object({
  id: v.number(),
  author: v.string(),
  authorId: v.union(v.number(), v.null()),
  authorAvatarUrl: v.union(v.string(), v.null()),
  body: v.string(),
  createdAt: v.number(),
  url: v.string(),
});
export type PullRequestComment = Infer<typeof pullRequestCommentValidator>;

/** A submitted review; GitHub never shows anyone else a pending one. */
export const pullRequestReviewValidator = v.object({
  id: v.number(),
  author: v.string(),
  authorAvatarUrl: v.union(v.string(), v.null()),
  state: v.union(v.literal("approved"), v.literal("changes_requested"), v.literal("commented"), v.literal("dismissed")),
  submittedAt: v.number(),
  body: v.string(),
  url: v.string(),
});
export type PullRequestReview = Infer<typeof pullRequestReviewValidator>;

/** An inline comment on a diff line. `line` is on `side` (LEFT is the base), at the PR's head, or where it was left once `outdated`. */
export const pullRequestReviewCommentValidator = v.object({
  id: v.number(),
  author: v.string(),
  authorAvatarUrl: v.union(v.string(), v.null()),
  body: v.string(),
  createdAt: v.number(),
  url: v.string(),
  path: v.string(),
  line: v.union(v.number(), v.null()),
  side: v.union(v.literal("LEFT"), v.literal("RIGHT")),
  outdated: v.boolean(),
  /** The commented lines from GitHub's diff hunk, numbered on the commented side. */
  quote: v.array(
    v.object({ kind: v.union(v.literal("add"), v.literal("del"), v.literal("context")), number: v.union(v.number(), v.null()), text: v.string() })
  ),
});
export type PullRequestReviewComment = Infer<typeof pullRequestReviewCommentValidator>;

/** GitHub's merge methods, in its merge menu's order. */
export const mergeMethodValidator = v.union(v.literal("merge"), v.literal("squash"), v.literal("rebase"));
export type MergeMethod = Infer<typeof mergeMethodValidator>;

export const pullRequestOverviewValidator = v.object({
  headSha: v.string(),
  baseRef: v.string(),
  htmlUrl: v.string(),
  mergeable: mergeableValidator,
  /** Commits the base has that the head lacks; null when GitHub can't compare them. */
  behindBy: v.union(v.number(), v.null()),
  mergeBlock: mergeBlockValidator,
  /** GitHub's `rebaseable` is false: the head merges cleanly, but replaying its commits onto the base conflicts. */
  rebaseConflicts: v.boolean(),
  /** The repository's allowed merge methods and whether it deletes merged branches; null when GitHub didn't say. */
  mergeSettings: v.union(v.object({ methods: v.array(mergeMethodValidator), deleteBranchOnMerge: v.boolean(), autoMergeAllowed: v.boolean() }), v.null()),
  /** GitHub's auto-merge request: it merges the PR once branch protection is met. */
  autoMerge: v.union(v.object({ method: mergeMethodValidator, enabledBy: v.string() }), v.null()),
  commitCount: v.number(),
  commits: v.array(v.object({ sha: v.string(), message: v.string(), author: v.string(), committedAt: v.number(), url: v.string() })),
  checks: v.array(
    v.object({
      id: v.string(),
      name: v.string(),
      state: githubCheckStateValidator,
      summary: v.string(),
      url: v.union(v.string(), v.null()),
      /** Convoy's own run (a Pull request check): the GitHub checks card hides it, Merge status counts it (OS-2401). */
      fromConvoy: v.boolean(),
    })
  ),
  reviews: v.array(pullRequestReviewValidator),
  /** Logins; Convoy can request and withdraw these. */
  requestedReviewers: v.array(v.string()),
  /** Team names, shown but not requested from Convoy. */
  requestedTeams: v.array(v.string()),
  comments: v.array(pullRequestCommentValidator),
  /** Inline comments on the diff; `line` is where it was left, even once outdated. */
  reviewComments: v.array(pullRequestReviewCommentValidator),
  /** Resolved and outdated review threads, which the Guide prompt lists so a Guide doesn't raise them again. */
  settledThreads: v.array(settledReviewThreadValidator),
  assignees: v.array(assigneeValidator),
  milestone: v.union(v.object({ title: v.string(), url: v.string() }), v.null()),
});
export type PullRequestOverview = Infer<typeof pullRequestOverviewValidator>;

/** A timeline event the issue reader shows; GitHub's other kinds are dropped. */
export const issueEventValidator = v.object({
  id: v.string(),
  kind: v.union(
    v.literal("labeled"),
    v.literal("unlabeled"),
    v.literal("assigned"),
    v.literal("unassigned"),
    v.literal("milestoned"),
    v.literal("demilestoned"),
    v.literal("renamed"),
    v.literal("closed"),
    v.literal("reopened"),
    v.literal("cross-referenced"),
    v.literal("referenced")
  ),
  actor: v.string(),
  at: v.number(),
  /** What `kind` names: the label, assignee, milestone, new title, referencing issue, or commit. */
  subject: v.string(),
  url: v.union(v.string(), v.null()),
  /** A `closed` event's reason, `duplicate` folded into not planned as in the stored state. */
  reason: v.optional(v.union(v.literal("completed"), v.literal("not_planned"))),
});
export type IssueEvent = Infer<typeof issueEventValidator>;
export const ISSUE_EVENT_KINDS: ReadonlySet<string> = new Set(issueEventValidator.fields.kind.members.map((member) => member.value));

/** The issue reader's live GitHub read (docs/specs/github-issues.md#reader). */
export const issueOverviewValidator = v.object({
  issue: normalizedIssueValidator,
  body: v.string(),
  milestone: pullRequestOverviewValidator.fields.milestone,
  comments: v.array(pullRequestCommentValidator),
  events: v.array(issueEventValidator),
});
export type IssueOverview = Infer<typeof issueOverviewValidator>;

/** The Overview's mergeability, re-read alone while GitHub computes it. */
export const mergeabilityValidator = v.object({
  mergeable: pullRequestOverviewValidator.fields.mergeable,
  mergeBlock: pullRequestOverviewValidator.fields.mergeBlock,
  rebaseConflicts: pullRequestOverviewValidator.fields.rebaseConflicts,
});
export type Mergeability = Infer<typeof mergeabilityValidator>;

/** Mergeability, the head's checks, and auto-merge, re-read while mergeability or checks are unsettled. */
export const mergeReadinessValidator = v.object({
  ...mergeabilityValidator.fields,
  checks: pullRequestOverviewValidator.fields.checks,
  autoMerge: pullRequestOverviewValidator.fields.autoMerge,
});
export type MergeReadiness = Infer<typeof mergeReadinessValidator>;

/** A Guide in the PR's Guide menu; the steps come from `guides.get`. */
export const guideSummaryValidator = v.object({
  _id: v.id("integrationPullRequestGuides"),
  status: guideStatusValidator,
  baseSha: v.string(),
  headSha: v.string(),
  cliType: cliTypeValidator,
  cliModel: v.optional(cliModelValidator),
  createdAt: v.number(),
  completedAt: v.optional(v.number()),
  failureReason: v.optional(v.string()),
  requester: v.object({ name: v.union(v.string(), v.null()), avatarUrl: v.union(v.string(), v.null()), isViewer: v.boolean() }),
  /** A Follow-up guide's base, named as the menu row and the bar name it. */
  base: v.optional(
    v.object({ guideId: v.id("integrationPullRequestGuides"), headSha: v.string(), requester: v.object({ name: v.union(v.string(), v.null()), isViewer: v.boolean() }) })
  ),
  changes: v.optional(guideChangesValidator),
  /** Only for the requester: the run is a private thread. */
  threadId: v.optional(v.id("cliThreads")),
  canDelete: v.boolean(),
});
export type GuideSummary = Infer<typeof guideSummaryValidator>;

/** `users` holds the requester and the base's requester, when they still exist. */
export function toGuideSummary(
  row: Doc<"integrationPullRequestGuides">,
  users: ReadonlyMap<Id<"users">, Doc<"users"> | null>,
  viewer: { userId: Id<"users">; canManage: boolean }
): GuideSummary {
  const isViewer = row.requesterId === viewer.userId;
  const requester = users.get(row.requesterId) ?? null;
  return {
    _id: row._id,
    status: row.status,
    baseSha: row.baseSha,
    headSha: row.headSha,
    cliType: row.cliType,
    cliModel: row.cliModel,
    createdAt: row.createdAt,
    completedAt: row.completedAt,
    failureReason: row.failureReason,
    requester: { name: requester?.name ?? null, avatarUrl: requester?.avatarUrl ?? null, isViewer },
    threadId: isViewer ? row.threadId : undefined,
    canDelete: isViewer || viewer.canManage,
    base: row.base && {
      guideId: row.base.guideId,
      headSha: row.base.headSha,
      requester: { name: users.get(row.base.requesterId)?.name ?? null, isViewer: row.base.requesterId === viewer.userId },
    },
    changes: row.changes,
  };
}

export const guideDetailValidator = guideSummaryValidator.extend({ steps: v.array(guideStepValidator), removedStepTitles: v.array(v.string()) });
export type GuideDetail = Infer<typeof guideDetailValidator>;
