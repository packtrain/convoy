import { LexoRank } from "lexorank";
import { internal } from "../../../_generated/api";
import type { Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../../_generated/server";
import { ProjectPermission } from "@/lib/authz/permissions";
import { Status } from "@/lib/tasks/status";
import { isClosedStatus } from "@/lib/tasks/status-policy";
import { hasProjectAccess } from "../../../lib/access/permissions";
import type { Attribution } from "../../../lib/contracts/attribution";
import type { StoredComposer } from "../../../lib/contracts/storedComposer";
import { DEFAULT_FALLBACK_CLI_TYPE } from "../../../lib/contracts/validators";
import { getCliProfileById } from "../../../cli/lib/cliProfilesRepo";
import { errors } from "../../errors";
import { getUserById } from "../../../users/lib/usersRepo";
import { emitEvent } from "../../../lib/events";
import { logTaskActivity } from "../../lib/activity/logger";
import { archiveTasksByIds, copyTaskTree } from "../../lib/lifecycle";
import { getFirstRankForParent, getTopRootRankForList } from "../../lib/ranking";
import { getDefaultListKey } from "../../lib/lists/resolution";
import { getTaskListById } from "../../lib/taskListsRepo";
import { parsePersistedTaskListKey } from "../../../lib/contracts/taskListKeys";
import { BACKLOG_SYSTEM_LIST } from "@/lib/task-lists/system-lists";
import { getTaskById, getTasksByIds, patchTask } from "../../lib/tasksRepo";
import { getActiveProjectById } from "../../../projects/lib/projectsRepo";
import { getDescendants } from "../../lib/tree";
import { nextSlotAfter } from "@/lib/tasks/recurrence/rule";
import { toTaskRecurrenceSummary } from "../../../lib/contracts/recurrences";
import { KEEP_CLOSED_OCCURRENCES, LATE_AFTER_MS } from "./constants";
import { isTaskOpenForSlots, patchRecurrence } from "./recurrencesRepo";

type Recurrence = Pick<
  Doc<"taskRecurrences">,
  "_id" | "projectId" | "actingUserId" | "occurrenceIds" | "targetListKey" | "startThread" | "thread"
>;

/** The "Create in" List, null for under the task. `gone` (archived or deleted) sends Occurrences to the default List. */
export async function getTargetList(
  ctx: QueryCtx | MutationCtx,
  recurrence: Pick<Recurrence, "targetListKey">
): Promise<{ listKey: string; ref: string | null; name: string | null; gone: boolean } | null> {
  const listKey = recurrence.targetListKey;
  if (!listKey) return null;
  if (listKey === BACKLOG_SYSTEM_LIST.listKey) return { listKey, ref: BACKLOG_SYSTEM_LIST.ref, name: BACKLOG_SYSTEM_LIST.name, gone: false };
  const listId = parsePersistedTaskListKey(listKey);
  const list = listId ? await getTaskListById(ctx, listId) : null;
  return { listKey, ref: list?.ref ?? null, name: list?.name ?? null, gone: !list || list.isArchived };
}

/** Rule 4's member check: the Acting user can still create tasks in the project. */
export async function isActingUserMember(ctx: QueryCtx | MutationCtx, recurrence: Recurrence): Promise<boolean> {
  return hasProjectAccess(ctx, recurrence.actingUserId, recurrence.projectId, ProjectPermission.TASK_CREATE);
}

/** The stored composer's CLI profile and path; `available` is false once the Acting user can no longer start a thread there. */
export async function getThreadTarget(
  ctx: QueryCtx | MutationCtx,
  recurrence: Pick<Recurrence, "actingUserId" | "projectId"> & { thread: StoredComposer }
): Promise<{ profileName: string | null; path: string | null; available: boolean; problem: "profile" | "path" | null }> {
  const { thread } = recurrence;
  const profile = await getCliProfileById(ctx, thread.profileId);
  const path = profile?.paths.find((entry) => entry.id === thread.pathId)?.path ?? null;
  const ownProfile = profile !== null && !profile.isDeleted && profile.userId === recurrence.actingUserId && profile.projectId === recurrence.projectId;
  const problem = !ownProfile ? "profile" : path === null ? "path" : null;
  return { profileName: profile?.name ?? null, path, available: problem === null, problem };
}

/** Rule 4: what keeps the Recurrence from running, null when nothing does (docs/specs/recurring-tasks.md#skipped-slots). */
export async function findUnavailable(
  ctx: MutationCtx,
  recurrence: Recurrence
): Promise<{ missing: "acting_user" | "cli_profile"; message: string } | null> {
  if (!(await isActingUserMember(ctx, recurrence))) {
    return { missing: "acting_user", message: errors.recurrenceActingUserGone(await getActingUserName(ctx, recurrence)) };
  }
  if (recurrence.startThread && !(recurrence.thread && (await getThreadTarget(ctx, { ...recurrence, thread: recurrence.thread })).available)) {
    return { missing: "cli_profile", message: errors.RECURRENCE_PROFILE_GONE };
  }
  return null;
}

export async function getActingUserName(ctx: QueryCtx | MutationCtx, recurrence: Recurrence): Promise<string> {
  return (await getUserById(ctx, recurrence.actingUserId))?.name ?? "The Acting user";
}

/** Flips the chip's `needsAttention` only when it changes, without moving the task's `updatedAt`. */
export async function syncNeedsAttention(ctx: MutationCtx, task: Doc<"tasks">, available: boolean): Promise<void> {
  const copy = task.recurrence;
  if (!copy || available !== Boolean(copy.needsAttention)) return;
  const flag = available ? {} : { needsAttention: true };
  await patchTask(ctx, task._id, { recurrence: { ...toTaskRecurrenceSummary(copy), ...flag } }, { bumpUpdatedAt: false });
}

/**
 * The cron's spawn for one due slot (docs/specs/recurring-tasks.md#when-an-occurrence-is-created).
 * Creates the Occurrence or records the Skipped slot, then moves `nextFireAt` past now.
 */
export async function runDueSlot(ctx: MutationCtx, recurrence: Doc<"taskRecurrences">, slotAt: number): Promise<void> {
  const now = Date.now();
  const [task, project] = await Promise.all([getTaskById(ctx, recurrence.taskId), getActiveProjectById(ctx, recurrence.projectId)]);
  // Re-armed by `patchTask` on reopen or restore, and by Resume.
  if (!task || !project || recurrence.paused || !isTaskOpenForSlots(task)) {
    await patchRecurrence(ctx, recurrence._id, { nextFireAt: undefined });
    return;
  }
  const nextFireAt = nextSlotAfter(recurrence.rule, recurrence.timezone, recurrence.firstSlotAt, now);
  const unavailable = await findUnavailable(ctx, recurrence);
  await syncNeedsAttention(ctx, task, unavailable === null);
  const skip = await findSkip(ctx, recurrence, { slotAt, now, unavailable });

  if (skip === null) {
    await spawnOccurrence(ctx, { project, task, recurrence, slotAt, dueDate: slotAt });
    await patchRecurrence(ctx, recurrence._id, { nextFireAt });
    return;
  }
  const occurrenceId = skip.reason === "previous_open" ? skip.occurrenceId : undefined;
  // One entry per open Occurrence, so an hourly rule does not fill its history.
  const last = recurrence.lastRun;
  if (occurrenceId && !(last?.outcome === "skipped" && last.reason === "previous_open" && last.occurrenceId === occurrenceId)) {
    await logTaskActivity.slotSkipped(ctx, { taskId: occurrenceId, userId: recurrence.actingUserId, slotAt });
  }
  await patchRecurrence(ctx, recurrence._id, {
    nextFireAt,
    skippedSinceSpawn: recurrence.skippedSinceSpawn + 1,
    lastRun: { slotAt, outcome: "skipped", reason: skip.reason, occurrenceId, missing: skip.reason === "unavailable" ? skip.missing : undefined },
  });
}

type Skip =
  | { reason: "late" }
  | { reason: "unavailable"; missing: "acting_user" | "cli_profile" }
  | { reason: "previous_open"; occurrenceId: Id<"tasks"> };

/** Rules 2 to 4, in that order; null means the slot spawns. */
async function findSkip(
  ctx: MutationCtx,
  recurrence: Doc<"taskRecurrences">,
  { slotAt, now, unavailable }: { slotAt: number; now: number; unavailable: { missing: "acting_user" | "cli_profile" } | null }
): Promise<Skip | null> {
  if (now - slotAt > LATE_AFTER_MS) return { reason: "late" };
  const latestId = recurrence.occurrenceIds.at(-1);
  const latest = latestId ? await getTaskById(ctx, latestId) : null;
  if (latest && isTaskOpenForSlots(latest)) return { reason: "previous_open", occurrenceId: latest._id };
  return unavailable && { reason: "unavailable", missing: unavailable.missing };
}

/**
 * Creates an Occurrence of `task` as its first subtask or at the top of its "Create in" List, as the
 * Acting user, then archives closed Occurrences beyond the newest 10 (docs/specs/recurring-tasks.md#what-an-occurrence-carries).
 */
export async function spawnOccurrence(
  ctx: MutationCtx,
  args: {
    project: Doc<"projects">;
    task: Doc<"tasks">;
    recurrence: Recurrence;
    slotAt: number;
    dueDate: number;
    attribution?: Attribution;
  }
): Promise<{ occurrenceId: Id<"tasks">; refNumber: number; fallback?: { name: string | null } }> {
  const { task, recurrence, attribution } = args;
  const target = await getTargetList(ctx, recurrence);
  const listKey = target && (target.gone ? getDefaultListKey(args.project) : target.listKey);
  const placement = listKey
    ? { parentId: undefined, listKey, rank: LexoRank.parse(await getTopRootRankForList(ctx, task.projectId, listKey)).genPrev().toString() }
    : { parentId: task._id, rank: await getFirstRankForParent(ctx, task._id) };
  const { taskId: occurrenceId, refNumber } = await copyTaskTree(ctx, {
    project: args.project,
    source: task,
    createdBy: recurrence.actingUserId,
    clientId: crypto.randomUUID(),
    ...placement,
    status: Status.TODO,
    root: {
      dueDate: args.dueDate,
      occurrenceOf: { taskId: task._id, slotAt: args.slotAt, refNumber: task.refNumber },
      createdAttribution: attribution,
    },
  });
  await logTaskActivity.created(ctx, { taskId: occurrenceId, userId: recurrence.actingUserId, attribution });
  if (recurrence.startThread && recurrence.thread) await startThread(ctx, recurrence.actingUserId, recurrence.thread, occurrenceId);
  // Notifies the assignee, as a created task does; nobody may be watching a scheduled spawn.
  await emitEvent(ctx, {
    type: "task.created",
    actorUserId: recurrence.actingUserId,
    attribution,
    projectId: task.projectId,
    subject: { kind: "task", id: occurrenceId },
    payload: {},
  });
  const occurrenceIds = await archiveOlderOccurrences(ctx, recurrence, [...recurrence.occurrenceIds, occurrenceId], attribution);
  await patchRecurrence(ctx, recurrence._id, {
    occurrenceIds,
    skippedSinceSpawn: 0,
    lastRun: { slotAt: args.slotAt, outcome: "created", occurrenceId },
  });
  return { occurrenceId, refNumber, ...(target?.gone ? { fallback: { name: target.name } } : {}) };
}

/** The Occurrence's thread, as the Acting user; a throw rolls back the whole spawn (docs/specs/recurring-tasks.md#starting-the-thread). */
async function startThread(ctx: MutationCtx, userId: Id<"users">, thread: StoredComposer, taskId: Id<"tasks">): Promise<void> {
  await ctx.runMutation(internal.cli.threads.core.createForRecurrence, {
    userId,
    profileId: thread.profileId,
    pathId: thread.pathId,
    cliType: thread.cliType ?? DEFAULT_FALLBACK_CLI_TYPE,
    cliMode: thread.mode,
    cliModel: thread.cliModel,
    cliEffort: thread.cliEffort,
    taskId,
    agentWorkSource: "recurrence",
    content: thread.prompt.displayContent,
    composerDocument: thread.prompt.composerDocument,
  });
}

/**
 * Returns the ids to keep tracking, oldest first: open Occurrences and the newest closed ones.
 * Archives older closed ones; drops ids that are gone, archived or deleted.
 */
async function archiveOlderOccurrences(
  ctx: MutationCtx,
  recurrence: Recurrence,
  ids: Id<"tasks">[],
  attribution: Attribution | undefined
): Promise<Id<"tasks">[]> {
  const tasks = await getTasksByIds(ctx, ids);
  const kept: Id<"tasks">[] = [];
  const toArchive: Id<"tasks">[] = [];
  let closed = 0;
  for (let i = tasks.length - 1; i >= 0; i--) {
    const occurrence = tasks[i];
    if (!occurrence || occurrence.isArchived || occurrence.isDeleted) continue;
    // The archive cascades to descendants, so one holding another Occurrence stays and is still tracked.
    if (isClosedStatus(occurrence.status) && ++closed > KEEP_CLOSED_OCCURRENCES && !(await holdsOccurrence(ctx, occurrence._id))) {
      toArchive.push(occurrence._id);
    } else kept.push(occurrence._id);
  }
  if (toArchive.length > 0) await archiveTasksByIds(ctx, recurrence.actingUserId, toArchive, attribution);
  return kept.reverse();
}

async function holdsOccurrence(ctx: MutationCtx, taskId: Id<"tasks">): Promise<boolean> {
  return (await getDescendants(ctx, taskId)).some((descendant) => descendant.occurrenceOf !== undefined);
}
