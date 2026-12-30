import { LexoRank } from "lexorank";
import type { MutationCtx } from "../../_generated/server";
import type { Id, Doc } from "../../_generated/dataModel";
import { ProjectPermission } from "@/lib/authz/permissions";
import { ConvexError } from "convex/values";
import { logTaskActivity } from "./activity/logger";
import { emitEvents } from "../../lib/events";
import type { Attribution } from "../../lib/contracts/attribution";
import { requireAuthorizedProject } from "../../lib/access/permissions";
import { getDescendants, getDescendantsWithinBudget, getRootTask } from "./tree";
import {
  getTaskById,
  getRootTaskAtRankBoundary,
  insertTask,
  iterateAutoArchiveDueTasks,
  listChildTasks,
  patchTask,
} from "./tasksRepo";
import { AUTO_ARCHIVE_BATCH_SIZE } from "./constants";
import type { AutoArchivePosition } from "./validators";
import { ensureProjectServiceAccount } from "../../users/lib/usersRepo";
import { reserveTaskRefNumbers } from "./taskRefCountersRepo";
import { getProjectById } from "../../projects/lib/projectsRepo";
import { buildTaskSearchText } from "./searchText";
import { getTaskAssigneeSplit } from "./assignees";
import { resolveTaskTypeKey } from "@/lib/tasks/task-types";
import type { Status } from "@/lib/tasks/status";
import { getTaskListById } from "./taskListsRepo";
import { deleteSection, listTasksBySection } from "./taskSectionsRepo";
import { getDefaultListKey } from "./lists/resolution";
import { parsePersistedTaskListKey } from "../../lib/contracts/taskListKeys";
import { findSystemTaskListByListKey } from "@/lib/task-lists/system-lists";

// TODO: should be migrated to lists
export async function archiveTasksByIds(
  ctx: MutationCtx,
  userId: Id<"users">,
  ids: Id<"tasks">[],
  attribution?: Attribution
): Promise<{ archivedRootIds: Id<"tasks">[] }> {
  const tasks = await Promise.all(ids.map((id) => getTaskById(ctx, id)));
  const validTaskMap = new Map<string, Doc<"tasks">>();
  for (const task of tasks) {
    if (task !== null && !task.isDeleted && !task.isArchived) {
      validTaskMap.set(task._id, task);
    }
  }
  const validTasks = Array.from(validTaskMap.values());
  if (validTasks.length === 0) {
    return { archivedRootIds: [] };
  }

  const projectId = validTasks[0].projectId;
  if (validTasks.some((task) => task.projectId !== projectId)) {
    throw new ConvexError("Tasks must be in the same workspace");
  }
  await requireAuthorizedProject(
    ctx,
    userId,
    projectId,
    ProjectPermission.TASK_UPDATE
  );

  const validRootTasks = validTasks.filter(
    (task) => task.parentId === undefined
  );
  const validSubtasks = validTasks.filter((task) => task.parentId !== undefined);
  const now = Date.now();
  const archivedIds = new Set<string>();
  const archivedRootIds: Id<"tasks">[] = [];

  for (const task of validRootTasks) {
    await archiveTaskSubtree(ctx, userId, task, {
      descendants: await getDescendants(ctx, task._id),
      archivedAt: now,
      detachParent: false,
      archivedIds,
      archivedRootIds,
      attribution,
    });
  }

  for (const task of validSubtasks) {
    if (archivedIds.has(task._id)) continue;
    // A subtask whose ancestor is also being archived in this batch stays
    // attached and gets archived through that ancestor's cascade instead.
    // With a single-task batch no other ancestor can be in the set, so skip
    // the chain walk and its per-ancestor reads.
    if (validTaskMap.size > 1 && (await hasAncestorInSet(ctx, task, validTaskMap)))
      continue;

    await archiveTaskSubtree(ctx, userId, task, {
      descendants: await getDescendants(ctx, task._id),
      archivedAt: now,
      detachParent: true,
      archivedIds,
      archivedRootIds,
      attribution,
    });
  }

  // One bus event per archived subtree root — same granularity as the activity log.
  await emitEvents(
    ctx,
    archivedRootIds.map((taskId) => ({
      type: "task.archived" as const,
      actorUserId: userId,
      attribution,
      projectId,
      subject: { kind: "task" as const, id: taskId },
      payload: {},
    }))
  );

  return { archivedRootIds };
}

/**
 * Archives one batch of the project's due trees as its service account (docs/specs/task-auto-archive.md#the-daily-run).
 * Checks no permission: the caller is the daily job. Emits no event, so nobody is notified. `oversized` is a tree one transaction cannot archive; pass its position as `after`.
 */
export async function archiveDueTasks(
  ctx: MutationCtx,
  args: { projectId: Id<"projects">; cutoff: number; after?: AutoArchivePosition }
): Promise<{ hasMore: boolean; oversized?: Doc<"tasks"> }> {
  const archivedRootIds: Id<"tasks">[] = [];
  const archivedIds = new Set<string>();
  let result: { hasMore: boolean; oversized?: Doc<"tasks"> } = { hasMore: false };
  let userId: Id<"users"> | undefined;
  for await (const root of iterateAutoArchiveDueTasks(ctx, args.projectId, args.cutoff, args.after)) {
    const descendants = archivedRootIds.length < AUTO_ARCHIVE_BATCH_SIZE ? await getDescendantsWithinBudget(ctx, root._id) : null;
    if (!descendants) {
      // The first tree had the whole budget, so it never fits; a later one gets it in the next batch.
      result = { hasMore: true, ...(archivedRootIds.length === 0 && { oversized: root }) };
      break;
    }
    userId ??= (await ensureProjectServiceAccount(ctx, args.projectId))._id;
    await archiveTaskSubtree(ctx, userId, root, { descendants, archivedAt: Date.now(), detachParent: false, archivedIds, archivedRootIds });
  }
  return result;
}

async function archiveTaskSubtree(
  ctx: MutationCtx,
  userId: Id<"users">,
  task: Doc<"tasks">,
  options: {
    /** Every live descendant of `task`. */
    descendants: Doc<"tasks">[];
    archivedAt: number;
    detachParent: boolean;
    archivedIds: Set<string>;
    archivedRootIds: Id<"tasks">[];
    attribution?: Attribution;
  }
): Promise<void> {
  const { descendants, archivedAt, detachParent, archivedIds, archivedRootIds, attribution } = options;
  if (archivedIds.has(task._id)) return;

  await patchTask(ctx, task._id, {
    ...(detachParent ? { parentId: undefined, sectionId: (await getRootTask(ctx, task)).sectionId } : {}),
    isArchived: true,
    archivedAt,
    archivedBy: userId,
  });
  archivedIds.add(task._id);
  archivedRootIds.push(task._id);

  for (const descendant of descendants) {
    if (archivedIds.has(descendant._id)) continue;
    await patchTask(ctx, descendant._id, {
      isArchived: true,
      archivedAt,
      archivedBy: userId,
    });
    archivedIds.add(descendant._id);
  }

  await logTaskActivity.archived(ctx, {
    taskId: task._id,
    userId,
    attribution,
  });
}

async function hasAncestorInSet(
  ctx: MutationCtx,
  task: Doc<"tasks">,
  candidates: Map<string, Doc<"tasks">>
): Promise<boolean> {
  let parentId = task.parentId;
  while (parentId !== undefined) {
    if (candidates.has(parentId)) return true;
    const parent = await getTaskById(ctx, parentId);
    parentId = parent?.parentId;
  }
  return false;
}

// TODO: should be migrated to lists
export async function unarchiveTasksByIds(
  ctx: MutationCtx,
  userId: Id<"users">,
  ids: Id<"tasks">[]
): Promise<void> {
  const tasks = await Promise.all(ids.map((id) => getTaskById(ctx, id)));
  const validRootTaskMap = new Map<string, Doc<"tasks">>();
  for (const task of tasks) {
    if (
      task !== null &&
      !task.isDeleted &&
      task.isArchived &&
      task.parentId === undefined
    ) {
      validRootTaskMap.set(task._id, task);
    }
  }
  const validRootTasks = Array.from(validRootTaskMap.values());
  if (validRootTasks.length === 0) {
    return;
  }

  const projectId = validRootTasks[0].projectId;
  if (validRootTasks.some((task) => task.projectId !== projectId)) {
    throw new ConvexError("Tasks must be in the same workspace");
  }
  const { project } = await requireAuthorizedProject(
    ctx,
    userId,
    projectId,
    ProjectPermission.TASK_UPDATE
  );

  // Archived tasks may reference a List that was deleted while they were
  // archived. Unarchiving self-corrects those to the project default List so
  // no active task carries a dangling listKey.
  const resolveUnarchiveListKey = async (
    listKey: string | undefined
  ): Promise<string | undefined> => {
    if (!listKey || findSystemTaskListByListKey(listKey)) {
      return undefined;
    }
    const listId = parsePersistedTaskListKey(listKey);
    if (!listId) {
      return undefined;
    }
    const list = await getTaskListById(ctx, listId);
    return list ? undefined : getDefaultListKey(project);
  };

  const unarchivedIds = new Set<string>();
  const sortedProjectTasks = [...validRootTasks].sort(
    (a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0)
  );

  const firstActiveRoot = await getRootTaskAtRankBoundary(ctx, projectId, {
    isArchived: false,
    order: "asc",
  });

  // Precompute new ranks so restored order is preserved at top.
  // This is computed before any patches, so newly unarchived roots won't
  // shift the insertion boundary during this batch.
  const rankByTaskId = new Map<string, string>();
  let rankBoundary = firstActiveRoot?.rank;
  for (let i = sortedProjectTasks.length - 1; i >= 0; i--) {
    const task = sortedProjectTasks[i];
    const newRank = rankBoundary
      ? LexoRank.parse(rankBoundary).genPrev().toString()
      : LexoRank.middle().toString();
    rankByTaskId.set(task._id, newRank);
    rankBoundary = newRank;
  }

  for (const task of sortedProjectTasks) {
    if (unarchivedIds.has(task._id)) continue;

    const fallbackListKey = await resolveUnarchiveListKey(task.listKey);
    await patchTask(ctx, task._id, {
      isArchived: false,
      archivedAt: undefined,
      archivedBy: undefined,
      rank: rankByTaskId.get(task._id) ?? task.rank,
      ...(fallbackListKey ? { listKey: fallbackListKey, sectionId: undefined } : {}),
    });
    unarchivedIds.add(task._id);

    const descendants = await getDescendants(ctx, task._id);
    for (const descendant of descendants) {
      if (unarchivedIds.has(descendant._id)) continue;
      await patchTask(ctx, descendant._id, {
        isArchived: false,
        archivedAt: undefined,
        archivedBy: undefined,
        ...(fallbackListKey ? { listKey: fallbackListKey } : {}),
      });
      unarchivedIds.add(descendant._id);
    }

    await logTaskActivity.unarchived(ctx, {
      taskId: task._id,
      userId,
    });
  }
}

/** Deletes a section; its tasks move to No section in the same mutation. */
export async function removeSection(ctx: MutationCtx, sectionId: Id<"taskSections">): Promise<void> {
  // ponytail: single-mutation clear, like labels; batch via scheduler past ~5k tasks per section.
  for (const task of await listTasksBySection(ctx, sectionId)) {
    await patchTask(ctx, task._id, { sectionId: undefined });
  }
  await deleteSection(ctx, sectionId);
}

type TaskNode = { task: Doc<"tasks">; children: TaskNode[] };

// A task's own Occurrences are not subtasks to copy, or each Occurrence would carry every earlier one.
async function collectTaskTree(ctx: MutationCtx, task: Doc<"tasks">): Promise<TaskNode> {
  const children = await listChildTasks(ctx, task._id);
  const nodes: TaskNode[] = [];
  for (const child of children) if (child.occurrenceOf?.taskId !== task._id) nodes.push(await collectTaskTree(ctx, child));
  return { task, children: nodes };
}

function countNodes(node: TaskNode): number {
  return 1 + node.children.reduce((sum, child) => sum + countNodes(child), 0);
}

/**
 * Copies a task and its subtasks, minus its own Occurrences, as `createdBy`, reserving every ref in one counter write (OS-935).
 * Used by `tasks.core.duplicate` and Run now. Not copied: attachments, artifacts, comments, links, threads.
 */
export async function copyTaskTree(
  ctx: MutationCtx,
  args: {
    project: Doc<"projects">;
    source: Doc<"tasks">;
    createdBy: Id<"users">;
    parentId: Id<"tasks"> | undefined;
    clientId: string;
    rank: string;
    /** Every copied task gets this status instead of its own. */
    status?: Status;
    /** Every copied task goes to this List; the root lands in no section. */
    listKey?: string;
    /** Overrides for the root copy only. */
    root?: Partial<Pick<Doc<"tasks">, "name" | "dueDate" | "occurrenceOf" | "createdAttribution">>;
  }
): Promise<{ taskId: Id<"tasks">; refNumber: number }> {
  const { project, createdBy } = args;
  const tree = await collectTaskTree(ctx, args.source);
  let refNumber = await reserveTaskRefNumbers(ctx, project._id, countNodes(tree));
  const rootRefNumber = refNumber;

  const copy = async (node: TaskNode, parentId: Id<"tasks"> | undefined, clientId: string, rank: string): Promise<Id<"tasks">> => {
    const { task } = node;
    const nodeRefNumber = refNumber++;
    const name = (node === tree ? args.root?.name : undefined) ?? task.name;
    const taskId = await insertTask(ctx, {
      projectId: task.projectId,
      parentId,
      taskTypeKey: resolveTaskTypeKey(task.taskTypeKey),
      clientId,
      refNumber: nodeRefNumber,
      name,
      description: task.description,
      searchText: buildTaskSearchText(project.alias, {
        refNumber: nodeRefNumber,
        name,
        description: task.description,
        tags: task.tags,
      }),
      priority: task.priority,
      dueDate: task.dueDate,
      status: task.status,
      listKey: args.listKey ?? task.listKey,
      ...getTaskAssigneeSplit(task),
      tags: [...task.tags],
      labelId: task.labelId,
      checklistId: task.checklistId,
      sectionId: parentId || args.listKey ? undefined : task.sectionId,
      rank,
      createdBy,
      ...(args.status ? { status: args.status } : {}),
      ...(node === tree ? args.root : {}),
    });
    for (const child of node.children) {
      await copy(child, taskId, crypto.randomUUID(), child.task.rank);
    }
    return taskId;
  };

  const taskId = await copy(tree, args.parentId, args.clientId, args.rank);
  return { taskId, refNumber: rootRefNumber };
}

/** Stores a new description read copy with its search text; logs the edit unless `logAs` is null. */
export async function writeTaskDescription(
  ctx: MutationCtx,
  task: Doc<"tasks">,
  description: string | null,
  logAs: { userId: Id<"users">; attribution: Attribution | undefined } | null
): Promise<void> {
  if ((description ?? undefined) === task.description) return;
  const project = await getProjectById(ctx, task.projectId);
  if (!project) throw new ConvexError("Workspace not found");
  await patchTask(ctx, task._id, {
    description: description ?? undefined,
    searchText: buildTaskSearchText(project.alias, { ...task, description: description ?? undefined }),
  });
  if (logAs) await logTaskActivity.descriptionEdited(ctx, { taskId: task._id, ...logAs });
}
