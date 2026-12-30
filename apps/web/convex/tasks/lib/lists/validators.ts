import { v, type Infer } from "convex/values";
import type { Doc, Id } from "../../../_generated/dataModel";
import {
  BACKLOG_SYSTEM_LIST,
  findSystemTaskListByListKey,
  getDefaultViewListId,
  systemTaskListKeyValidator,
  type DefaultListId,
  type SystemTaskListKey,
} from "@/lib/task-lists/system-lists";
import { parsePersistedTaskListKey } from "../../../lib/contracts/taskListKeys";
import {
  boardGroupByValidator,
  listGroupByValidator,
  boardRowGroupByValidator,
  projectViewModeValidator,
} from "../../../lib/contracts/validators";

export const taskListPublicValidator = v.object({
  type: v.literal("list"),
  _id: v.id("taskLists"),
  _creationTime: v.number(),
  projectId: v.id("projects"),
  name: v.string(),
  ref: v.string(),
  rank: v.optional(v.string()),
  color: v.optional(v.string()),
  isArchived: v.boolean(),
  /** The default task list. */
  isDefault: v.boolean(),
  isDefaultView: v.boolean(),
  isPinned: v.boolean(),
  archivedAt: v.optional(v.number()),
  archivedBy: v.optional(v.id("users")),
  // Absent = inherit the project default view (OS-1566).
  defaultViewMode: v.optional(projectViewModeValidator),
  defaultBoardGroupBy: v.optional(boardGroupByValidator),
  defaultListGroupBy: v.optional(listGroupByValidator),
  defaultBoardRowGroupBy: v.optional(boardRowGroupByValidator),
  createdBy: v.id("users"),
  updatedBy: v.id("users"),
  createdAt: v.number(),
  updatedAt: v.number(),
});

// Sidebar pinned-List entry. Persisted Lists carry their full public shape
// (whose `type: "list"` discriminates the union); system Lists (Backlog) have
// no `taskLists` row, so they surface as a thin variant identified by their
// stable key. Discriminated by `type`.
export const systemTaskListPublicValidator = v.object({
  type: v.literal("system"),
  key: systemTaskListKeyValidator,
  ref: v.literal(BACKLOG_SYSTEM_LIST.ref),
  name: v.literal(BACKLOG_SYSTEM_LIST.name),
  isDefault: v.boolean(),
  isDefaultView: v.boolean(),
  isPinned: v.boolean(),
});

export const pinnedSidebarListValidator = v.union(taskListPublicValidator, systemTaskListPublicValidator);

export const mcpTaskListSummaryValidator = v.object({
  id: v.union(v.id("taskLists"), v.literal(BACKLOG_SYSTEM_LIST.ref)),
  ref: v.string(),
  name: v.string(),
  isDefault: v.boolean(),
  type: v.union(v.literal("list"), v.literal("system")),
});

// Rendered for tasks whose persisted List row was deleted. Archived tasks keep
// their stale `listKey` when their List is deleted, so this is their display
// fallback rather than a data error.
export const REMOVED_TASK_LIST_NAME = "Deleted list";

export const structuredTaskListValidator = v.union(
  v.object({
    type: v.literal("list"),
    id: v.id("taskLists"),
    ref: v.string(),
    name: v.string(),
    color: v.optional(v.string()),
    isArchived: v.boolean(),
  }),
  v.object({
    type: v.literal("system"),
    key: v.literal(BACKLOG_SYSTEM_LIST.key),
    ref: v.literal(BACKLOG_SYSTEM_LIST.ref),
    name: v.literal(BACKLOG_SYSTEM_LIST.name),
  }),
  v.object({
    type: v.literal("removed"),
    name: v.literal(REMOVED_TASK_LIST_NAME),
  })
);

type ProjectDefaultLists = Pick<Doc<"projects">, "defaultListId" | "defaultViewListId">;

/** Both defaults are project pointers, not flags on the List row. */
export function toDefaultListFlags(listId: DefaultListId, project: ProjectDefaultLists) {
  return {
    isDefault: project.defaultListId === listId,
    isDefaultView: getDefaultViewListId(project) === listId,
  };
}

export function toTaskListPublic(list: Doc<"taskLists">, project: ProjectDefaultLists) {
  return {
    type: "list" as const,
    _id: list._id,
    _creationTime: list._creationTime,
    projectId: list.projectId,
    name: list.name,
    ref: list.ref,
    ...(list.rank === undefined ? {} : { rank: list.rank }),
    ...(list.color === undefined ? {} : { color: list.color }),
    isArchived: list.isArchived,
    ...toDefaultListFlags(list._id, project),
    isPinned: list.isPinned ?? false,
    ...(list.archivedAt === undefined ? {} : { archivedAt: list.archivedAt }),
    ...(list.archivedBy === undefined ? {} : { archivedBy: list.archivedBy }),
    ...(list.defaultViewMode === undefined
      ? {}
      : { defaultViewMode: list.defaultViewMode }),
    ...(list.defaultListGroupBy === undefined ? {} : { defaultListGroupBy: list.defaultListGroupBy }),
    ...(list.defaultBoardRowGroupBy === undefined ? {} : { defaultBoardRowGroupBy: list.defaultBoardRowGroupBy }),
    ...(list.defaultBoardGroupBy === undefined
      ? {}
      : { defaultBoardGroupBy: list.defaultBoardGroupBy }),
    createdBy: list.createdBy,
    updatedBy: list.updatedBy,
    createdAt: list.createdAt,
    updatedAt: list.updatedAt,
  };
}

// Maps a system List's key to its public shape. Exhaustive so
// adding a new system List is a compile error here rather than a silent bug.
export function toSystemTaskListPublic(key: SystemTaskListKey, project: ProjectDefaultLists & Pick<Doc<"projects">, "pinnedSystemLists">) {
  switch (key) {
    case BACKLOG_SYSTEM_LIST.key:
      return {
        type: "system" as const,
        key: BACKLOG_SYSTEM_LIST.key,
        ref: BACKLOG_SYSTEM_LIST.ref,
        name: BACKLOG_SYSTEM_LIST.name,
        ...toDefaultListFlags(key, project),
        isPinned: (project.pinnedSystemLists ?? []).some((pin) => pin.key === key),
      };
    default: {
      const unhandled: never = key;
      throw new Error(`Unhandled system List: ${String(unhandled)}`);
    }
  }
}

export function toMcpTaskListSummary(list: Doc<"taskLists">, project: ProjectDefaultLists) {
  return {
    id: list._id,
    ref: list.ref,
    name: list.name,
    isDefault: project.defaultListId === list._id,
    type: "list" as const,
  };
}

function toBacklogTaskListSummary(project: ProjectDefaultLists) {
  return {
    id: BACKLOG_SYSTEM_LIST.ref,
    ref: BACKLOG_SYSTEM_LIST.ref,
    name: BACKLOG_SYSTEM_LIST.name,
    isDefault: project.defaultListId === BACKLOG_SYSTEM_LIST.key,
    type: "system" as const,
  };
}

// Maps a system List's key to its MCP summary. The exhaustive switch makes
// adding a new system List a compile error here rather than a silent "treat
// everything as Backlog" bug.
export function toSystemTaskListSummary(system: SystemTaskListKey, project: ProjectDefaultLists) {
  switch (system) {
    case BACKLOG_SYSTEM_LIST.key:
      return toBacklogTaskListSummary(project);
    default: {
      const unhandled: never = system;
      throw new Error(`Unhandled system List: ${String(unhandled)}`);
    }
  }
}

// Maps a system List's key to its structured shape. Exhaustive for the same
// reason as toSystemTaskListSummary.
function toSystemStructuredTaskList(system: SystemTaskListKey) {
  switch (system) {
    case BACKLOG_SYSTEM_LIST.key:
      return toBacklogStructuredTaskList();
    default: {
      const unhandled: never = system;
      throw new Error(`Unhandled system List: ${String(unhandled)}`);
    }
  }
}

function toBacklogStructuredTaskList() {
  return {
    type: "system" as const,
    key: BACKLOG_SYSTEM_LIST.key,
    ref: BACKLOG_SYSTEM_LIST.ref,
    name: BACKLOG_SYSTEM_LIST.name,
  };
}

function toListStructuredTaskList(list: Doc<"taskLists">) {
  return {
    type: "list" as const,
    id: list._id,
    ref: list.ref,
    name: list.name,
    color: list.color,
    isArchived: list.isArchived,
  };
}

function toRemovedStructuredTaskList() {
  return {
    type: "removed",
    name: REMOVED_TASK_LIST_NAME,
  } as const;
}

// Maps a task's stored `listKey` to its structured List shape, resolving
// persisted Lists through a pre-materialized map to avoid per-task DB lookups.
export function toStructuredTaskList(
  task: Doc<"tasks">,
  listMap: Map<Id<"taskLists">, Doc<"taskLists">>
) {
  const systemList = findSystemTaskListByListKey(task.listKey);
  if (systemList) {
    return toSystemStructuredTaskList(systemList.key);
  }

  const listId = parsePersistedTaskListKey(task.listKey);
  if (!listId) {
    return null;
  }

  const list = listMap.get(listId);
  if (!list) {
    // The List row was deleted while this (archived) task kept its listKey.
    return toRemovedStructuredTaskList();
  }

  return toListStructuredTaskList(list);
}

export type TaskListPublic = Infer<typeof taskListPublicValidator>;
