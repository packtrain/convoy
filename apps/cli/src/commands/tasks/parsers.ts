import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import { parseOptionalNonEmptyString } from "../../lib/parsers.js";
import { parseCliType } from "../threads/parsers.js";

const VALID_PRIORITIES = ["None", "Low", "Medium", "High", "Critical"] as const;
const VALID_ARCHIVE_MODES = ["active", "archived"] as const;
const MAX_COMMENTS_LIMIT = 50;
const TASK_REF_PATTERN = /^[A-Z][A-Z0-9]{1,4}-\d+$/i;
const SCOPED_TASK_REF_PATTERN = /^([^/\s]+)\/([A-Z][A-Z0-9]{1,4}-\d+)$/i;

export const LIST_OPTION_DESCRIPTION = "List ID or bare List ref";

export type TaskPriority = (typeof VALID_PRIORITIES)[number];
export type TaskArchiveMode = (typeof VALID_ARCHIVE_MODES)[number];
export interface ScopedTaskRef {
  orgSlug: string;
  ref: string;
}

export function isTaskRef(value: string): boolean {
  return TASK_REF_PATTERN.test(value.trim());
}

export function parseScopedTaskRef(value: string): ScopedTaskRef | undefined {
  const match = value.trim().match(SCOPED_TASK_REF_PATTERN);
  if (!match) {
    return undefined;
  }

  const [, orgSlug, ref] = match;
  return {
    orgSlug,
    ref: ref.toUpperCase(),
  };
}

export function getProjectAliasFromTaskRef(ref: string): string {
  const dashIndex = ref.indexOf("-");
  if (dashIndex <= 0) {
    throw new Error(`Invalid task ref "${ref}".`);
  }

  return ref.slice(0, dashIndex).toUpperCase();
}

function splitValues(values: string[] | undefined): string[] {
  if (!values) {
    return [];
  }

  return values
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

export function parseOptionalTaskStatus(
  value: string | undefined,
): string | undefined {
  return parseOptionalNonEmptyString(value, "Status");
}

export function parseOptionalTaskTypeKey(
  value: string | undefined,
): string | undefined {
  return parseOptionalNonEmptyString(value, "Task type key");
}

export function parseOptionalTaskPriority(
  value: string | undefined,
): TaskPriority | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!VALID_PRIORITIES.includes(value as TaskPriority)) {
    throw new Error(
      `Invalid priority "${value}". Valid values: ${VALID_PRIORITIES.join(", ")}`,
    );
  }

  return value as TaskPriority;
}

export function parseOptionalTaskArchiveMode(
  value: string | undefined,
): TaskArchiveMode | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!VALID_ARCHIVE_MODES.includes(value as TaskArchiveMode)) {
    throw new Error(
      `Invalid archive mode "${value}". Valid values: ${VALID_ARCHIVE_MODES.join(", ")}`,
    );
  }

  return value as TaskArchiveMode;
}

export function parseOptionalListIdentifier(
  value: string | undefined,
): string | undefined {
  const normalized = parseOptionalNonEmptyString(value, "List");
  if (normalized === undefined) {
    return undefined;
  }
  if (normalized.includes("/")) {
    throw new Error(
      "Cross-project List refs containing '/' are not supported here. Use a raw List ID or a bare List ref like 'SPRINT-1'."
    );
  }

  return normalized;
}

/** A `--limit` from 1 to `max`, or undefined when the flag is left out. */
export function parseOptionalLimit(value: string | undefined, max = Number.MAX_SAFE_INTEGER, label = "limit"): number | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim();
  const limit = Number(normalized);
  if (!/^\d+$/.test(normalized) || limit < 1 || limit > max) {
    const range = max === Number.MAX_SAFE_INTEGER ? "a whole number from 1" : `an integer from 1 to ${max}`;
    throw new Error(`Invalid ${label} "${value}". Use ${range}.`);
  }
  return limit;
}

export function parseOptionalCommentsLimit(value: string | undefined): number | undefined {
  return parseOptionalLimit(value, MAX_COMMENTS_LIMIT, "comments limit");
}

export function parseOptionalTags(
  values: string[] | undefined,
): string[] | undefined {
  const tags = splitValues(values);
  if (tags.length === 0) {
    return undefined;
  }
  return tags;
}

export function parseOptionalDueDate(
  value: string | undefined,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  const numeric = Number(value);
  if (Number.isFinite(numeric)) {
    if (numeric <= 0) {
      throw new Error("dueDate must be a positive timestamp");
    }

    // Treat plausible unix-second values as seconds and everything larger as
    // milliseconds. This handles leading zeroes and numeric notation better
    // than string-length checks.
    if (numeric < 1e11) {
      return numeric * 1000;
    }

    return numeric;
  }

  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(
      `Invalid due date "${value}". Use unix seconds/ms or ISO-8601.`,
    );
  }

  return parsed;
}

/** ISO-8601 date or datetime → Unix ms; `flag` names the option in errors. */
export function parseOptionalIsoDate(
  value: string | undefined,
  flag: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid ${flag} "${value}". Use an ISO-8601 date or datetime.`);
  }
  return parsed;
}

export function validateNoConflict(
  enabledFlag: boolean,
  hasValue: boolean,
  message: string,
): void {
  if (enabledFlag && hasValue) {
    throw new Error(message);
  }
}

/** The rule `tasks.recurrences.core.set` takes; the server validates it. */
export type RecurrenceRule = NonNullable<FunctionArgs<typeof api.tasks.recurrences.core.set>["rule"]>;

export interface RecurrenceRuleFlags {
  every?: string;
  at?: string;
  on?: string;
  day?: string;
  month?: string;
}

/** Mirrors `DEFAULT_RECURRENCE_RULE` in `apps/web/lib/tasks/recurrence/rule.ts`, so a flag left out means the same in both. */
const DEFAULT_RECURRENCE_RULE: RecurrenceRule = { every: 1, unit: "week", weekdays: [1], dayOfMonth: 1, month: 0, time: "09:00" };
const RECURRENCE_UNIT_SUFFIXES: Record<string, RecurrenceRule["unit"]> = { h: "hour", d: "day", w: "week", mo: "month", y: "year" };
export const WEEKDAY_FLAGS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function parseIntegerFlag(value: string, flag: string, min: number, max: number): number {
  const parsed = Number(value.trim());
  if (!/^\d+$/.test(value.trim()) || parsed < min || parsed > max) {
    throw new Error(`Invalid ${flag} "${value}". Use an integer from ${min} to ${max}.`);
  }
  return parsed;
}

/** Applies the rule flags on top of `base`, the stored rule or the default for a new Recurrence. */
export function parseRecurrenceRule(flags: RecurrenceRuleFlags, base: RecurrenceRule | null): RecurrenceRule {
  const rule = { ...(base ?? DEFAULT_RECURRENCE_RULE) };
  if (flags.every !== undefined) {
    const match = /^(\d+)(h|d|w|mo|y)$/.exec(flags.every.trim().toLowerCase());
    if (!match) throw new Error(`Invalid --every "${flags.every}". Use <n><h|d|w|mo|y>, e.g. 1w or 2d.`);
    rule.every = parseIntegerFlag(match[1], "--every", 1, 99);
    rule.unit = RECURRENCE_UNIT_SUFFIXES[match[2]];
  }
  if (flags.at !== undefined) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(flags.at.trim());
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new Error(`Invalid --at "${flags.at}". Use HH:mm.`);
    rule.time = `${match[1].padStart(2, "0")}:${match[2]}`;
  }
  if (flags.on !== undefined) {
    const days = splitValues([flags.on]).map((day) => {
      const index = WEEKDAY_FLAGS.indexOf(day.toLowerCase().slice(0, 3));
      if (index === -1) throw new Error(`Invalid weekday "${day}" in --on. Use ${WEEKDAY_FLAGS.join(",")}.`);
      return index;
    });
    rule.weekdays = [...new Set(days)];
  }
  if (flags.day !== undefined) rule.dayOfMonth = parseIntegerFlag(flags.day, "--day", 1, 31);
  if (flags.month !== undefined) rule.month = parseIntegerFlag(flags.month, "--month", 1, 12) - 1;
  return rule;
}

export interface ThreadComposerFlags {
  prompt?: string;
  profileId?: string;
  pathId?: string;
  cliType?: string;
  cliModel?: string;
  cliEffort?: string;
  cliMode?: string;
  workspace?: string;
}

const WORKSPACES = ["local", "worktree"] as const;

function parseWorkspace(value: string | undefined): (typeof WORKSPACES)[number] | undefined {
  if (value === undefined) return undefined;
  const workspace = WORKSPACES.find((candidate) => candidate === value);
  if (!workspace) throw new Error(`Invalid --workspace "${value}". Use ${WORKSPACES.join(" or ")}.`);
  return workspace;
}

type StoredThread = NonNullable<NonNullable<FunctionReturnType<typeof api.tasks.recurrences.core.get>>["thread"]>;
type ThreadArg = NonNullable<FunctionArgs<typeof api.tasks.recurrences.core.set>["thread"]>;

/**
 * The `thread` patch for `recurrence set`: given flags over the stored composer, or nothing when no flag is given.
 * `workflowId` is the resolved `--workflow`, null for `--no-workflow`.
 */
export function buildThreadComposer(flags: ThreadComposerFlags, stored: StoredThread | null, workflowId?: Id<"workflows"> | null): { thread?: ThreadArg } {
  const { prompt, profileId, pathId, cliType, cliModel, cliEffort, cliMode, workspace } = flags;
  if ([prompt, profileId, pathId, cliType, cliModel, cliEffort, cliMode, workspace, workflowId].every((flag) => flag === undefined)) return {};
  const resolvedProfileId = profileId ?? stored?.profileId;
  const resolvedPathId = pathId ?? stored?.pathId;
  if (!resolvedProfileId || !resolvedPathId) throw new Error("--profile-id and --path-id are required when no CLI profile is stored.");
  // A new runtime drops the model and effort chosen for the old one, as the composer does.
  const runtimeChanged = cliType !== undefined && cliType !== stored?.cliType;
  const thread: ThreadArg = {
    prompt: prompt === undefined ? (stored?.prompt ?? { displayContent: "" }) : { displayContent: prompt },
    profileId: resolvedProfileId as Id<"cliProfiles">,
    pathId: resolvedPathId,
    workspace: parseWorkspace(workspace) ?? stored?.workspace,
    cliType: parseCliType(cliType) ?? stored?.cliType,
    cliModel: cliModel ?? (runtimeChanged ? undefined : stored?.cliModel),
    cliEffort: cliEffort ?? (runtimeChanged ? undefined : stored?.cliEffort),
    mode: cliMode ?? (runtimeChanged ? undefined : stored?.mode),
    workflowId: workflowId === undefined ? stored?.workflowId : (workflowId ?? undefined),
  };
  return { thread: Object.fromEntries(Object.entries(thread).filter(([, value]) => value !== undefined)) as ThreadArg };
}

const ISSUE_REF = /^([\w.-]+)\/([\w.-]+)#(\d+)$/;
/** A copied link may end in `/`, `?…` or `#issuecomment-…`. */
const ISSUE_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)(?:[/?#].*)?$/;

/** `owner/repo#n` or a github.com issue URL. */
export function parseIssue(value: string) {
  const match = ISSUE_REF.exec(value.trim()) ?? ISSUE_URL.exec(value.trim());
  if (!match) throw new Error(`Expected owner/repo#number or a GitHub issue URL, got "${value}"`);
  return { owner: match[1], name: match[2], number: Number(match[3]) };
}

const PULL_REQUEST_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/;

/** A PR in `issue`'s repository: `45`, `#45`, `owner/repo#45` or a github.com PR URL; its number. */
export function parsePullRequestOf(issue: { owner: string; name: string }, value: string): number {
  const trimmed = value.trim();
  const bare = /^#?(\d+)$/.exec(trimmed);
  if (bare) return Number(bare[1]);
  const match = ISSUE_REF.exec(trimmed) ?? PULL_REQUEST_URL.exec(trimmed);
  if (!match) throw new Error(`Expected a PR number, owner/repo#number or a GitHub pull request URL, got "${value}"`);
  // GitHub matches owners and repository names case-insensitively.
  if (match[1].toLowerCase() !== issue.owner.toLowerCase() || match[2].toLowerCase() !== issue.name.toLowerCase()) {
    throw new Error(`The pull request must be in ${issue.owner}/${issue.name}, the issue's repository`);
  }
  return Number(match[3]);
}
