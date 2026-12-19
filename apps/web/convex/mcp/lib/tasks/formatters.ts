import type { Id } from "../../../_generated/dataModel";
import { is } from "@/lib/type-guards";
import { projectTaskTypeSummary } from "./types/formatters";
import { projectTaskListSummary } from "./lists/formatters";
import { UNIT_SUFFIX, WEEKDAY_ABBREVIATIONS, type RecurrenceRule } from "@/lib/tasks/recurrence/rule";
import type { OccurrenceOf, TaskRecurrenceSummary } from "../../../lib/contracts/recurrences";
import { taskDescriptionToMarkdown } from "../../../lib/contracts/taskDescription";
import type { RecurrenceReturn } from "../../../tasks/recurrences/lib/validators";

export type McpSubtaskSummary = {
  _id: Id<"tasks">;
  refId: string;
  name: string;
  status: string;
  priority: string;
  assignee: unknown;
  delegatedToAgent: unknown;
  dueDate: number | null;
  subtaskCount: number;
};

export const MCP_LIST_TASK_FIELDS = [
  "_id",
  "refId",
  "parentId",
  "name",
  "status",
  "priority",
  "dueDate",
  "assignee",
  "delegatedToAgent",
  "tags",
  "labelId",
  "section",
  "closedAt",
] as const;

export const MCP_DETAIL_TASK_STRIPPED_FIELDS = new Set([
  "_creationTime",
  "projectId",
  "clientId",
  "refNumber",
  "rank",
  "createdBy",
  "createdByName",
  // Like createdByName; only comment authors get the "<agent> for <member>" label.
  "createdAttribution",
  "assigneeId",
  "assigneeName",
  "assigneeAvatarUrl",
  "delegatedToAgentId",
  "isDeleted",
  "deletedAt",
  "deletedBy",
  "scheduledDeletionId",
  "archivedAt",
  "archivedBy",
  // Replaced by the readable `checklist` and `checks` resources.
  "checklistId",
  // Replaced by `section: { id, name }`.
  "sectionId",
]);

function projectTaskAssignee(value: unknown): unknown {
  if (!is.record(value)) return value;
  if (value.type === "user") {
    return {
      type: "user",
      userId: value.userId,
      name: value.name,
    };
  }
  if (value.type === "projectAgent") {
    return {
      type: "projectAgent",
      projectAgentId: value.projectAgentId,
      name: value.name,
      isDeleted: value.isDeleted,
      appearance: value.appearance,
    };
  }
  return value;
}

/** A rule in the `recurrence` argument's own fields, so what an agent reads is what it writes. */
export function projectRecurrenceRule(rule: RecurrenceRule): Record<string, unknown> {
  return {
    every: `${rule.every}${UNIT_SUFFIX[rule.unit]}`,
    ...(rule.unit === "hour" ? {} : { at: rule.time }),
    ...(rule.unit === "week" ? { on: rule.weekdays.map((day) => WEEKDAY_ABBREVIATIONS[day]) } : {}),
    ...(rule.unit === "month" || rule.unit === "year" ? { day: rule.dayOfMonth } : {}),
    ...(rule.unit === "year" ? { month: rule.month + 1 } : {}),
  };
}

function projectRecurrenceSummary(recurrence: TaskRecurrenceSummary): Record<string, unknown> {
  return {
    ...projectRecurrenceRule(recurrence.rule),
    timezone: recurrence.timezone,
    paused: recurrence.paused,
    ...(recurrence.needsAttention ? { needsAttention: true } : {}),
  };
}

/** The Recurring task an Occurrence came from, by ref; the ref shares the Occurrence's project alias. */
function projectOccurrenceOf(occurrenceOf: OccurrenceOf, refId: unknown): Record<string, unknown> {
  const alias = typeof refId === "string" ? refId.slice(0, refId.lastIndexOf("-")) : undefined;
  return {
    taskId: occurrenceOf.taskId,
    ...(alias && occurrenceOf.refNumber !== undefined ? { refId: `${alias}-${occurrenceOf.refNumber}` } : {}),
    slotAt: occurrenceOf.slotAt,
  };
}

/** `recurrence` and `occurrenceOf`, the two markers task output carries (docs/specs/recurring-tasks.md#mcp). */
function projectRecurrenceMarkers(task: Record<string, unknown>): Record<string, unknown> {
  const recurrence = task.recurrence as TaskRecurrenceSummary | undefined;
  const occurrenceOf = task.occurrenceOf as OccurrenceOf | undefined;
  return {
    ...(recurrence ? { recurrence: projectRecurrenceSummary(recurrence) } : {}),
    ...(occurrenceOf ? { occurrenceOf: projectOccurrenceOf(occurrenceOf, task.refId) } : {}),
  };
}

/** get_task's full Recurrence: the rule, the next slot, the last run and the kept Occurrences, newest first. */
export function projectRecurrenceDetail(recurrence: RecurrenceReturn): Record<string, unknown> {
  const { thread } = recurrence;
  return {
    ...projectRecurrenceRule(recurrence.rule),
    timezone: recurrence.timezone,
    paused: recurrence.paused,
    // A slot paused it after 60 days without a visit to the project.
    ...(recurrence.pauseReason ? { pauseReason: recurrence.pauseReason } : {}),
    // Null while paused or while the task is closed or archived.
    nextSlotAt: recurrence.nextFireAt,
    lastRun: recurrence.lastRun,
    recentRuns: recurrence.recentRuns,
    checkScript: recurrence.checkScript,
    checkTimeoutSeconds: recurrence.checkTimeoutSeconds,
    skipReason: recurrence.skipReason,
    skippedSinceLastOccurrence: recurrence.skippedSinceSpawn,
    actingUser: recurrence.actingUser,
    list: recurrence.targetList,
    datePrefix: recurrence.datePrefix,
    backgroundThread: recurrence.backgroundThread,
    startThread: recurrence.startThread,
    thread: thread && {
      prompt: thread.prompt.displayContent,
      profileId: thread.profileId,
      profileName: thread.profileName,
      pathId: thread.pathId,
      path: thread.path,
      available: thread.available,
      workspace: thread.workspace ?? "local",
      ...(thread.cliType ? { cliType: thread.cliType } : {}),
      ...(thread.cliModel ? { cliModel: thread.cliModel } : {}),
      ...(thread.cliEffort ? { cliEffort: thread.cliEffort } : {}),
      ...(thread.mode ? { cliMode: thread.mode } : {}),
      ...(thread.workflowId ? { workflow: { id: thread.workflowId, ...thread.workflow } } : {}),
    },
    ...(recurrence.agentGone ? { agentGone: true } : {}),
    occurrences: recurrence.occurrences.map(({ _id, refId, name, status, slotAt, threadStatus }) => ({
      _id,
      refId,
      name,
      status,
      slotAt,
      ...(threadStatus ? { threadStatus } : {}),
    })),
  };
}

function projectTaskSummary(
  task: Record<string, unknown>,
  options: { includeLinks?: boolean } = {}
): Record<string, unknown> {
  const projected: Record<string, unknown> = {};
  for (const field of MCP_LIST_TASK_FIELDS) {
    if (field in task) {
      projected[field] = field === "assignee" || field === "delegatedToAgent"
        ? projectTaskAssignee(task[field])
        : task[field];
    }
  }

  const taskType = projectTaskTypeSummary(task.taskType);
  if (taskType) {
    projected.taskType = taskType;
  }
  const list = projectTaskListSummary(task.list);
  if (list !== undefined) {
    projected.list = list;
  }
  if (options.includeLinks && "externalLinks" in task) {
    projected.externalLinks = task.externalLinks;
  }

  return { ...projected, ...projectRecurrenceMarkers(task) };
}

export function projectListTask(
  task: unknown,
  options: { includeLinks?: boolean } = {}
): unknown {
  if (!is.record(task)) {
    return task;
  }

  return projectTaskSummary(task, options);
}

export function projectTaskListResult(
  result: unknown,
  options: { includeLinks?: boolean } = {}
): unknown {
  if (!is.array(result)) {
    return result;
  }
  return result.map((task) => projectListTask(task, options));
}

export function projectDetailedTask(
  task: Record<string, unknown>,
  options: { keepArchived: boolean }
): Record<string, unknown> {
  const projected: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(task)) {
    if (key === "taskType") {
      const taskType = projectTaskTypeSummary(value);
      if (taskType) {
        projected.taskType = taskType;
      }
      continue;
    }

    if (key === "list") {
      const list = projectTaskListSummary(value);
      if (list !== undefined) {
        projected.list = list;
      }
      continue;
    }

    if (key === "isArchived" && !options.keepArchived) {
      continue;
    }

    if (key === "assignee" || key === "delegatedToAgent") {
      projected[key] = projectTaskAssignee(value);
      continue;
    }

    if (key === "description" && typeof value === "string") {
      projected.description = taskDescriptionToMarkdown(value);
      continue;
    }

    if (MCP_DETAIL_TASK_STRIPPED_FIELDS.has(key)) {
      continue;
    }

    projected[key] = value;
  }

  return { ...projected, ...projectRecurrenceMarkers(task) };
}

export function projectSearchTaskResult(task: unknown): unknown {
  if (!is.record(task)) {
    return task;
  }

  return projectTaskSummary(task);
}

export function projectTaskSearchResult(result: unknown): unknown {
  if (!is.record(result) || !is.array(result.page)) {
    return result;
  }
  return {
    ...result,
    page: result.page.map(projectSearchTaskResult),
  };
}
