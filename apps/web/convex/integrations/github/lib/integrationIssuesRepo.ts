import type { Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../../_generated/server";
import type { PaginationOptions, PaginationResult } from "convex/server";
import { mergedStream, stream } from "convex-helpers/server/stream";
import schema from "../../../schema";
import { isSameLinkedPullRequest, type IssueState, type LinkedPullRequest, type NormalizedIssue } from "../../../lib/contracts/github";
import type { TrackedTask } from "../../../lib/contracts/github";
import { getTaskById } from "../../../tasks/lib/tasksRepo";
import { getRepositoryById } from "./integrationRepositoriesRepo";
import { listTrackedIssuesForIssue } from "./integrationTrackedIssuesRepo";
import { deleteLinksForIssue } from "./integrationIssuePullRequestsRepo";
import type { IssueWriteFields, ListOrder, ListSort } from "./validators";

type Ctx = QueryCtx | MutationCtx;

export async function getIssueByNumber(
  ctx: Ctx,
  repositoryId: Id<"integrationRepositories">,
  number: number
): Promise<Doc<"integrationIssues"> | null> {
  return ctx.db
    .query("integrationIssues")
    .withIndex("by_repositoryId_and_number", (q) => q.eq("repositoryId", repositoryId).eq("number", number))
    .unique();
}

export type IssueListOptions = {
  tab: "open" | "closed";
  sort: ListSort;
  order: ListOrder;
  /** Only rows updated at or after this (closed history's coverage). */
  updatedSince?: number;
  /** Involves: only rows this GitHub user ID opened, or is assigned to. */
  involves?: { kind: "author" | "assignee"; userId: number };
  /** Only rows carrying every one of these labels, by name, ignoring case. */
  labels?: string[];
};

/** Filtered pages stop after this many rows read, ending short with Load more (as PR lists do). */
const FILTERED_MAX_ROWS_READ = 500;

/** A list that reads rows it drops (Involves, labels, or Closed by created time under a floor), so its pages stop at the row cap. */
function isFilteredList({ involves, labels, sort, updatedSince }: IssueListOptions): boolean {
  return Boolean(involves || labels?.length) || (sort === "created" && updatedSince !== undefined);
}

function matchesFilters(row: Doc<"integrationIssues">, { involves, labels = [] }: IssueListOptions): boolean {
  const involved = !involves || (involves.kind === "author" ? row.authorId === involves.userId : row.assigneeIds.includes(involves.userId));
  const names = new Set(row.labels.map((label) => label.name.toLowerCase()));
  return involved && labels.every((label) => names.has(label.toLowerCase()));
}

/** One tab of several repositories' issues, merged in index order (one stream per repository and state). */
export async function paginateIssues(
  ctx: Ctx,
  repositoryIds: Id<"integrationRepositories">[],
  options: IssueListOptions,
  paginationOpts: PaginationOptions
): Promise<PaginationResult<Doc<"integrationIssues">>> {
  if (repositoryIds.length === 0) return { page: [], isDone: true, continueCursor: "" };
  const states: IssueState[] = options.tab === "open" ? ["open"] : ["completed", "not_planned"];
  const since = options.updatedSince;
  const streams = repositoryIds.flatMap((repositoryId) =>
    states.map((state) => {
      if (options.sort === "updated") {
        return stream(ctx.db, schema)
          .query("integrationIssues")
          .withIndex("by_repositoryId_and_state_and_providerUpdatedAt", (q) => {
            const scoped = q.eq("repositoryId", repositoryId).eq("state", state);
            return since === undefined ? scoped : scoped.gte("providerUpdatedAt", since);
          })
          .order(options.order);
      }
      const created = stream(ctx.db, schema)
        .query("integrationIssues")
        .withIndex("by_repositoryId_and_state_and_providerCreatedAt", (q) => q.eq("repositoryId", repositoryId).eq("state", state))
        .order(options.order);
      // ponytail: skips rows past the coverage by reading them, under the row cap; add a created-time cursor if that scan grows.
      return since === undefined ? created : created.filterWith(async (row) => row.providerUpdatedAt >= since);
    })
  );
  const field = options.sort === "created" ? "providerCreatedAt" : "providerUpdatedAt";
  if (!isFilteredList(options)) return mergedStream(streams, [field]).paginate(paginationOpts);
  const filtered = options.involves || options.labels?.length ? streams.map((rows) => rows.filterWith(async (row) => matchesFilters(row, options))) : streams;
  return mergedStream(filtered, [field]).paginate({ ...paginationOpts, maximumRowsRead: FILTERED_MAX_ROWS_READ });
}

/** The repository's newest stored issues, by number. */
export async function listNewestIssues(ctx: Ctx, repositoryId: Id<"integrationRepositories">, limit: number): Promise<Doc<"integrationIssues">[]> {
  return ctx.db
    .query("integrationIssues")
    .withIndex("by_repositoryId_and_number", (q) => q.eq("repositoryId", repositoryId))
    .order("desc")
    .take(limit);
}

export async function listIssuesAfterNumber(
  ctx: Ctx,
  repositoryId: Id<"integrationRepositories">,
  after: number,
  limit: number
): Promise<Doc<"integrationIssues">[]> {
  return ctx.db
    .query("integrationIssues")
    .withIndex("by_repositoryId_and_number", (q) => q.eq("repositoryId", repositoryId).gt("number", after))
    .take(limit);
}

function isUnchanged(existing: Doc<"integrationIssues">, incoming: NormalizedIssue): boolean {
  const same = (Object.keys(incoming) as (keyof NormalizedIssue)[]).every((key) => JSON.stringify(existing[key]) === JSON.stringify(incoming[key]));
  return same && JSON.stringify(syncedLabelsOf(existing)) === JSON.stringify(labelNames(incoming));
}

const labelNames = (issue: Pick<NormalizedIssue, "labels">) => issue.labels.map((label) => label.name);

/** The labels as the sync last read them; a row from before `syncedLabels` has only `labels`. */
function syncedLabelsOf(row: Doc<"integrationIssues">): string[] {
  return row.syncedLabels ?? labelNames(row);
}

/**
 * One row per repository and number. Older provider timestamps never
 * overwrite newer ones, and unchanged rows are not written. Closed issues
 * update stored rows, and are added only with `insertClosed` (once closed history started).
 * Sync never writes `trackedTasks` on an existing row; only the tracked-issue writes do.
 */
export async function upsertIssue(
  ctx: MutationCtx,
  repositoryId: Id<"integrationRepositories">,
  incoming: NormalizedIssue,
  { insertClosed }: { insertClosed: boolean }
): Promise<{ written: false } | { written: true; id: Id<"integrationIssues">; previousState: IssueState | null; previousLabels: string[] }> {
  const existing = await getIssueByNumber(ctx, repositoryId, incoming.number);
  if (!existing) {
    if (incoming.state !== "open" && !insertClosed) return { written: false };
    // A Tracked issue outlives its row, so a row stored again (closed history, a reconnect) gets its tasks back.
    const trackedTasks = await trackedTasksFor(ctx, repositoryId, incoming.number);
    const id = await ctx.db.insert("integrationIssues", {
      repositoryId,
      ...incoming,
      syncedLabels: labelNames(incoming),
      syncedAt: Date.now(),
      ...(trackedTasks.length ? { trackedTasks } : {}),
    });
    return { written: true, id, previousState: null, previousLabels: [] };
  }
  if (incoming.providerUpdatedAt < existing.providerUpdatedAt || isUnchanged(existing, incoming)) return { written: false };
  await ctx.db.patch("integrationIssues", existing._id, { ...incoming, syncedLabels: labelNames(incoming), syncedAt: Date.now() });
  return { written: true, id: existing._id, previousState: existing.state, previousLabels: syncedLabelsOf(existing) };
}

export async function getIssueById(ctx: Ctx, issueId: Id<"integrationIssues">): Promise<Doc<"integrationIssues"> | null> {
  return ctx.db.get("integrationIssues", issueId);
}

/** Every project's task for one issue, from the Tracked issue rows. */
async function trackedTasksFor(ctx: MutationCtx, repositoryId: Id<"integrationRepositories">, number: number): Promise<TrackedTask[]> {
  const repository = await getRepositoryById(ctx, repositoryId);
  const rows = repository ? await listTrackedIssuesForIssue(ctx, repository, number) : [];
  const tasks = await Promise.all(rows.map((row) => getTaskById(ctx, row.taskId)));
  return rows.flatMap((row, at) => {
    const task = tasks[at];
    return task ? [{ projectId: row.projectId, taskId: row.taskId, refNumber: task.refNumber }] : [];
  });
}

/** Mirrors a Tracked issue's task onto the stored row, or removes it (`entry` null); no row, no write. */
export async function setTrackedTask(
  ctx: MutationCtx,
  repositoryId: Id<"integrationRepositories">,
  number: number,
  taskId: Id<"tasks">,
  entry: TrackedTask | null
): Promise<void> {
  const row = await getIssueByNumber(ctx, repositoryId, number);
  if (!row) return;
  const others = (row.trackedTasks ?? []).filter((tracked) => tracked.taskId !== taskId);
  await ctx.db.patch("integrationIssues", row._id, { trackedTasks: entry ? [...others, entry] : others });
}

/** Puts `pullRequest` on the issue row's linked PRs, replacing its older snapshot; no row, or the same snapshot, no write. */
export async function setLinkedPullRequest(
  ctx: MutationCtx,
  repositoryId: Id<"integrationRepositories">,
  issueNumber: number,
  pullRequest: LinkedPullRequest
): Promise<void> {
  const row = await getIssueByNumber(ctx, repositoryId, issueNumber);
  if (!row) return;
  const linked = row.linkedPullRequests ?? [];
  const at = linked.findIndex((entry) => entry.number === pullRequest.number);
  if (at !== -1 && isSameLinkedPullRequest(linked[at], pullRequest)) return;
  const next = at === -1 ? [...linked, pullRequest] : linked.with(at, pullRequest);
  await ctx.db.patch("integrationIssues", row._id, { linkedPullRequests: next });
}

/**
 * Applies a write GitHub answered to the stored row at once; the refresh the write schedules still follows.
 * No row, no patch. An answer without a timestamp (labels) always applies.
 */
/** A write's answer, shown at once. It leaves `syncedLabels`, so the sync after it still sees a label added. */
export async function patchWrittenIssue(ctx: MutationCtx, repositoryId: Id<"integrationRepositories">, number: number, fields: IssueWriteFields) {
  const existing = await getIssueByNumber(ctx, repositoryId, number);
  if (!existing || (fields.providerUpdatedAt ?? Infinity) < existing.providerUpdatedAt) return;
  await ctx.db.patch("integrationIssues", existing._id, { ...fields, syncedLabels: syncedLabelsOf(existing) });
}

/** Returns the deleted row's state, or null when none was stored. */
export async function deleteIssue(ctx: MutationCtx, repositoryId: Id<"integrationRepositories">, number: number): Promise<IssueState | null> {
  const existing = await getIssueByNumber(ctx, repositoryId, number);
  if (!existing) return null;
  await ctx.db.delete("integrationIssues", existing._id);
  await deleteLinksForIssue(ctx, repositoryId, number);
  return existing.state;
}

/** Deletes up to `limit` of the repository's issues, and their linked PRs; returns how many issues were deleted. */
export async function deleteIssuesBatch(ctx: MutationCtx, repositoryId: Id<"integrationRepositories">, limit: number): Promise<number> {
  const rows = await ctx.db
    .query("integrationIssues")
    .withIndex("by_repositoryId_and_number", (q) => q.eq("repositoryId", repositoryId))
    .take(limit);
  for (const row of rows) {
    await ctx.db.delete("integrationIssues", row._id);
    await deleteLinksForIssue(ctx, repositoryId, row.number);
  }
  return rows.length;
}
