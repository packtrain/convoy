import type { Id, TableNames } from "../../../_generated/dataModel";
import { is } from "@/lib/type-guards";
import type { AssigneeIdInput } from "../../../tasks/lib/validators";
import { should, throwInvalidParams } from "../should";
import { ALL_TASK_STATUSES, isTaskStatus } from "@/lib/tasks/status-policy";
import type { Status as TaskStatus } from "@/lib/tasks/status";
import {
  TASK_EXTERNAL_LINK_KINDS,
  isTaskExternalLinkKind,
  type TaskExternalLinkInput,
} from "@/lib/tasks/external-links";
import { DEFAULT_RECURRENCE_RULE, ruleError, UNIT_SUFFIX, WEEKDAY_ABBREVIATIONS, type RecurrenceRule } from "@/lib/tasks/recurrence/rule";
import type { RecurrenceThread } from "../../../lib/contracts/recurrences";
import { getSupportedCliTypes, type CliType } from "../../../lib/contracts/validators";

export type SearchTaskFilters = {
  status?: TaskStatus;
  assigneeId?: AssigneeIdInput;
  delegatedToAgentId?: Id<"projectAgents"> | null;
};

export type TaskAssigneeSplitParams = {
  assigneeId?: AssigneeIdInput;
  delegatedToAgentId?: Id<"projectAgents"> | null;
};

export function parseNullableIdValue<Table extends TableNames>(value: unknown, label: string): Id<Table> | null {
  if (value === null) return null;
  if (!is.string(value) || value.length === 0) {
    throwInvalidParams(`${label} must be a non-empty string or null`);
  }
  return value as Id<Table>;
}

export function rejectRemovedTaskAssigneeParam(args: Record<string, unknown>, key = "assignee") {
  if (args[key] !== undefined) {
    throwInvalidParams(`${key} is no longer supported; use assigneeId (user) and/or delegatedToAgentId (agent)`);
  }
}

/** Parse the split assignment params (OS-1335): assigneeId = human owner, delegatedToAgentId = agent executor. */
export function parseTaskAssigneeSplitArgs(args: Record<string, unknown>): TaskAssigneeSplitParams {
  rejectRemovedTaskAssigneeParam(args);
  const result: TaskAssigneeSplitParams = {};
  if (args.assigneeId !== undefined) {
    result.assigneeId = parseNullableIdValue<"users">(args.assigneeId, "assigneeId");
  }
  if (args.delegatedToAgentId !== undefined) {
    result.delegatedToAgentId = parseNullableIdValue<"projectAgents">(args.delegatedToAgentId, "delegatedToAgentId");
  }
  return result;
}

export function parseSearchTaskFilters(
  args: Record<string, unknown>,
  key: string
): SearchTaskFilters | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  const obj = should.beRecord(value, key);

  const filters: SearchTaskFilters = {};

  if (obj.status !== undefined) {
    if (!isTaskStatus(obj.status)) {
      throwInvalidParams(`${key}.status must be one of: ${ALL_TASK_STATUSES.join(", ")}`);
    }
    filters.status = obj.status;
  }

  if (obj.assignee !== undefined) {
    throwInvalidParams(
      `${key}.assignee is no longer supported; use ${key}.assigneeId (user) and/or ${key}.delegatedToAgentId (agent)`
    );
  }

  if (obj.assigneeId !== undefined) {
    filters.assigneeId = parseNullableIdValue<"users">(obj.assigneeId, `${key}.assigneeId`);
  }

  if (obj.delegatedToAgentId !== undefined) {
    filters.delegatedToAgentId = parseNullableIdValue<"projectAgents">(
      obj.delegatedToAgentId,
      `${key}.delegatedToAgentId`
    );
  }

  if (Object.keys(filters).length === 0) return undefined;
  return filters;
}

/**
 * Narrows an untrusted `link` arg into the external-link input union so the
 * Convex mutation's args validator never sees a malformed shape. Per-kind
 * required fields are enforced here; content rules (sha/url formats, lengths)
 * stay in the tasks domain.
 */
export function parseExternalLinkInput(
  args: Record<string, unknown>,
  key: string
): TaskExternalLinkInput | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  const link = should.beRecord(value, key);

  const requiredText = (field: string): string => {
    const fieldValue = link[field];
    if (!is.string(fieldValue) || fieldValue.length === 0) {
      throwInvalidParams(
        `${key}.${field} is required and must be a non-empty string`
      );
    }
    return fieldValue;
  };
  const optionalText = (field: string): string | undefined => {
    const fieldValue = link[field];
    if (fieldValue === undefined || fieldValue === null) return undefined;
    if (!is.string(fieldValue)) {
      throwInvalidParams(`${key}.${field} must be a string`);
    }
    return fieldValue;
  };

  const kind = requiredText("kind");
  if (!isTaskExternalLinkKind(kind)) {
    throwInvalidParams(
      `${key}.kind must be one of: ${TASK_EXTERNAL_LINK_KINDS.join(", ")}`
    );
  }

  switch (kind) {
    case "commit": {
      const sha = requiredText("sha");
      const title = optionalText("title");
      const repo = optionalText("repo");
      const branch = optionalText("branch");
      const url = optionalText("url");
      return {
        kind,
        sha,
        ...(title !== undefined && { title }),
        ...(repo !== undefined && { repo }),
        ...(branch !== undefined && { branch }),
        ...(url !== undefined && { url }),
      };
    }
    case "branch": {
      const name = requiredText("name");
      const repo = optionalText("repo");
      const url = optionalText("url");
      return {
        kind,
        name,
        ...(repo !== undefined && { repo }),
        ...(url !== undefined && { url }),
      };
    }
    case "pull_request": {
      const url = requiredText("url");
      const title = optionalText("title");
      const identifier = optionalText("identifier");
      const repo = optionalText("repo");
      const branch = optionalText("branch");
      return {
        kind,
        url,
        ...(title !== undefined && { title }),
        ...(identifier !== undefined && { identifier }),
        ...(repo !== undefined && { repo }),
        ...(branch !== undefined && { branch }),
      };
    }
    case "url": {
      const url = requiredText("url");
      const title = optionalText("title");
      return {
        kind,
        url,
        ...(title !== undefined && { title }),
      };
    }
  }
}

/** The `recurrence` argument of create_task and update_task: `convoy tasks recurrence set`'s flags as JSON. */
export type RecurrenceInput = {
  every?: string;
  at?: string;
  on?: string[];
  day?: number;
  month?: number;
  timezone?: string;
  paused?: boolean;
  // "Create in": a List, or null for subtasks under the task.
  list?: string | null;
  datePrefix?: boolean;
  backgroundThread?: boolean;
  startThread?: boolean;
  prompt?: string;
  profileId?: string;
  pathId?: string;
  workspace?: "local" | "worktree";
  // A Workflow ID or name, or null to start plain threads again.
  workflow?: string | null;
  cliType?: CliType;
  cliModel?: string;
  cliEffort?: string;
  cliMode?: string;
};

/** Parses `args[key]`: undefined when absent, null when the caller passed null (remove the Recurrence). */
export function parseRecurrenceInput(args: Record<string, unknown>, key: string): RecurrenceInput | null | undefined {
  const value = args[key];
  if (value === undefined || value === null) return value;
  // Prefixed keys, so every message names `recurrence.<field>`.
  const input = Object.fromEntries(Object.entries(should.beRecord(value, key)).map(([field, fieldValue]) => [`${key}.${field}`, fieldValue]));
  const at = (field: string) => `${key}.${field}`;
  const runtimeText = (field: string) => should.beOptionalString(input, at(field))?.trim() || undefined;
  const recurrence: Record<keyof RecurrenceInput, unknown> = {
    every: should.beOptionalString(input, at("every")),
    at: should.beOptionalString(input, at("at")),
    on: should.beOptionalStringArray(input, at("on")),
    day: should.beOptionalInteger(input, at("day"), 1, 31),
    month: should.beOptionalInteger(input, at("month"), 1, 12),
    timezone: should.beOptionalString(input, at("timezone")),
    paused: should.beOptionalBoolean(input, at("paused")),
    list: should.beNullableString(input, at("list")),
    datePrefix: should.beOptionalBoolean(input, at("datePrefix")),
    backgroundThread: should.beOptionalBoolean(input, at("backgroundThread")),
    startThread: should.beOptionalBoolean(input, at("startThread")),
    prompt: should.beOptionalString(input, at("prompt")),
    profileId: should.beOptionalId(input, at("profileId")),
    pathId: should.beOptionalString(input, at("pathId")),
    workspace: should.beOptionalEnum(input, at("workspace"), ["local", "worktree"] as const),
    workflow: should.beNullableString(input, at("workflow")),
    cliType: should.beOptionalEnum(input, at("cliType"), getSupportedCliTypes()),
    cliModel: runtimeText("cliModel"),
    cliEffort: runtimeText("cliEffort"),
    cliMode: runtimeText("cliMode"),
  };
  const unknown = Object.keys(input).find((field) => !(field.slice(key.length + 1) in recurrence));
  if (unknown) throwInvalidParams(`${unknown} is not a recurrence field`);
  return Object.fromEntries(Object.entries(recurrence).filter(([, field]) => field !== undefined)) as RecurrenceInput;
}

const UNIT_BY_SUFFIX = Object.fromEntries(Object.entries(UNIT_SUFFIX).map(([unit, suffix]) => [suffix, unit])) as Record<string, RecurrenceRule["unit"]>;

/** The rule fields over `base`, the stored rule or the default; the server's `ruleError` checks the ranges. */
export function parseRecurrenceRule(input: RecurrenceInput, base: RecurrenceRule | null): RecurrenceRule {
  if (!base && input.every === undefined) throwInvalidParams("recurrence.every is required to make a task recurring");
  const rule = { ...(base ?? DEFAULT_RECURRENCE_RULE) };
  if (input.every !== undefined) {
    const match = /^(\d+)(h|d|w|mo|y)$/.exec(input.every.trim().toLowerCase());
    if (!match) throwInvalidParams(`recurrence.every "${input.every}" must be <n><h|d|w|mo|y>, e.g. 1w or 2d`);
    rule.every = Number(match[1]);
    rule.unit = UNIT_BY_SUFFIX[match[2]];
  }
  if (input.at !== undefined) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(input.at.trim());
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throwInvalidParams(`recurrence.at "${input.at}" must be HH:mm`);
    rule.time = `${match[1].padStart(2, "0")}:${match[2]}`;
  }
  if (input.on !== undefined) {
    const days = input.on.map((day) => {
      const index = WEEKDAY_ABBREVIATIONS.indexOf(day.trim().toLowerCase());
      if (index === -1) throwInvalidParams(`recurrence.on "${day}" must be one of ${WEEKDAY_ABBREVIATIONS.join(", ")}`);
      return index;
    });
    rule.weekdays = [...new Set(days)];
  }
  if (input.day !== undefined) rule.dayOfMonth = input.day;
  if (input.month !== undefined) rule.month = input.month - 1;
  const invalid = ruleError(rule);
  if (invalid) throwInvalidParams(invalid);
  return rule;
}

/**
 * The `thread` patch over the stored composer, or undefined when no thread field is given.
 * Mirrors `buildThreadComposer` in apps/cli/src/commands/tasks/parsers.ts. `workflowId` is the resolved `workflow`.
 */
export function parseRecurrenceThread(
  input: RecurrenceInput,
  stored: RecurrenceThread | null,
  workflowId: Id<"workflows"> | null | undefined
): RecurrenceThread | undefined {
  const { prompt, profileId, pathId, workspace, cliType, cliModel, cliEffort, cliMode } = input;
  if ([prompt, profileId, pathId, workspace, cliType, cliModel, cliEffort, cliMode, workflowId].every((field) => field === undefined)) return undefined;
  const resolvedProfileId = (profileId as Id<"cliProfiles"> | undefined) ?? stored?.profileId;
  const resolvedPathId = pathId ?? stored?.pathId;
  if (!resolvedProfileId || !resolvedPathId) {
    throwInvalidParams("recurrence.profileId and recurrence.pathId are required when no CLI profile is stored (see list_cli_profiles)");
  }
  // A new runtime drops the model, effort and mode chosen for the old one, as the composer does.
  const runtimeChanged = cliType !== undefined && cliType !== stored?.cliType;
  const thread: RecurrenceThread = {
    prompt: prompt === undefined ? (stored?.prompt ?? { displayContent: "" }) : { displayContent: prompt },
    profileId: resolvedProfileId,
    pathId: resolvedPathId,
    workspace: workspace ?? stored?.workspace,
    cliType: cliType ?? stored?.cliType,
    cliModel: cliModel ?? (runtimeChanged ? undefined : stored?.cliModel),
    cliEffort: cliEffort ?? (runtimeChanged ? undefined : stored?.cliEffort),
    mode: cliMode ?? (runtimeChanged ? undefined : stored?.mode),
    workflowId: workflowId === undefined ? stored?.workflowId : (workflowId ?? undefined),
  };
  return Object.fromEntries(Object.entries(thread).filter(([, field]) => field !== undefined)) as RecurrenceThread;
}
