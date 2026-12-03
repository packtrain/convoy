import type { Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../../_generated/server";
import { ProjectPermission } from "@/lib/authz/permissions";
import { Status } from "@/lib/tasks/status";
import { isClosedStatus } from "@/lib/tasks/status-policy";
import { hasProjectAccess } from "../../../lib/access/permissions";
import type { Attribution } from "../../../lib/contracts/attribution";
import { getUserById } from "../../../users/lib/usersRepo";
import { emitEvent } from "../../../lib/events";
import { logTaskActivity } from "../../lib/activity/logger";
import { archiveTasksByIds, copyTaskTree } from "../../lib/lifecycle";
import { getFirstRankForParent } from "../../lib/ranking";
import { getTasksByIds } from "../../lib/tasksRepo";
import { getDescendants } from "../../lib/tree";
import { KEEP_CLOSED_OCCURRENCES } from "./constants";
import { patchRecurrence } from "./recurrencesRepo";

type Recurrence = Pick<Doc<"taskRecurrences">, "_id" | "projectId" | "actingUserId" | "occurrenceIds">;

/** Rule 4's member check: the Acting user can still create tasks in the project. */
export async function isActingUserMember(ctx: QueryCtx | MutationCtx, recurrence: Recurrence): Promise<boolean> {
  return hasProjectAccess(ctx, recurrence.actingUserId, recurrence.projectId, ProjectPermission.TASK_CREATE);
}

export async function getActingUserName(ctx: QueryCtx | MutationCtx, recurrence: Recurrence): Promise<string> {
  return (await getUserById(ctx, recurrence.actingUserId))?.name ?? "The Acting user";
}

/**
 * Creates an Occurrence of `task` as its first subtask, as the Acting user, then archives closed
 * Occurrences beyond the newest 10 (docs/specs/recurring-tasks.md#what-an-occurrence-carries).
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
): Promise<{ occurrenceId: Id<"tasks">; refNumber: number }> {
  const { task, recurrence, attribution } = args;
  const { taskId: occurrenceId, refNumber } = await copyTaskTree(ctx, {
    project: args.project,
    source: task,
    createdBy: recurrence.actingUserId,
    parentId: task._id,
    clientId: crypto.randomUUID(),
    rank: await getFirstRankForParent(ctx, task._id),
    status: Status.TODO,
    root: { dueDate: args.dueDate, occurrenceOf: { taskId: task._id, slotAt: args.slotAt }, createdAttribution: attribution },
  });
  await logTaskActivity.created(ctx, { taskId: occurrenceId, userId: recurrence.actingUserId, attribution });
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
  await patchRecurrence(ctx, recurrence._id, { occurrenceIds });
  return { occurrenceId, refNumber };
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
