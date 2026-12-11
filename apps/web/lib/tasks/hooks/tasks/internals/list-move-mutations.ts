import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { collectTaskAndDescendantIds } from "@/lib/tasks/tree";
import type { TaskRowsCache } from "./query-state";

export function useTaskListMoveMutationHandles({
  rowsCache,
  normalizedSelectedListRef,
}: {
  rowsCache: TaskRowsCache | null;
  normalizedSelectedListRef: string | null;
}) {
  const moveToListMutation = useMutation(api.tasks.core.move.toList).withOptimisticUpdate((localStore, args) => {
    // A move keeps the task page's rows; only a List view drops them.
    if (rowsCache?.kind !== "list") return;
    const currentTasks = rowsCache.get(localStore);
    if (!currentTasks) return;

    const rootIds = new Set(args.rootIds.map(String));
    const idsToMove = collectTaskAndDescendantIds(currentTasks, rootIds);
    const targetListRef = (args.listRef ?? args.listId)?.trim().toUpperCase();
    if (!targetListRef) return;
    if (normalizedSelectedListRef === targetListRef) {
      return;
    }

    rowsCache.set(localStore, currentTasks.filter((task) => !idsToMove.has(task._id)));
  });

  return { moveToListMutation };
}

export type TaskListMoveMutationHandles = ReturnType<typeof useTaskListMoveMutationHandles>;
