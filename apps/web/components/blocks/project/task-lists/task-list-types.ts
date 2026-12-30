import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";

export type TaskListItem =
  FunctionReturnType<typeof api.tasks.lists.list>["page"][number];

/** Backlog, which has no List row. */
export type SystemTaskListItem =
  FunctionReturnType<typeof api.tasks.lists.listSystemLists>[number];

/** The project setting a List can hold (docs/specs/task-lists.md#default-lists). */
export type DefaultListSetting = "task" | "view";
