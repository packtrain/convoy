/**
 * Stored Recurrence shapes, mirroring `apps/web/lib/tasks/recurrence/rule.ts`.
 * Shared by `schema.ts`, the tasks domain and `tasks/recurrences`.
 */
import { v, type Infer } from "convex/values";
import { RECURRENCE_UNITS } from "@/lib/tasks/recurrence/rule";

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
});

export type TaskRecurrenceSummary = Infer<typeof taskRecurrenceSummaryValidator>;

export function toTaskRecurrenceSummary(source: TaskRecurrenceSummary): TaskRecurrenceSummary {
  return { rule: source.rule, timezone: source.timezone, paused: source.paused };
}
