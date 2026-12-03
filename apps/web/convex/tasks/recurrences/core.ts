import { ConvexError, v } from "convex/values";
import { mutation, query } from "../../_generated/server";
import { getAuthenticatedAccess, getOptionalAuthenticatedAccess } from "../../lib/access/auth";
import { authorizeProjectAccess, requireAuthorizedProject } from "../../lib/access/permissions";
import { ProjectPermission } from "../../../lib/authz/permissions";
import { recurrenceRuleValidator, toTaskRecurrenceSummary } from "../../lib/contracts/recurrences";
import { ensure } from "../../lib/shared/ensure";
import { firstSlotAfter, nextSlotAfter, normalizeRule, ruleError, rulesEqual } from "../../../lib/tasks/recurrence/rule";
import { canonicalTimeZone } from "../../../lib/tasks/recurrence/timezone";
import { errors } from "../errors";
import { attributionTokenArgs, verifyThreadContext } from "../../lib/access/threadContext";
import { getActiveTaskById, getTasksByIds, patchTask } from "../lib/tasksRepo";
import { getActingUserName, isActingUserMember, spawnOccurrence } from "./lib/lifecycle";
import { deleteRecurrence, getRecurrenceByTaskId, insertRecurrence, isTaskOpenForSlots, patchRecurrence } from "./lib/recurrencesRepo";
import { recurrenceReturnValidator, toOccurrenceSummary, toRecurrence } from "./lib/validators";

/** The task's Recurrence, or null for a plain task. Reactive in the sidebar, read once by the table chip's popup. */
export const get = query({
  args: { taskId: v.id("tasks"), apiKey: v.optional(v.string()) },
  returns: v.union(recurrenceReturnValidator, v.null()),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    if (!auth) return null;
    const task = await getActiveTaskById(ctx, args.taskId);
    if (!task?.recurrence) return null;
    const access = await authorizeProjectAccess(ctx, auth.principal, task.projectId, ProjectPermission.TASK_VIEW);
    if (!access) return null;
    const row = await getRecurrenceByTaskId(ctx, task._id);
    if (!row) return null;
    const [name, isMember, tracked] = await Promise.all([
      getActingUserName(ctx, row),
      isActingUserMember(ctx, row),
      getTasksByIds(ctx, row.occurrenceIds),
    ]);
    const occurrences = tracked
      .flatMap((occurrence) => (occurrence && !occurrence.isArchived && !occurrence.isDeleted ? [toOccurrenceSummary(occurrence, access.project.alias)] : []))
      .reverse();
    return toRecurrence(row, { actingUser: { name, isMember }, occurrences });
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
    ensure(task.occurrenceOf).isNull(errors.RECURRENCE_OCCURRENCE);

    const existing = await getRecurrenceByTaskId(ctx, task._id);
    // A member who saves while the Acting user is gone takes over (docs/specs/recurring-tasks.md#acting-user).
    const takesOver = existing !== null && existing.actingUserId !== user._id && !(await isActingUserMember(ctx, existing));
    if (!existing || takesOver) {
      // A Recurrence creates tasks, so acting for one needs create rights too.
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
    const nextFireAt = !paused && isTaskOpenForSlots(task) ? nextSlotAfter(rule, timezone, firstSlotAt, now) : undefined;

    if (existing) {
      await patchRecurrence(ctx, existing._id, { rule, timezone, paused, firstSlotAt, nextFireAt, ...(takesOver ? { actingUserId: user._id } : {}) });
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
    if (!copy || !rulesEqual(copy.rule, rule) || copy.timezone !== timezone || copy.paused !== paused || copy.needsAttention) {
      await patchTask(ctx, task._id, { recurrence: toTaskRecurrenceSummary({ rule, timezone, paused }) });
    }
    return null;
  },
});

/**
 * Run now: an Occurrence due now, outside the schedule (docs/specs/recurring-tasks.md#run-now).
 * A gone Acting user is returned, not thrown, so the chip's flag write commits.
 */
export const runNow = mutation({
  args: { taskId: v.id("tasks"), apiKey: v.optional(v.string()), ...attributionTokenArgs },
  returns: v.union(
    v.object({ ok: v.literal(true), occurrenceId: v.id("tasks"), refId: v.string() }),
    v.object({ ok: v.literal(false), message: v.string() })
  ),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const task = await ensure(getActiveTaskById(ctx, args.taskId)).notNull(errors.TASK_NOT_FOUND);
    const { project } = await requireAuthorizedProject(ctx, principal, task.projectId, ProjectPermission.TASK_CREATE);
    const recurrence = await ensure(getRecurrenceByTaskId(ctx, task._id)).notNull(errors.RECURRENCE_NOT_FOUND);
    ensure(isTaskOpenForSlots(task)).isTrue(errors.RECURRENCE_RUN_CLOSED);
    const copy = await ensure(task.recurrence).notNull(errors.RECURRENCE_NOT_FOUND);

    const available = await isActingUserMember(ctx, recurrence);
    if (available === Boolean(copy.needsAttention)) {
      const flag = available ? {} : { needsAttention: true };
      await patchTask(ctx, task._id, { recurrence: { ...toTaskRecurrenceSummary(copy), ...flag } }, { bumpUpdatedAt: false });
    }
    if (!available) return { ok: false as const, message: errors.recurrenceActingUserGone(await getActingUserName(ctx, recurrence)) };

    // The field means the Acting user's agent, so another caller's token is not stored (docs/specs/agent-attribution.md).
    const attribution = recurrence.actingUserId === user._id ? await verifyThreadContext(args.attributionToken, user._id) : undefined;
    const now = Date.now();
    const { occurrenceId, refNumber } = await spawnOccurrence(ctx, { project, task, recurrence, slotAt: now, dueDate: now, attribution });
    return { ok: true as const, occurrenceId, refId: `${project.alias}-${refNumber}` };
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
