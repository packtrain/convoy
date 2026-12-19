/**
 * Stored Recurrence shapes, mirroring `apps/web/lib/tasks/recurrence/rule.ts`.
 * Shared by `schema.ts`, the tasks domain and `tasks/recurrences`.
 */
import { v, type Infer } from "convex/values";
import { RECURRENCE_UNITS } from "@/lib/tasks/recurrence/rule";
import { storedComposerValidator } from "./storedComposer";
import { attributionValidator } from "./attribution";

export const recurrenceRuleValidator = v.object({
  every: v.number(),
  unit: v.union(...RECURRENCE_UNITS.map((unit) => v.literal(unit))),
  weekdays: v.array(v.number()),
  dayOfMonth: v.number(),
  month: v.number(),
  time: v.string(),
});

/** The copy on `tasks.recurrence`, for the repeat chip and CLI output. `taskRecurrences` holds the truth. */
export const taskRecurrenceSummaryValidator = v.object({
  rule: recurrenceRuleValidator,
  timezone: v.string(),
  paused: v.boolean(),
  // Set when Run now or a slot found the Acting user gone; `set` clears it. The chip's warning.
  needsAttention: v.optional(v.boolean()),
  // "Create in" is a List, so the board keeps this task's card (docs/specs/recurring-tasks.md#where-occurrences-are-created).
  createsInList: v.optional(v.boolean()),
  hasPrecheck: v.optional(v.boolean()),
});

export type TaskRecurrenceSummary = Infer<typeof taskRecurrenceSummaryValidator>;

/** Drops `needsAttention`, which only `set` and Run now clear; callers that keep it spread it back. */
export function toTaskRecurrenceSummary(source: TaskRecurrenceSummary & { startThread?: boolean; checkScript?: string }): TaskRecurrenceSummary {
  return {
    rule: source.rule, timezone: source.timezone, paused: source.paused,
    ...(source.createsInList ? { createsInList: true } : {}),
    ...(source.hasPrecheck || (source.startThread && source.checkScript) ? { hasPrecheck: true } : {}),
  };
}

/** `tasks.occurrenceOf`: the Recurring task an Occurrence came from, and its slot. Written once at creation. */
export const occurrenceOfValidator = v.object({
  taskId: v.id("tasks"),
  slotAt: v.number(),
  // The Recurring task's ref number, for the chip in a List that has not loaded that task.
  refNumber: v.optional(v.number()),
});

export type OccurrenceOf = Infer<typeof occurrenceOfValidator>;

/** `taskRecurrences.thread`: the shared stored composer plus the Recurrence's own Workflow (docs/specs/recurring-tasks.md#thread). */
export const recurrenceThreadValidator = v.object({
  ...storedComposerValidator.fields,
  // Set: every Occurrence starts a Workflow run instead of a thread.
  workflowId: v.optional(v.id("workflows")),
});

export type RecurrenceThread = Infer<typeof recurrenceThreadValidator>;

/** Why a slot was skipped (docs/specs/recurring-tasks.md#skipped-slots). */
export const RECURRENCE_SKIP_REASONS = ["late", "previous_open", "unavailable"] as const;
export type RecurrenceSkipReason = (typeof RECURRENCE_SKIP_REASONS)[number];

/** What an `unavailable` skip found gone. Skips stored before slice 7 have none, which means the Acting user. */
export const RECURRENCE_MISSING = ["acting_user", "cli_profile", "agent", "worktree", "workflow", "workflow_invalid"] as const;
export type RecurrenceMissing = (typeof RECURRENCE_MISSING)[number];

const runFields = {
  slotAt: v.number(),
  manual: v.optional(v.boolean()),
  requestId: v.optional(v.string()),
  precheck: v.optional(v.union(v.literal("pending"), v.literal("passed"), v.literal("skipped"), v.literal("failed"), v.literal("bypassed"))),
  message: v.optional(v.string()),
  exitCode: v.optional(v.number()),
};
const createdRunValidator = v.object({ ...runFields, outcome: v.literal("created"), occurrenceId: v.id("tasks") });
const precheckRunValidator = v.object({ ...runFields, outcome: v.literal("precheck"), occurrenceId: v.optional(v.id("tasks")) });
const skippedRunValidator = v.object({
  ...runFields,
  outcome: v.literal("skipped"),
  reason: v.union(...RECURRENCE_SKIP_REASONS.map((reason) => v.literal(reason))),
  // The open Occurrence, for `previous_open`.
  occurrenceId: v.optional(v.id("tasks")),
  // What was gone, for `unavailable`.
  missing: v.optional(v.union(...RECURRENCE_MISSING.map((missing) => v.literal(missing)))),
});

/** `taskRecurrences.lastRun`: the last slot or Run now. */
export const recurrenceLastRunValidator = v.union(createdRunValidator, skippedRunValidator, precheckRunValidator);

export const recurrencePrecheckFields = {
  checkScript: v.optional(v.string()),
  checkTimeoutSeconds: v.optional(v.number()),
  skipReason: v.optional(v.string()),
  authorizedPath: v.optional(v.string()),
  recentRuns: v.optional(v.array(v.object({ run: recurrenceLastRunValidator, attribution: v.optional(attributionValidator) }))),
};

/** The Last run row: the stored run plus the Occurrence's ref, absent once that task is gone. */
export const lastRunReturnValidator = v.union(
  v.object({ ...precheckRunValidator.fields, occurrenceRefId: v.optional(v.string()) }),
  v.object({ ...createdRunValidator.fields, occurrenceRefId: v.optional(v.string()) }),
  v.object({ ...skippedRunValidator.fields, occurrenceRefId: v.optional(v.string()) })
);

export type RecurrenceLastRun = Infer<typeof recurrenceLastRunValidator>;

export type LastRunReturn = Infer<typeof lastRunReturnValidator>;
