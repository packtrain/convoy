import type { ReactNode } from "react";
import type { DefaultListId } from "@/lib/task-lists/system-lists";
import type { TaskListItem } from "./task-list-types";

export interface TaskListSystemRow {
  key: string;
  label: string;
  icon: ReactNode;
}

/** The List `listId` names, else the default task list. Null when that is Backlog, which has no row. */
export function resolveDefaultTaskList(
  lists: readonly TaskListItem[],
  listId?: DefaultListId | null
) {
  return (
    lists.find((list) =>
      listId ? list._id === listId : list.isDefault
    ) ?? null
  );
}

export function matchesTaskListMenuQuery(
  list: Pick<TaskListItem, "name" | "ref">,
  normalizedQuery: string
) {
  return (
    !normalizedQuery ||
    list.name.toLocaleLowerCase().includes(normalizedQuery) ||
    list.ref.toLocaleLowerCase().includes(normalizedQuery)
  );
}

export function filterSystemRows<T extends TaskListSystemRow>(
  systemRows: readonly T[],
  normalizedQuery: string
) {
  if (!normalizedQuery) {
    return [...systemRows];
  }

  return systemRows.filter((row) =>
    row.label.toLocaleLowerCase().includes(normalizedQuery)
  );
}
