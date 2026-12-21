import { mutation } from "../../_generated/server";
import type { Id, Doc } from "../../_generated/dataModel";
import { v, ConvexError } from "convex/values";
import { LexoRank } from "lexorank";
import { AGENT, getAuthenticatedAccess } from "../../lib/access/auth";
import { requireAuthorizedProject } from "../../lib/access/permissions";
import { ProjectPermission } from "@/lib/authz/permissions";
import { parsePersistedTaskListKey } from "../../lib/contracts/taskListKeys";
import {
  isResolvedSystemTaskList,
  loadTaskListMapForTasks,
  resolveOptionalProjectTaskList,
} from "../lib/lists/resolution";
import {
  toSystemTaskListSummary,
  toMcpTaskListSummary,
} from "../lib/lists/validators";
import { logTaskActivity } from "../lib/activity/logger";
import { moveToListResultValidator, moveToPositionResultValidator, type TaskUpdateFields } from "../lib/validators";
import { getAppendRankForParent, getTopRootRankForList, planGroupInsert } from "../lib/ranking";
import { getAncestorIds, getDescendants, getRootTask, isDescendantOf } from "../lib/tree";
import { MAX_TASKS_PER_MOVE } from "../lib/constants";
import { getActiveTaskById, getTaskById, patchTask } from "../lib/tasksRepo";
import { ensure } from "../../lib/shared/ensure";
import { assertSectionInList, getSectionEdgeRoot } from "../lib/taskSectionsRepo";
import { errors } from "../errors";
import { attributionTokenArgs, verifyThreadContext } from "../../lib/access/threadContext";

export const toParent = mutation({
  args: {
    id: v.id("tasks"),
    parentId: v.union(v.id("tasks"), v.null()), // null = make top-level
    rank: v.optional(v.string()), // New rank within new parent's children
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey, AGENT);

    const task = await ensure(getActiveTaskById(ctx, args.id)).notNull(
      errors.TASK_NOT_FOUND
    );

    await requireAuthorizedProject(ctx, principal, task.projectId, ProjectPermission.TASK_UPDATE);

    // Prevent setting parent to self
    if (args.parentId === args.id) {
      throw new ConvexError(errors.TASK_CANNOT_BE_OWN_PARENT);
    }

    const currentParentId = task.parentId ?? null;
    if (args.rank === undefined && currentParentId === args.parentId) {
      return null;
    }

    // Get old parent info for logging
    const oldParentId = task.parentId;
    const oldParent = oldParentId ? await getTaskById(ctx, oldParentId) : null;

    // Validate new parent if provided
    let newParent = null;
    if (args.parentId) {
      newParent = await getActiveTaskById(ctx, args.parentId);
      if (!newParent) {
        throw new ConvexError(errors.PARENT_TASK_NOT_FOUND);
      }
      if (newParent.projectId !== task.projectId) {
        throw new ConvexError(errors.PARENT_TASK_DIFFERENT_PROJECT);
      }
      if (newParent.listKey !== task.listKey) {
        throw new ConvexError(errors.SUBTASK_LIST_MUST_MATCH_PARENT);
      }

      // Prevent circular reference - can't set parent to a descendant
      const isCircular = await isDescendantOf(ctx, args.id, args.parentId);
      if (isCircular) {
        throw new ConvexError(errors.TASK_PARENT_CANNOT_BE_DESCENDANT);
      }
    }

    const rank =
      args.rank ??
      (await getAppendRankForParent(ctx, task.projectId, args.parentId, task.isArchived));

    // Only roots carry a section; a promoted subtask keeps its old root's.
    const root = await getRootTask(ctx, task);
    await patchTask(ctx, args.id, {
      parentId: args.parentId ?? undefined,
      rank,
      sectionId: args.parentId ? undefined : root.sectionId,
    });

    // Log activity if parent actually changed
    if (oldParentId !== args.parentId) {
      await logTaskActivity.parentChanged(ctx, {
        taskId: args.id,
        userId: user._id,
        attribution: await verifyThreadContext(args.attributionToken, principal),
        oldParent,
        newParent,
      });
    }

    return null;
  },
});

/**
 * Places 1-25 tasks after or before a task, first in a group, at a group's end, or at a section's end or top
 * (docs/specs/task-lists.md#placing-tasks-os-3050, docs/specs/task-sections.md#cli-and-mcp).
 */
export const toPosition = mutation({
  args: {
    taskIds: v.array(v.id("tasks")),
    parentId: v.optional(v.union(v.id("tasks"), v.null())), // null = top-level
    afterTaskId: v.optional(v.union(v.id("tasks"), v.null())), // null = first in the group
    beforeTaskId: v.optional(v.id("tasks")),
    sectionId: v.optional(v.union(v.id("taskSections"), v.null())), // null = No section; puts the tasks at the top level
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: moveToPositionResultValidator,
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey, AGENT);
    const anchorId = args.afterTaskId ?? args.beforeTaskId;
    const toSection = args.sectionId !== undefined;
    ensure(toSection || args.parentId !== undefined || args.afterTaskId !== undefined || args.beforeTaskId !== undefined).isTrue(
      errors.MOVE_POSITION_REQUIRED
    );
    ensure(args.afterTaskId === undefined || args.beforeTaskId === undefined).isTrue(errors.MOVE_ONE_POSITION);
    ensure(!anchorId || args.parentId === undefined).isTrue(errors.MOVE_ANCHOR_SETS_PARENT);
    ensure(!toSection || (!anchorId && args.parentId === undefined)).isTrue(errors.MOVE_SECTION_SETS_PLACE);
    ensure(args.taskIds.length > 0).isTrue(errors.AT_LEAST_ONE_TASK_REQUIRED);
    ensure(args.taskIds.length <= MAX_TASKS_PER_MOVE).isTrue(errors.tooManyTasksToMove(MAX_TASKS_PER_MOVE));

    const taskIds = [...new Set(args.taskIds)];
    const tasks = await Promise.all(
      taskIds.map((id) => ensure(getActiveTaskById(ctx, id)).notNull(errors.TASK_NOT_FOUND))
    );
    const { projectId, listKey } = tasks[0];
    ensure(tasks.every((task) => task.projectId === projectId)).isTrue(errors.TASKS_SAME_PROJECT);
    await requireAuthorizedProject(ctx, principal, projectId, ProjectPermission.TASK_UPDATE);
    // Archived reads order by archivedAt, so a rank there would show nowhere.
    ensure(tasks.every((task) => !task.isArchived)).isTrue(errors.MOVE_ARCHIVED);
    ensure(tasks.every((task) => task.listKey === listKey)).isTrue(errors.MOVE_TASKS_SAME_LIST);

    const movedIds = new Set(taskIds);
    for (const task of tasks) {
      const ancestors = await getAncestorIds(ctx, task);
      ensure(ancestors.every((id) => !movedIds.has(id))).isTrue(errors.MOVE_ROOTS_NO_OVERLAP);
    }

    const anchor = anchorId ? await ensure(getActiveTaskById(ctx, anchorId)).notNull(errors.TASK_NOT_FOUND) : null;
    let parentId: Id<"tasks"> | null;
    if (anchor) {
      parentId = anchor.parentId ?? null;
    } else if (args.parentId !== undefined) {
      parentId = args.parentId;
    } else if (toSection) {
      parentId = null;
    } else {
      // First, with no group named: the tasks' current group.
      parentId = tasks[0].parentId ?? null;
      ensure(tasks.every((task) => (task.parentId ?? null) === parentId)).isTrue(errors.MOVE_FIRST_MIXED_GROUPS);
    }
    const parent = parentId ? await ensure(getActiveTaskById(ctx, parentId)).notNull(errors.PARENT_TASK_NOT_FOUND) : null;

    const target = anchor ?? parent;
    if (target) {
      ensure(!target.isArchived).isTrue(errors.MOVE_ARCHIVED);
      ensure(target.projectId === projectId && target.listKey === listKey).isTrue(errors.MOVE_TARGET_OTHER_LIST);
      const targetPath = [target._id, ...(await getAncestorIds(ctx, target))];
      ensure(targetPath.every((id) => !movedIds.has(id))).isTrue(errors.MOVE_TARGET_INSIDE_MOVED);
    }

    const side = args.beforeTaskId || args.afterTaskId === null ? "before" : "after";
    // A section's first or last root; an empty section or No section falls back to the List's edge.
    const section = args.sectionId ? await assertSectionInList(ctx, { projectId, listKey, sectionId: args.sectionId }) : null;
    const sectionEdge = section ? await getSectionEdgeRoot(ctx, section, side === "before" ? "asc" : "desc", movedIds) : null;
    const plan = await planGroupInsert(ctx, { projectId, parentId, listKey }, { side, anchor: anchor ?? sectionEdge }, taskIds);

    const movedById = new Map(tasks.map((task) => [task._id, task]));
    const attribution = await verifyThreadContext(args.attributionToken, principal);
    for (const { id, rank } of plan) {
      const task = movedById.get(id);
      if (!task) {
        await patchTask(ctx, id, { rank });
        continue;
      }
      // Only roots carry a section: the named one, X's when placed next to it, else the old root's.
      const sectionId = parent
        ? undefined
        : toSection
          ? (args.sectionId ?? undefined)
          : anchor
            ? anchor.sectionId
            : (await getRootTask(ctx, task)).sectionId;
      await patchTask(ctx, id, { parentId: parentId ?? undefined, rank, sectionId });
      if ((task.parentId ?? null) !== parentId) {
        await logTaskActivity.parentChanged(ctx, {
          taskId: id,
          userId: user._id,
          attribution,
          oldParent: task.parentId ? await getTaskById(ctx, task.parentId) : null,
          newParent: parent,
        });
      }
    }

    return { taskIds, parentId };
  },
});

export const toList = mutation({
  args: {
    rootIds: v.array(v.id("tasks")),
    listId: v.optional(v.string()),
    listRef: v.optional(v.string()),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: moveToListResultValidator,
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey, AGENT);
    if (args.rootIds.length === 0) {
      throw new ConvexError(errors.AT_LEAST_ONE_TASK_REQUIRED);
    }

    const uniqueRootIds = [...new Set(args.rootIds)];
    const rootTasks = await Promise.all(
      uniqueRootIds.map((id) => getTaskById(ctx, id))
    );
    const validRootTasks = rootTasks.filter(
      (task): task is Doc<"tasks"> => task !== null && !task.isDeleted
    );
    if (validRootTasks.length !== rootTasks.length) {
      throw new ConvexError(errors.TASK_NOT_FOUND);
    }

    const projectId = validRootTasks[0].projectId;
    if (validRootTasks.some((task) => task.projectId !== projectId)) {
      throw new ConvexError(errors.TASKS_SAME_PROJECT);
    }

    const { project } = await requireAuthorizedProject(
      ctx,
      principal,
      projectId,
      ProjectPermission.TASK_UPDATE
    );

    const listFilter = await resolveOptionalProjectTaskList(ctx, {
      ...args,
      projectId,
    });
    if (!listFilter) {
      throw new ConvexError(errors.LIST_NOT_FOUND);
    }
    const movingToSystemList = isResolvedSystemTaskList(listFilter);
    const attribution = await verifyThreadContext(args.attributionToken, principal);

    const subtrees = await Promise.all(
      validRootTasks.map(async (root) => [root, ...(await getDescendants(ctx, root._id))])
    );
    const seenMovedTaskIds = new Set<Id<"tasks">>();
    for (const subtree of subtrees) {
      for (const task of subtree) {
        if (seenMovedTaskIds.has(task._id)) {
          throw new ConvexError(errors.MOVE_ROOTS_NO_OVERLAP);
        }
        seenMovedTaskIds.add(task._id);
      }
    }
    const movedTasks = subtrees.flat();
    if (movedTasks.some((task) => task.isArchived)) {
      throw new ConvexError(errors.ARCHIVED_TASKS_NO_LIST);
    }

    const oldListById = await loadTaskListMapForTasks(ctx, movedTasks);
    const targetListKey = listFilter.listKey;
    let nextRootRank = await getTopRootRankForList(ctx, projectId, targetListKey);
    const rootRankById = new Map<Id<"tasks">, string>();
    for (const root of [...validRootTasks].reverse()) {
      const rank = LexoRank.parse(nextRootRank).genPrev().toString();
      rootRankById.set(root._id, rank);
      nextRootRank = rank;
    }

    for (const subtree of subtrees) {
      const root = subtree[0];
      const rootRank = rootRankById.get(root._id);
      if (!rootRank) {
        throw new Error("Missing target List rank");
      }
      const oldParent = root.parentId
        ? await getTaskById(ctx, root.parentId)
        : null;

      for (const task of subtree) {
        const patchData: TaskUpdateFields = {
          listKey: targetListKey,
          sectionId: undefined,
        };

        if (task._id === root._id) {
          patchData.parentId = undefined;
          patchData.rank = rootRank;
        }

        await patchTask(ctx, task._id, patchData);

        if (task.listKey !== targetListKey) {
          const oldListId = parsePersistedTaskListKey(task.listKey);
          await logTaskActivity.listChanged(ctx, {
            taskId: task._id,
            userId: user._id,
            attribution,
            oldList: oldListId ? oldListById.get(oldListId) ?? null : null,
            newList: movingToSystemList ? null : listFilter.list,
            oldListId: oldListId ?? undefined,
            ...(movingToSystemList
              ? { newListSystem: listFilter.system }
              : {}),
          });
        }
      }

      if (root.parentId !== undefined) {
        await logTaskActivity.parentChanged(ctx, {
          taskId: root._id,
          userId: user._id,
          attribution,
          oldParent,
          newParent: null,
        });
      }
    }

    return {
      taskIds: movedTasks.map((task) => task._id),
      list: movingToSystemList
        ? toSystemTaskListSummary(listFilter.system)
        : toMcpTaskListSummary(listFilter.list, project.defaultListId),
    };
  },
});
