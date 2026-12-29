import { makeFunctionReference, type PaginationOptions, type PaginationResult, type WithoutSystemFields } from "convex/server";
import { insertThreadAgentFiles } from "./cliThreadAgentFilesRepo";
import type { ThreadAgentFiles } from "../../../lib/contracts/agentFiles";
import type { Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../../_generated/server";
import type { AgentThreadWorkSource } from "../../../lib/contracts/agentThreadWork";
import type { AttachedIssue, AttachedPullRequest } from "../../../lib/contracts/github";
import type { AutomationRounds } from "../../../lib/contracts/automations";
import type { CodexUsageCursor } from "../../../lib/contracts/costUsage";
import {
  toThreadStreamMetadata,
  type CliThreadStreamMetadata,
  type CliThreadAggregateStatus,
  type CliThreadForkedFrom,
  type CliThreadPullRequest,
  type CliThreadRepoPullRequest,
  type CliThreadWatchStatus,
  type ThreadSubscriber,
} from "../../../lib/contracts/validators";
import { getProjectAgentById } from "../../../agents/lib/projectAgentsRepo";
import { PINNED_THREADS_MAX, TASK_THREADS_MAX } from "../../../../lib/threads/constants";
import { syncAgentThreadWorkById } from "./agentThreadWork";
import { deleteCheckResultsOwnedByThread, moveThreadCheckResultsToTask } from "../../../checks/lib/checkResultsRepo";
import { deleteWatchForThread } from "../../../integrations/github/lib/integrationPullRequestWatchesRepo";
import { deletePendingScheduledMessagesForThread } from "../../lib/cliScheduledMessagesRepo";
import { addOnDemandWork, removeOnDemandWork } from "../../lib/onDemandWorkRepo";
import { settleGuideRun } from "../../../integrations/github/lib/integrationPullRequestGuidesRepo";
import { mergeLastUsedCli, type CliMessageSelection } from "../../lib/lastUsedCli";
import { CLI_RUNTIME_LABELS } from "../../lib/runtimes/registry";
import {
  deriveContainerAggregateStatus,
  deriveContainerChecksOnly,
  deriveContainerWatchStatus,
  WATCH_STATUS_RANK,
  deriveThreadStatusProjection,
  deriveThreadWatchStatus,
  hasUnreadThreadActivity,
  isContainerThread,
  isLiveRun,
  isThreadDone,
  requiresThreadAttention,
  threadExecutionBranch,
  threadNeedsReadPatch,
} from "../../lib/watchStatus";

type Ctx = QueryCtx | MutationCtx;

/**
 * DB access for the `cliThreads` table — no caller touches `ctx.db` directly.
 * Writes are intent-named, stamp `lastActivityAt`, and mirror task association,
 * status, title and delete state into the thread's `agentThreadWork` row
 * (OS-1094, OS-2579) and its issue badge row (OS-2818), and access fields into its `cliThreadAccess` row (OS-2615).
 */

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** A single thread by id, or null when it no longer exists. */
export async function getThreadById(ctx: Ctx, threadId: Id<"cliThreads">): Promise<Doc<"cliThreads"> | null> {
  return ctx.db.get("cliThreads", threadId);
}

/** The project's newest live threads whose checkout ran on `branch`, newest first: a pull request's candidates (docs/specs/automations.md#the-round-limit). */
export async function listNewestThreadsOnBranch(ctx: Ctx, projectId: Id<"projects">, branch: string, limit: number): Promise<Doc<"cliThreads">[]> {
  return ctx.db
    .query("cliThreads")
    .withIndex("by_project_executionBranch_deleted", (q) => q.eq("projectId", projectId).eq("git.executionBranch", branch).eq("isDeleted", false))
    .order("desc")
    .take(limit);
}

type ThreadAccessRow = WithoutSystemFields<Doc<"cliThreadAccess">>;
type ThreadAccessField = Exclude<keyof ThreadAccessRow, "threadId">;

/** The `cliThreads` fields mirrored on `cliThreadAccess`; a Record so a new column can't be missed. */
const THREAD_ACCESS_FIELDS = Object.keys({
  userId: true, projectId: true, profileId: true, pathId: true, cliType: true, isDeleted: true,
  sharedAt: true, kind: true, parentThreadId: true, inlineForkOf: true, workflowRunId: true,
  associatedTaskId: true, attachedPullRequest: true, pullRequestChecks: true, checklistId: true,
} satisfies Record<ThreadAccessField, true>) as ThreadAccessField[];

/** What per-thread queries read instead of the thread row (OS-2615); `_id` is the thread's. */
export type ThreadAccess = Pick<Doc<"cliThreads">, "_id" | ThreadAccessField>;

/** The thread's `cliThreadAccess` projection. Exported for the test builder, which mirrors this seam. */
export function toThreadAccessRow(thread: Pick<Doc<"cliThreads">, "_id" | ThreadAccessField>): ThreadAccessRow {
  return {
    threadId: thread._id,
    ...Object.fromEntries(THREAD_ACCESS_FIELDS.map((field) => [field, thread[field]])),
  } as ThreadAccessRow;
}

async function getThreadAccessRow(ctx: Ctx, threadId: Id<"cliThreads">): Promise<Doc<"cliThreadAccess"> | null> {
  return ctx.db.query("cliThreadAccess").withIndex("by_threadId", (q) => q.eq("threadId", threadId)).unique();
}

/**
 * The thread's access fields without a dependency on the hot thread row, so run
 * lifecycle writes don't re-run the caller (OS-2615). Null without an access row.
 */
export async function getThreadAccess(ctx: Ctx, threadId: Id<"cliThreads">): Promise<ThreadAccess | null> {
  const row = await getThreadAccessRow(ctx, threadId);
  return row ? { ...row, _id: row.threadId } : null;
}

/** Batch-get threads by id; ids that no longer resolve are dropped. */
export async function getThreadsByIds(ctx: Ctx, threadIds: Id<"cliThreads">[]): Promise<Doc<"cliThreads">[]> {
  const docs = await Promise.all(threadIds.map((threadId) => ctx.db.get("cliThreads", threadId)));
  return docs.filter((doc): doc is Doc<"cliThreads"> => doc !== null);
}

/** Batch-get the given user's live (not soft-deleted) threads; other ids are dropped. */
export async function getOwnedThreadsByIds(ctx: Ctx, userId: Id<"users">, threadIds: Id<"cliThreads">[]): Promise<Doc<"cliThreads">[]> {
  const docs = await getThreadsByIds(ctx, threadIds);
  return docs.filter((doc) => !doc.isDeleted && doc.userId === userId);
}

/** Parse an untrusted string into a `cliThreads` id, or null when it is not one. */
export function normalizeThreadId(ctx: Ctx, raw: string): Id<"cliThreads"> | null {
  return ctx.db.normalizeId("cliThreads", raw);
}

/**
 * Display label for the thread's acting agent: the bound Project agent's
 * name, else the runtime label ("Claude Code", ...). The cli domain's public
 * answer to "who is working this thread" — used by the notifications fan-out
 * for thread lifecycle snapshots (OS-1243).
 */
export async function getThreadActorLabel(ctx: Ctx, thread: Doc<"cliThreads">): Promise<string> {
  const agent = thread.projectAgentId ? await getProjectAgentById(ctx, thread.projectAgentId) : null;
  return agent && !agent.isDeleted ? agent.name : CLI_RUNTIME_LABELS[thread.cliType];
}

// Cross-domain callers reach the attribution label through this repo.
export { getAuthorLabel } from "../../lib/runtimes/registry";

type ThreadSortBy = "created" | "lastActivity";

type ProjectThreadsPageArgs = {
  userId: Id<"users">;
  projectId: Id<"projects">;
  sortBy: ThreadSortBy;
  /** Restrict to done / not-done threads (the list's sections, OS-1451); omitted = one ungrouped list. */
  isDone?: boolean;
  /** The Background threads view instead of the normal list (OS-2513). */
  background?: boolean;
  paginationOpts: { cursor: string | null; numItems: number };
};

/**
 * A page of a user's non-deleted threads in a project, newest first. `isDone`
 * splits the list on parallel indexes, `background` picks the normal or the
 * Background list. Container children are excluded.
 */
export async function paginateProjectThreads(ctx: Ctx, args: ProjectThreadsPageArgs): Promise<PaginationResult<Doc<"cliThreads">>> {
  const isDone = args.isDone;
  const isBackground = args.background ? true : undefined;
  if (isDone !== undefined) {
    return ctx.db
      .query("cliThreads")
      .withIndex(
        args.sortBy === "created"
          ? "by_user_project_deleted_isDone_parent_background_createdAt"
          : "by_user_project_deleted_isDone_parent_background_lastActivity",
        (q) =>
          q
            .eq("userId", args.userId)
            .eq("projectId", args.projectId)
            .eq("isDeleted", false)
            .eq("statusProjection.isDone", isDone)
            .eq("parentThreadId", undefined)
            .eq("isBackground", isBackground)
      )
      .order("desc")
      .paginate(args.paginationOpts);
  }

  return ctx.db
    .query("cliThreads")
    .withIndex(
      args.sortBy === "created" ? "by_user_project_deleted_parent_background_createdAt" : "by_user_project_deleted_parent_background_lastActivity",
      (q) => q.eq("userId", args.userId).eq("projectId", args.projectId).eq("isDeleted", false).eq("parentThreadId", undefined).eq("isBackground", isBackground)
    )
    .order("desc")
    .paginate(args.paginationOpts);
}

type UserThreadsPageArgs = {
  userId: Id<"users">;
  watchStatus: CliThreadWatchStatus;
  paginationOpts: { cursor: string | null; numItems: number };
};

/** Standalone threads and containers in one Watch Tower section. */
export async function paginateUserThreadsByWatchStatus(ctx: Ctx, args: UserThreadsPageArgs): Promise<PaginationResult<Doc<"cliThreads">>> {
  return ctx.db.query("cliThreads")
    .withIndex("by_user_deleted_parent_watchTowerStatus_lastActivity", (q) =>
      q.eq("userId", args.userId).eq("isDeleted", false).eq("parentThreadId", undefined).eq("statusProjection.watchTowerStatus", args.watchStatus)
    )
    .order("desc")
    .paginate(args.paginationOpts);
}

/** Direct pagination for one project's section, optionally restricted to its owner. */
export async function paginateProjectThreadsByWatchStatus(
  ctx: Ctx,
  args: Omit<UserThreadsPageArgs, "userId"> & { projectId: Id<"projects">; userId?: Id<"users"> },
): Promise<PaginationResult<Doc<"cliThreads">>> {
  const { userId } = args;
  const query = userId !== undefined
    ? ctx.db.query("cliThreads").withIndex("by_user_project_deleted_parent_watchTowerStatus_lastActivity", (q) =>
      q.eq("userId", userId).eq("projectId", args.projectId).eq("isDeleted", false)
        .eq("parentThreadId", undefined).eq("statusProjection.watchTowerStatus", args.watchStatus))
    : ctx.db.query("cliThreads").withIndex("by_project_deleted_parent_watchTowerStatus_lastActivity", (q) =>
      q.eq("projectId", args.projectId).eq("isDeleted", false)
        .eq("parentThreadId", undefined).eq("statusProjection.watchTowerStatus", args.watchStatus));
  return query.order("desc").paginate(args.paginationOpts);
}

/** Most live Inline forks one thread may have; creation enforces it, so one read reaches them all. */
export const INLINE_FORKS_MAX = 100;

/** A thread's live Inline forks, or the one under `replyId` (docs/specs/cli-thread-fork.md#inline-forks). */
export async function listInlineForksOf(ctx: Ctx, threadId: Id<"cliThreads">, replyId?: Id<"cliMessages">): Promise<Doc<"cliThreads">[]> {
  return ctx.db
    .query("cliThreads")
    .withIndex("by_inlineForkOf_deleted_reply", (q) => {
      const live = q.eq("inlineForkOf", threadId).eq("isDeleted", false);
      return replyId ? live.eq("forkedFrom.reply.messageId", replyId) : live;
    })
    .take(INLINE_FORKS_MAX);
}

export async function hasInlineForks(ctx: Ctx, threadId: Id<"cliThreads">): Promise<boolean> {
  const fork = await ctx.db
    .query("cliThreads")
    .withIndex("by_inlineForkOf_deleted_reply", (q) => q.eq("inlineForkOf", threadId).eq("isDeleted", false))
    .first();
  return fork !== null;
}

/**
 * A user's non-deleted threads associated with a task, newest activity first.
 * Bounded by `TASK_THREADS_MAX`: no caller paginates and nothing caps threads per
 * task on write, so the read carries the ceiling for all of them (OS-636).
 */
export async function listThreadsByAssociatedTask(
  ctx: Ctx,
  args: { userId: Id<"users">; projectId: Id<"projects">; taskId: Id<"tasks"> }
): Promise<Doc<"cliThreads">[]> {
  return ctx.db
    .query("cliThreads")
    .withIndex("by_user_project_task_deleted_inline_lastActivity", (q) =>
      q.eq("userId", args.userId).eq("projectId", args.projectId).eq("associatedTaskId", args.taskId).eq("isDeleted", false).eq("inlineForkOf", undefined)
    )
    .order("desc")
    .take(TASK_THREADS_MAX);
}

/** A project's threads attached to one PR (`AttachedPullRequest.ref`), newest activity first. Every owner's: callers filter by visibility. */
export async function listThreadsByAttachedPullRequest(
  ctx: Ctx,
  args: { projectId: Id<"projects">; ref: string }
): Promise<Doc<"cliThreads">[]> {
  return ctx.db
    .query("cliThreads")
    .withIndex("by_project_attachedPullRequestRef_deleted_inline_lastActivity", (q) =>
      q.eq("projectId", args.projectId).eq("attachedPullRequest.ref", args.ref).eq("isDeleted", false).eq("inlineForkOf", undefined)
    )
    .order("desc")
    .take(TASK_THREADS_MAX);
}

/** A project's threads attached to one Issue (`AttachedIssue.ref`), newest activity first. Every owner's: callers filter by visibility. */
export async function listThreadsByAttachedIssue(
  ctx: Ctx,
  args: { projectId: Id<"projects">; ref: string }
): Promise<Doc<"cliThreads">[]> {
  return ctx.db
    .query("cliThreads")
    .withIndex("by_project_attachedIssueRef_deleted_inline_lastActivity", (q) =>
      q.eq("projectId", args.projectId).eq("attachedIssue.ref", args.ref).eq("isDeleted", false).eq("inlineForkOf", undefined)
    )
    .order("desc")
    .take(TASK_THREADS_MAX);
}

/** A project's threads attached to one artifact, newest activity first. Every owner's: callers filter by visibility. */
export async function listThreadsByAttachedArtifact(
  ctx: Ctx,
  args: { projectId: Id<"projects">; artifactId: Id<"artifacts"> }
): Promise<Doc<"cliThreads">[]> {
  return ctx.db
    .query("cliThreads")
    .withIndex("by_project_attachedArtifactId_deleted_inline_lastActivity", (q) =>
      q.eq("projectId", args.projectId).eq("attachedArtifactId", args.artifactId).eq("isDeleted", false).eq("inlineForkOf", undefined)
    )
    .order("desc")
    .take(TASK_THREADS_MAX);
}

/** Every thread of a profile, a page at a time. */
export async function paginateThreadsByProfile(ctx: Ctx, profileId: Id<"cliProfiles">, opts: { cursor: string | null; numItems: number }): Promise<PaginationResult<Doc<"cliThreads">>> {
  return ctx.db.query("cliThreads").withIndex("by_profileId_and_pathId_and_isDeleted", (q) => q.eq("profileId", profileId)).paginate(opts);
}

/**
 * The CLI worker's claim queue: threads with pending user messages, oldest
 * first. Held threads wait for the user's next send (OS-1374); containers must
 * never reach a worker (OS-1556). Both filtered in memory — the set is small.
 */
export async function listPendingThreadsByProfile(ctx: Ctx, profileId: Id<"cliProfiles">): Promise<Doc<"cliThreads">[]> {
  return (await pendingThreads(ctx, profileId).order("asc").collect()).filter(isQueuedThread);
}

/**
 * The newest of them, held and claimed ones included, so a full page tells the caller there may be more. Held threads
 * pile up at the old end, where they would hide a runnable one.
 */
export async function takePendingThreadsByProfile(ctx: Ctx, profileId: Id<"cliProfiles">, limit: number): Promise<Doc<"cliThreads">[]> {
  return pendingThreads(ctx, profileId).order("desc").take(limit);
}

function pendingThreads(ctx: Ctx, profileId: Id<"cliProfiles">) {
  return ctx.db
    .query("cliThreads")
    .withIndex("by_profile_pending_deleted_lastActivityAt", (q) =>
      q.eq("profileId", profileId).eq("hasPendingUserMessages", true).eq("isDeleted", false)
    );
}

/** The thread fields that decide whether a sleeping worker is woken for it. */
const RUNNABLE_FIELDS = ["hasPendingUserMessages", "isDeleted", "queueHeldAt", "claimedBySessionId"] as const;

function isQueuedThread(thread: Doc<"cliThreads">): boolean {
  return thread.hasPendingUserMessages && !thread.isDeleted && thread.queueHeldAt === undefined && !isContainerThread(thread);
}

/** Whether a worker could claim the thread now. */
export function isRunnableThread(thread: Doc<"cliThreads">): boolean {
  return isQueuedThread(thread) && thread.claimedBySessionId === undefined;
}

/**
 * A user's non-deleted threads in the given processing state, newest activity
 * first, capped — the desktop popover's "active" feed (OS-1237).
 */
export async function listUserThreadsByProcessingState(
  ctx: Ctx,
  args: { userId: Id<"users">; processingState: "claimed" | "streaming"; limit: number }
): Promise<Doc<"cliThreads">[]> {
  return ctx.db
    .query("cliThreads")
    .withIndex("by_user_processing_deleted_inline_lastActivity", (q) =>
      q.eq("userId", args.userId).eq("processingState", args.processingState).eq("isDeleted", false).eq("inlineForkOf", undefined)
    )
    .order("desc")
    .take(args.limit);
}

/**
 * A user's non-deleted threads with queued user messages (claimed or not),
 * newest activity first, capped. Callers dedupe against the processing-state
 * reads; the remainder is "queued, waiting for an agent" (OS-1237).
 */
export async function listUserThreadsWithPendingMessages(
  ctx: Ctx,
  args: { userId: Id<"users">; limit: number }
): Promise<Doc<"cliThreads">[]> {
  return ctx.db
    .query("cliThreads")
    .withIndex("by_user_pending_deleted_inline_lastActivity", (q) =>
      q.eq("userId", args.userId).eq("hasPendingUserMessages", true).eq("isDeleted", false).eq("inlineForkOf", undefined)
    )
    .order("desc")
    .take(args.limit);
}

/**
 * Attention-bucket threads for the desktop feed (OS-1237): idle with no pending
 * messages but still needing the user. `since` keeps months of unacknowledged
 * failures out of a "happening now" surface. Containers excluded.
 */
export async function listUserThreadsByWatchStatus(
  ctx: Ctx,
  args: { userId: Id<"users">; watchStatus: CliThreadWatchStatus; since: number; limit: number }
): Promise<Doc<"cliThreads">[]> {
  return ctx.db
    .query("cliThreads")
    .withIndex("by_user_deleted_kind_watchTowerStatus_lastActivity", (q) =>
      q
        .eq("userId", args.userId)
        .eq("isDeleted", false)
        .eq("kind", undefined)
        .eq("statusProjection.watchTowerStatus", args.watchStatus)
        .gte("lastActivityAt", args.since)
    )
    .order("desc")
    .take(args.limit);
}

/**
 * A user's pinned, non-deleted threads in a project, most recently pinned
 * first (OS-1173). Bounded by `PINNED_THREADS_MAX`: pins are user-curated and
 * few.
 */
export async function listPinnedProjectThreads(
  ctx: Ctx,
  args: { userId: Id<"users">; projectId: Id<"projects"> }
): Promise<Doc<"cliThreads">[]> {
  return ctx.db
    .query("cliThreads")
    .withIndex("by_user_project_deleted_pinned_pinnedAt", (q) =>
      q.eq("userId", args.userId).eq("projectId", args.projectId).eq("isDeleted", false).eq("isPinned", true)
    )
    .order("desc")
    .take(PINNED_THREADS_MAX);
}

/**
 * A page of a user's shared, non-deleted threads in a project, most recently
 * shared first (OS-1576). `gt("sharedAt", 0)` is the "is shared" test: Convex
 * sorts an unset optional field before every number, so the range drops
 * unshared rows without a post-filter.
 */
export async function paginateSharedProjectThreads(
  ctx: Ctx,
  args: { userId: Id<"users">; projectId: Id<"projects">; paginationOpts: PaginationOptions }
): Promise<PaginationResult<Doc<"cliThreads">>> {
  return ctx.db
    .query("cliThreads")
    .withIndex("by_user_project_deleted_sharedAt", (q) =>
      q.eq("userId", args.userId).eq("projectId", args.projectId).eq("isDeleted", false).gt("sharedAt", 0)
    )
    .order("desc")
    .paginate(args.paginationOpts);
}

/**
 * A workflow run's container row (OS-1366): among the run's few threads
 * (container + lane threads), the one with `kind` set.
 */
export async function getWorkflowRunContainer(ctx: Ctx, runId: Id<"workflowRuns">): Promise<Doc<"cliThreads"> | null> {
  const rows = await ctx.db
    .query("cliThreads")
    .withIndex("by_workflowRunId", (q) => q.eq("workflowRunId", runId))
    .collect();
  return rows.find((row) => isContainerThread(row) && !row.isDeleted) ?? null;
}

/** Live threads whose checkout is this path entry; at most `limit`. */
export async function listThreadsByProfilePath(ctx: Ctx, profileId: Id<"cliProfiles">, pathId: string, limit: number): Promise<Doc<"cliThreads">[]> {
  return ctx.db
    .query("cliThreads")
    .withIndex("by_profileId_and_pathId_and_isDeleted", (q) => q.eq("profileId", profileId).eq("pathId", pathId).eq("isDeleted", false))
    .take(limit);
}

/** Every thread currently claimed by a session (deleted ones included — caller filters). */
export async function listThreadsClaimedBySession(ctx: Ctx, sessionId: Id<"cliSessions">): Promise<Doc<"cliThreads">[]> {
  return ctx.db
    .query("cliThreads")
    .withIndex("by_claimedBySessionId", (q) => q.eq("claimedBySessionId", sessionId))
    .collect();
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/**
 * Bring the thread's `cliThreadAccess` row in line with the thread, writing only
 * on a difference: an identical write would still re-run its readers.
 */
export async function syncThreadAccess(ctx: MutationCtx, threadId: Id<"cliThreads">): Promise<void> {
  const thread = await ctx.db.get("cliThreads", threadId);
  if (!thread) {
    return;
  }
  const next = toThreadAccessRow(thread);
  const row = await getThreadAccessRow(ctx, threadId);
  if (!row) {
    await ctx.db.insert("cliThreadAccess", next);
  } else if (THREAD_ACCESS_FIELDS.some((field) => JSON.stringify(row[field]) !== JSON.stringify(next[field]))) {
    await ctx.db.replace("cliThreadAccess", row._id, next);
  }
}

/** The one `cliThreads` patch: a patch naming an access field also syncs `cliThreadAccess`, one that moves runnability the on-demand work. */
async function patchThreadRow(ctx: MutationCtx, threadId: Id<"cliThreads">, patch: Partial<Doc<"cliThreads">>): Promise<void> {
  const before = RUNNABLE_FIELDS.some((field) => field in patch) ? await ctx.db.get("cliThreads", threadId) : null;
  await ctx.db.patch("cliThreads", threadId, patch);
  if (before) {
    if (!isRunnableThread({ ...before, ...patch })) await removeOnDemandWork(ctx, threadId);
    else if (!isRunnableThread(before)) await addOnDemandWork(ctx, threadId, before.profileId);
  }
  if (THREAD_ACCESS_FIELDS.some((field) => field in patch)) {
    await syncThreadAccess(ctx, threadId);
  }
}

type ThreadGit = NonNullable<Doc<"cliThreads">["git"]>;

/** A thread patch whose `git` part is merged into the stored object, not replaced. */
type ThreadPatch = Omit<Partial<Doc<"cliThreads">>, "git" | "statusProjection"> & {
  git?: Partial<ThreadGit>;
};

/** Clears both halves of a done mark (OS-2176). */
const CLEARED_DONE = { doneAt: undefined, isMarkedDone: undefined } satisfies ThreadPatch;

/**
 * `inCascade` marks a seam write applied to a container child inside a cascade
 * (OS-1475): it skips the per-child container re-sync — the cascade syncs once
 * at the end instead. Without it, every child write re-collects all group children:
 * O(n²) row reads, ~10k for one 100-child group, and a 50-row batch of full
 * groups would blow Convex's per-transaction read ceiling.
 */
type CascadeOpts = {
  inCascade?: boolean;
  /**
   * Force the full container recompute regardless of what the patch moved
   * (OS-1599). Membership changes need it: `childCount` and the dissolve-on-
   * last-child rule depend on the row set, not on any one child's contribution,
   * and the departing child can hand the origin role to a group child.
   */
  forceContainerRecompute?: boolean;
};

/**
 * The container denorms a single child contributes to, as seen from that child
 * alone (OS-1599). Everything `syncContainerDenorms` aggregates is a fold over
 * these per-child values, which is what lets most writes skip the group-child
 * collect — see `classifyContainerImpact`.
 */
type ChildContribution = {
  bucket: CliThreadWatchStatus;
  isUnread: boolean;
  needsAttention: boolean;
  /** Running on a live turn, as opposed to only on its watched PR's checks. */
  liveRun: boolean;
  /** It watches its pull request. */
  watched: boolean;
  lastActivityAt: number;
};

function childContribution(thread: Doc<"cliThreads">): ChildContribution {
  const bucket = deriveThreadWatchStatus(thread);
  return {
    bucket,
    isUnread: hasUnreadThreadActivity(thread),
    needsAttention: requiresThreadAttention(thread),
    liveRun: bucket === "running" && isLiveRun(thread),
    watched: thread.pullRequestWatched === true,
    lastActivityAt: thread.lastActivityAt,
  };
}

/**
 * `aggregateStatus` precedence as a rank (OS-1476, `docs/specs/thread-groups.md`):
 * higher wins, so a child's bucket can only *raise* the container's aggregate
 * without consulting group children. Mirrors `deriveContainerAggregateStatus`, which
 * stays the single source of truth for the recompute path.
 */
const AGGREGATE_RANK: Record<CliThreadAggregateStatus, number> = { idle: 0, running: 1, needs_attention: 2, failed: 3 };

function bucketAsAggregate(bucket: CliThreadWatchStatus): CliThreadAggregateStatus {
  if (bucket === "failed") {
    return "failed";
  }
  if (bucket === "waiting_input") {
    return "needs_attention";
  }
  return bucket === "running" ? "running" : "idle";
}

/**
 * How a child write can move its container's denorms (OS-1599). Every aggregate
 * is monotone in one direction, so rising-only moves (`escalate`) are provably
 * correct from the one child and patch the container directly; a term turning
 * *off* (`recompute`) needs the full group-child collect because a group child may still
 * hold the state. Claim/stream-start/interaction-set all land on `escalate`, so
 * a run's cost stops scaling with group size.
 */
type ContainerImpact =
  | { tier: "none" }
  | { tier: "escalate"; patch: ThreadPatch }
  | { tier: "recompute" };

function classifyContainerImpact(
  container: Doc<"cliThreads">,
  before: ChildContribution,
  after: ChildContribution,
  originChanged: boolean
): ContainerImpact {
  // The origin child feeds `originBranch`/`originTaskId`, which read the oldest
  // live child only — and membership changes can hand the role to a group child.
  if (originChanged || container.childWatchStatus === undefined) {
    return { tier: "recompute" };
  }
  // Any term switching off may or may not still be held by a group child.
  if (
    (before.isUnread && !after.isUnread) ||
    (before.needsAttention && !after.needsAttention) ||
    (before.liveRun && !after.liveRun) ||
    (before.watched && !after.watched) ||
    WATCH_STATUS_RANK[after.bucket] < WATCH_STATUS_RANK[before.bucket]
  ) {
    return { tier: "recompute" };
  }
  const isChecksOnly = (child: ChildContribution) => child.bucket === "running" && !child.liveRun;
  // "Only checks" can turn on from one child only when no child was Running before.
  if (
    container.workflowRunId === undefined &&
    isChecksOnly(after) &&
    !isChecksOnly(before) &&
    container.pullRequestChecksRunning !== true &&
    (container.aggregateStatus ?? "idle") !== "idle"
  ) {
    return { tier: "recompute" };
  }

  const patch: ThreadPatch = {};
  if (after.lastActivityAt > container.lastActivityAt) {
    patch.lastActivityAt = after.lastActivityAt;
  }
  if (after.isUnread && container.hasUnreadChildren !== true) {
    patch.hasUnreadChildren = true;
  }
  if (after.needsAttention && container.hasAttentionChildren !== true) {
    patch.hasAttentionChildren = true;
  }
  if (after.watched && container.pullRequestWatched !== true) {
    patch.pullRequestWatched = true;
  }
  if (after.liveRun && container.pullRequestChecksRunning === true) {
    patch.pullRequestChecksRunning = undefined;
  }
  if (container.workflowRunId === undefined && isChecksOnly(after) && (container.aggregateStatus ?? "idle") === "idle") {
    patch.pullRequestChecksRunning = true;
  }
  if (WATCH_STATUS_RANK[after.bucket] > WATCH_STATUS_RANK[container.childWatchStatus]) {
    patch.childWatchStatus = after.bucket;
  }
  const candidate = bucketAsAggregate(after.bucket);
  const stored = container.aggregateStatus ?? "idle";
  // Run containers mirror workflowRun.status (same rule as the recompute
  // fold in `syncContainerDenorms`) — a child's rise must not overwrite it.
  if (container.workflowRunId === undefined && AGGREGATE_RANK[candidate] > AGGREGATE_RANK[stored]) {
    patch.aggregateStatus = candidate;
  }
  return Object.keys(patch).length === 0 ? { tier: "none" } : { tier: "escalate", patch };
}

/**
 * Patch a thread and recompute `statusProjection` from the merged doc — every
 * write touching a derivation input must go through here, not a bare
 * `ctx.db.patch`. Also the single seam that merges partial `git` patches, since
 * Convex `patch` would replace the whole object. Container upkeep is tiered by
 * what moved (see `classifyContainerImpact`).
 */
async function patchThreadWithStatusProjection(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  patch: ThreadPatch,
  opts: CascadeOpts = {}
): Promise<void> {
  const current = await ctx.db.get("cliThreads", threadId);
  const effective = { ...patch };
  const merged = current ? { ...current, ...effective, git: { ...current.git, ...effective.git } } : undefined;
  // Background membership belongs to one live process/run. All lifecycle resets pass here,
  // and each names one of these fields, so other patches skip the stream row read.
  const namesRunField = "isDeleted" in patch || "processingState" in patch ||
    "activeAssistantMessageId" in patch || "claimedBySessionId" in patch;
  if (current && merged && namesRunField && (
    merged.isDeleted || merged.processingState !== "streaming" ||
    merged.activeAssistantMessageId !== current.activeAssistantMessageId ||
    merged.claimedBySessionId !== current.claimedBySessionId
  )) {
    await mergeThreadStreamMetadata(ctx, current, (stream) => stream.backgroundTasks ? { backgroundTasks: undefined } : undefined);
  }
  await patchThreadRow(ctx, threadId, {
    ...effective,
    ...(effective.git ? { git: { ...current?.git, ...effective.git } } : {}),
    ...(current ? { statusProjection: deriveThreadStatusProjection({ ...current, ...effective }) } : {}),
  });
  if (opts.inCascade || !current || !merged) {
    return;
  }
  const parentThreadId = current.parentThreadId;
  if (parentThreadId === undefined) {
    return;
  }
  const container = await ctx.db.get("cliThreads", parentThreadId);
  if (!container || container.isDeleted) {
    return;
  }
    // An origin change here means this child's origin-visible fields moved;
    // membership changes go through `syncContainerDenorms` directly. Pre-
    // `originThreadId` containers can't answer "is this the origin?", so any
    // origin-visible move on them recomputes (and backfills the field).
  const originVisibleMove = threadExecutionBranch(merged) !== container.originBranch || merged.associatedTaskId !== container.originTaskId;
  const originChanged = originVisibleMove && (container.originThreadId === threadId || container.originThreadId === undefined);
  const impact: ContainerImpact = opts.forceContainerRecompute
    ? { tier: "recompute" }
    : classifyContainerImpact(container, childContribution(current), childContribution(merged), originChanged);
  if (impact.tier === "none") {
    return;
  }
  if (impact.tier === "escalate") {
    await patchThreadWithStatusProjection(ctx, parentThreadId, impact.patch);
    return;
  }
  await syncContainerDenorms(ctx, parentThreadId);
}

/**
 * Full recompute of a container's denorms from `by_parentThreadId`, in the same
 * transaction as the child write (OS-1473). Used by the de-escalating tier and
 * every membership change, where a group child may still hold a dropped state. No-op
 * without a parent, so containers cannot recurse.
 *
 * Being from-scratch, it doubles as the drift self-heal for the O(1) tiers — keep
 * it reachable on membership changes and cascade tails.
 */
async function syncContainerDenorms(ctx: MutationCtx, parentThreadId: Id<"cliThreads"> | undefined): Promise<void> {
  if (parentThreadId === undefined) {
    return;
  }
  const container = await ctx.db.get("cliThreads", parentThreadId);
  if (!container || container.isDeleted) {
    return;
  }
  const children = await listGroupRows(ctx, parentThreadId);
  // A group dissolves when its last live member is removed or deleted
  // (OS-1474). Run containers never auto-delete: they exist before their lazy
  // lane threads do, and outlive them while the run is readable (OS-1366).
  if (children.length === 0 && container.workflowRunId === undefined) {
    await softDeleteThread(ctx, parentThreadId, Date.now());
    return;
  }
    // The oldest live child is the group's origin; `children` is in creation order.
  const origin = children[0];
  const next = {
    ...containerChildFields(container, children),
    // Run containers mirror workflowRun.status (written by the runs domain at
    // its own seams), never the child fold — an empty or settled child set
    // must not overwrite a running run's status.
    aggregateStatus:
      container.workflowRunId !== undefined ? container.aggregateStatus : deriveContainerAggregateStatus(children),
    // On a container: Running only because of a child's PR checks (docs/specs/pull-request-watch.md).
    pullRequestChecksRunning: container.workflowRunId === undefined && deriveContainerChecksOnly(children) ? (true as const) : undefined,
    originBranch: origin ? threadExecutionBranch(origin) : undefined,
    originTaskId: origin?.associatedTaskId,
    originThreadId: origin?._id,
  };
  // Nothing moved: skip the write so the group row's subscribers aren't
  // invalidated for an identical document (OS-1599).
  const unchanged =
    next.childCount === container.childCount &&
    next.childWatchStatus === container.childWatchStatus &&
    next.aggregateStatus === container.aggregateStatus &&
    next.pullRequestChecksRunning === container.pullRequestChecksRunning &&
    next.pullRequestWatched === container.pullRequestWatched &&
    next.hasUnreadChildren === container.hasUnreadChildren &&
    next.hasAttentionChildren === container.hasAttentionChildren &&
    next.originBranch === container.originBranch &&
    next.originTaskId === container.originTaskId &&
    next.originThreadId === container.originThreadId &&
    next.lastActivityAt === container.lastActivityAt;
  if (unchanged) {
    return;
  }
  // The last child reaching Done marks the group done, once per transition.
  const becameDone = next.childWatchStatus === "done" && container.childWatchStatus !== "done" && !isThreadDone(container);
  await patchThreadWithStatusProjection(ctx, parentThreadId, {
    ...next,
    ...(becameDone ? { doneAt: Date.now(), isMarkedDone: true } : {}),
  });
}

export type ThreadInsert = {
  userId: Id<"users">;
  projectId: Id<"projects">;
  profileId: Id<"cliProfiles">;
  pathId: string;
  path: string;
  cliType: Doc<"cliThreads">["cliType"];
  title: string;
  associatedTaskId?: Id<"tasks">;
  attachedPullRequest?: AttachedPullRequest;
  attachedIssue?: AttachedIssue;
  attachedArtifactId?: Id<"artifacts">;
  /** A Pull request checks run's head revision at launch (OS-2400). Set only here at creation. */
  pullRequestChecks?: { headSha: string };
  /** A Guide run's head revision at launch (OS-2412). Set only here at creation. */
  pullRequestGuide?: { headSha: string };
  /** The Automation that started it, and its Background thread toggle (docs/specs/automations.md#the-thread). */
  automationId?: Id<"automations">;
  /** The automation's `ruleNumber` it started from. Set only here at creation. */
  automationRule?: number;
  /** The Automations behind it (docs/specs/automations.md#the-round-limit). Set only here at creation. */
  automationRounds?: AutomationRounds;
  /** The Recurrence that started it; with `background`, a Recurring task background thread. */
  recurrenceId?: Id<"taskRecurrences">;
  background?: true;
  /** How the task association was initiated — recorded on the thread's `agentThreadWork` row, not on the thread. */
  agentWorkSource?: AgentThreadWorkSource;
  /**
   * Immutable Project agent binding + prompt snapshot (OS-1138). Set only here
   * at creation; no write helper may change or clear them afterwards.
   */
  projectAgentId?: Id<"projectAgents">;
  agentPromptSnapshot?: string;
  /** The agent's files at creation, stored beside the thread (docs/specs/agent-files.md#snapshot). */
  agentFilesSnapshot?: ThreadAgentFiles;
  worktree?: ThreadGit["worktree"];
  executionBranch?: string;
  /**
   * The creating user message's runtime selection, denormalized (OS-1454).
   * Stamped here rather than patched afterwards because a brand-new thread has
   * no metadata to merge with.
   */
  lastUsedCliSelection?: CliMessageSelection;
  /** Container this thread is born into as a group child (OS-1474). */
  parentThreadId?: Id<"cliThreads">;
  /** The thread whose reply this Inline fork shows under (OS-3069). Set only here at creation. */
  inlineForkOf?: Id<"cliThreads">;
  /** Born before its first message (OS-1920): opens `completed`, nothing for the CLI to claim yet. */
  awaitsFirstMessage?: true;
  /**
   * The thread whose agent spawned this one through MCP `create_thread`
   * (OS-1162). Set only here at creation; nothing patches it afterwards.
   * Independent of `parentThreadId` — see the schema comment.
   */
  spawnedByThreadId?: Id<"cliThreads">;
  createdByThreadId?: Id<"cliThreads">;
  /** Set here at creation; `setThreadSubscribers` changes it (docs/specs/thread-subscriptions.md). */
  subscribers?: ThreadSubscriber[];
  /** The parent run this thread was branched from (OS-1397). Set only here at creation. */
  forkedFrom?: CliThreadForkedFrom;
  /** Run + lane this thread executes for (OS-1868). Set only here at creation. */
  workflowRunId?: Id<"workflowRuns">;
  workflowLaneId?: string;
  /** The one step a Parallel-Lane one-shot serves (OS-1885) — see the schema comment. */
  workflowRunStepId?: Id<"workflowRunSteps">;
};

/**
 * Insert a freshly-created thread. Stamps the creation-constant lifecycle fields
 * (`pending`/`idle` status, pending-message flag, read/created/activity
 * timestamps from `now`, `isDeleted: false`) so callers pass only
 * the identity + content props.
 */
export async function insertCliThread(ctx: MutationCtx, thread: ThreadInsert, now: number): Promise<Id<"cliThreads">> {
  const cli = thread.lastUsedCliSelection ? mergeLastUsedCli(undefined, thread.lastUsedCliSelection) : undefined;
  const status = thread.awaitsFirstMessage ? "completed" : "pending";
  const threadId = await ctx.db.insert("cliThreads", {
    userId: thread.userId,
    projectId: thread.projectId,
    profileId: thread.profileId,
    pathId: thread.pathId,
    path: thread.path,
    cliType: thread.cliType,
    title: thread.title,
    status,
    processingState: "idle",
    statusProjection: deriveThreadStatusProjection({
      status,
      readAt: now,
      attentionAcknowledgedAt: undefined,
      lastActivityAt: now,
      inlineForkOf: thread.inlineForkOf,
    }),
    hasPendingUserMessages: !thread.awaitsFirstMessage,
    parentThreadId: thread.parentThreadId,
    inlineForkOf: thread.inlineForkOf,
    spawnedByThreadId: thread.spawnedByThreadId,
    createdByThreadId: thread.createdByThreadId,
    subscribers: thread.subscribers,
    forkedFrom: thread.forkedFrom,
    workflowRunId: thread.workflowRunId,
    workflowLaneId: thread.workflowLaneId,
    workflowRunStepId: thread.workflowRunStepId,
    associatedTaskId: thread.associatedTaskId,
    attachedPullRequest: thread.attachedPullRequest,
    attachedIssue: thread.attachedIssue,
    attachedArtifactId: thread.attachedArtifactId,
    pullRequestChecks: thread.pullRequestChecks,
    pullRequestGuide: thread.pullRequestGuide,
    // Stamped from the markers because Retry clears `pullRequestGuide` later (OS-2513).
    isBackground: thread.inlineForkOf ? "inlineFork" : thread.pullRequestGuide || thread.pullRequestChecks || thread.background ? true : undefined,
    automationId: thread.automationId,
    automationRule: thread.automationRule,
    automationRounds: thread.automationRounds,
    recurrenceId: thread.recurrenceId,
    projectAgentId: thread.projectAgentId,
    agentPromptSnapshot: thread.agentPromptSnapshot,
    ...(thread.worktree || thread.executionBranch ? {
      git: { worktree: thread.worktree, executionBranch: thread.executionBranch },
    } : {}),
    ...(cli ? { metadata: { cli } } : {}),
    readAt: now,
    createdAt: now,
    lastActivityAt: now,
    isDeleted: false,
  });
  if (thread.agentFilesSnapshot) await insertThreadAgentFiles(ctx, threadId, thread.agentFilesSnapshot);
  if (!thread.awaitsFirstMessage) await addOnDemandWork(ctx, threadId, thread.profileId);
  await syncThreadAccess(ctx, threadId);
  await syncAgentThreadWorkById(ctx, threadId, { source: thread.agentWorkSource });
  await foldInsertedChildIntoContainer(ctx, thread.parentThreadId, threadId);
  return threadId;
}

/**
 * Fold a freshly inserted child into its container in O(1) (OS-1885). A new
 * child is the newest row, so it can never take the origin role, and it only
 * *adds* state — the escalate tier's rising-only argument. Without this, a wide
 * parallel stage re-collects every sibling (agent prompt snapshots included) on
 * each of its inserts. A container without live children recomputes instead,
 * seeding the origin fields and healing `childCount`.
 */
async function foldInsertedChildIntoContainer(
  ctx: MutationCtx,
  parentThreadId: Id<"cliThreads"> | undefined,
  childId: Id<"cliThreads">
): Promise<void> {
  if (parentThreadId === undefined) {
    return;
  }
  const container = await ctx.db.get("cliThreads", parentThreadId);
  if (!container || container.isDeleted) {
    return;
  }
  const child = await ctx.db.get("cliThreads", childId);
  if (!container.childCount || container.childWatchStatus === undefined || !child) {
    await syncContainerDenorms(ctx, parentThreadId);
    return;
  }
  // A contribution that holds nothing, so classify can only escalate or no-op.
  const nothing: ChildContribution = { bucket: "done", isUnread: false, needsAttention: false, liveRun: false, watched: false, lastActivityAt: 0 };
  const impact = classifyContainerImpact(container, nothing, childContribution(child), false);
  if (impact.tier === "recompute") {
    await syncContainerDenorms(ctx, parentThreadId);
    return;
  }
  const patch: ThreadPatch = impact.tier === "escalate" ? impact.patch : {};
  patch.childCount = container.childCount + 1;
  await patchThreadWithStatusProjection(ctx, parentThreadId, patch);
}

function containerChildFields(container: Doc<"cliThreads">, children: Doc<"cliThreads">[]) {
  return {
    childWatchStatus: deriveContainerWatchStatus(children),
    childCount: children.length,
    hasUnreadChildren: children.some(hasUnreadThreadActivity),
    hasAttentionChildren: children.some(requiresThreadAttention),
    pullRequestWatched: children.some((child) => child.pullRequestWatched) ? (true as const) : undefined,
    // Keep activity monotonic when the newest child is deleted.
    lastActivityAt: Math.max(container.lastActivityAt, ...children.map((child) => child.lastActivityAt)),
  };
}

/**
 * Insert a group container, snapshotting identity — and any pin, share or
 * background placement — from its first child (OS-1474, OS-1579, OS-3060). Both follow the list row, and neither
 * index is parent-aware, so the caller clears them on the source after
 * reparenting; the share must move for the owner's link to survive group creation.
 * Containers have no lifecycle of their own: status is terminal from birth.
 */
export async function insertGroupContainer(ctx: MutationCtx, source: Doc<"cliThreads">, now: number): Promise<Id<"cliThreads">> {
  const threadId = await ctx.db.insert("cliThreads", {
    userId: source.userId,
    projectId: source.projectId,
    profileId: source.profileId,
    pathId: source.pathId,
    path: source.path,
    cliType: source.cliType,
    title: source.title,
    isPinned: source.isPinned,
    pinnedAt: source.pinnedAt,
    sharedAt: source.sharedAt,
    // The group replaces the source's list row, so it keeps its Background threads place and badge.
    isBackground: source.isBackground,
    automationId: source.automationId,
    recurrenceId: source.recurrenceId,
    kind: "group",
    status: "completed",
    processingState: "idle",
    statusProjection: deriveThreadStatusProjection({
      status: "completed",
      readAt: now,
      attentionAcknowledgedAt: undefined,
      lastActivityAt: now,
    }),
    hasPendingUserMessages: false,
    childCount: 0,
    childWatchStatus: "needs_review",
    aggregateStatus: "idle",
    readAt: now,
    createdAt: now,
    lastActivityAt: now,
    isDeleted: false,
  });
  await syncThreadAccess(ctx, threadId);
  return threadId;
}

type WorkflowRunContainerInsert = {
  userId: Id<"users">;
  projectId: Id<"projects">;
  profileId: Id<"cliProfiles">;
  pathId: string;
  path: string;
  cliType: Doc<"cliThreads">["cliType"];
  title: string;
  workflowRunId: Id<"workflowRuns">;
  /** Pre-seeds the row's task chip; lane threads take over as origin children exist. */
  originTaskId?: Id<"tasks">;
  /** Binds the run into the task's Activity/`agentThreadWork` — its only surface until lane threads exist. */
  associatedTaskId?: Id<"tasks">;
  attachedPullRequest?: AttachedPullRequest;
};

/**
 * Insert a Workflow run's container (OS-1366): a group whose `workflowRunId`
 * identifies its run. Manual children may join and leave; workflow threads
 * stay attached. `aggregateStatus` mirrors the run. Spec: docs/specs/workflows.md.
 */
export async function insertWorkflowRunContainer(ctx: MutationCtx, container: WorkflowRunContainerInsert, now: number): Promise<Id<"cliThreads">> {
  const threadId = await ctx.db.insert("cliThreads", {
    ...container,
    kind: "group",
    status: "completed",
    processingState: "idle",
    statusProjection: deriveThreadStatusProjection({
      status: "completed",
      readAt: now,
      attentionAcknowledgedAt: undefined,
      lastActivityAt: now,
    }),
    hasPendingUserMessages: false,
    childCount: 0,
    childWatchStatus: "needs_review",
    aggregateStatus: "running",
    readAt: now,
    createdAt: now,
    lastActivityAt: now,
    isDeleted: false,
  });
  await syncThreadAccess(ctx, threadId);
  await syncAgentThreadWorkById(ctx, threadId);
  return threadId;
}

/** Bind an existing group without changing its title, pin, or children. Spec: workflows.md, Start. */
export async function attachWorkflowRunToContainer(
  ctx: MutationCtx,
  containerId: Id<"cliThreads">,
  selection: Omit<WorkflowRunContainerInsert, "title" | "originTaskId">,
  now: number
): Promise<void> {
  await patchThreadWithStatusProjection(ctx, containerId, {
    ...selection,
    aggregateStatus: "running",
    ...CLEARED_DONE,
    lastActivityAt: now,
  });
  await syncAgentThreadWorkById(ctx, containerId);
}

/**
 * Mirror a Workflow run's status onto its container row (OS-1366) — the runs
 * domain's write seam for the thread-list dot. Bumps `lastActivityAt` so the
 * run resorts on status changes.
 */
export async function setContainerAggregateStatus(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  aggregateStatus: CliThreadAggregateStatus,
  now: number
): Promise<void> {
  await patchThreadWithStatusProjection(ctx, threadId, { aggregateStatus, lastActivityAt: now });
}

/**
 * Reparent a thread for group creation or removal (OS-1474), syncing both containers:
 * `patchThreadWithStatusProjection` covers the previous one (it reads the
 * pre-patch doc), the explicit call covers the new one. `undefined` unsets the
 * field, returning the thread to the flat list's `eq(parentThreadId, undefined)`
 * queries — and dissolves the old group if this was its last live member.
 */
export async function setThreadParent(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  parentThreadId: Id<"cliThreads"> | undefined
): Promise<void> {
  await patchThreadWithStatusProjection(ctx, threadId, { parentThreadId }, { forceContainerRecompute: true });
  await syncContainerDenorms(ctx, parentThreadId);
}

/**
 * A container's children in creation order — soft-deleted ones only with
 * `includeDeleted`. Callers needing both views
 * (getGroup: live tabs plus the cap's row count) should call this once with
 * `includeDeleted` and derive, not scan the index twice.
 */
export async function listGroupRows(
  ctx: Ctx,
  parentThreadId: Id<"cliThreads">,
  options?: { includeDeleted?: boolean }
): Promise<Doc<"cliThreads">[]> {
  const rows = await ctx.db
    .query("cliThreads")
    .withIndex("by_parentThreadId", (q) => q.eq("parentThreadId", parentThreadId))
    .collect();
  return options?.includeDeleted ? rows : rows.filter((child) => !child.isDeleted);
}

/**
 * All rows ever parented under a container — soft-deleted included.
 * The `MAX_GROUP_CHILDREN` cap's input (OS-1474): it bounds physical fan-out
 * under one container, so it must not use `childCount` (live members only).
 */
export async function countGroupRows(ctx: Ctx, parentThreadId: Id<"cliThreads">): Promise<number> {
  return (await listGroupRows(ctx, parentThreadId, { includeDeleted: true })).length;
}

/** Resolve the thread encoded by a checkpoint ref without trusting an arbitrary id. */
export async function getThreadByCheckpointRef(ctx: Ctx, ref: string): Promise<Doc<"cliThreads"> | null> {
  const match = /^refs\/convoy\/checkpoints\/([^/]+)\/[^/]+\/pre$/.exec(ref);
  const id = match ? ctx.db.normalizeId("cliThreads", match[1]) : null;
  return id ? getThreadById(ctx, id) : null;
}

/**
 * Repoint a thread at a different profile path entry (worktree resolution).
 * Updates the fallback path snapshot and the worktree spec together so the
 * thread never points at a path with a stale spec.
 */
export async function repointThreadPath(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  patch: {
    pathId: string;
    path: string;
    worktree: ThreadGit["worktree"];
    /** Absent leaves the stored notice; null clears it. */
    previousWorkingDirectory?: string | null;
    movedByAgent?: true;
    legacyCheckpointsUnsafe?: boolean;
    executionBranch?: string | null;
  }
): Promise<void> {
  await patchThreadWithStatusProjection(ctx, threadId, {
    pathId: patch.pathId,
    path: patch.path,
    git: {
      worktree: patch.worktree,
      ...(patch.legacyCheckpointsUnsafe ? { legacyCheckpointsUnsafe: true } : {}),
      ...(patch.previousWorkingDirectory !== undefined ? {
        previousWorkingDirectory: patch.previousWorkingDirectory ?? undefined,
        movedByAgent: patch.previousWorkingDirectory ? patch.movedByAgent : undefined,
      } : {}),
      ...(patch.executionBranch !== undefined ? { executionBranch: patch.executionBranch ?? undefined } : {}),
    },
  });
}

type MarkThreadPendingIntent = {
  now: number;
  /**
   * Whether the thread's status should flip to `pending` (the `send` path only
   * flips it when the thread was idle; an already-active thread keeps its
   * current status).
   */
  flipToPending: boolean;
  /** Associate this task with the thread, only when provided. */
  associatedTaskId?: Id<"tasks">;
  /** Set the thread's Attached pull request, only when provided. */
  attachedPullRequest?: AttachedPullRequest;
  /** Set the thread's Attached issue, only when provided. */
  attachedIssue?: AttachedIssue;
  /** Set the thread's artifact, only when provided. */
  attachedArtifactId?: Id<"artifacts">;
};

const clearProposedPlan = (stream: CliThreadStreamMetadata) =>
  stream.proposedPlan ? { proposedPlan: undefined } : undefined;

/**
 * Mark a thread as having freshly-queued user input (the `send` path). Always
 * flags `hasPendingUserMessages`, stamps `lastActivityAt`, and clears any
 * queue hold (a new send is the user's "go" signal, OS-1374); flips status to
 * `pending` only when `flipToPending` is set, and associates a task only when
 * `associatedTaskId` is provided.
 */
export async function markThreadPending(ctx: MutationCtx, threadId: Id<"cliThreads">, intent: MarkThreadPendingIntent): Promise<void> {
  const thread = await getThreadById(ctx, threadId);
  await reopenThreadForUserTurn(ctx, thread);
  if (thread) {
    await mergeThreadStreamMetadata(ctx, thread, clearProposedPlan);
  }
  await patchThreadWithStatusProjection(ctx, threadId, {
    hasPendingUserMessages: true,
    queueHeldAt: undefined,
    lastActivityAt: intent.now,
    ...(intent.flipToPending ? { status: "pending" } : {}),
    ...(intent.associatedTaskId !== undefined ? { associatedTaskId: intent.associatedTaskId } : {}),
    ...(intent.attachedPullRequest !== undefined ? { attachedPullRequest: intent.attachedPullRequest } : {}),
    ...(intent.attachedIssue !== undefined ? { attachedIssue: intent.attachedIssue } : {}),
    ...(intent.attachedArtifactId !== undefined ? { attachedArtifactId: intent.attachedArtifactId } : {}),
  });
  if (intent.associatedTaskId !== undefined) {
    await moveThreadCheckResultsToTask(ctx, threadId, intent.associatedTaskId);
  }
  await syncAgentThreadWorkById(ctx, threadId);
  await scheduleWorkflowAdvance(ctx, threadId);
}

/**
 * Recompute the pending-user-messages flag (the `consumeSteeredMessages` and
 * `removeQueued` paths). Leaves claim/streaming state alone. An empty
 * queue always clears the queue hold (nothing left to hold, OS-1374); a
 * non-empty queue keeps the current hold unless `holdQueue` explicitly sets
 * one (the edit-last rewind path holds the run's un-stamped messages).
 * An unclaimed pending thread whose queue empties settles to `completed` (OS-2311).
 */
export async function setThreadPendingUserMessages(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  hasPendingUserMessages: boolean,
  now: number,
  opts?: { holdQueue?: boolean }
): Promise<void> {
  const thread = await getThreadById(ctx, threadId);
  const settles = !hasPendingUserMessages && thread?.status === "pending" && thread.processingState === "idle";
  await patchThreadWithStatusProjection(ctx, threadId, {
    hasPendingUserMessages,
    ...(settles ? { status: "completed" } : {}),
    ...(hasPendingUserMessages ? (opts?.holdQueue === true ? { queueHeldAt: now } : {}) : { queueHeldAt: undefined }),
    lastActivityAt: now,
  });
  await syncAgentThreadWorkById(ctx, threadId);
}

type ThreadClaimPatch = {
  sessionId: Id<"cliSessions">;
  claimLeaseExpiresAt: number;
  processingState: Doc<"cliThreads">["processingState"];
  now: number;
};

/** Record a fresh claim on a thread (the `claimThread` path). */
export async function applyThreadClaim(ctx: MutationCtx, threadId: Id<"cliThreads">, patch: ThreadClaimPatch): Promise<void> {
  await patchThreadWithStatusProjection(ctx, threadId, {
    claimedBySessionId: patch.sessionId,
    processingState: patch.processingState,
    lastActivityAt: patch.now,
  });
  await extendThreadClaimLease(ctx, threadId, patch.claimLeaseExpiresAt);
}

async function getClaimLease(ctx: Ctx, threadId: Id<"cliThreads">): Promise<Doc<"cliThreadClaimLeases"> | null> {
  return ctx.db
    .query("cliThreadClaimLeases")
    .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
    .unique();
}

/** When the thread's claim lease ends, or undefined. Claim gates only: it reads the hot lease row (OS-2550). */
export async function getThreadClaimLeaseExpiresAt(ctx: Ctx, thread: Doc<"cliThreads">): Promise<number | undefined> {
  const lease = await getClaimLease(ctx, thread._id);
  return lease?.expiresAt;
}

/** Set the claim lease expiry (the `heartbeatClaim` path). Writes only the lease row, never the thread. */
export async function extendThreadClaimLease(ctx: MutationCtx, threadId: Id<"cliThreads">, expiresAt: number): Promise<void> {
  const lease = await getClaimLease(ctx, threadId);
  if (lease) {
    await ctx.db.patch("cliThreadClaimLeases", lease._id, { expiresAt });
  } else {
    await ctx.db.insert("cliThreadClaimLeases", { threadId, expiresAt });
  }
}

type ThreadStreamingPatch = {
  hasPendingUserMessages: boolean;
  activeAssistantMessageId: Id<"cliMessages">;
  streamWatchdogId: Id<"_scheduled_functions">;
  lastActivityAt: number;
};

/** Move a thread into the streaming state when a run begins. */
export async function markThreadStreaming(ctx: MutationCtx, threadId: Id<"cliThreads">, patch: ThreadStreamingPatch): Promise<void> {
  await patchThreadWithStatusProjection(ctx, threadId, {
    ...patch,
    status: "streaming",
    processingState: "streaming",
  });
  await syncAgentThreadWorkById(ctx, threadId);
}

type ThreadStreamingEndPatch = {
  /** Only successful completion may retain a ready proposal. */
  preserveProposedPlan?: boolean;
  status: Doc<"cliThreads">["status"];
  hasPendingUserMessages: boolean;
  /** Set by the fail path: hold the messages queued behind the failed run (OS-3288). */
  queueHeldAt?: number;
  processingState: Doc<"cliThreads">["processingState"];
  lastActivityAt: number;
  // Cumulative diff totals (OS-1252); the complete path passes them pre-summed.
  git?: Pick<ThreadGit, "linesAdded" | "linesRemoved">;
  /** The fail path's error, kept on a Guide the run leaves unwritten. */
  runError?: string;
};

/**
 * End an in-flight stream (the `complete`/`fail` paths): set the resulting
 * status/queue state and clear the active assistant + watchdog references so no
 * stale streaming target survives (Chat Processing invariant #3).
 */
export async function markThreadStreamEnded(ctx: MutationCtx, threadId: Id<"cliThreads">, patch: ThreadStreamingEndPatch): Promise<void> {
  const { preserveProposedPlan, runError, ...streamPatch } = patch;
  const thread = await getThreadById(ctx, threadId);
  if (thread && (!preserveProposedPlan || patch.status !== "waiting_input")) {
    await mergeThreadStreamMetadata(ctx, thread, clearProposedPlan);
  }
  // Waiting for input or queued work is not the end of a Guide run.
  if (thread && (patch.status === "completed" || patch.status === "failed")) {
    await settleGuideRun(ctx, thread, runError);
  }
  await patchThreadWithStatusProjection(ctx, threadId, {
    ...streamPatch,
    activeAssistantMessageId: undefined,
    streamWatchdogId: undefined,
  });
  await syncAgentThreadWorkById(ctx, threadId);
  await scheduleWorkflowAdvance(ctx, threadId);
}

type ThreadClaimResetPatch = {
  status: Doc<"cliThreads">["status"];
  hasPendingUserMessages: boolean;
  /**
   * Hold the surviving queue until the user's next send (Stop, OS-1374).
   * Deliberately required: `undefined` clears any existing hold, so every
   * caller must state whether it keeps (`chat.queueHeldAt`), sets, or clears
   * the hold — forgetting the field must not silently un-park a queue.
   */
  queueHeldAt: number | undefined;
  now: number;
  /** Why the run ended, for a `failed` status: kept on a Guide the run leaves unwritten. */
  runError?: string;
};

/**
 * Release a claim and clear every streaming pointer, returning the thread to
 * `idle` (Chat Processing invariant #3). The caller computes the resulting
 * `status`/`hasPendingUserMessages` and cancels the watchdog job; an empty
 * queue never stays `pending` (cli-thread-cancel-processing.md).
 */
export async function resetThreadClaim(ctx: MutationCtx, threadId: Id<"cliThreads">, patch: ThreadClaimResetPatch): Promise<void> {
  const status = patch.status === "pending" && !patch.hasPendingUserMessages ? "completed" : patch.status;
  const thread = await getThreadById(ctx, threadId);
  if (thread) {
    const keepsReady = thread.processingState !== "streaming" && patch.status === "waiting_input";
    await mergeThreadStreamMetadata(ctx, thread, (stream) =>
      keepsReady && stream.proposedPlan?.ready ? undefined : clearProposedPlan(stream));
  }
  // Stop and a lost CLI fail the run; a superseded or parked one is not failure.
  if (thread && patch.status === "failed") {
    await settleGuideRun(ctx, thread, patch.runError);
  }
  await patchThreadWithStatusProjection(ctx, threadId, {
    status,
    processingState: "idle",
    hasPendingUserMessages: patch.hasPendingUserMessages,
    queueHeldAt: patch.queueHeldAt,
    claimedBySessionId: undefined,
    activeAssistantMessageId: undefined,
    streamWatchdogId: undefined,
    lastActivityAt: patch.now,
  });
  const lease = await getClaimLease(ctx, threadId);
  if (lease) {
    await ctx.db.delete("cliThreadClaimLeases", lease._id);
  }
  await syncAgentThreadWorkById(ctx, threadId);
  await scheduleWorkflowAdvance(ctx, threadId);
}

/**
 * Requeue a thread after a message retry. Retry is an explicit "run it" signal,
 * so it clears any queue hold (OS-1374).
 *
 * Takes an id, not the caller's doc: `messages.retry` cancels pending
 * interaction requests first, and a doc read before that would re-stamp a stale
 * `waiting_input` bucket. The write seam re-reads, so it sees the cancellation.
 */
export async function requeueThreadForRetry(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  retriedMessageId: Id<"cliMessages">,
  now: number
): Promise<void> {
  const thread = await ctx.db.get("cliThreads", threadId);
  await reopenThreadForUserTurn(ctx, thread);
  await patchThreadWithStatusProjection(ctx, threadId, {
    hasPendingUserMessages: true,
    queueHeldAt: undefined,
    status: "pending",
    activeAssistantMessageId: thread?.activeAssistantMessageId === retriedMessageId ? undefined : thread?.activeAssistantMessageId,
    streamWatchdogId: undefined,
    lastActivityAt: now,
  });
  await syncAgentThreadWorkById(ctx, threadId);
  await scheduleWorkflowAdvance(ctx, threadId);
}

/**
 * A run-bound thread crossing a lifecycle seam (message queued, stream end,
 * claim reset, retry requeue, soft delete, interaction flag) re-evaluates its run. Scheduled, not inline: the engine
 * re-derives from current DB state, so this seam stays decoupled from the
 * workflows domain (docs/specs/workflows.md → Orchestration, OS-1868).
 */
// By path, not `internal.…`: importing `_generated/api` here forms a type cycle
// with `workflows/runs/core.ts` (which imports this file), and TS then drops
// `workflows` from `internal` depending on check order (TS2339 in editors).
const advanceRef = makeFunctionReference<"mutation", { runId: Id<"workflowRuns"> }>("workflows/runs/core:advance");

async function scheduleWorkflowAdvance(ctx: MutationCtx, threadId: Id<"cliThreads">): Promise<void> {
  const thread = await ctx.db.get("cliThreads", threadId);
  if (thread && thread.workflowRunId !== undefined && thread.kind === undefined) {
    await ctx.scheduler.runAfter(0, advanceRef, { runId: thread.workflowRunId });
  }
}

/** Adjust a fork's count of chunk-copy chains still scheduled (OS-1397); no-op on a non-fork. */
export async function addForkCopiesInFlight(ctx: MutationCtx, thread: Doc<"cliThreads">, delta: number): Promise<void> {
  if (!thread.forkedFrom) {
    return;
  }
  const copiesInFlight = Math.max(0, (thread.forkedFrom.copiesInFlight ?? 0) + delta);
  await patchThreadRow(ctx, thread._id, { forkedFrom: { ...thread.forkedFrom, copiesInFlight } });
}

/** Set a thread's display title (the `updateTitle` path; no activity stamp). */
export async function setThreadTitle(ctx: MutationCtx, threadId: Id<"cliThreads">, title: string): Promise<void> {
  await patchThreadRow(ctx, threadId, { title });
  await syncAgentThreadWorkById(ctx, threadId);
}

/** Attach a task to a thread after creation (OS-1713); routes through the projection so a group's `originTaskId` follows. */
export async function setThreadAssociatedTask(ctx: MutationCtx, threadId: Id<"cliThreads">, taskId: Id<"tasks">): Promise<void> {
  await patchThreadWithStatusProjection(ctx, threadId, { associatedTaskId: taskId });
  await moveThreadCheckResultsToTask(ctx, threadId, taskId);
  await syncAgentThreadWorkById(ctx, threadId);
}

/** Attach a PR to a thread after creation; attach-once is the caller's check. */
export async function setThreadAttachedPullRequest(ctx: MutationCtx, threadId: Id<"cliThreads">, pullRequest: AttachedPullRequest): Promise<void> {
  await patchThreadRow(ctx, threadId, { attachedPullRequest: pullRequest });
}

/** Attach an Issue to a thread after creation; attach-once is the caller's check. */
export async function setThreadAttachedIssue(ctx: MutationCtx, threadId: Id<"cliThreads">, issue: AttachedIssue): Promise<void> {
  await patchThreadRow(ctx, threadId, { attachedIssue: issue });
  await syncAgentThreadWorkById(ctx, threadId);
}

/** The thread's Pull request watch, null once it has none; writes only a flip, since every thread list reads this row. */
export async function setThreadPullRequestWatch(ctx: MutationCtx, thread: Doc<"cliThreads">, watch: { checksRunning: boolean } | null): Promise<void> {
  const next = { pullRequestWatched: watch ? (true as const) : undefined, pullRequestChecksRunning: watch?.checksRunning ? (true as const) : undefined };
  if (thread.pullRequestWatched === next.pullRequestWatched && thread.pullRequestChecksRunning === next.pullRequestChecksRunning) return;
  await patchThreadWithStatusProjection(ctx, thread._id, next);
}

/** Set or clear a task-less thread's own Checklist (OS-2293). */
/** A retried Guide moved to another thread; this one no longer writes it. */
export async function clearThreadPullRequestGuide(ctx: MutationCtx, threadId: Id<"cliThreads">): Promise<void> {
  await patchThreadRow(ctx, threadId, { pullRequestGuide: undefined });
}

export async function setThreadChecklist(ctx: MutationCtx, threadId: Id<"cliThreads">, checklistId: Id<"checklists"> | undefined): Promise<void> {
  await patchThreadRow(ctx, threadId, { checklistId });
}

/** Set or clear the last-known PR snapshot for the thread's branch (OS-1370), or a multi-repo folder's per-repo list (OS-2523). */
export async function setThreadPullRequest(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  patch: { pullRequest: CliThreadPullRequest | undefined; repoPullRequests?: CliThreadRepoPullRequest[] | undefined }
): Promise<void> {
  await patchThreadWithStatusProjection(ctx, threadId, { git: patch });
}

async function getStreamMetadataRow(ctx: Ctx, threadId: Id<"cliThreads">): Promise<Doc<"cliThreadStreamMetadata"> | null> {
  return ctx.db.query("cliThreadStreamMetadata").withIndex("by_threadId", (q) => q.eq("threadId", threadId)).unique();
}

/** A thread's stream-folded state (OS-2624): its row, or the legacy `metadata` until the first fold or the migration. */
export async function getThreadStreamMetadata(ctx: Ctx, thread: Doc<"cliThreads">): Promise<CliThreadStreamMetadata> {
  const row = await getStreamMetadataRow(ctx, thread._id);
  return toThreadStreamMetadata(row ?? thread.metadata);
}

/** `getThreadStreamMetadata` by id; reads the thread row only when no stream row exists. Null for a missing thread. */
export async function getThreadStreamMetadataById(ctx: Ctx, threadId: Id<"cliThreads">): Promise<CliThreadStreamMetadata | null> {
  const row = await getStreamMetadataRow(ctx, threadId);
  if (row) return toThreadStreamMetadata(row);
  const thread = await getThreadById(ctx, threadId);
  return thread ? toThreadStreamMetadata(thread.metadata) : null;
}

/**
 * Merge a patch into the thread's `cliThreadStreamMetadata` row, never the thread (OS-2624). `fold`
 * gets the current state from one lookup and returns the patch, or undefined to write nothing. An
 * undefined value clears its field. The first write inserts the row, seeded from legacy `metadata`.
 */
export async function mergeThreadStreamMetadata(
  ctx: MutationCtx,
  thread: Doc<"cliThreads">,
  fold: (current: CliThreadStreamMetadata) => Partial<CliThreadStreamMetadata> | undefined
): Promise<void> {
  const row = await getStreamMetadataRow(ctx, thread._id);
  const patch = fold(toThreadStreamMetadata(row ?? thread.metadata));
  if (!patch) return;
  if (row) {
    if (Object.keys(patch).length > 0) await ctx.db.patch("cliThreadStreamMetadata", row._id, patch);
  } else {
    await ctx.db.insert("cliThreadStreamMetadata", {
      threadId: thread._id,
      ...toThreadStreamMetadata({ ...thread.metadata, ...patch }),
    });
  }
}

/**
 * Fold a message's runtime selection into the thread's denormalized last-used
 * selection (OS-1454), so the composer's pills read the thread doc instead of
 * scanning messages. Merges into existing `metadata` so `plan` survives.
 */
export async function setThreadLastUsedCliSelection(
  ctx: MutationCtx,
  thread: Doc<"cliThreads">,
  selection: CliMessageSelection
): Promise<void> {
  const cli = mergeLastUsedCli(thread.metadata?.cli, selection);
  if (!cli) {
    return;
  }

  await patchThreadRow(ctx, thread._id, {
    metadata: { ...thread.metadata, cli },
  });
}

/** Set or clear the branch snapshot captured at execution start (OS-1247), with a multi-repo folder's per-repo state (OS-2523). */
export async function setThreadExecutionBranch(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  patch: Pick<ThreadGit, "executionBranch" | "repoBranches" | "repoPullRequests" | "pullRequest">
): Promise<void> {
  await patchThreadWithStatusProjection(ctx, threadId, { git: patch });
}

/**
 * Run a list action over a container's live children (OS-1475), then recompute
 * its denorms once; false for plain threads. Seam writes in `applyToChild` must
 * pass `inCascade: true` to skip the per-child re-sync.
 *
 * The children are collected twice on purpose: the loop needs the pre-cascade
 * snapshot, `syncContainerDenorms` the post-cascade docs.
 */
async function cascadeToChildren(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  applyToChild: (child: Doc<"cliThreads">) => Promise<void>
): Promise<boolean> {
  const thread = await ctx.db.get("cliThreads", threadId);
  if (!thread || !isContainerThread(thread)) {
    return false;
  }
  for (const child of await listGroupRows(ctx, threadId)) {
    await applyToChild(child);
  }
  await syncContainerDenorms(ctx, threadId);
  return true;
}

/** The single-row read patch — no cascade, no container logic. */
async function patchThreadRead(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  patch: { now: number; acknowledgeAttention: boolean },
  opts: CascadeOpts = {}
): Promise<void> {
  await patchThreadWithStatusProjection(
    ctx,
    threadId,
    {
      readAt: patch.now,
      ...(patch.acknowledgeAttention ? { attentionAcknowledgedAt: patch.now } : {}),
    },
    opts
  );
}

/**
 * Mark a thread read (the `markRead` path). Stamps `readAt`, and acknowledges
 * the current attention state only when `acknowledgeAttention` is set. On a
 * container, children follow first (settled ones skipped — a redundant patch
 * is a pure OCC-conflict source) and the container's own stamp lands last.
 */
export async function markThreadRead(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  patch: { now: number; acknowledgeAttention: boolean }
): Promise<void> {
  const isContainer = await cascadeToChildren(ctx, threadId, async (child) => {
    const acknowledgeAttention = patch.acknowledgeAttention && requiresThreadAttention(child);
    if (threadNeedsReadPatch(child, acknowledgeAttention)) {
      await patchThreadRead(ctx, child._id, { now: patch.now, acknowledgeAttention }, { inCascade: true });
    }
  });
  // A container never carries an attention state of its own — the acks landed
  // on the children inside the cascade.
  await patchThreadRead(ctx, threadId, {
    now: patch.now,
    acknowledgeAttention: patch.acknowledgeAttention && !isContainer,
  });
}

/**
 * Mark a thread unread, clearing the read + attention-ack + done timestamps.
 * On a container, children follow (already-cleared ones skipped) — the group
 * row's unread dot derives from the children, so a container-local clear
 * would be invisible.
 */
export async function markThreadUnread(ctx: MutationCtx, threadId: Id<"cliThreads">): Promise<void> {
  const clearRead = { readAt: undefined, attentionAcknowledgedAt: undefined, ...CLEARED_DONE };
  await cascadeToChildren(ctx, threadId, async (child) => {
    if (child.readAt !== undefined || child.attentionAcknowledgedAt !== undefined || child.doneAt !== undefined) {
      await patchThreadWithStatusProjection(ctx, child._id, clearRead, { inCascade: true });
    }
  });
  await patchThreadWithStatusProjection(ctx, threadId, clearRead);
}

/** The single-row done patch — stamps done + read, no cascade or container logic. */
async function patchThreadDone(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  patch: { now: number; acknowledgeAttention: boolean },
  opts: CascadeOpts = {}
): Promise<void> {
  await patchThreadWithStatusProjection(
    ctx,
    threadId,
    {
      doneAt: patch.now,
      isMarkedDone: true,
      readAt: patch.now,
      // Done ends the watch below, so its checks no longer hold the thread in Running.
      pullRequestChecksRunning: undefined,
      pullRequestWatched: undefined,
      ...(patch.acknowledgeAttention ? { attentionAcknowledgedAt: patch.now } : {}),
    },
    opts
  );
  // A message would undo Done, so Done ends the Pull request watch.
  await deleteWatchForThread(ctx, threadId);
}

/**
 * Explicitly mark a thread done (OS-1382). Done implies reviewed, so it also
 * stamps `readAt`. On a container, children are only marked read; their done
 * marks stay their own (docs/specs/thread-groups.md). An Inline fork has no
 * Done, and the read stamp would hide an answer its owner hasn't opened.
 */
export async function markThreadDone(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  patch: { now: number; acknowledgeAttention: boolean }
): Promise<void> {
  if ((await getThreadById(ctx, threadId))?.inlineForkOf) return;
  const isContainer = await cascadeToChildren(ctx, threadId, async (child) => {
    const acknowledgeAttention = patch.acknowledgeAttention && requiresThreadAttention(child);
    if (threadNeedsReadPatch(child, acknowledgeAttention)) {
      await patchThreadRead(ctx, child._id, { now: patch.now, acknowledgeAttention }, { inCascade: true });
    }
  });
  await patchThreadDone(ctx, threadId, {
    now: patch.now,
    acknowledgeAttention: patch.acknowledgeAttention && !isContainer,
  });
}

/** A user turn clears the done mark on the thread and its group; agent activity never does (OS-2176). */
export async function reopenThreadForUserTurn(ctx: MutationCtx, thread: Doc<"cliThreads"> | null): Promise<void> {
  if (!thread) {
    return;
  }
  if (thread.doneAt !== undefined) {
    await patchThreadWithStatusProjection(ctx, thread._id, CLEARED_DONE);
  }
  const container = thread.parentThreadId ? await ctx.db.get("cliThreads", thread.parentThreadId) : null;
  if (container && !container.isDeleted && container.doneAt !== undefined) {
    await patchThreadWithStatusProjection(ctx, container._id, CLEARED_DONE);
  }
}

/** Clear the explicit done mark, returning a finished thread to needs-review (OS-1382). A container's children keep theirs. */
export async function markThreadNotDone(ctx: MutationCtx, threadId: Id<"cliThreads">): Promise<void> {
  await patchThreadWithStatusProjection(ctx, threadId, CLEARED_DONE);
}

/**
 * Set/clear the denormalized "run parked on a pending interaction request"
 * flag (maintained by cli/interactionRequests write paths). Re-syncs the task
 * summary: the flag flips a streaming entry to `waiting_input` (OS-1287).
 */
export async function setThreadHasPendingInteraction(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  hasPendingInteraction: boolean
): Promise<void> {
  await patchThreadWithStatusProjection(ctx, threadId, { hasPendingInteraction });
  await syncAgentThreadWorkById(ctx, threadId);
  await scheduleWorkflowAdvance(ctx, threadId);
}

/**
 * Park/un-park a lane thread on its wait step (docs/specs/workflows.md → Wait
 * steps). Written by the advance itself, so no `scheduleWorkflowAdvance`.
 */
export async function setThreadWorkflowWaitParked(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  parked: boolean,
  now: number
): Promise<void> {
  await patchThreadWithStatusProjection(ctx, threadId, {
    status: parked ? "waiting_input" : "completed",
    lastActivityAt: now,
  });
  await syncAgentThreadWorkById(ctx, threadId);
}

async function getCodexUsageCursorRow(
  ctx: Ctx,
  threadId: Id<"cliThreads">
): Promise<Doc<"cliThreadCodexUsageCursors"> | null> {
  return ctx.db
    .query("cliThreadCodexUsageCursors")
    .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
    .unique();
}

/** The Codex cumulative-usage cursor (OS-1527), kept off the thread row (OS-2550). See `docs/specs/cost-tracking.md`. */
export async function getThreadCodexUsageCursor(ctx: Ctx, thread: Doc<"cliThreads">): Promise<CodexUsageCursor | undefined> {
  const row = await getCodexUsageCursorRow(ctx, thread._id);
  return row?.cursor;
}

export async function setThreadCodexUsageCursor(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  cursor: CodexUsageCursor
): Promise<void> {
  const row = await getCodexUsageCursorRow(ctx, threadId);
  if (row) {
    await ctx.db.patch("cliThreadCodexUsageCursors", row._id, { cursor });
  } else {
    await ctx.db.insert("cliThreadCodexUsageCursors", { threadId, cursor });
  }
}

/** Set or clear a thread's streaming-watchdog scheduled-job id. */
export async function setThreadWatchdog(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  streamWatchdogId: Id<"_scheduled_functions"> | undefined
): Promise<void> {
  await patchThreadRow(ctx, threadId, { streamWatchdogId });
}

/**
 * Soft delete a thread (the `remove` path). In a delete cascade the caller
 * deletes the container explicitly after the children, so `inCascade` skips
 * the per-child re-sync (which would also auto-delete the group mid-loop).
 */
export async function softDeleteThread(ctx: MutationCtx, threadId: Id<"cliThreads">, now: number, opts: CascadeOpts = {}): Promise<void> {
  const thread = await ctx.db.get("cliThreads", threadId);
  await patchThreadRow(ctx, threadId, { isDeleted: true, deletedAt: now });
  await deleteCheckResultsOwnedByThread(ctx, threadId);
  await deleteWatchForThread(ctx, threadId);
  await deletePendingScheduledMessagesForThread(ctx, threadId);
  await syncAgentThreadWorkById(ctx, threadId);
  if (!opts.inCascade) {
    await syncContainerDenorms(ctx, thread?.parentThreadId);
  }
  // Deleting a lane thread must reach the run engine like any other lifecycle
  // seam — a merely-queued step has no stream/claim seam to cross.
  await scheduleWorkflowAdvance(ctx, threadId);
}

/** Replace the thread's subscriber list; an empty list clears the field (docs/specs/thread-subscriptions.md). */
export async function setThreadSubscribers(ctx: MutationCtx, threadId: Id<"cliThreads">, subscribers: ThreadSubscriber[]): Promise<void> {
  await patchThreadRow(ctx, threadId, { subscribers: subscribers.length > 0 ? subscribers : undefined });
}

/** Failed runs in a row that end a subscription; a finished run breaks the streak, a stop leaves it. */
export const MAX_SUBSCRIPTION_FAILURES = 5;

/**
 * Count a settled run against the thread's subscriptions, in run order, next to its bus event
 * (docs/specs/thread-subscriptions.md#when-a-subscription-ends). The fifth failure stamps `endsAt` with this
 * mutation's time, which is the event's `emittedAt`: Convex freezes `Date.now()` for a mutation.
 */
export async function recordSubscriptionOutcome(ctx: MutationCtx, threadId: Id<"cliThreads">, outcome: "finished" | "failed"): Promise<void> {
  const thread = await getThreadById(ctx, threadId);
  if (!thread?.subscribers) return;
  const next = thread.subscribers.map((entry) => {
    if (entry.endsAt !== undefined) return entry;
    if (outcome === "finished") return entry.failures ? { ...entry, failures: undefined } : entry;
    const failures = (entry.failures ?? 0) + 1;
    return { ...entry, failures, ...(failures >= MAX_SUBSCRIPTION_FAILURES ? { endsAt: Date.now() } : {}) };
  });
  if (next.some((entry, index) => entry !== thread.subscribers?.[index])) await setThreadSubscribers(ctx, threadId, next);
}

/** Pin a thread to the top of the thread list (the `pin` path; OS-1173). */
export async function pinThread(ctx: MutationCtx, threadId: Id<"cliThreads">): Promise<void> {
  await patchThreadRow(ctx, threadId, { isPinned: true, pinnedAt: Date.now() });
}

/** Unpin a thread (the `unpin` path), clearing `pinnedAt`. */
export async function unpinThread(ctx: MutationCtx, threadId: Id<"cliThreads">): Promise<void> {
  await patchThreadRow(ctx, threadId, { isPinned: false, pinnedAt: undefined });
}

/**
 * Share a thread read-only with project teammates (the `share` path; OS-1574).
 * A plain patch: `sharedAt` is not a `statusProjection` derivation input, and
 * the projection seam would also re-sync container denorms for nothing.
 */
export async function shareThread(ctx: MutationCtx, threadId: Id<"cliThreads">): Promise<void> {
  await patchThreadRow(ctx, threadId, { sharedAt: Date.now() });
}

/** Stop sharing a thread (the `unshare` path), clearing `sharedAt`. */
export async function unshareThread(ctx: MutationCtx, threadId: Id<"cliThreads">): Promise<void> {
  await patchThreadRow(ctx, threadId, { sharedAt: undefined });
}

/** Execution threads include group children, but never the container itself. */
export async function paginateServiceThreads(ctx: Ctx, userId: Id<"users">, projectId: Id<"projects">, opts: { cursor: string | null; numItems: number }) {
  return ctx.db.query("cliThreads")
    .withIndex("by_userId_projectId_isDeleted_kind_inline_lastActivityAt", q => q.eq("userId", userId).eq("projectId", projectId).eq("isDeleted", false).eq("kind", undefined).eq("inlineForkOf", undefined))
    .order("desc").paginate(opts);
}
