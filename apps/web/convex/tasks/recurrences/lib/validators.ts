import { v, type Infer } from "convex/values";
import type { Doc } from "../../../_generated/dataModel";
import { lastRunReturnValidator, recurrenceRuleValidator } from "../../../lib/contracts/recurrences";
import { statusValidator } from "../../../lib/contracts/validators";

/** One kept Occurrence, for the sidebar's Occurrences section and `convoy tasks occurrences`. */
export const occurrenceSummaryValidator = v.object({
  _id: v.id("tasks"),
  clientId: v.string(),
  refId: v.string(),
  name: v.string(),
  status: statusValidator,
  slotAt: v.number(),
});

export type OccurrenceSummary = Infer<typeof occurrenceSummaryValidator>;

export function toOccurrenceSummary(task: Doc<"tasks">, projectAlias: string): OccurrenceSummary {
  return {
    _id: task._id,
    clientId: task.clientId,
    refId: `${projectAlias}-${task.refNumber}`,
    name: task.name,
    status: task.status,
    slotAt: task.occurrenceOf?.slotAt ?? task.createdAt,
  };
}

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
  // Read live, so the warning shows as soon as the Acting user leaves.
  actingUser: v.object({ name: v.string(), isMember: v.boolean() }),
  // Kept Occurrences that are not archived or deleted, newest first.
  occurrences: v.array(occurrenceSummaryValidator),
  lastRun: v.union(lastRunReturnValidator, v.null()),
  skippedSinceSpawn: v.number(),
  // "Create in"; null is under the task. Ref and name are null once the List is deleted.
  targetList: v.union(v.object({ ref: v.union(v.string(), v.null()), name: v.union(v.string(), v.null()), gone: v.boolean() }), v.null()),
});

export type RecurrenceReturn = Infer<typeof recurrenceReturnValidator>;

export function toRecurrence(
  row: Doc<"taskRecurrences">,
  extra: Pick<RecurrenceReturn, "actingUser" | "occurrences" | "lastRun" | "targetList">
): RecurrenceReturn {
  return {
    ...extra,
    _id: row._id,
    taskId: row.taskId,
    rule: row.rule,
    timezone: row.timezone,
    paused: row.paused,
    firstSlotAt: row.firstSlotAt,
    nextFireAt: row.nextFireAt ?? null,
    updatedAt: row.updatedAt,
    skippedSinceSpawn: row.skippedSinceSpawn,
  };
}
