import { useMemo } from "react";
import { useQuery } from "convex/react";
import type { OptimisticLocalStore } from "convex/browser";
import type { FunctionReturnType } from "convex/server";
import type { Id } from "@/convex/_generated/dataModel";
import { api } from "@/convex/_generated/api";
import { useLastResolvedValue } from "@/hooks/react/use-last-resolved-value";
import type { ArchiveFilter, StatusFilterKey } from "@/lib/tasks/types";

export type TaskListQueryArgs = {
  projectId: Id<"projects">;
  archiveFilter: ArchiveFilter;
  listRef?: string;
};

export type ListedTask = NonNullable<FunctionReturnType<typeof api.tasks.core.listByProject>>[number];

/** The cached rows the optimistic updates patch: a List, or a task page's subtree (docs/specs/task-page.md#data). */
export type TaskRowsCache = {
  kind: "list" | "subtree";
  /** The task page's ref, for a subtree. */
  subtreeRef?: string;
  get: (localStore: OptimisticLocalStore) => ListedTask[] | undefined;
  set: (localStore: OptimisticLocalStore, rows: ListedTask[]) => void;
};

export function normalizeSelectedListRef(selectedListRef: string | null): string | null {
  return selectedListRef?.trim().toUpperCase() || null;
}

export function buildTaskListQueryArgs({
  projectId,
  archiveFilter,
  normalizedSelectedListRef,
}: {
  projectId: Id<"projects"> | undefined;
  archiveFilter: ArchiveFilter;
  normalizedSelectedListRef: string | null;
}): TaskListQueryArgs | null {
  if (!projectId) return null;

  return {
    projectId,
    archiveFilter,
    listRef: normalizedSelectedListRef ?? undefined,
  };
}

export function useTaskListQueryState({
  projectId,
  archiveFilter,
  statusFilter,
  selectedListRef,
  subtreeRef,
}: {
  projectId: Id<"projects"> | undefined;
  archiveFilter: ArchiveFilter;
  statusFilter: StatusFilterKey;
  selectedListRef: string | null;
  /** Set on the task page: its subtree replaces the List subscription. */
  subtreeRef: string | null;
}) {
  const normalizedSelectedListRef = useMemo(() => normalizeSelectedListRef(selectedListRef), [selectedListRef]);
  const listByProjectArgs = useMemo(
    () =>
      subtreeRef
        ? null
        : buildTaskListQueryArgs({
            projectId,
            archiveFilter,
            normalizedSelectedListRef,
          }),
    [archiveFilter, normalizedSelectedListRef, projectId, subtreeRef]
  );
  const subtreeArgs = useMemo(() => (projectId && subtreeRef ? { projectId, ref: subtreeRef } : null), [projectId, subtreeRef]);

  const queriedListData = useQuery(api.tasks.core.listByProject, listByProjectArgs ?? "skip");
  const queriedSubtreeData = useQuery(api.tasks.core.getSubtree, subtreeArgs ?? "skip");
  const queriedTasksData = subtreeRef ? queriedSubtreeData : queriedListData;
  const tasksData = useLastResolvedValue({
    cacheKey: projectId
      ? subtreeRef
        ? `subtree:${projectId}:${subtreeRef}`
        : `tasks:${projectId}:${archiveFilter}:${statusFilter}:${normalizedSelectedListRef ?? ""}`
      : null,
    // A subtask's page opens from the subtree already loaded, which holds its row.
    fallbackCacheKey: projectId
      ? subtreeRef
        ? `subtree:${projectId}:last`
        : `tasks:${projectId}:${archiveFilter}:${statusFilter}:last`
      : null,
    enabled: Boolean(projectId),
    value: queriedTasksData,
  });

  const rowsCache = useMemo((): TaskRowsCache | null => {
    if (subtreeArgs) {
      return {
        kind: "subtree",
        subtreeRef: subtreeArgs.ref,
        get: (localStore) => localStore.getQuery(api.tasks.core.getSubtree, subtreeArgs),
        set: (localStore, rows) => localStore.setQuery(api.tasks.core.getSubtree, subtreeArgs, rows),
      };
    }
    if (listByProjectArgs) {
      return {
        kind: "list",
        get: (localStore) => localStore.getQuery(api.tasks.core.listByProject, listByProjectArgs),
        set: (localStore, rows) => localStore.setQuery(api.tasks.core.listByProject, listByProjectArgs, rows),
      };
    }
    return null;
  }, [listByProjectArgs, subtreeArgs]);

  return {
    normalizedSelectedListRef,
    listByProjectArgs,
    rowsCache,
    queriedTasksData,
    tasksData,
    isLoading: queriedTasksData === undefined,
  };
}
