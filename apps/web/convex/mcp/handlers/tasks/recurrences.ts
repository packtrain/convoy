import { ConvexError } from "convex/values";
import type { FunctionArgs } from "convex/server";
import { api } from "../../../_generated/api";
import type { Id } from "../../../_generated/dataModel";
import type { ActionCtx } from "../../../_generated/server";
import { canonicalTimeZone } from "@/lib/tasks/recurrence/timezone";
import { errors } from "../../../tasks/errors";
import { should, throwInvalidParams } from "../../lib/should";
import { parseRecurrenceRule, parseRecurrenceThread, type RecurrenceInput } from "../../lib/tasks/parsers";
import { projectRecurrenceDetail } from "../../lib/tasks/formatters";
import { resolveTaskIdOrRef } from "../../lib/tasks/resolution";
import type { ToolHandler } from "../context";

type SetArgs = Omit<FunctionArgs<typeof api.tasks.recurrences.core.set>, "taskId" | "apiKey">;
/** A checked `recurrence` argument, ready for one `set` or `remove` call. */
export type RecurrenceWrite = { kind: "remove" } | { kind: "set"; args: SetArgs };

const RULE_FIELDS = ["every", "at", "on", "day", "month", "timezone"] as const;

function requireTimezone(input: RecurrenceInput, stored: string | null): string {
  const timezone = input.timezone ?? stored;
  if (!timezone) throwInvalidParams("recurrence.timezone (IANA, e.g. Europe/Berlin) is required to make a task recurring");
  if (!canonicalTimeZone(timezone)) throwInvalidParams(errors.recurrenceTimezoneInvalid(timezone));
  return timezone;
}

/** A Workflow of the task's project by ID or by name, ignoring case; mirrors the CLI's `resolveWorkflowIdForTask`. */
async function resolveWorkflowId(ctx: ActionCtx, apiKey: string, projectId: Id<"projects">, value: string): Promise<Id<"workflows">> {
  const workflows = await ctx.runQuery(api.workflows.core.listByProject, { projectId, apiKey });
  const byId = workflows.find((workflow) => workflow._id === value);
  if (byId) return byId._id;
  const named = workflows.filter((workflow) => workflow.name.toLowerCase() === value.toLowerCase());
  if (named.length === 1) return named[0]._id;
  throwInvalidParams(named.length > 1 ? `Several workflows are named "${value}". Pass its ID.` : `Workflow "${value}" not found`);
}

/**
 * Checks the `recurrence` argument and merges it over the stored Recurrence, before the tool writes anything.
 * `taskId` is absent on create_task, which has nothing stored (docs/specs/recurring-tasks.md#mcp).
 */
export async function buildRecurrenceWrite(
  ctx: ActionCtx,
  apiKey: string,
  target: { projectId: Id<"projects">; taskId?: Id<"tasks">; parentId?: unknown },
  input: RecurrenceInput | null
): Promise<RecurrenceWrite> {
  if (input === null) return { kind: "remove" };
  if (target.parentId !== undefined && target.parentId !== null) throwInvalidParams(errors.RECURRENCE_SUBTASK);
  const existing = target.taskId ? await ctx.runQuery(api.tasks.recurrences.core.get, { taskId: target.taskId, apiKey }) : null;
  const ruleGiven = RULE_FIELDS.some((field) => field in input);
  const workflowId =
    typeof input.workflow === "string" ? await resolveWorkflowId(ctx, apiKey, target.projectId, input.workflow) : input.workflow;
  const thread = parseRecurrenceThread(input, existing?.thread ?? null, workflowId);
  if (input.startThread && !thread && !existing?.thread) throwInvalidParams(errors.RECURRENCE_PROFILE_REQUIRED);
  return {
    kind: "set",
    args: {
      // Pause and Resume alone leave the rule untouched, so `set` can say "This task does not repeat".
      ...(ruleGiven || (!existing && input.paused === undefined)
        ? { rule: parseRecurrenceRule(input, existing?.rule ?? null), timezone: requireTimezone(input, existing?.timezone ?? null) }
        : {}),
      ...(input.paused !== undefined ? { paused: input.paused } : {}),
      ...(input.list !== undefined ? { targetList: input.list } : {}),
      ...(input.datePrefix !== undefined ? { datePrefix: input.datePrefix } : {}),
      ...(input.backgroundThread !== undefined ? { backgroundThread: input.backgroundThread } : {}),
      ...(input.startThread !== undefined ? { startThread: input.startThread } : {}),
      ...(thread ? { thread } : {}),
    },
  };
}

/** Writes a built `recurrence` through the same `set` and `remove` the UI and CLI use. */
export async function writeRecurrence(ctx: ActionCtx, apiKey: string, taskId: Id<"tasks">, write: RecurrenceWrite): Promise<void> {
  if (write.kind === "remove") await ctx.runMutation(api.tasks.recurrences.core.remove, { taskId, apiKey });
  else await ctx.runMutation(api.tasks.recurrences.core.set, { taskId, ...write.args, apiKey });
}

/** The second of two writes failed: say what the first one left, so the agent retries the repeat alone. */
export function recurrenceWriteError(error: unknown, written: string): ConvexError<string> {
  const reason = error instanceof ConvexError && typeof error.data === "string" ? error.data : error instanceof Error ? error.message : String(error);
  return new ConvexError(`${written}, but its repeat was not set: ${reason}. Retry with update_task.`);
}

/** get_task's Recurrence on a Recurring task, and the previous Occurrence on an Occurrence. */
export async function getRecurrenceDetail(
  ctx: ActionCtx,
  apiKey: string,
  task: { _id: Id<"tasks">; recurrence?: { needsAttention?: boolean }; occurrenceOf?: { taskId: Id<"tasks"> } }
): Promise<Record<string, unknown>> {
  if (task.recurrence) {
    const recurrence = await ctx.runQuery(api.tasks.recurrences.core.get, { taskId: task._id, apiKey });
    if (!recurrence) return {};
    const flag = task.recurrence.needsAttention ? { needsAttention: true } : {};
    return { recurrence: { ...projectRecurrenceDetail(recurrence), ...flag } };
  }
  if (!task.occurrenceOf) return {};
  // Null once the repeat was removed; the kept list then is gone too.
  const recurrence = await ctx.runQuery(api.tasks.recurrences.core.get, { taskId: task.occurrenceOf.taskId, apiKey });
  const occurrences = recurrence?.occurrences ?? [];
  const index = occurrences.findIndex((occurrence) => occurrence._id === task._id);
  const previous = index === -1 ? undefined : occurrences[index + 1];
  return previous ? { previousOccurrence: { _id: previous._id, refId: previous.refId, status: previous.status, slotAt: previous.slotAt } } : {};
}

export const handleRunRecurringTask: ToolHandler = async ({ ctx, apiKey, attributionToken, args, getProjectId }) => {
  const taskId = await resolveTaskIdOrRef(ctx, apiKey, should.beString(args, "taskId"), "taskId", getProjectId);
  const profileId = should.beOptionalString(args, "profileId");
  const pathId = should.beOptionalString(args, "pathId");
  if ((profileId === undefined) !== (pathId === undefined)) throwInvalidParams("Pass profileId and pathId together");
  const target = profileId && pathId ? { profileId: profileId as Id<"cliProfiles">, pathId } : {};
  const result = await ctx.runMutation(api.tasks.recurrences.core.runNow, {
    taskId, ...target, apiKey, attributionToken,
    skipPrecheck: should.beOptionalBoolean(args, "skipPrecheck"),
    authorizedScript: should.beOptionalString(args, "authorizedScript"),
    authorizedPath: should.beOptionalString(args, "authorizedPath"),
  });
  // A gone Acting user or CLI profile, worded for the user (docs/specs/recurring-tasks.md#run-now).
  if (!result.ok) throw new ConvexError(result.message);
  if ("pending" in result) return { pending: true, requestId: result.requestId };
  return {
    occurrenceId: result.occurrenceId,
    refId: result.refId,
    ...(result.fallback ? { note: "The Create in List is gone, so the Occurrence went to the default task list." } : {}),
  };
};
