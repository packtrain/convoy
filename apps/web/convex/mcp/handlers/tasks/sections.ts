import { api } from "../../../_generated/api";
import type { Id } from "../../../_generated/dataModel";
import type { ActionCtx } from "../../../_generated/server";
import { is } from "@/lib/type-guards";
import { should, throwInvalidParams } from "../../lib/should";
import type { ToolHandler } from "../context";

function listSections(ctx: ActionCtx, apiKey: string, projectId: Id<"projects">, listRef: string | undefined) {
  return ctx.runQuery(api.tasks.sections.list, { projectId, apiKey, ...(listRef && { listRef }) });
}

/** Where a sectioned root task's sections live, as `tasks.sections.list` args; null for every other task. */
function sectionedRootList(task: Record<string, unknown>): { projectId: Id<"projects">; listRef: string } | null {
  if (task.parentId || !task.sectionId || typeof task.projectId !== "string" || !is.record(task.list)) return null;
  const listRef = task.list.type === "list" ? task.list.id : task.list.ref;
  return typeof listRef === "string" ? { projectId: task.projectId as Id<"projects">, listRef } : null;
}

/** Adds `section: { id, name } | null` to each task, with one sections read per List that has a sectioned root task. */
export async function withTaskSections<T>(ctx: ActionCtx, apiKey: string, tasks: T[]): Promise<T[]> {
  const lists = new Map<string, { projectId: Id<"projects">; listRef: string }>();
  for (const task of tasks) {
    const list = is.record(task) ? sectionedRootList(task) : null;
    if (list) lists.set(`${list.projectId}/${list.listRef}`, list);
  }
  // Keyed by List too: a stale ID from another List must not resolve.
  const names = new Map<string, string>();
  const results = await Promise.all([...lists].map(async ([key, list]) => [key, await listSections(ctx, apiKey, list.projectId, list.listRef)] as const));
  for (const [key, sections] of results) for (const section of sections) names.set(`${key}/${section._id}`, section.name);
  return tasks.map((task) => {
    if (!is.record(task) || !("sectionId" in task)) return task;
    const list = sectionedRootList(task);
    const name = list ? names.get(`${list.projectId}/${list.listRef}/${String(task.sectionId)}`) : undefined;
    return { ...task, section: name === undefined ? null : { id: task.sectionId, name } };
  });
}

const normalizeSectionName = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

/** A section ID or exact name (case-insensitive) in one List; `null` (No section) and `undefined` pass through. */
export async function resolveTaskSectionId(
  ctx: ActionCtx,
  apiKey: string,
  list: { projectId: Id<"projects">; listRef: string | undefined },
  identifier: string | null | undefined
): Promise<Id<"taskSections"> | null | undefined> {
  if (identifier === null || identifier === undefined) return identifier;
  const sections = await listSections(ctx, apiKey, list.projectId, list.listRef);
  const byId = sections.find((section) => section._id === identifier);
  if (byId) return byId._id;
  const matches = sections.filter((section) => normalizeSectionName(section.name) === normalizeSectionName(identifier));
  if (matches.length > 1) {
    throwInvalidParams(`section "${identifier}" matches ${matches.length} sections: ${matches.map((section) => section._id).join(", ")}. Pass an ID`);
  }
  if (matches.length === 0) {
    throwInvalidParams(`section "${identifier}" is not in this List (use list_task_sections for discovery)`);
  }
  return matches[0]._id;
}

/** `resolveTaskSectionId` in the List of `taskId`, which the tasks being moved share. */
export async function resolveTaskSectionIdForTask(
  ctx: ActionCtx,
  apiKey: string,
  taskId: Id<"tasks">,
  identifier: string | null | undefined
): Promise<Id<"taskSections"> | null | undefined> {
  if (identifier === null || identifier === undefined) return identifier;
  const task = await ctx.runQuery(api.tasks.core.getById, { id: taskId, apiKey });
  if (!task) throwInvalidParams("Task not found");
  if (task.list?.type === "removed") throwInvalidParams("The task's List was deleted");
  const listRef = task.list ? (task.list.type === "list" ? task.list.id : task.list.ref) : undefined;
  return resolveTaskSectionId(ctx, apiKey, { projectId: task.projectId, listRef }, identifier);
}

export const handleListTaskSections: ToolHandler = async ({ ctx, apiKey, args, getProjectId }) => {
  const projectId = await getProjectId();
  const listRef = should.beOptionalString(args, "listId")?.trim() || undefined;
  const sections = await listSections(ctx, apiKey, projectId, listRef);
  return { sections: sections.map(({ _id, name, color }) => ({ _id, name, color })) };
};
