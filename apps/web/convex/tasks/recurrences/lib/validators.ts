import { v, type Infer } from "convex/values";
import type { Doc } from "../../../_generated/dataModel";
import { recurrenceRuleValidator } from "../../../lib/contracts/recurrences";

/** A task's Recurrence as the sidebar, the popup and `convoy tasks get` read it. */
export const recurrenceReturnValidator = v.object({
  _id: v.id("taskRecurrences"),
  taskId: v.id("tasks"),
  rule: recurrenceRuleValidator,
  timezone: v.string(),
  paused: v.boolean(),
  firstSlotAt: v.number(),
  // Null while paused or while the task is closed or archived.
  nextFireAt: v.union(v.number(), v.null()),
  updatedAt: v.number(),
});

export type RecurrenceReturn = Infer<typeof recurrenceReturnValidator>;

export function toRecurrence(row: Doc<"taskRecurrences">): RecurrenceReturn {
  return {
    _id: row._id,
    taskId: row.taskId,
    rule: row.rule,
    timezone: row.timezone,
    paused: row.paused,
    firstSlotAt: row.firstSlotAt,
    nextFireAt: row.nextFireAt ?? null,
    updatedAt: row.updatedAt,
  };
}
