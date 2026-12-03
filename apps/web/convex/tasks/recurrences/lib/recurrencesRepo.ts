import type { DataModel, Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../../_generated/server";
import type { GenericDatabaseWriter, PaginationResult, WithoutSystemFields } from "convex/server";
import { isClosedStatus } from "@/lib/tasks/status-policy";
import { nextSlotAfter } from "@/lib/tasks/recurrence/rule";

// `db` only, so `patchTask`'s raw writer can call these too.
type ReadCtx = Pick<QueryCtx, "db">;
type WriteCtx = Pick<MutationCtx, "db">;
type TaskLifecycle = Pick<Doc<"tasks">, "status" | "isArchived" | "isDeleted">;

export type RecurrenceInsertFields = Omit<WithoutSystemFields<Doc<"taskRecurrences">>, "createdAt" | "updatedAt">;
export type RecurrencePatch = Partial<Omit<RecurrenceInsertFields, "projectId" | "taskId">>;

export async function getRecurrenceByTaskId(ctx: ReadCtx, taskId: Id<"tasks">): Promise<Doc<"taskRecurrences"> | null> {
  return ctx.db
    .query("taskRecurrences")
    .withIndex("by_taskId", (q) => q.eq("taskId", taskId))
    .unique();
}

export async function getRecurrenceById(ctx: ReadCtx, id: Id<"taskRecurrences">): Promise<Doc<"taskRecurrences"> | null> {
  return ctx.db.get("taskRecurrences", id);
}

/** Recurrences whose next fire time is at or before `now`; unset ones sort first and are left out. */
export async function pageDueRecurrences(
  ctx: ReadCtx,
  now: number,
  page: { numItems: number; cursor: string | null }
): Promise<PaginationResult<Doc<"taskRecurrences">>> {
  return ctx.db
    .query("taskRecurrences")
    .withIndex("by_nextFireAt", (q) => q.gte("nextFireAt", 0).lte("nextFireAt", now))
    .paginate(page);
}

export async function insertRecurrence(ctx: MutationCtx, fields: RecurrenceInsertFields): Promise<Id<"taskRecurrences">> {
  const now = Date.now();
  return ctx.db.insert("taskRecurrences", { ...fields, createdAt: now, updatedAt: now });
}

/** Stamps `updatedAt`. */
export async function patchRecurrence(ctx: WriteCtx, id: Id<"taskRecurrences">, patch: RecurrencePatch): Promise<void> {
  await ctx.db.patch("taskRecurrences", id, { ...patch, updatedAt: Date.now() });
}

export async function deleteRecurrence(ctx: MutationCtx, id: Id<"taskRecurrences">): Promise<void> {
  await ctx.db.delete("taskRecurrences", id);
}

/** For a task's hard delete. */
export async function deleteRecurrenceByTaskId(ctx: MutationCtx, taskId: Id<"tasks">): Promise<void> {
  const row = await getRecurrenceByTaskId(ctx, taskId);
  if (row) await deleteRecurrence(ctx, row._id);
}

/** Slots fire only while the task is open, not archived and not deleted (docs/specs/recurring-tasks.md#stopping). */
export function isTaskOpenForSlots(task: TaskLifecycle): boolean {
  return !task.isArchived && !task.isDeleted && !isClosedStatus(task.status);
}

/**
 * Called by `patchTask` on a Recurring task: clears `nextFireAt` when the task stops and
 * re-arms the next future slot when it starts again. Other changes keep a due slot.
 */
export async function syncNextFireAt(db: GenericDatabaseWriter<DataModel>, before: Doc<"tasks">, after: TaskLifecycle): Promise<void> {
  const isOpen = isTaskOpenForSlots(after);
  if (isTaskOpenForSlots(before) === isOpen) return;
  const row = await getRecurrenceByTaskId({ db }, before._id);
  if (!row || row.paused) return;
  const nextFireAt = isOpen ? nextSlotAfter(row.rule, row.timezone, row.firstSlotAt, Date.now()) : undefined;
  await patchRecurrence({ db }, row._id, { nextFireAt });
}

// ponytail: reads every row of the project; add a by_projectId_and_paused index if projects hold hundreds.
export async function listRecurrencesByProject(ctx: ReadCtx, projectId: Id<"projects">): Promise<Doc<"taskRecurrences">[]> {
  return ctx.db.query("taskRecurrences").withIndex("by_projectId", (q) => q.eq("projectId", projectId)).collect();
}

/** A duplicate of a tracked Occurrence becomes the latest one (docs/specs/recurring-tasks.md#duplicating). */
export async function trackDuplicatedOccurrence(
  ctx: WriteCtx,
  sourceId: Id<"tasks">,
  recurringTaskId: Id<"tasks">,
  copyId: Id<"tasks">
): Promise<void> {
  const recurrence = await getRecurrenceByTaskId(ctx, recurringTaskId);
  if (!recurrence?.occurrenceIds.includes(sourceId)) return;
  await patchRecurrence(ctx, recurrence._id, { occurrenceIds: [...recurrence.occurrenceIds, copyId] });
}
