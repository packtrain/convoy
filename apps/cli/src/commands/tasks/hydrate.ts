import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import type { FunctionReturnType } from "convex/server";
import type { ConvoyClient } from "../../lib/config/index.js";
import type { TaskCommentSummary } from "./formatters.js";

type TaskCore = NonNullable<FunctionReturnType<typeof api.tasks.core.getById>>;
export type TaskResources = Awaited<ReturnType<typeof fetchTaskResources>>;
export type RichTask = TaskCore & TaskResources;

interface FetchTaskResourcesOptions {
  commentLimit?: number;
}

export async function fetchTaskResources(
  client: ConvoyClient,
  taskId: Id<"tasks">,
  options: FetchTaskResourcesOptions = {}
): Promise<{
  artifacts: FunctionReturnType<typeof api.artifacts.artifacts.listTaskArtifactsByTask>;
  files: FunctionReturnType<typeof api.tasks.attachments.listTaskAttachmentsByTask>;
  subtasks: FunctionReturnType<typeof api.tasks.core.listByParent>;
  comments?: TaskCommentSummary[];
  commentsHasMore?: boolean;
}> {
  const commentLimit = options.commentLimit;
  const [artifacts, files, subtasks, commentsPage] = await Promise.all([
    client.query(api.artifacts.artifacts.listTaskArtifactsByTask, {
      taskId,
    }),
    client.query(api.tasks.attachments.listTaskAttachmentsByTask, {
      taskId,
    }),
    client.query(api.tasks.core.listByParent, {
      parentId: taskId,
    }),
    commentLimit === undefined
      ? Promise.resolve(undefined)
      : client.query(api.tasks.comments.listByTask, {
          taskId,
          paginationOpts: {
            numItems: commentLimit,
            cursor: null,
          },
        }),
  ]);

  return {
    artifacts,
    files,
    subtasks,
    ...(commentLimit !== undefined && commentsPage !== undefined
      ? {
          comments: commentsPage.page,
          commentsHasMore: !commentsPage.isDone,
        }
      : {}),
  };
}

/** Asks for the description as Markdown; a backend older than CLI 0.221.0 rejects the arg, so ask again without it. */
export async function withMarkdownDescription<T>(query: (format: { descriptionFormat?: "markdown" }) => Promise<T>): Promise<T> {
  return query({ descriptionFormat: "markdown" }).catch((error: unknown) => {
    if (!String(error instanceof Error ? error.message : error).includes("ArgumentValidationError")) throw error;
    return query({});
  });
}

export async function fetchRichTask(
  client: ConvoyClient,
  taskId: Id<"tasks">,
  options: FetchTaskResourcesOptions = {}
): Promise<RichTask | null> {
  const task = await withMarkdownDescription((format) => client.query(api.tasks.core.getById, { id: taskId, ...format }));
  if (!task) {
    return null;
  }

  const resources = await fetchTaskResources(client, task._id, options);
  return {
    ...task,
    ...resources,
  };
}

type ListSection = FunctionReturnType<typeof api.tasks.sections.list>[number];
export type TaskSectionRef = { id: ListSection["_id"]; name: string };
type SectionableTask = Pick<TaskCore, "projectId" | "parentId" | "sectionId" | "list">;

/** A List's sections in rank order; null on a backend before CLI 0.254.0, whose sections query takes no apiKey. */
export async function fetchListSections(
  client: ConvoyClient,
  projectId: Id<"projects">,
  listRef?: string
): Promise<ListSection[] | null> {
  return client.query(api.tasks.sections.list, { projectId, ...(listRef && { listRef }) }).catch((error: unknown) => {
    const message = String(error instanceof Error ? error.message : error);
    if (message.includes("ArgumentValidationError") && message.includes("extra field `apiKey`")) return null;
    throw error;
  });
}

/** A sectioned root task's List, as `tasks.sections.list` takes it; null for every other task. */
function sectionedRootListRef(task: SectionableTask): string | null {
  if (task.parentId || !task.sectionId || !task.list) return null;
  return task.list.type === "list" ? task.list.id : task.list.ref;
}

/**
 * Adds `section: { id, name } | null` to each task, with one sections read per List that holds a sectioned root task.
 * Where the backend can't name sections, `section` is left out rather than claiming No section.
 */
export async function withSections<T extends SectionableTask>(
  client: ConvoyClient,
  tasks: T[]
): Promise<Array<T & { section?: TaskSectionRef | null }>> {
  const lists = new Map<string, Id<"projects">>();
  for (const task of tasks) {
    const listRef = sectionedRootListRef(task);
    if (listRef) lists.set(listRef, task.projectId);
  }
  const results = await Promise.all([...lists].map(([listRef, projectId]) => fetchListSections(client, projectId, listRef)));
  if (results.includes(null)) return tasks;
  // Per List: a stale ID from another List must not resolve.
  const byList = new Map([...lists.keys()].map((listRef, index) => [listRef, new Map((results[index] ?? []).map((s) => [s._id, s]))]));
  return tasks.map((task) => {
    const listRef = sectionedRootListRef(task);
    const section = listRef && task.sectionId ? byList.get(listRef)?.get(task.sectionId) : undefined;
    return { ...task, section: section ? { id: section._id, name: section.name } : null };
  });
}
