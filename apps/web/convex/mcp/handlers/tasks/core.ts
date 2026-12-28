import { api, internal } from "../../../_generated/api";
import type { Id } from "../../../_generated/dataModel";
import { should, throwInvalidParams } from "../../lib/should";
import { Priority as PriorityValues } from "@/lib/tasks/priority";
import {
  BUILT_IN_TASK_TYPES,
  resolveTaskTypeKey,
} from "@/lib/tasks/task-types";
import { ensureValidTaskTypeKey } from "../../lib/tasks/types/parsers";
import { isTaskRecordWithId } from "../../lib/tasks/resolution";
import {
  projectTaskListResult,
  projectDetailedTask,
  projectTaskSearchResult,
} from "../../lib/tasks/formatters";
import { getTaskUrlBase } from "../../lib/tasks/url";
import { appRoute } from "../../../../lib/navigation/routes";
import { href } from "../../../../lib/navigation/target";
import {
  parseNullableIdValue,
  parseExternalLinkInput,
  parseRecurrenceInput,
  parseSearchTaskFilters,
  parseTaskAssigneeSplitArgs,
} from "../../lib/tasks/parsers";
import { ALL_TASK_STATUSES, CLOSED_TASK_STATUSES } from "@/lib/tasks/status-policy";
import { MAX_CLOSED_TASKS_LIMIT } from "../../../lib/constants";
import { retryOnWriteConflict } from "../../../lib/collaboration/sync";
import {
  resolveTaskIdOrRef,
  resolveTaskIdsOrRefs,
  resolveTasksByIdentifiers,
} from "../../lib/tasks/resolution";
import {
  enrichTaskWithResources,
  type McpTaskResources,
} from "../../lib/tasks/resources";
import { resolveProjectLabelId } from "./labels";
import { resolveTaskSectionId, resolveTaskSectionIdForTask, withTaskSections } from "./sections";
import { resolveChecklistId } from "../checks";
import type { ToolHandler, ToolResult } from "../context";
import { buildRecurrenceWrite, getRecurrenceDetail, recurrenceWriteError, writeRecurrence } from "./recurrences";

const VALID_PRIORITIES = Object.values(PriorityValues) as Array<
  (typeof PriorityValues)[keyof typeof PriorityValues]
>;

export const handleListTaskTypes: ToolHandler = async () => {
  return BUILT_IN_TASK_TYPES;
};

export const handleListTasks: ToolHandler = async ({
  ctx,
  apiKey,
  args,
  getProjectId,
}) => {
  const projectId = await getProjectId();
  const includeArchived = args.includeArchived === true;
  const includeLinks = args.includeLinks === true;
  const recurring = should.beOptionalBoolean(args, "recurring");
  if (args.statuses !== undefined) {
    throwInvalidParams("Use status instead of statuses; list_tasks accepts one status.");
  }
  const status = should.beOptionalEnum(args, "status", ALL_TASK_STATUSES);
  const listIdentifier = should.beOptionalString(args, "listId")?.trim();
  const listId = listIdentifier || undefined;
  const result = await ctx.runQuery(api.tasks.core.listByProject, {
    projectId,
    archiveFilter: includeArchived ? "archived" : undefined,
    ...(status !== undefined && { status }),
    ...(listId ? { listId } : {}),
    ...(recurring ? { recurring } : {}),
    apiKey,
  });
  return projectTaskListResult(await withTaskSections(ctx, apiKey, result), { includeLinks });
};

export const handleListClosedTasks: ToolHandler = async ({
  ctx,
  apiKey,
  args,
  getProjectId,
}) => {
  const status = should.beOptionalEnum(args, "status", CLOSED_TASK_STATUSES);
  const limit = should.beOptionalInteger(args, "limit", 1, MAX_CLOSED_TASKS_LIMIT);
  const since = should.beOptionalIsoDate(args, "since");
  const until = should.beOptionalIsoDate(args, "until");
  const projectId = await getProjectId();
  const result = await ctx.runQuery(api.tasks.core.listClosed, {
    projectId,
    ...(status !== undefined && { status: status as "Done" | "Canceled" }),
    ...(limit !== undefined && { limit }),
    ...(since !== undefined && { since }),
    ...(until !== undefined && { until }),
    apiKey,
  });
  return projectTaskListResult(result);
};

export const handleSearchTasks: ToolHandler = async ({
  ctx,
  apiKey,
  args,
  getProjectId,
}) => {
  const projectId = await getProjectId();
  const query = should.beTrimmedString(args, "query");
  const archiveMode =
    should.beOptionalEnum(args, "archiveMode", ["active", "archived"] as const) ??
    "active";
  const filters = parseSearchTaskFilters(args, "filters");
  const limit = should.beOptionalInteger(args, "limit", 1, 50) ?? 20;
  const cursor = should.beNullableString(args, "cursor") ?? null;
  const listIdentifier = should.beOptionalString(args, "listId")?.trim();
  const listId = listIdentifier || undefined;

  const searchResult = await ctx.runQuery(api.tasks.core.search.byProject, {
    projectId,
    query,
    archiveMode,
    ...(listId ? { listId } : {}),
    paginationOpts: {
      numItems: limit,
      cursor,
    },
    ...(filters !== undefined && { filters }),
    apiKey,
  });
  return projectTaskSearchResult(searchResult);
};

export const handleGetTask: ToolHandler = async ({
  ctx,
  apiKey,
  args,
  getProjectId,
}) => {
  const taskIdentifier = should.beString(args, "taskId");
  const taskId = await resolveTaskIdOrRef(
    ctx,
    apiKey,
    taskIdentifier,
    "taskId",
    getProjectId
  );
  const task = await ctx.runQuery(api.tasks.core.getById, {
    id: taskId,
    apiKey,
  });
  if (!isTaskRecordWithId(task)) return task;
  const [sectioned] = await withTaskSections(ctx, apiKey, [task]);
  const [enriched, recurrence] = await Promise.all([
    enrichTaskWithResources(ctx, apiKey, sectioned),
    getRecurrenceDetail(ctx, apiKey, task),
  ]);
  return { ...projectDetailedTask(enriched, { keepArchived: false }), ...recurrence };
};

export const handleGetTasks: ToolHandler = async ({
  ctx,
  apiKey,
  args,
  getProjectId,
}) => {
  const identifiers = should.beStringArray(args, "identifiers", 25);
  const lookupResults = await resolveTasksByIdentifiers(
    ctx,
    apiKey,
    identifiers,
    getProjectId
  );

  const resourceByTaskId = new Map<
    string,
    Promise<Record<string, unknown> & McpTaskResources>
  >();
  const sectionedTasks = await withTaskSections(ctx, apiKey, lookupResults.map((item) => item.task));
  const enrichedResults = await Promise.all(
    lookupResults.map(async (lookup, index) => {
      const item = { ...lookup, task: sectionedTasks[index] };
      if (!isTaskRecordWithId(item.task)) {
        return item;
      }
      // Trade-off: this still performs up to 3 resource queries per unique task
      // (artifacts + files + comments), but refs are capped to 25 and duplicate task IDs are
      // de-duplicated through this map to avoid repeated fetches.
      const taskId = item.task._id;
      let enrichedTaskPromise = resourceByTaskId.get(taskId);
      if (!enrichedTaskPromise) {
        enrichedTaskPromise = enrichTaskWithResources(ctx, apiKey, item.task);
        resourceByTaskId.set(taskId, enrichedTaskPromise);
      }

      return {
        ...item,
        task: projectDetailedTask(await enrichedTaskPromise, {
          keepArchived: true,
        }),
      };
    })
  );

  return {
    results: enrichedResults,
  };
};

export const handleCreateTask: ToolHandler = async ({
  ctx,
  apiKey,
  attributionToken,
  args,
  getProjectId,
}) => {
  const projectId = await getProjectId();
  const taskName = should.beString(args, "name");
  const taskTypeKey = resolveTaskTypeKey(should.beOptionalString(args, "taskTypeKey"));
  ensureValidTaskTypeKey(taskTypeKey);
  const description = should.beOptionalString(args, "description");
  const parentIdentifier = should.beOptionalString(args, "parentId");
  const parentId = parentIdentifier
    ? await resolveTaskIdOrRef(
        ctx,
        apiKey,
        parentIdentifier,
        "parentId",
        async () => projectId
      )
    : undefined;
  const priority = should.beOptionalEnum(args, "priority", VALID_PRIORITIES) ?? "None";
  const status = should.beOptionalEnum(args, "status", ALL_TASK_STATUSES) ?? "To Do";
  const dueDate = should.beOptionalNumber(args, "dueDate");
  const assigneeSplit = parseTaskAssigneeSplitArgs(args);
  const tags = should.beOptionalStringArray(args, "tags") ?? [];
  const listIdentifier = should.beOptionalString(args, "listId")?.trim();
  const listId = listIdentifier || undefined;
  const labelIdentifier = should.beOptionalString(args, "label");
  const labelId = await resolveProjectLabelId(
    ctx,
    apiKey,
    projectId,
    labelIdentifier,
    "label"
  );
  const sectionIdentifier = should.beOptionalString(args, "section");
  if (parentId && sectionIdentifier !== undefined) throwInvalidParams("Subtasks follow their parent's section: drop section or parentId");
  const sectionId = await resolveTaskSectionId(ctx, apiKey, { projectId, listRef: listId }, sectionIdentifier);
  const recurrenceInput = parseRecurrenceInput(args, "recurrence");
  if (recurrenceInput === null) throwInvalidParams("recurrence must be an object");
  const recurrence = recurrenceInput && (await buildRecurrenceWrite(ctx, apiKey, { projectId, parentId }, recurrenceInput));

  const {
    taskId,
    organizationId,
    projectAlias,
    refId,
  } = await ctx.runMutation(api.tasks.core.create, {
    projectId,
    parentId,
    clientId: crypto.randomUUID(),
    name: taskName,
    taskTypeKey,
    ...(description !== undefined && { description }),
    priority,
    status,
    dueDate,
    ...assigneeSplit,
    tags,
    ...(listId ? { listId } : {}),
    ...(labelId !== undefined ? { labelId } : {}),
    ...(sectionId ? { sectionId } : {}),
    apiKey,
    attributionToken,
  });

  const organization = await ctx.runQuery(
    internal.organizations.core.getByIdInternal,
    {
      id: organizationId,
    }
  );
  const taskPath = href(appRoute.projectTaskPage(organization!.slug, projectAlias, refId));
  if (recurrence) {
    // Two writes, not one transaction: say what exists so the agent retries the repeat alone.
    await writeRecurrence(ctx, apiKey, taskId, recurrence).catch((error: unknown) => {
      throw recurrenceWriteError(error, `Created ${refId}`);
    });
  }
  return {
    taskId,
    refId,
    taskPath,
    taskUrl: `${getTaskUrlBase()}${taskPath}`,
  };
};

export const handleUpdateTask: ToolHandler = async ({
  ctx,
  apiKey,
  attributionToken,
  args,
  getProjectId,
}) => {
  const taskIdentifier = should.beString(args, "taskId");
  const taskId = await resolveTaskIdOrRef(
    ctx,
    apiKey,
    taskIdentifier,
    "taskId",
    getProjectId
  );
  const task = await ctx.runQuery(api.tasks.core.getById, {
    id: taskId,
    apiKey,
  });
  if (!task) {
    throwInvalidParams("Task not found");
  }
  const taskName = should.beOptionalString(args, "name");
  const rawNullableKey = should.beNullableString(args, "taskTypeKey");
  // undefined → not provided (skip), null/string → resolve to valid key
  const taskTypeKey =
    rawNullableKey === undefined ? undefined : resolveTaskTypeKey(rawNullableKey);
  if (taskTypeKey !== undefined) ensureValidTaskTypeKey(taskTypeKey);
  const description = should.beNullableString(args, "description");
  const priority = should.beOptionalEnum(args, "priority", VALID_PRIORITIES);
  const status = should.beOptionalEnum(args, "status", ALL_TASK_STATUSES);
  const dueDate = should.beNullableNumber(args, "dueDate");
  const assigneeSplit = parseTaskAssigneeSplitArgs(args);
  const tags = should.beOptionalStringArray(args, "tags");
  const labelIdentifier = should.beNullableString(args, "label");
  const labelId = await resolveProjectLabelId(
    ctx,
    apiKey,
    task.projectId,
    labelIdentifier,
    "label"
  );
  const coverAttachmentId =
    args.coverAttachmentId === undefined ? undefined : parseNullableIdValue<"taskAttachments">(args.coverAttachmentId, "coverAttachmentId");
  // null means "no checks"; undefined leaves the checklist alone.
  const checklist = should.beNullableString(args, "checklist");
  const checklistId =
    typeof checklist === "string"
      ? await resolveChecklistId(ctx, apiKey, task.projectId, checklist, "checklist")
      : checklist;

  const recurrenceInput = parseRecurrenceInput(args, "recurrence");
  const recurrence =
    recurrenceInput === undefined ? undefined : await buildRecurrenceWrite(ctx, apiKey, { projectId: task.projectId, taskId }, recurrenceInput);

  if (checklistId !== undefined) {
    await ctx.runMutation(api.tasks.core.setChecklist, { taskId, checklistId, apiKey });
  }
  const result = await retryOnWriteConflict(() =>
    ctx.runMutation(api.tasks.core.update, {
      id: taskId,
      ...(taskName !== undefined && { name: taskName }),
      ...(taskTypeKey !== undefined && { taskTypeKey }),
      ...(description !== undefined && { description }),
      ...(priority !== undefined && { priority }),
      ...(status !== undefined && { status }),
      ...(dueDate !== undefined && { dueDate }),
      ...assigneeSplit,
      ...(tags !== undefined && { tags }),
      ...(labelId !== undefined ? { labelId } : {}),
      ...(coverAttachmentId !== undefined && { coverAttachmentId }),
      apiKey,
      attributionToken,
    })
  );
  // After the update, so a delegated agent set in the same call is the composer's agent.
  if (recurrence) {
    const updatedOther = Object.keys(args).some((key) => !["taskId", "projectId", "recurrence"].includes(key));
    await writeRecurrence(ctx, apiKey, taskId, recurrence).catch((error: unknown) => {
      throw updatedOther ? recurrenceWriteError(error, `Updated ${task.refId}`) : error;
    });
  }
  return result;
};

export const handleReplaceInTaskDescription: ToolHandler = async ({ ctx, apiKey, attributionToken, args, getProjectId }) => {
  const taskId = await resolveTaskIdOrRef(ctx, apiKey, should.beString(args, "taskId"), "taskId", getProjectId);
  const oldString = should.beString(args, "oldString");
  const newString = args.newString;
  if (typeof newString !== "string") {
    throwInvalidParams("newString is required and must be a string");
  }
  const replaceAll = should.beOptionalBoolean(args, "replaceAll") ?? false;
  const result = await retryOnWriteConflict(() =>
    ctx.runMutation(api.tasks.core.replaceInDescription, { id: taskId, oldString, newString, replaceAll, apiKey, attributionToken })
  );
  if (result.ok === false) {
    return { isError: true, content: [{ type: "text", text: JSON.stringify(result, null, 2) }] } satisfies ToolResult;
  }
  return result;
};

export const handleAttachTaskFile: ToolHandler = async ({ ctx, apiKey, attributionToken, args, getProjectId }) => {
  const taskId = await resolveTaskIdOrRef(ctx, apiKey, should.beString(args, "taskId"), "taskId", getProjectId);
  const fileName = should.beString(args, "fileName");
  const setAsCover = should.beOptionalBoolean(args, "setAsCover");
  if (args.storageId === undefined) {
    const uploadUrl = await ctx.runMutation(api.tasks.attachments.generateTaskAttachmentUploadUrl, { apiKey });
    return { uploadUrl, next: "POST the file to uploadUrl with its Content-Type, then call attach_task_file again with the storageId it returns." };
  }
  const storageId = should.beString(args, "storageId") as Id<"_storage">;
  // Claims the upload for the caller; the save rejects one that isn't theirs.
  await ctx.runMutation(api.tasks.attachments.registerPendingUploadedAttachment, { storageId, apiKey });
  const attachmentId = await ctx.runMutation(api.tasks.attachments.saveTaskAttachment, {
    taskId,
    storageId,
    fileName,
    ...(setAsCover !== undefined && { setAsCover }),
    apiKey,
    attributionToken,
  });
  return { attachmentId };
};

export const handleUpdateTaskLink: ToolHandler = async ({
  ctx,
  apiKey,
  attributionToken,
  args,
  getProjectId,
}) => {
  const taskIdentifier = should.beString(args, "taskId");
  const op = should.beOptionalEnum(args, "op", ["upsert", "delete"] as const);
  if (op === undefined) {
    throwInvalidParams("op is required and must be one of: upsert, delete");
  }
  const id = should.beString(args, "id");
  const link = parseExternalLinkInput(args, "link");

  const taskId = await resolveTaskIdOrRef(
    ctx,
    apiKey,
    taskIdentifier,
    "taskId",
    getProjectId
  );

  return ctx.runMutation(api.tasks.core.updateExternalLink, {
    taskId,
    op,
    id,
    ...(link !== undefined && { link }),
    apiKey,
    attributionToken,
  });
};

export const handleMoveTask: ToolHandler = async ({
  ctx,
  apiKey,
  attributionToken,
  args,
  getProjectId,
}) => {
  const single = should.beOptionalString(args, "taskId");
  const many = args.taskIds === undefined ? undefined : should.beStringArray(args, "taskIds", 25);
  if ((single === undefined) === (many === undefined)) {
    throwInvalidParams("Pass exactly one of taskId or taskIds");
  }
  const parentIdentifier = should.beNullableString(args, "parentId");
  const afterIdentifier = should.beNullableString(args, "afterTaskId");
  const beforeIdentifier = should.beOptionalString(args, "beforeTaskId");
  const taskValues = (many ?? [single!]).map((value) => ({ value, label: "taskIds" }));
  const optional = [
    { value: parentIdentifier, label: "parentId" },
    { value: afterIdentifier, label: "afterTaskId" },
    { value: beforeIdentifier, label: "beforeTaskId" },
  ].filter((item): item is { value: string; label: string } => typeof item.value === "string");
  const ids = await resolveTaskIdsOrRefs(ctx, apiKey, [...taskValues, ...optional], getProjectId);
  const idByLabel = new Map(optional.map((item, index) => [item.label, ids[taskValues.length + index]]));
  const idFor = <T extends null | undefined>(label: string, value: string | T) =>
    typeof value === "string" ? idByLabel.get(label)! : value;

  const taskIds = ids.slice(0, taskValues.length);
  const parentId = idFor("parentId", parentIdentifier);
  const afterTaskId = idFor("afterTaskId", afterIdentifier);
  const beforeTaskId = idFor("beforeTaskId", beforeIdentifier);
  const sectionId = await resolveTaskSectionIdForTask(ctx, apiKey, taskIds[0], should.beNullableString(args, "section"));

  return ctx.runMutation(api.tasks.core.move.toPosition, {
    taskIds,
    ...(sectionId !== undefined && { sectionId }),
    ...(parentId !== undefined && { parentId }),
    ...(afterTaskId !== undefined && { afterTaskId }),
    ...(beforeTaskId !== undefined && beforeTaskId !== null && { beforeTaskId }),
    apiKey,
    attributionToken,
  });
};

export const handleDeleteTask: ToolHandler = async ({
  ctx,
  apiKey,
  attributionToken,
  args,
  getProjectId,
}) => {
  const taskIdentifier = should.beString(args, "taskId");
  const taskId = await resolveTaskIdOrRef(
    ctx,
    apiKey,
    taskIdentifier,
    "taskId",
    getProjectId
  );
  const cascadeMode = should.beOptionalEnum(
    args,
    "cascadeMode",
    ["delete_all", "keep_children"] as const
  );

  return ctx.runMutation(api.tasks.core.remove, {
    id: taskId,
    cascadeMode,
    apiKey,
    attributionToken,
  });
};
