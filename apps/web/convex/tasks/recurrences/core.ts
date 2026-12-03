import { ConvexError, v } from "convex/values";
import { mutation, query } from "../../_generated/server";
import type { Doc } from "../../_generated/dataModel";
import { getAuthenticatedAccess, getOptionalAuthenticatedAccess } from "../../lib/access/auth";
import { authorizeProjectAccess, requireAuthorizedProject } from "../../lib/access/permissions";
import { ProjectPermission } from "../../../lib/authz/permissions";
import { recurrenceRuleValidator } from "../../lib/contracts/recurrences";
import { ensure } from "../../lib/shared/ensure";
import { isClosedStatus } from "../../../lib/tasks/status-policy";
import { firstSlotAfter, nextSlotAfter, normalizeRule, ruleError, rulesEqual } from "../../../lib/tasks/recurrence/rule";
import { canonicalTimeZone } from "../../../lib/tasks/recurrence/timezone";
import { errors } from "../errors";
import { getActiveTaskById, patchTask } from "../lib/tasksRepo";
import { deleteRecurrence, getRecurrenceByTaskId, insertRecurrence, patchRecurrence } from "./lib/recurrencesRepo";
import { recurrenceReturnValidator, toRecurrence } from "./lib/validators";

/** The task's Recurrence, or null for a plain task. Reactive in the sidebar, read once by the table chip's popup. */
export const get = query({
  args: { taskId: v.id("tasks"), apiKey: v.optional(v.string()) },
  returns: v.union(recurrenceReturnValidator, v.null()),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    if (!auth) return null;
    const task = await getActiveTaskById(ctx, args.taskId);
    if (!task?.recurrence) return null;
    if (!(await authorizeProjectAccess(ctx, auth.principal, task.projectId, ProjectPermission.TASK_VIEW))) return null;
    const row = await getRecurrenceByTaskId(ctx, task._id);
    return row ? toRecurrence(row) : null;
  },
});

/** Makes the task recurring, or edits its Recurrence; omitted fields keep their value. `paused` is Pause and Resume. */
export const set = mutation({
  args: {
    taskId: v.id("tasks"),
    rule: v.optional(recurrenceRuleValidator),
    timezone: v.optional(v.string()),
    paused: v.optional(v.boolean()),
    apiKey: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const task = await ensure(getActiveTaskById(ctx, args.taskId)).notNull(errors.TASK_NOT_FOUND);
    await requireAuthorizedProject(ctx, principal, task.projectId, ProjectPermission.TASK_UPDATE);
    ensure(task.parentId).isNull(errors.RECURRENCE_SUBTASK);

    const existing = await getRecurrenceByTaskId(ctx, task._id);
    if (!existing) {
      // A Recurrence creates tasks, so making one needs create rights too.
      await requireAuthorizedProject(ctx, principal, task.projectId, ProjectPermission.TASK_CREATE);
    }
    if (!existing && args.rule === undefined && args.timezone === undefined) throw new ConvexError(errors.RECURRENCE_NOT_FOUND);
    const givenRule = await ensure(args.rule ?? existing?.rule).notNull(errors.RECURRENCE_RULE_REQUIRED);
    const givenTimezone = await ensure(args.timezone ?? existing?.timezone).notNull(errors.RECURRENCE_RULE_REQUIRED);
    const paused = args.paused ?? existing?.paused ?? false;
    const invalidRule = ruleError(givenRule);
    if (invalidRule) throw new ConvexError(invalidRule);
    const rule = normalizeRule(givenRule);
    const timezone = await ensure(canonicalTimeZone(givenTimezone)).notNull(errors.recurrenceTimezoneInvalid(givenTimezone));

    const now = Date.now();
    const scheduleChanged = !existing || !rulesEqual(existing.rule, rule) || existing.timezone !== timezone;
    const firstSlotAt = scheduleChanged ? firstSlotAfter(rule, timezone, now) : existing.firstSlotAt;
    const nextFireAt = isLive(task, paused) ? nextSlotAfter(rule, timezone, firstSlotAt, now) : undefined;

    if (existing) {
      await patchRecurrence(ctx, existing._id, { rule, timezone, paused, firstSlotAt, nextFireAt });
    } else {
      await insertRecurrence(ctx, {
        projectId: task.projectId,
        taskId: task._id,
        rule,
        timezone,
        paused,
        actingUserId: user._id,
        firstSlotAt,
        nextFireAt,
        skippedSinceSpawn: 0,
        occurrenceIds: [],
      });
    }

    const copy = task.recurrence;
    // An unchanged copy skips the write, so the task's List query does not re-run.
    if (!copy || !rulesEqual(copy.rule, rule) || copy.timezone !== timezone || copy.paused !== paused) {
      await patchTask(ctx, task._id, { recurrence: { rule, timezone, paused } });
    }
    return null;
  },
});

/** Remove repeat: deletes the Recurrence and the task becomes a plain task. A no-op on a plain task. */
export const remove = mutation({
  args: { taskId: v.id("tasks"), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const task = await ensure(getActiveTaskById(ctx, args.taskId)).notNull(errors.TASK_NOT_FOUND);
    await requireAuthorizedProject(ctx, principal, task.projectId, ProjectPermission.TASK_UPDATE);
    const existing = await getRecurrenceByTaskId(ctx, task._id);
    if (existing) await deleteRecurrence(ctx, existing._id);
    if (task.recurrence) await patchTask(ctx, task._id, { recurrence: undefined });
    return null;
  },
});

/** The next fire time is set only while this holds (docs/specs/recurring-tasks.md#mechanism). */
function isLive(task: Doc<"tasks">, paused: boolean): boolean {
  return !paused && !task.isArchived && !isClosedStatus(task.status);
}
