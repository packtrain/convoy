import { ConvexError, v } from "convex/values";
import { api, internal } from "../../_generated/api";
import type { Doc } from "../../_generated/dataModel";
import { internalMutation, mutation, query } from "../../_generated/server";
import { AGENT, getAuthenticatedAccess, getOptionalAuthenticatedAccess } from "../../lib/access/auth";
import { authorizeProjectAccess, requireAuthorizedProject } from "../../lib/access/permissions";
import { ProjectPermission } from "../../../lib/authz/permissions";
import { recurrenceRuleValidator, recurrenceThreadValidator, toTaskRecurrenceSummary } from "../../lib/contracts/recurrences";
import { ensure } from "../../lib/shared/ensure";
import { canApprovePrecheck } from "../../lib/prechecks";
import { validPrecheckTimeout } from "../../../lib/threads/prechecks";
import { firstSlotAfter, nextSlotAfter, normalizeRule, ruleError, rulesEqual } from "../../../lib/tasks/recurrence/rule";
import { canonicalTimeZone } from "../../../lib/tasks/recurrence/timezone";
import { errors } from "../errors";
import { attributionTokenArgs, verifyThreadContext } from "../../lib/access/threadContext";
import { getActiveTaskById, getTaskById, getTasksByIds, patchTask } from "../lib/tasksRepo";
import { getThreadById } from "../../cli/threads/lib/cliThreadsRepo";
import { getThreadTarget } from "../../cli/lib/cliProfilesRepo";
import { getPrecheck } from "../../cli/lib/cliPrechecksRepo";
import { TICK_PAGE_SIZE } from "./lib/constants";
export { finishRecurrencePrecheck, validateRecurrencePrecheck } from "./lib/lifecycle";
import {
  findUnavailable,
  getActingUserName,
  getTargetList,
  getThreadWorkflow,
  isActingUserMember,
  isDelegatedAgentGone,
  queueRecurrencePrecheck,
  pendingPrecheck,
  requireOwnThreadTarget,
  runDueSlot,
  spawnOccurrence,
  syncNeedsAttention,
} from "./lib/lifecycle";
import { DEFAULT_FALLBACK_CLI_TYPE } from "../../lib/contracts/validators";
import { listAgentThreadWorkByTask } from "../lib/agentThreadWorkRepo";
import { resolveOptionalProjectTaskList } from "../lib/lists/resolution";
import {
  deleteRecurrence,
  cancelPending,
  historyOf,
  getRecurrenceById,
  getRecurrenceByTaskId,
  insertRecurrence,
  isTaskOpenForSlots,
  pageDueRecurrences,
  patchRecurrence,
} from "./lib/recurrencesRepo";
import { recurrenceThreadStatus, recurrenceReturnValidator, toOccurrenceSummary, toRecurrence } from "./lib/validators";

/** The task's Recurrence, or null for a plain task. Reactive in the sidebar, read once by the table chip's popup. */
export const get = query({
  args: { taskId: v.id("tasks"), apiKey: v.optional(v.string()) },
  returns: v.union(recurrenceReturnValidator, v.null()),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey, AGENT);
    if (!auth) return null;
    const task = await getActiveTaskById(ctx, args.taskId);
    if (!task?.recurrence) return null;
    const access = await authorizeProjectAccess(ctx, auth.principal, task.projectId, ProjectPermission.TASK_VIEW);
    if (!access) return null;
    const row = await getRecurrenceByTaskId(ctx, task._id);
    if (!row) return null;
    const [name, isMember, tracked, target, threadTarget, workflow, agentGone] = await Promise.all([
      getActingUserName(ctx, row),
      isActingUserMember(ctx, row),
      getTasksByIds(ctx, row.occurrenceIds),
      getTargetList(ctx, row),
      row.thread ? getThreadTarget(ctx, { ...row, thread: row.thread }) : null,
      row.thread ? getThreadWorkflow(ctx, { ...row, thread: row.thread }) : null,
      row.startThread && !row.thread?.workflowId ? isDelegatedAgentGone(ctx, task) : false,
    ]);
    const kept = tracked.filter((occurrence): occurrence is Doc<"tasks"> => occurrence !== null && !occurrence.isArchived && !occurrence.isDeleted);
    // About 15 small index reads, only once a composer was stored.
    const threadStatuses = row.thread
      ? await Promise.all(kept.map(async (occurrence) => recurrenceThreadStatus(await listAgentThreadWorkByTask(ctx, task.projectId, occurrence._id))))
      : [];
    const occurrences = kept.map((occurrence, i) => toOccurrenceSummary(occurrence, access.project.alias, threadStatuses[i])).reverse();
    const recentRuns = await Promise.all(historyOf(row).map(async ({ run }) => {
      const id = run.occurrenceId;
      const occurrence = id ? tracked.find((item) => item?._id === id) ?? await getTaskById(ctx, id) : null;
      return { ...run, occurrenceRefId: occurrence ? `${access.project.alias}-${occurrence.refNumber}` : undefined };
    }));
    const lastRun = recentRuns[0] ?? null;
    const targetList = target && { ref: target.ref, name: target.name, gone: target.gone };
    const thread =
      row.thread && threadTarget
        ? {
            ...row.thread,
            profileName: threadTarget.profileName,
            path: threadTarget.path,
            available: threadTarget.available,
            workflow: workflow && { name: workflow.name, ...(workflow.color ? { color: workflow.color } : {}), gone: workflow.gone },
          }
        : null;
    return toRecurrence(row, { actingUser: { name, isMember }, occurrences, lastRun, recentRuns, targetList, thread, agentGone });
  },
});

/** Makes the task recurring, or edits its Recurrence; omitted fields keep their value. `paused` is Pause and Resume. */
export const set = mutation({
  args: {
    taskId: v.id("tasks"),
    rule: v.optional(recurrenceRuleValidator),
    timezone: v.optional(v.string()),
    paused: v.optional(v.boolean()),
    // "Create in": a List id or ref, or null for under the task.
    targetList: v.optional(v.union(v.string(), v.null())),
    // "Start a thread for every occurrence", and the composer it starts. Passing one makes the caller the Acting user.
    startThread: v.optional(v.boolean()),
    checkScript: v.optional(v.union(v.string(), v.null())),
    checkTimeoutSeconds: v.optional(v.number()),
    authorizedPath: v.optional(v.string()),
    skipReason: v.optional(v.union(v.string(), v.null())),
    thread: v.optional(recurrenceThreadValidator),
    // The composer's agent is the task's delegated agent; null clears it. Written in the same transaction.
    delegatedToAgentId: v.optional(v.union(v.id("projectAgents"), v.null())),
    // Prefix Occurrence names with their slot time.
    datePrefix: v.optional(v.boolean()),
    // Start each Occurrence's thread as a background thread.
    backgroundThread: v.optional(v.boolean()),
    apiKey: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    if (args.delegatedToAgentId !== undefined) {
      // The Assignee field's own write: validation, activity and events, without assignment automation.
      await ctx.runMutation(api.tasks.core.update, { id: args.taskId, delegatedToAgentId: args.delegatedToAgentId, apiKey: args.apiKey });
    }
    const task = await ensure(getActiveTaskById(ctx, args.taskId)).notNull(errors.TASK_NOT_FOUND);
    await requireAuthorizedProject(ctx, principal, task.projectId, ProjectPermission.TASK_UPDATE);
    ensure(task.parentId).isNull(errors.RECURRENCE_SUBTASK);
    ensure(task.occurrenceOf).isNull(errors.RECURRENCE_OCCURRENCE);

    const existing = await getRecurrenceByTaskId(ctx, task._id);
    // A member who saves while the Acting user is gone takes over (docs/specs/recurring-tasks.md#acting-user).
    const takesOver = existing !== null && existing.actingUserId !== user._id && !(await isActingUserMember(ctx, existing));
    // Whoever picks the CLI profile becomes the Acting user, since a profile is its owner's.
    const actingUserId = takesOver || args.thread ? user._id : (existing?.actingUserId ?? user._id);
    if (!existing || existing.actingUserId !== actingUserId) {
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
    const targetListKey =
      args.targetList === undefined
        ? existing?.targetListKey
        : args.targetList === null
          ? undefined
          : (await ensure(resolveOptionalProjectTaskList(ctx, { projectId: task.projectId, listId: args.targetList })).notNull(errors.LIST_NOT_FOUND)).listKey;

    const startThread = args.startThread ?? existing?.startThread ?? false;
    const datePrefix = args.datePrefix ?? existing?.datePrefix;
    const backgroundThread = args.backgroundThread ?? existing?.backgroundThread;
    // The stored runtime never follows a default that changes after the save.
    const thread = args.thread ? { ...args.thread, cliType: args.thread.cliType ?? DEFAULT_FALLBACK_CLI_TYPE } : existing?.thread;
    if (args.thread) {
      const { worktreeParent } = await requireOwnThreadTarget(ctx, principal, { thread: args.thread, projectId: task.projectId });
      ensure(args.thread.workspace !== "worktree" || worktreeParent).isTrue(errors.RECURRENCE_WORKTREE_PATH);
      const workflow = await getThreadWorkflow(ctx, { projectId: task.projectId, thread: args.thread });
      ensure(workflow?.gone === true).isFalse(errors.RECURRENCE_WORKFLOW_NOT_FOUND);
    }
    // docs/specs/recurring-tasks.md#thread: a running Recurrence, or turning the switch on, needs a profile
    // the Acting user can start threads on. A Pause may leave it broken, flagged.
    const target = (startThread || existing?.checkScript) && thread ? await getThreadTarget(ctx, { thread, actingUserId, projectId: task.projectId }) : null;
    const targetGone = startThread && !target?.available;
    const turnsOn = args.startThread === true && !existing?.startThread;
    ensure(targetGone && (!paused || turnsOn)).isFalse(errors.RECURRENCE_PROFILE_REQUIRED);
    // The stored profile is the Acting user's machine, so only they turn it back on without passing theirs.
    ensure(turnsOn && !args.thread && actingUserId !== user._id).isFalse(errors.RECURRENCE_PROFILE_REQUIRED);

    const checkScript = args.checkScript === undefined ? existing?.checkScript : args.checkScript ?? undefined;
    if (args.checkTimeoutSeconds !== undefined) {
      ensure(validPrecheckTimeout(args.checkTimeoutSeconds)).isTrue(errors.RECURRENCE_CHECK_INVALID);
      ensure(args.checkScript != null).isTrue(errors.RECURRENCE_CHECK_APPROVAL);
    }
    const checkTimeoutSeconds = checkScript ? args.checkTimeoutSeconds ?? existing?.checkTimeoutSeconds : undefined;
    const reason = args.skipReason === undefined ? existing?.skipReason : args.skipReason?.trim();
    const skipReason = checkScript && reason ? reason : undefined;
    const sameTarget = existing?.actingUserId === actingUserId && existing.thread?.profileId === thread?.profileId && existing.thread?.pathId === thread?.pathId;
    let authorizedPath = checkScript && sameTarget && target?.available && target.path === existing?.authorizedPath ? existing?.authorizedPath : undefined;
    if (args.checkScript != null) {
      ensure(Boolean(args.checkScript.trim()) && !args.checkScript.includes("\0") && args.checkScript.length <= 16384).isTrue(errors.RECURRENCE_CHECK_INVALID);
      ensure(startThread && actingUserId === user._id && target?.available === true && target.path === args.authorizedPath && await canApprovePrecheck(ctx, args.apiKey)).isTrue(errors.RECURRENCE_CHECK_APPROVAL);
      await requireAuthorizedProject(ctx, principal, task.projectId, ProjectPermission.CLI_THREAD);
      await requireAuthorizedProject(ctx, principal, task.projectId, ProjectPermission.TASK_CREATE);
      authorizedPath = target?.path ?? undefined;
    }
    ensure(!skipReason || skipReason.length <= 500).isTrue(errors.RECURRENCE_CHECK_INVALID);
    const check = { checkScript, checkTimeoutSeconds, skipReason, authorizedPath };

    const now = Date.now();
    const scheduleChanged = !existing || !rulesEqual(existing.rule, rule) || existing.timezone !== timezone;
    const firstSlotAt = scheduleChanged ? firstSlotAfter(rule, timezone, now) : existing.firstSlotAt;
    const nextFireAt = !paused && isTaskOpenForSlots(task) ? nextSlotAfter(rule, timezone, firstSlotAt, now) : undefined;

    if (existing) {
      const pauseReason = paused ? existing.pauseReason : undefined;
      const patch = { rule, timezone, paused, pauseReason, firstSlotAt, nextFireAt, targetListKey, startThread, thread, datePrefix, backgroundThread, actingUserId };
      await patchRecurrence(ctx, existing._id, { ...patch, ...check, ...cancelPending(existing), savedAt: now });
    } else {
      await insertRecurrence(ctx, {
        ...check,
        projectId: task.projectId,
        taskId: task._id,
        rule,
        timezone,
        paused,
        actingUserId,
        firstSlotAt,
        nextFireAt,
        skippedSinceSpawn: 0,
        occurrenceIds: [],
        targetListKey,
        startThread,
        thread,
        datePrefix,
        backgroundThread,
        savedAt: now,
      });
    }

    // The chip's flag from the saved state: a gone profile (on a Pause), a gone agent or a lost worktree parent.
    const flagged = (await findUnavailable(ctx, { actingUserId, projectId: task.projectId, startThread, thread }, task)) !== null;
    const copy = task.recurrence;
    // An unchanged copy skips the write, so the task's List query does not re-run.
    const createsInList = targetListKey !== undefined;
    const hasPrecheck = startThread && Boolean(checkScript);
    if (
      !copy ||
      !rulesEqual(copy.rule, rule) ||
      copy.timezone !== timezone ||
      copy.paused !== paused ||
      Boolean(copy.hasPrecheck) !== hasPrecheck ||
      Boolean(copy.needsAttention) !== flagged ||
      Boolean(copy.createsInList) !== createsInList
    ) {
      const flag = flagged ? { needsAttention: true } : {};
      await patchTask(ctx, task._id, { recurrence: { ...toTaskRecurrenceSummary({ rule, timezone, paused, createsInList, hasPrecheck }), ...flag } });
    }
    return null;
  },
});

/**
 * Run now: an Occurrence due now, outside the schedule (docs/specs/recurring-tasks.md#run-now).
 * A gone Acting user or CLI profile is returned, not thrown, so the chip's flag write commits.
 */
export const runNow = mutation({
  args: {
    taskId: v.id("tasks"),
    // Another member's own machine for this one Occurrence; ignored for the Acting user and with the switch off.
    profileId: v.optional(v.id("cliProfiles")),
    pathId: v.optional(v.string()),
    skipPrecheck: v.optional(v.boolean()),
    authorizedScript: v.optional(v.string()),
    authorizedPath: v.optional(v.string()),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: v.union(
    v.object({ ok: v.literal(true), pending: v.literal(true), requestId: v.string(), taskRef: v.string() }),
    // `fallback`: the "Create in" List was gone, so the Occurrence went to the default List.
    v.object({ ok: v.literal(true), occurrenceId: v.id("tasks"), refId: v.string(), fallback: v.optional(v.object({ name: v.union(v.string(), v.null()) })) }),
    // `needsProfile`: the caller is not the Acting user and passed no profile, so the UI asks for one.
    v.object({ ok: v.literal(false), message: v.string(), needsProfile: v.optional(v.literal(true)) })
  ),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const task = await ensure(getActiveTaskById(ctx, args.taskId)).notNull(errors.TASK_NOT_FOUND);
    const { project } = await requireAuthorizedProject(ctx, principal, task.projectId, ProjectPermission.TASK_CREATE);
    const recurrence = await ensure(getRecurrenceByTaskId(ctx, task._id)).notNull(errors.RECURRENCE_NOT_FOUND);
    ensure(isTaskOpenForSlots(task)).isTrue(errors.RECURRENCE_RUN_CLOSED);
    await ensure(task.recurrence).notNull(errors.RECURRENCE_NOT_FOUND);

    const isActingUser = recurrence.actingUserId === user._id;
    // Another caller's token is stored only when they run it as themselves (docs/specs/agent-attribution.md).
    const ownRun = !isActingUser && recurrence.startThread && recurrence.thread !== undefined;
    const attribution = isActingUser || ownRun ? await verifyThreadContext(args.attributionToken, principal) : undefined;
    let runAs = recurrence;
    if (ownRun && recurrence.thread) {
      // In a thread of the caller's in this project, its profile and path are the default.
      const fromThread = attribution?.kind === "thread" && attribution.projectId === task.projectId ? await getThreadById(ctx, attribution.threadId) : null;
      const target = args.profileId && args.pathId ? { profileId: args.profileId, pathId: args.pathId } : fromThread;
      if (!target) return { ok: false as const, needsProfile: true as const, message: errors.RECURRENCE_RUN_PROFILE_REQUIRED };
      const thread = { ...recurrence.thread, profileId: target.profileId, pathId: target.pathId };
      const { worktreeParent } = await requireOwnThreadTarget(ctx, principal, { thread, projectId: task.projectId });
      ensure(thread.workspace !== "worktree" || worktreeParent).isTrue(errors.RECURRENCE_RUN_WORKTREE_PATH);
      // This one Occurrence runs as the caller; the stored Recurrence and its chip flag are not touched.
      runAs = { ...recurrence, actingUserId: user._id, thread };
      const unavailable = await findUnavailable(ctx, runAs, task);
      if (unavailable) return { ok: false as const, message: unavailable.message };
    } else {
      const unavailable = await findUnavailable(ctx, recurrence, task);
      await syncNeedsAttention(ctx, task, unavailable === null);
      if (unavailable) return { ok: false as const, message: unavailable.message };
    }

    const now = Date.now();
    const checked = runAs.startThread && runAs.checkScript;
    if (checked && !args.skipPrecheck) {
      if (historyOf(recurrence).filter(({ run }) => run.precheck === "pending").length >= 10) {
        return { ok: false as const, message: "Ten prechecks are pending. Wait for one to finish before running again." };
      }
      if (ownRun && (args.authorizedScript !== checked || !await canApprovePrecheck(ctx, args.apiKey))) return { ok: false as const, message: errors.RECURRENCE_CHECK_APPROVAL };
      const requestId = await queueRecurrencePrecheck(ctx, { recurrence: ownRun ? { ...runAs, authorizedPath: args.authorizedPath } : runAs, project, task, slotAt: now, manual: true, attribution });
      if (!requestId) return { ok: false as const, message: errors.RECURRENCE_CHECK_APPROVAL };
      return { ok: true as const, pending: true as const, requestId, taskRef: `${project.alias}-${task.refNumber}` };
    }
    const { occurrenceId, refNumber, fallback } = await spawnOccurrence(ctx, {
      project, task, recurrence: runAs, slotAt: now, dueDate: now, attribution, manual: true, precheck: checked ? "bypassed" : undefined,
    });
    return { ok: true as const, occurrenceId, refId: `${project.alias}-${refNumber}`, ...(fallback ? { fallback } : {}) };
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

/** Re-checks a flagged chip after the task's delegated agent changed (docs/specs/recurring-tasks.md#thread). */
export const syncNeedsAttentionAfterDelegation = internalMutation({
  args: { taskId: v.id("tasks") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await getActiveTaskById(ctx, args.taskId);
    const recurrence = task?.recurrence?.needsAttention ? await getRecurrenceByTaskId(ctx, task._id) : null;
    if (task && recurrence) await syncNeedsAttention(ctx, task, (await findUnavailable(ctx, recurrence, task)) === null);
    return null;
  },
});

/** The cron: schedules one `spawnDue` per due Recurrence, a page at a time (docs/specs/recurring-tasks.md#mechanism). */
export const tick = internalMutation({
  args: { cursor: v.optional(v.string()), now: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    // A follow-up page keeps the first page's `now`, so its cursor stays on the same range.
    const now = args.now ?? Date.now();
    const page = await pageDueRecurrences(ctx, now, { numItems: TICK_PAGE_SIZE, cursor: args.cursor ?? null });
    for (const row of page.page) {
      await ctx.scheduler.runAfter(0, internal.tasks.recurrences.core.spawnDue, { recurrenceId: row._id });
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.tasks.recurrences.core.tick, { cursor: page.continueCursor, now });
    return null;
  },
});

/** One due slot. A doubled run finds `nextFireAt` moved past now and does nothing. */
export const spawnChecked = internalMutation({
  args: { opId: v.id("cliPrechecks") },
  returns: v.null(),
  handler: async (ctx, { opId }) => {
    const op = await getPrecheck(ctx, opId);
    const pending = op && await pendingPrecheck(ctx, op);
    if (!pending?.launch) throw new ConvexError(errors.RECURRENCE_CHECK_STALE);
    await spawnOccurrence(ctx, { ...pending.launch, precheck: "passed" });
    return null;
  },
});

export const spawnDue = internalMutation({
  args: { recurrenceId: v.id("taskRecurrences") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const recurrence = await getRecurrenceById(ctx, args.recurrenceId);
    const slotAt = recurrence?.nextFireAt;
    if (!recurrence || slotAt === undefined || slotAt > Date.now()) return null;
    await runDueSlot(ctx, recurrence, slotAt);
    return null;
  },
});
