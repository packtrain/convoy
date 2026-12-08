import { LexoRank } from "lexorank";
import { internal } from "../../../_generated/api";
import type { Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../../_generated/server";
import { ProjectPermission } from "@/lib/authz/permissions";
import { Status } from "@/lib/tasks/status";
import { isClosedStatus } from "@/lib/tasks/status-policy";
import { hasProjectAccess, requireAuthorizedProject, type AuthenticatedAccess } from "../../../lib/access/permissions";
import { ensure } from "../../../lib/shared/ensure";
import type { Attribution } from "../../../lib/contracts/attribution";
import type { StoredComposer } from "../../../lib/contracts/storedComposer";
import { DEFAULT_FALLBACK_CLI_TYPE, isWorktreeParent } from "../../../lib/contracts/validators";
import type { RecurrenceMissing, RecurrenceThread } from "../../../lib/contracts/recurrences";
import { deriveTaskWorktreeBranchName } from "@/lib/threads/worktree-branches";
import { getProjectAgentById } from "../../../agents/lib/projectAgentsRepo";
import { getCliProfileById } from "../../../cli/lib/cliProfilesRepo";
import { getWorkflowById } from "../../../workflows/lib/workflowsRepo";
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
import { formatZoned } from "@/lib/tasks/recurrence/timezone";
import { toTaskRecurrenceSummary } from "../../../lib/contracts/recurrences";
import { INACTIVE_AFTER_MS, KEEP_CLOSED_OCCURRENCES, LATE_AFTER_MS } from "./constants";
import { isTaskOpenForSlots, patchRecurrence } from "./recurrencesRepo";

type Recurrence = Pick<
  Doc<"taskRecurrences">,
  "_id" | "projectId" | "actingUserId" | "occurrenceIds" | "targetListKey" | "startThread" | "thread" | "timezone" | "datePrefix"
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
export async function isActingUserMember(ctx: QueryCtx | MutationCtx, recurrence: Pick<Recurrence, "actingUserId" | "projectId">): Promise<boolean> {
  return hasProjectAccess(ctx, recurrence.actingUserId, recurrence.projectId, ProjectPermission.TASK_CREATE);
}

/** The stored composer's CLI profile and path; `available` is false once the Acting user can no longer start a thread there. */
export async function getThreadTarget(
  ctx: QueryCtx | MutationCtx,
  recurrence: Pick<Recurrence, "actingUserId" | "projectId"> & { thread: Pick<StoredComposer, "profileId" | "pathId"> }
): Promise<{ profileName: string | null; path: string | null; available: boolean; problem: "profile" | "path" | null; worktreeParent: boolean }> {
  const { thread } = recurrence;
  const profile = await getCliProfileById(ctx, thread.profileId);
  const entry = profile?.paths.find((candidate) => candidate.id === thread.pathId);
  const path = entry?.path ?? null;
  const ownProfile = profile !== null && !profile.isDeleted && profile.userId === recurrence.actingUserId && profile.projectId === recurrence.projectId;
  const problem = !ownProfile ? "profile" : path === null ? "path" : null;
  // `createThreadCore` branches a new worktree only off a repository path.
  const worktreeParent = profile !== null && entry !== undefined && isWorktreeParent(profile.paths, entry);
  return { profileName: profile?.name ?? null, path, available: problem === null, problem, worktreeParent };
}

/** A profile and path the caller passes: their own, in this project, with `CLI_THREAD`. Returns whether it holds a worktree. */
export async function requireOwnThreadTarget(
  ctx: MutationCtx,
  principal: AuthenticatedAccess,
  target: { projectId: Id<"projects">; thread: Pick<StoredComposer, "profileId" | "pathId"> }
): Promise<{ worktreeParent: boolean }> {
  await requireAuthorizedProject(ctx, principal, target.projectId, ProjectPermission.CLI_THREAD);
  const { problem, worktreeParent } = await getThreadTarget(ctx, { ...target, actingUserId: principal.userId });
  ensure(problem !== "profile").isTrue(errors.RECURRENCE_PROFILE_NOT_OWNED);
  ensure(problem !== "path").isTrue(errors.RECURRENCE_PATH_NOT_FOUND);
  return { worktreeParent };
}

/** The task's delegated agent was deleted; the Recurrence's threads run as it (docs/specs/recurring-tasks.md#thread). */
export async function isDelegatedAgentGone(ctx: QueryCtx | MutationCtx, task: Pick<Doc<"tasks">, "delegatedToAgentId">): Promise<boolean> {
  if (!task.delegatedToAgentId) return false;
  const agent = await getProjectAgentById(ctx, task.delegatedToAgentId);
  return !agent || agent.isDeleted;
}

/** The stored Workflow, `gone` once it is deleted or not in the project. Null when none is set. */
export async function getThreadWorkflow(
  ctx: QueryCtx | MutationCtx,
  recurrence: Pick<Recurrence, "projectId"> & { thread: Pick<RecurrenceThread, "workflowId"> }
): Promise<{ name: string | null; color?: string; gone: boolean; dirty: boolean } | null> {
  const { workflowId } = recurrence.thread;
  if (!workflowId) return null;
  const workflow = await getWorkflowById(ctx, workflowId);
  if (!workflow || workflow.projectId !== recurrence.projectId) return { name: null, gone: true, dirty: false };
  return { name: workflow.name, ...(workflow.color ? { color: workflow.color } : {}), gone: workflow.isDeleted, dirty: workflow.dirtySinceLastVersion };
}

/** Rule 4: what keeps the Recurrence from running, null when nothing does (docs/specs/recurring-tasks.md#skipped-slots). */
export async function findUnavailable(
  ctx: MutationCtx,
  recurrence: Pick<Recurrence, "actingUserId" | "projectId" | "startThread" | "thread">,
  task: Pick<Doc<"tasks">, "delegatedToAgentId">
): Promise<{ missing: RecurrenceMissing; message: string } | null> {
  if (!(await isActingUserMember(ctx, recurrence))) {
    return { missing: "acting_user", message: errors.recurrenceActingUserGone(await getActingUserName(ctx, recurrence)) };
  }
  if (!recurrence.startThread) return null;
  const { thread } = recurrence;
  const target = thread ? await getThreadTarget(ctx, { ...recurrence, thread }) : null;
  if (!thread || !target?.available) return { missing: "cli_profile", message: errors.RECURRENCE_PROFILE_GONE };
  if (thread.workspace === "worktree" && !target.worktreeParent) return { missing: "worktree", message: errors.RECURRENCE_WORKTREE_GONE };
  // A Workflow run's lanes bring their own agents, so the task's agent is not checked.
  if (thread.workflowId) {
    const workflow = await getThreadWorkflow(ctx, { ...recurrence, thread });
    if (workflow?.gone) return { missing: "workflow", message: errors.RECURRENCE_WORKFLOW_GONE };
    // The run cuts a dirty draft first; a throw there would only read as late.
    const problem = workflow?.dirty ? await ctx.runQuery(internal.workflows.core.draftProblem, { workflowId: thread.workflowId }) : null;
    return problem ? { missing: "workflow_invalid", message: errors.recurrenceWorkflowInvalid(problem) } : null;
  }
  if (await isDelegatedAgentGone(ctx, task)) return { missing: "agent", message: errors.RECURRENCE_AGENT_GONE };
  return null;
}

export async function getActingUserName(ctx: QueryCtx | MutationCtx, recurrence: Pick<Recurrence, "actingUserId">): Promise<string> {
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
  if (isInactive(project, recurrence, now)) {
    await patchRecurrence(ctx, recurrence._id, { paused: true, pauseReason: "inactive", nextFireAt: undefined });
    const createsInList = recurrence.targetListKey !== undefined;
    const flag = task.recurrence?.needsAttention ? { needsAttention: true } : {};
    await patchTask(ctx, task._id, { recurrence: { ...toTaskRecurrenceSummary({ ...recurrence, paused: true, createsInList }), ...flag } }, { bumpUpdatedAt: false });
    return;
  }
  const nextFireAt = nextSlotAfter(recurrence.rule, recurrence.timezone, recurrence.firstSlotAt, now);
  const unavailable = await findUnavailable(ctx, recurrence, task);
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

/** No visit and no save in 60 days; a project never opened counts as not visited (docs/specs/recurring-tasks.md#inactive-project). */
function isInactive(project: Doc<"projects">, recurrence: Doc<"taskRecurrences">, now: number): boolean {
  const lastSave = recurrence.savedAt ?? recurrence._creationTime;
  return now - (project.lastOpenedAt ?? 0) > INACTIVE_AFTER_MS && now - lastSave > INACTIVE_AFTER_MS;
}

type Skip =
  | { reason: "late" }
  | { reason: "unavailable"; missing: RecurrenceMissing }
  | { reason: "previous_open"; occurrenceId: Id<"tasks"> };

/** Rules 2 to 4, in that order; null means the slot spawns. */
async function findSkip(
  ctx: MutationCtx,
  recurrence: Doc<"taskRecurrences">,
  { slotAt, now, unavailable }: { slotAt: number; now: number; unavailable: { missing: RecurrenceMissing } | null }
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
      ...(recurrence.datePrefix === false ? {} : { name: `[${formatZoned(args.slotAt, recurrence.timezone)}] ${task.name}` }),
      dueDate: args.dueDate,
      occurrenceOf: { taskId: task._id, slotAt: args.slotAt, refNumber: task.refNumber },
      createdAttribution: attribution,
    },
  });
  await logTaskActivity.created(ctx, { taskId: occurrenceId, userId: recurrence.actingUserId, attribution });
  if (recurrence.startThread && recurrence.thread) {
    const start = {
      userId: recurrence.actingUserId,
      thread: recurrence.thread,
      occurrence: { _id: occurrenceId, refId: `${args.project.alias}-${refNumber}`, name: task.name, taskTypeKey: task.taskTypeKey },
      projectAgentId: task.delegatedToAgentId,
    };
    const { workflowId } = recurrence.thread;
    await (workflowId ? startRun(ctx, start, workflowId) : startThread(ctx, start));
  }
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

type StartArgs = {
  userId: Id<"users">;
  thread: RecurrenceThread;
  occurrence: { _id: Id<"tasks">; refId: string; name: string; taskTypeKey?: string };
  projectAgentId?: Id<"projectAgents">;
};

function worktreeFor({ thread, occurrence }: StartArgs) {
  return thread.workspace === "worktree" ? { worktree: { parentPathId: thread.pathId, branch: deriveTaskWorktreeBranchName(occurrence) } } : {};
}

/** The Occurrence's Workflow run, with the prompt as its input; the runtime comes from the workflow. */
async function startRun(ctx: MutationCtx, args: StartArgs, workflowId: Id<"workflows">): Promise<void> {
  const { userId, thread, occurrence } = args;
  await ctx.runMutation(internal.workflows.runs.core.startForRecurrence, {
    userId,
    workflowId,
    profileId: thread.profileId,
    pathId: thread.pathId,
    ...worktreeFor(args),
    taskId: occurrence._id,
    // An empty prompt runs the workflow's own first prompt.
    ...(thread.prompt.displayContent.trim() ? { firstPromptOverride: thread.prompt } : {}),
  });
}

/**
 * The Occurrence's thread, as the Acting user and the task's agent; a throw rolls back the whole spawn.
 * New worktree branches off the path, named after the Occurrence's ref (docs/specs/recurring-tasks.md#starting-the-thread).
 */
async function startThread(ctx: MutationCtx, args: StartArgs): Promise<void> {
  const { userId, thread, occurrence, projectAgentId } = args;
  await ctx.runMutation(internal.cli.threads.core.createForRecurrence, {
    userId,
    profileId: thread.profileId,
    pathId: thread.pathId,
    ...worktreeFor(args),
    ...(projectAgentId ? { projectAgentId } : {}),
    cliType: thread.cliType ?? DEFAULT_FALLBACK_CLI_TYPE,
    cliMode: thread.mode,
    cliModel: thread.cliModel,
    cliEffort: thread.cliEffort,
    taskId: occurrence._id,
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
