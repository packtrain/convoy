import type { GenericDatabaseWriter, PaginationOptions, PaginationResult, WithoutSystemFields } from "convex/server";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { DataModel, Doc, Id } from "../../_generated/dataModel";
import type { AutoArchivePosition, TaskSearchFilters } from "./validators";
import type { Status } from "@/lib/tasks/status";
import { isClosedStatus } from "@/lib/tasks/status-policy";
import { internal } from "../../_generated/api";
import { TASK_PERMANENT_DELETE_DELAY_MS } from "./constants";
import { ConvexError } from "convex/values";
import { errors } from "../errors";
import { syncNextFireAt } from "../recurrences/lib/recurrencesRepo";

type Ctx = QueryCtx | MutationCtx;

export function normalizeTaskId(ctx: Ctx, id: string): Id<"tasks"> | null {
  return ctx.db.normalizeId("tasks", id);
}

export async function getTaskById(ctx: Ctx, taskId: Id<"tasks">): Promise<Doc<"tasks"> | null> {
  return ctx.db.get("tasks", taskId);
}

export async function getActiveTaskById(ctx: Ctx, taskId: Id<"tasks">): Promise<Doc<"tasks"> | null> {
  const task = await ctx.db.get("tasks", taskId);
  if (!task || task.isDeleted) {
    return null;
  }
  return task;
}

export async function getTasksByIds(ctx: Ctx, taskIds: Id<"tasks">[]): Promise<(Doc<"tasks"> | null)[]> {
  return Promise.all(taskIds.map((taskId) => getTaskById(ctx, taskId)));
}

/** Active (non-deleted, non-archived) tasks in a List, sorted by rank via index. */
export async function listActiveTasksInList(ctx: Ctx, projectId: Id<"projects">, listKey: string): Promise<Doc<"tasks">[]> {
  return ctx.db
    .query("tasks")
    .withIndex("by_project_and_isDeleted_and_isArchived_and_listKey_and_rank", (q) =>
      q.eq("projectId", projectId).eq("isDeleted", false).eq("isArchived", false).eq("listKey", listKey)
    )
    .collect();
}

/** Active (non-deleted, non-archived) tasks in a List for one status, sorted by rank via index. */
export async function listActiveTasksInListByStatus(
  ctx: Ctx,
  projectId: Id<"projects">,
  listKey: string,
  status: Status
): Promise<Doc<"tasks">[]> {
  return ctx.db
    .query("tasks")
    .withIndex("by_project_deleted_archived_listKey_status_rank", (q) =>
      q.eq("projectId", projectId).eq("isDeleted", false).eq("isArchived", false).eq("listKey", listKey).eq("status", status)
    )
    .collect();
}

/** Archived (non-deleted) tasks for a project, newest archived first. */
export async function listArchivedTasksByProject(ctx: Ctx, projectId: Id<"projects">): Promise<Doc<"tasks">[]> {
  return ctx.db
    .query("tasks")
    .withIndex("by_project_and_isDeleted_and_isArchived_and_archivedAt", (q) =>
      q.eq("projectId", projectId).eq("isDeleted", false).eq("isArchived", true)
    )
    .order("desc")
    .collect();
}

/** Archived (non-deleted) tasks for a project and one status, newest archived first. */
export async function listArchivedTasksByProjectAndStatus(ctx: Ctx, projectId: Id<"projects">, status: Status): Promise<Doc<"tasks">[]> {
  return ctx.db
    .query("tasks")
    .withIndex("by_project_deleted_archived_status_archivedAt", (q) =>
      q.eq("projectId", projectId).eq("isDeleted", false).eq("isArchived", true).eq("status", status)
    )
    .order("desc")
    .collect();
}

/** Archived (non-deleted) tasks for a project, newest first, paginated. */
export async function paginateArchivedTasksByProject(
  ctx: Ctx,
  projectId: Id<"projects">,
  paginationOpts: PaginationOptions
): Promise<PaginationResult<Doc<"tasks">>> {
  return ctx.db
    .query("tasks")
    .withIndex("by_project_and_isDeleted_and_isArchived_and_archivedAt", (q) =>
      q.eq("projectId", projectId).eq("isDeleted", false).eq("isArchived", true)
    )
    .order("desc")
    .paginate(paginationOpts);
}

/** Non-deleted tasks closed with `status` in `[since, until)`, newest closed first. */
export async function listClosedTasks(
  ctx: Ctx,
  args: { projectId: Id<"projects">; status: Status; limit: number; since?: number; until?: number }
): Promise<Doc<"tasks">[]> {
  return ctx.db
    .query("tasks")
    .withIndex("by_project_and_isDeleted_and_status_and_closedAt", (q) => {
      // The lower bound also skips unstamped rows: `undefined` sorts below every number.
      const from = q.eq("projectId", args.projectId).eq("isDeleted", false).eq("status", args.status).gte("closedAt", args.since ?? 0);
      return args.until === undefined ? from : from.lt("closedAt", args.until);
    })
    .order("desc")
    .take(args.limit);
}

/**
 * Live top-level closed tasks whose auto-archive wait began at `cutoff` or before, longest waiting first.
 * `after` resumes behind one task without reading it or anything before it, also among equal timers.
 */
export async function* iterateAutoArchiveDueTasks(
  ctx: Ctx,
  projectId: Id<"projects">,
  cutoff: number,
  after?: AutoArchivePosition
): AsyncGenerator<Doc<"tasks">> {
  if (after) {
    // The interval grew since the last batch: nothing behind `after` is due any more.
    if (after.autoArchiveFrom > cutoff) return;
    yield* ctx.db.query("tasks").withIndex("by_project_deleted_archived_parent_autoArchiveFrom", (q) =>
      q.eq("projectId", projectId).eq("isDeleted", false).eq("isArchived", false).eq("parentId", undefined)
        .eq("autoArchiveFrom", after.autoArchiveFrom).gt("_creationTime", after.creationTime)
    );
  }
  // The lower bound also skips tasks without a timer: `undefined` sorts below every number.
  yield* ctx.db.query("tasks").withIndex("by_project_deleted_archived_parent_autoArchiveFrom", (q) => {
    const roots = q.eq("projectId", projectId).eq("isDeleted", false).eq("isArchived", false).eq("parentId", undefined);
    return (after ? roots.gt("autoArchiveFrom", after.autoArchiveFrom) : roots.gte("autoArchiveFrom", 0)).lte("autoArchiveFrom", cutoff);
  });
}

/** Active (non-deleted, non-archived) tasks for a project, newest first, paginated. */
export async function paginateRecentActiveTasksByProject(
  ctx: Ctx,
  projectId: Id<"projects">,
  paginationOpts: PaginationOptions
): Promise<PaginationResult<Doc<"tasks">>> {
  return ctx.db
    .query("tasks")
    .withIndex("by_project_and_isDeleted_and_isArchived_and_createdAt", (q) =>
      q.eq("projectId", projectId).eq("isDeleted", false).eq("isArchived", false)
    )
    .order("desc")
    .paginate(paginationOpts);
}

/** `listChildTasks` as a query, for a caller that may stop early. */
export function queryChildTasks(ctx: Ctx, parentId: Id<"tasks">) {
  return ctx.db.query("tasks").withIndex("by_parent_and_isDeleted_and_rank", (q) => q.eq("parentId", parentId).eq("isDeleted", false));
}

/** Direct, non-deleted children of a parent task, sorted by rank via index. */
export async function listChildTasks(ctx: Ctx, parentId: Id<"tasks">): Promise<Doc<"tasks">[]> {
  return queryChildTasks(ctx, parentId).collect();
}

/** First (lowest-ranked) non-deleted child of a parent, or null. */
export async function getFirstChildTaskByRank(ctx: Ctx, parentId: Id<"tasks">): Promise<Doc<"tasks"> | null> {
  return ctx.db
    .query("tasks")
    .withIndex("by_parent_and_isDeleted_and_rank", (q) => q.eq("parentId", parentId).eq("isDeleted", false))
    .first();
}

/** Last (highest-ranked) non-deleted child of a parent, or null. */
export async function getLastChildTaskByRank(ctx: Ctx, parentId: Id<"tasks">): Promise<Doc<"tasks"> | null> {
  return ctx.db
    .query("tasks")
    .withIndex("by_parent_and_isDeleted_and_rank", (q) => q.eq("parentId", parentId).eq("isDeleted", false))
    .order("desc")
    .first();
}

/**
 * The boundary root task (`parentId === undefined`) by rank for a project and
 * archive state. `order: "desc"` returns the last (highest-ranked) root,
 * `order: "asc"` the first (lowest-ranked).
 */
export async function getRootTaskAtRankBoundary(
  ctx: Ctx,
  projectId: Id<"projects">,
  opts: { isArchived: boolean; order: "asc" | "desc" }
): Promise<Doc<"tasks"> | null> {
  return ctx.db
    .query("tasks")
    .withIndex("by_project_and_isDeleted_and_isArchived_and_parentId_and_rank", (q) =>
      q.eq("projectId", projectId).eq("isDeleted", false).eq("isArchived", opts.isArchived).eq("parentId", undefined)
    )
    .order(opts.order)
    .first();
}

/** A sibling group of active tasks: a parent's children, or the roots of one List. */
export type SiblingGroup = { projectId: Id<"projects">; parentId: Id<"tasks"> | null; listKey: string | undefined };

/**
 * A sibling group's tasks by rank, optionally narrowed to ranks `lt`/`eq`/`gt` a bound.
 * The root group reads the List's rank index, so it also yields subtasks for the caller to skip.
 */
export function querySiblingsByRank(ctx: Ctx, group: SiblingGroup, range?: { op: "lt" | "eq" | "gt"; rank: string }) {
  const { parentId } = group;
  if (parentId) {
    return ctx.db.query("tasks").withIndex("by_parent_and_isDeleted_and_rank", (q) => {
      const base = q.eq("parentId", parentId).eq("isDeleted", false);
      return range ? base[range.op]("rank", range.rank) : base;
    });
  }
  return ctx.db.query("tasks").withIndex("by_project_and_isDeleted_and_isArchived_and_listKey_and_rank", (q) => {
    const base = q.eq("projectId", group.projectId).eq("isDeleted", false).eq("isArchived", false).eq("listKey", group.listKey);
    return range ? base[range.op]("rank", range.rank) : base;
  });
}

/** Last (highest-ranked) active (non-deleted, non-archived) task in a List, or null. */
export async function getLastActiveTaskInListByRank(ctx: Ctx, projectId: Id<"projects">, listKey: string): Promise<Doc<"tasks"> | null> {
  return ctx.db
    .query("tasks")
    .withIndex("by_project_and_isDeleted_and_isArchived_and_listKey_and_rank", (q) =>
      q.eq("projectId", projectId).eq("isDeleted", false).eq("isArchived", false).eq("listKey", listKey)
    )
    .order("desc")
    .first();
}

/**
 * First (lowest-ranked) active ROOT task in a List, or null.
 *
 * No index combines `listKey` and `parentId`, and the lowest-ranked row may be a
 * subtask, so `.first()` would be wrong. `for await` short-circuits on the first
 * root, reading only the leading subtasks plus that root.
 */
export async function getFirstActiveRootTaskInList(ctx: Ctx, projectId: Id<"projects">, listKey: string): Promise<Doc<"tasks"> | null> {
  for await (const task of ctx.db
    .query("tasks")
    .withIndex("by_project_and_isDeleted_and_isArchived_and_listKey_and_rank", (q) =>
      q.eq("projectId", projectId).eq("isDeleted", false).eq("isArchived", false).eq("listKey", listKey)
    )) {
    if (task.parentId === undefined) {
      return task;
    }
  }

  return null;
}

/** A single non-deleted task by its project ref number and archive state. */
export async function findTaskByRefNumber(
  ctx: Ctx,
  projectId: Id<"projects">,
  isArchived: boolean,
  refNumber: number
): Promise<Doc<"tasks"> | null> {
  return ctx.db
    .query("tasks")
    .withIndex("by_project_and_isDeleted_and_isArchived_and_refNumber", (q) =>
      q.eq("projectId", projectId).eq("isDeleted", false).eq("isArchived", isArchived).eq("refNumber", refNumber)
    )
    .unique();
}

/**
 * Full-text search over non-deleted tasks in a project via the `search_text`
 * index, applying the optional status / assignee / delegation / List filters
 * the same way the search index expects (a `null` assigneeId filter matches
 * unassigned tasks, a `null` delegatedToAgentId filter matches non-delegated
 * ones).
 */
export async function searchTasks(
  ctx: Ctx,
  params: {
    projectId: Id<"projects">;
    text: string;
    isArchived: boolean;
    filters?: TaskSearchFilters;
    listKey?: string | null;
    paginationOpts: PaginationOptions;
  }
): Promise<PaginationResult<Doc<"tasks">>> {
  return ctx.db
    .query("tasks")
    .withSearchIndex("search_text", (q) => {
      let indexedQuery = q
        .search("searchText", params.text)
        .eq("projectId", params.projectId)
        .eq("isDeleted", false)
        .eq("isArchived", params.isArchived);

      if (params.filters?.status !== undefined) {
        indexedQuery = indexedQuery.eq("status", params.filters.status);
      }
      if (params.filters?.assigneeId !== undefined) {
        indexedQuery = indexedQuery.eq("assigneeId", params.filters.assigneeId ?? undefined);
      }
      if (params.filters?.delegatedToAgentId !== undefined) {
        indexedQuery = indexedQuery.eq("delegatedToAgentId", params.filters.delegatedToAgentId ?? undefined);
      }
      if (params.listKey) {
        indexedQuery = indexedQuery.eq("listKey", params.listKey);
      }

      return indexedQuery;
    })
    .paginate(params.paginationOpts);
}

/** Hard-delete a task row. Cascade of related rows is the caller's concern. */
export async function deleteTask(ctx: MutationCtx, taskId: Id<"tasks">): Promise<void> {
  await ctx.db.delete("tasks", taskId);
}

/** The task an automation made for an item, also an archived one or one in the trash. */
export function findTaskMadeFrom(ctx: QueryCtx, { automationId, item }: NonNullable<Doc<"tasks">["madeFrom"]>) {
  return ctx.db.query("tasks").withIndex("by_madeFrom_automationId_and_madeFrom_item", (q) => q.eq("madeFrom.automationId", automationId).eq("madeFrom.item", item)).first();
}

/**
 * Canonical write chokepoint for the `tasks` table (enforced via eslint
 * `no-restricted-syntax`) so managed fields can't be forgotten: these own
 * `createdAt`/`updatedAt`/`closedAt`/`autoArchiveFrom` and default `isDeleted`/`isArchived`.
 *
 * They take a mutation context in production and still accept the raw database
 * writer used by test setup/builders.
 */
type TaskWriteDb = GenericDatabaseWriter<DataModel>;
type TaskWriteTarget = MutationCtx | TaskWriteDb;

type TaskInsertFields = Omit<WithoutSystemFields<Doc<"tasks">>, "createdAt" | "updatedAt" | "closedAt" | "autoArchiveFrom" | "isDeleted" | "isArchived"> & {
  isDeleted?: boolean;
  isArchived?: boolean;
};
type TaskPatchFields = Omit<Partial<WithoutSystemFields<Doc<"tasks">>>, "updatedAt" | "closedAt" | "autoArchiveFrom">;

/** Insert a task, stamping `createdAt`/`updatedAt` and defaulting `isDeleted`/`isArchived`. */
function getTaskWriteDb(target: TaskWriteTarget): TaskWriteDb {
  return "db" in target ? target.db : target;
}

export async function insertTask(target: TaskWriteTarget, fields: TaskInsertFields): Promise<Id<"tasks">> {
  const db = getTaskWriteDb(target);
  const now = Date.now();
  return db.insert("tasks", {
    ...fields,
    isDeleted: fields.isDeleted ?? false,
    isArchived: fields.isArchived ?? false,
    ...(isClosedStatus(fields.status) && { closedAt: now, autoArchiveFrom: now }),
    createdAt: now,
    updatedAt: now,
  });
}

/**
 * Patch a task, bumping `updatedAt` on every write. Pass `bumpUpdatedAt: false`
 * for denormalized-mirror syncs (e.g. resource counts) so background
 * lifecycle churn does not make the task look user-edited.
 */
export async function patchTask(
  target: TaskWriteTarget,
  id: Id<"tasks">,
  patch: TaskPatchFields,
  opts?: { bumpUpdatedAt?: boolean }
): Promise<void> {
  const db = getTaskWriteDb(target);
  const touchesLifecycle =
    patch.status !== undefined || patch.isDeleted !== undefined || patch.isArchived !== undefined || "parentId" in patch;
  const current = touchesLifecycle ? await db.get("tasks", id) : null;
  // A Recurring task stays top-level (docs/specs/recurring-tasks.md#recurring-task).
  if (current?.recurrence && patch.parentId !== undefined) throw new ConvexError(errors.RECURRENCE_PARENT);
  const fullPatch = { ...patch, ...resolveClosedPatch(current, patch) };
  await db.patch("tasks", id, opts?.bumpUpdatedAt === false ? fullPatch : { ...fullPatch, updatedAt: Date.now() });
  if (current?.recurrence) await syncNextFireAt(db, current, { ...current, ...patch });
}

/**
 * Stamp `closedAt` and the auto-archive timer on a status change into a closed status, clear both on reopen
 * (docs/specs/task-closed-at.md). Bringing a closed task back, or to the top level, restarts only the timer (docs/specs/task-auto-archive.md#the-timer).
 */
function resolveClosedPatch(current: Doc<"tasks"> | null, patch: TaskPatchFields): Pick<Partial<Doc<"tasks">>, "closedAt" | "autoArchiveFrom"> {
  if (patch.status !== undefined && patch.status !== current?.status) {
    const closedAt = isClosedStatus(patch.status) ? Date.now() : undefined;
    return { closedAt, autoArchiveFrom: closedAt };
  }
  if (!current || !isClosedStatus(current.status)) return {};
  const restored = (current.isArchived && patch.isArchived === false) || (current.isDeleted && patch.isDeleted === false);
  const promoted = current.parentId !== undefined && "parentId" in patch && patch.parentId === undefined;
  return restored || promoted ? { autoArchiveFrom: Date.now() } : {};
}

/**
 * Move one unit of a denormalized resource counter between two tasks (OS-1711).
 * Source is clamped at zero so retries can't go negative; neither side bumps
 * `updatedAt` (OS-882 — resource changes are recorded via activity logs).
 */
export async function transferTaskResourceCount(
  ctx: MutationCtx,
  args: {
    /** Null for a resource coming from, or going to, the project itself. */
    from: Doc<"tasks"> | null;
    to: Doc<"tasks"> | null;
    field: "artifactCount" | "attachmentCount";
  }
): Promise<void> {
  const { from, to, field } = args;
  if (from) await patchTask(ctx, from._id, { [field]: Math.max(0, (from[field] ?? 0) - 1) }, { bumpUpdatedAt: false });
  if (to) await patchTask(ctx, to._id, { [field]: (to[field] ?? 0) + 1 }, { bumpUpdatedAt: false });
}

/**
 * Soft-delete a single task and schedule its permanent deletion 30 days from
 * now. Caller is responsible for permission checks and cascading to descendants
 * (since the cascade rules differ between modes — see `remove` / `bulkRemove`).
 */
export async function softDeleteTask(ctx: MutationCtx, taskId: Id<"tasks">, userId: Id<"users">): Promise<void> {
  const scheduledId = await ctx.scheduler.runAfter(TASK_PERMANENT_DELETE_DELAY_MS, internal.tasks.core.permanentlyDelete, { taskId });

  await patchTask(ctx, taskId, {
    isDeleted: true,
    deletedAt: Date.now(),
    deletedBy: userId,
    scheduledDeletionId: scheduledId,
  });
}

/**
 * Whether any active (non-deleted, non-archived) task still lives in the List.
 * Archived tasks do not block List deletion — they keep their stale `listKey`
 * and render as a removed List (see toStructuredTaskList).
 */
export async function hasActiveTasksInList(ctx: Ctx, projectId: Id<"projects">, listKey: string): Promise<boolean> {
  const activeTask = await ctx.db
    .query("tasks")
    .withIndex("by_project_and_isDeleted_and_isArchived_and_listKey_and_rank", (q) =>
      q.eq("projectId", projectId).eq("isDeleted", false).eq("isArchived", false).eq("listKey", listKey)
    )
    .first();

  return activeTask !== null;
}
