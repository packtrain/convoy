import { v, type Infer } from "convex/values";
import type { Doc } from "../../../_generated/dataModel";
import { lastRunReturnValidator, recurrenceRuleValidator, recurrenceThreadValidator } from "../../../lib/contracts/recurrences";
import { cliThreadStatusValidator, statusValidator } from "../../../lib/contracts/validators";

type ThreadStatus = Infer<typeof cliThreadStatusValidator>;

/** One kept Occurrence, for the sidebar's Occurrences section and `convoy tasks occurrences`. */
export const occurrenceSummaryValidator = v.object({
  _id: v.id("tasks"),
  clientId: v.string(),
  refId: v.string(),
  name: v.string(),
  status: statusValidator,
  slotAt: v.number(),
  // The newest thread the Recurrence started on it.
  threadStatus: v.optional(cliThreadStatusValidator),
});

export type OccurrenceSummary = Infer<typeof occurrenceSummaryValidator>;

export function toOccurrenceSummary(task: Doc<"tasks">, projectAlias: string, threadStatus?: ThreadStatus): OccurrenceSummary {
  return {
    _id: task._id,
    clientId: task.clientId,
    refId: `${projectAlias}-${task.refNumber}`,
    name: task.name,
    status: task.status,
    slotAt: task.occurrenceOf?.slotAt ?? task.createdAt,
    ...(threadStatus ? { threadStatus } : {}),
  };
}

/** The status of the one thread a Recurrence started on an Occurrence. A Workflow run's lane threads are not it. */
export function recurrenceThreadStatus(rows: Pick<Doc<"agentThreadWork">, "source" | "status">[]): ThreadStatus | undefined {
  return rows.find((row) => row.source === "recurrence")?.status;
}

/** A task's Recurrence as the sidebar, the popup and `convoy tasks get` read it. */
export const recurrenceReturnValidator = v.object({
  _id: v.id("taskRecurrences"),
  taskId: v.id("tasks"),
  rule: recurrenceRuleValidator,
  timezone: v.string(),
  paused: v.boolean(),
  // "inactive": a slot paused it after 60 days without a visit.
  pauseReason: v.union(v.literal("inactive"), v.null()),
  firstSlotAt: v.number(),
  // Null while paused or while the task is closed or archived.
  nextFireAt: v.union(v.number(), v.null()),
  updatedAt: v.number(),
  // Read live, so the warning shows as soon as the Acting user leaves.
  actingUser: v.object({ name: v.string(), isMember: v.boolean() }),
  // Kept Occurrences that are not archived or deleted, newest first.
  occurrences: v.array(occurrenceSummaryValidator),
  lastRun: v.union(lastRunReturnValidator, v.null()),
  recentRuns: v.optional(v.array(lastRunReturnValidator)),
  checkScript: v.optional(v.string()),
  checkTimeoutSeconds: v.optional(v.number()),
  skipReason: v.optional(v.string()),
  checkAuthorized: v.optional(v.boolean()),
  skippedSinceSpawn: v.number(),
  // "Create in"; null is under the task. Ref and name are null once the List is deleted.
  targetList: v.union(v.object({ ref: v.union(v.string(), v.null()), name: v.union(v.string(), v.null()), gone: v.boolean() }), v.null()),
  startThread: v.boolean(),
  // Occurrence names start with their slot time, e.g. "[2026-12-31 23:59] Weekly review".
  datePrefix: v.boolean(),
  // Each Occurrence's thread stays out of the thread list.
  backgroundThread: v.boolean(),
  // The stored composer, kept while the switch is off. `available` is false once its CLI profile or path is gone.
  thread: v.union(
    v.object({
      ...recurrenceThreadValidator.fields,
      profileName: v.union(v.string(), v.null()),
      path: v.union(v.string(), v.null()),
      available: v.boolean(),
      // The Workflow's pill; `gone` once it is deleted. Name is null when the row is gone too.
      workflow: v.union(v.object({ name: v.union(v.string(), v.null()), color: v.optional(v.string()), gone: v.boolean() }), v.null()),
    }),
    v.null()
  ),
  // The switch is on without a Workflow, and the task's delegated agent, which the threads run as, was deleted.
  agentGone: v.boolean(),
});

export type RecurrenceReturn = Infer<typeof recurrenceReturnValidator>;

export function toRecurrence(
  row: Doc<"taskRecurrences">,
  extra: Pick<RecurrenceReturn, "actingUser" | "occurrences" | "lastRun" | "recentRuns" | "targetList" | "thread" | "agentGone">
): RecurrenceReturn {
  return {
    ...extra,
    ...(row.checkScript ? {
      checkScript: row.checkScript,
      checkTimeoutSeconds: row.checkTimeoutSeconds,
      skipReason: row.skipReason,
      checkAuthorized: Boolean(extra.thread?.available && extra.thread.path === row.authorizedPath),
    } : {}),
    _id: row._id,
    taskId: row.taskId,
    rule: row.rule,
    timezone: row.timezone,
    paused: row.paused,
    pauseReason: row.pauseReason ?? null,
    firstSlotAt: row.firstSlotAt,
    nextFireAt: row.nextFireAt ?? null,
    updatedAt: row.updatedAt,
    skippedSinceSpawn: row.skippedSinceSpawn,
    startThread: row.startThread ?? false,
    datePrefix: row.datePrefix ?? true,
    backgroundThread: row.backgroundThread ?? false,
  };
}
