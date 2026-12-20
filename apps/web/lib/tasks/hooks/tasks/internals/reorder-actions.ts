import { useCallback, type RefObject } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { toastMutationRejection } from "@/lib/errors";
import { planRankInsert, type RankUpdate } from "@/lib/tasks/rank";
import { planClosedTasksToBottom } from "@/lib/tasks/closed-task-ordering";
import { toTaskMutationArgs } from "@/lib/tasks/task-mutations";
import { pendingDetailsFromUpdate } from "@/lib/tasks/optimistic-assignees";
import type { ReorderPosition, Task, TaskUpdate } from "@/lib/tasks/types";
import { getChildren } from "@/lib/tasks/tree";
import type { OptimisticAssigneeDetailsStore } from "./optimistic-assignee-details";
import type { TaskCrudMutationHandles } from "./crud-mutations";
import type { TaskRankMutationHandles } from "./rank-mutations";

export function useTaskReorderActions({
  tasksRef,
  assigneeDetails,
  updateMutation,
  updateRankMutation,
  batchUpdateRanksMutation,
}: {
  tasksRef: RefObject<Task[]>;
  assigneeDetails: OptimisticAssigneeDetailsStore;
  updateMutation: TaskCrudMutationHandles["updateMutation"];
  updateRankMutation: TaskRankMutationHandles["updateRankMutation"];
  batchUpdateRanksMutation: TaskRankMutationHandles["batchUpdateRanksMutation"];
}) {
  const reorderTasks = useCallback(
    (sourceId: string, targetId: string, parentId?: string | null, position: ReorderPosition = "before") => {
      if (sourceId === targetId) return;

      const items = tasksRef.current;
      const isAddTaskTarget = targetId.startsWith("add-");

      let effectiveParentId: string | null;
      if (parentId !== undefined) {
        effectiveParentId = parentId;
      } else if (isAddTaskTarget) {
        effectiveParentId = targetId === "add-root" ? null : targetId.slice(4);
      } else {
        const targetTask = items.find((t) => t._id === targetId);
        effectiveParentId = targetTask?.parentId ?? null;
      }

      const siblings = getChildren(effectiveParentId, items).filter((t) => t._id !== sourceId);

      let insertIndex = siblings.length;
      if (!isAddTaskTarget) {
        const targetIndex = siblings.findIndex((t) => t._id === targetId);
        if (targetIndex === -1) return;
        insertIndex = position === "after" ? targetIndex + 1 : targetIndex;
      }

      const sourceTask = items.find((task) => task._id === sourceId);
      const moved = splitRankPlan(
        planRankInsert(siblings, insertIndex, [sourceId as Id<"tasks">]),
        [sourceId],
        sourceTask?.parentId === effectiveParentId,
        (updates) => batchUpdateRanksMutation({ updates }).catch(toastMutationRejection)
      );
      for (const update of moved) {
        updateRankMutation(update).catch(toastMutationRejection);
      }
    },
    [batchUpdateRanksMutation, updateRankMutation, tasksRef]
  );

  const moveTask = useCallback(
    (sourceId: string, updates: TaskUpdate, rankTarget?: { targetTaskId: string; position: ReorderPosition }) => {
      const pendingUpdateDetails = pendingDetailsFromUpdate(updates);
      if (pendingUpdateDetails) {
        assigneeDetails.queue(sourceId, pendingUpdateDetails);
      }

      if (!rankTarget) {
        updateMutation(toTaskMutationArgs(sourceId, updates)).catch(toastMutationRejection);
        return;
      }

      const items = tasksRef.current;
      const siblings = getChildren(null, items).filter((t) => t._id !== sourceId);
      const targetIndex = siblings.findIndex((t) => t._id === rankTarget.targetTaskId);
      if (targetIndex === -1) {
        updateMutation(toTaskMutationArgs(sourceId, updates)).catch(toastMutationRejection);
        return;
      }

      const insertIndex = rankTarget.position === "after" ? targetIndex + 1 : targetIndex;

      const sourceTask = items.find((task) => task._id === sourceId);
      const [moved] = splitRankPlan(
        planRankInsert(siblings, insertIndex, [sourceId as Id<"tasks">]),
        [sourceId],
        sourceTask?.parentId === null,
        (updates) => batchUpdateRanksMutation({ updates }).catch(toastMutationRejection)
      );
      updateMutation(toTaskMutationArgs(sourceId, moved ? { ...updates, rank: moved.rank } : updates)).catch(
        toastMutationRejection
      );
    },
    [assigneeDetails, batchUpdateRanksMutation, tasksRef, updateMutation]
  );

  const reorderMultiple = useCallback(
    (ids: string[], targetId: string, parentId?: string | null, position: ReorderPosition = "before") => {
      const items = tasksRef.current;
      const isAddTaskTarget = targetId.startsWith("add-");

      if (!isAddTaskTarget && ids.includes(targetId)) return;

      let effectiveParentId: string | null;
      if (parentId !== undefined) {
        effectiveParentId = parentId;
      } else if (isAddTaskTarget) {
        effectiveParentId = targetId === "add-root" ? null : targetId.slice(4);
      } else {
        const targetTask = items.find((t) => t._id === targetId);
        effectiveParentId = targetTask?.parentId ?? null;
      }

      const allSiblings = getChildren(effectiveParentId, items);
      const remaining = allSiblings.filter((t) => !ids.includes(t._id as string));
      const selected = items.filter((t) => ids.includes(t._id as string));

      let insertIndex: number;
      if (isAddTaskTarget) {
        insertIndex = remaining.length;
      } else {
        const targetIndex = remaining.findIndex((t) => t._id === targetId);
        if (targetIndex === -1) return;
        insertIndex = position === "after" ? targetIndex + 1 : targetIndex;
      }

      const selectedIds = selected.map((task) => task._id);
      const moved = splitRankPlan(
        planRankInsert(remaining, insertIndex, selectedIds),
        selectedIds,
        selected.every((task) => task.parentId === effectiveParentId),
        (updates) => batchUpdateRanksMutation({ updates }).catch(toastMutationRejection)
      );
      for (const update of moved) {
        updateRankMutation(update).catch(toastMutationRejection);
      }
    },
    [batchUpdateRanksMutation, updateRankMutation, tasksRef]
  );

  const moveClosedToBottom = useCallback(
    (rootIds: string[]) => {
      const rootIdSet = new Set(rootIds);
      const orderedRoots = tasksRef.current.filter((task) => rootIdSet.has(String(task._id))).sort((a, b) => a.rank.localeCompare(b.rank));
      const plan = planClosedTasksToBottom(orderedRoots);
      if (plan.updates.length === 0) return;

      batchUpdateRanksMutation({
        updates: plan.updates.map((update) => ({
          id: update.id,
          rank: update.rank,
        })),
      }).catch(toastMutationRejection);
    },
    [batchUpdateRanksMutation, tasksRef]
  );

  return {
    reorderTasks,
    reorderMultiple,
    moveTask,
    moveClosedToBottom,
  };
}

/**
 * Sends a plan's healed run as one batch and returns the moved tasks' updates left to write.
 * Moved tasks join the batch only when they already share the run's scope.
 */
function splitRankPlan(
  plan: RankUpdate<Id<"tasks">>[],
  movedIds: readonly string[],
  movedInScope: boolean,
  sendBatch: (updates: RankUpdate<Id<"tasks">>[]) => void
): RankUpdate<Id<"tasks">>[] {
  if (plan.length === movedIds.length) return plan;
  if (movedInScope) {
    sendBatch(plan);
    return [];
  }
  sendBatch(plan.filter((update) => !movedIds.includes(update.id)));
  return plan.filter((update) => movedIds.includes(update.id));
}
