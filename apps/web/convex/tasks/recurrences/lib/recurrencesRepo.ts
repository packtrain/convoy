import type { DataModel, Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../../_generated/server";
import type { GenericDatabaseWriter, PaginationResult, WithoutSystemFields } from "convex/server";
import { isClosedStatus } from "@/lib/tasks/status-policy";
import { nextSlotAfter } from "@/lib/tasks/recurrence/rule";
import type { RecurrenceLastRun } from "../../../lib/contracts/recurrences";
import type { Attribution } from "../../../lib/contracts/attribution";
import { errors } from "../../errors";

// `db` only, so `patchTask`'s raw writer can call these too.
type ReadCtx = Pick<QueryCtx, "db">;
type WriteCtx = Pick<MutationCtx, "db">;
type TaskLifecycle = Pick<Doc<"tasks">, "status" | "isArchived" | "isDeleted">;

export type RecurrenceInsertFields = Omit<WithoutSystemFields<Doc<"taskRecurrences">>, "createdAt" | "updatedAt">;
export type RecurrencePatch = Partial<Omit<RecurrenceInsertFields, "projectId" | "taskId">>;

type History = Pick<Doc<"taskRecurrences">, "lastRun" | "recentRuns">;

export function historyOf(row: History): NonNullable<History["recentRuns"]> {
  return row.recentRuns ?? (row.lastRun ? [{ run: row.lastRun }] : []);
}

export function recordRun(row: History, run: RecurrenceLastRun, attribution?: Attribution): History {
  const recentRuns = historyOf(row).slice();
  const index = run.requestId ? recentRuns.findIndex((entry) => entry.run.requestId === run.requestId) : -1;
  if (index === -1) recentRuns.unshift({ run, attribution });
  else recentRuns[index] = { run };
  let remaining = run.precheck === "pending" ? 10 : 9;
  const kept = recentRuns.filter((entry) => entry.run === run || entry.run.precheck === "pending" || remaining-- > 0);
  return { lastRun: kept[0].run, recentRuns: kept };
}

export function cancelPending(row: History): History {
  if (!row.recentRuns?.some(({ run }) => run.precheck === "pending")) return {};
  const recentRuns = row.recentRuns.map((entry) => entry.run.precheck !== "pending" ? entry : {
    run: { ...entry.run, precheck: "failed" as const, message: errors.RECURRENCE_CHECK_STALE },
  });
  return { recentRuns: recentRuns.slice(0, 10), lastRun: recentRuns[0].run };
}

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
  if (!row) return;
  const nextFireAt = isOpen && !row.paused ? nextSlotAfter(row.rule, row.timezone, row.firstSlotAt, Date.now()) : undefined;
  await patchRecurrence({ db }, row._id, { nextFireAt, ...cancelPending(row) });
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
