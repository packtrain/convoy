import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import type { ConvoyClient } from "../../lib/config/index.js";
import { resolveOptionalStringInput } from "../../lib/text-input.js";
import { buildThreadComposer, type ThreadComposerFlags } from "../tasks/parsers.js";

// Spelled out: the generated API's types do not resolve in the CLI build.
export type Condition = { field: string; operator: "any_of" | "all_of" | "contains" | "starts_with" | "ends_with"; values: string[] };

/** The sign before a text value, for each text operator. */
export const TEXT_SIGNS = { "~": "contains", "^=": "starts_with", "$=": "ends_with" } as const;
type Trigger = { kind: (typeof TRIGGER_FLAGS)[keyof typeof TRIGGER_FLAGS]; conditions: Condition[] };
type Missing = "acting_user" | "cli_profile" | "agent" | "checkout" | "path";
type SkipReason = "round_limit" | "unavailable" | "run_limit" | "failed";
type Action = {
  kind: "start_thread";
  composer: {
    prompt: { displayContent: string };
    profileId: Id<"cliProfiles">;
    pathId: string;
    workspace?: "local" | "worktree";
    cliType?: string;
    cliModel?: string;
    cliEffort?: string;
    mode?: string;
  };
  projectAgentId?: Id<"projectAgents">;
  background: boolean;
};
export type Automation = {
  _id: Id<"automations">;
  projectId: Id<"projects">;
  name: string;
  paused: boolean;
  trigger: Trigger;
  actions: Action[];
  actingUser: { _id: Id<"users">; name: string };
  pauseReason?: "run_limit";
  lastRun?: { at: number; outcome: "ran" | "skipped"; reason?: SkipReason; missing?: Missing };
  runWindow?: { startedAt: number; count: number };
};
export type AutomationRun = {
  _id: string;
  at: number;
  aboutLabel: string;
  outcome: "ran" | "skipped";
  reason?: SkipReason;
  missing?: Missing;
  error?: string;
  threadId?: string;
  actingUserName?: string;
};
/** The names id-valued conditions are typed and printed with: repositories as `owner/name`, Lists by ref, labels by name. */
export type ConditionOptions = {
  repositories: { id: string; name: string }[];
  lists?: { key: string; ref: string; name: string }[];
  labels?: { id: string; name: string }[];
};

/** `--on` values, one per Trigger; each arrives in its slice (docs/specs/automations.md#cli). */
export const TRIGGER_FLAGS = {
  "pr-opened": "pull_request.opened",
  "pr-merged": "pull_request.merged",
  "pr-closed": "pull_request.closed",
  "task-created": "task.created",
  "task-status-changed": "task.status_changed",
} as const;
/** `--do` values, one per Action. */
export const ACTION_FLAGS = { thread: "start_thread" } as const satisfies Record<string, Action["kind"]>;

function parseFlag<T extends Record<string, string>>(table: T, flag: string, value: string): T[keyof T] {
  const match = Object.entries(table).find(([key]) => key === value);
  if (!match) throw new Error(`Invalid ${flag} "${value}". Use ${Object.keys(table).join(", ")}.`);
  return match[1] as T[keyof T];
}

export function parseTrigger(value: string, conditions: Condition[] = []): Trigger {
  return { kind: parseFlag(TRIGGER_FLAGS, "--on", value), conditions };
}

const ESCAPABLE = new Set([",", "+", "\\"]);

/** Splits on `separator` where no backslash escapes it, then drops those escapes. A backslash before anything else stays. */
function splitEscaped(text: string, separator: "," | "+"): string[] {
  const parts: string[] = [""];
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "\\" && ESCAPABLE.has(text[index + 1] ?? "")) parts[parts.length - 1] += text[++index];
    else if (char === separator) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.trim());
}

/** An unescaped `separator` in `text`. */
function hasSeparator(text: string, separator: "," | "+"): boolean {
  return splitEscaped(text, separator).length > 1;
}

/** A `--where` field as the server names it: `task-label` is `task_label`. */
function conditionField(name: string): string {
  return name.toLowerCase().replace(/-/g, "_");
}

/**
 * One `--where`: `field=value`, `field=a,b` for one of them, `labels=a+b` for all of them, and `field~text`, `field^=text`,
 * `field$=text` for contains, starts with, ends with
 * (docs/specs/automations.md#cli). A backslash keeps a literal `,` or `+`. A repository is named `owner/name` and sent as its ID.
 */
export function parseWhere(value: string, options: ConditionOptions | null): Condition {
  const match = /^([a-z-]+)\s*(\^=|\$=|[=~])\s*(.*)$/i.exec(value.trim());
  const invalid = () => new Error(`Invalid --where "${value}". Use field=value, field=a,b, labels=a+b, field~text, field^=text, or field$=text.`);
  if (!match || !match[3].trim()) throw invalid();
  const [, name, sign, rest] = match;
  const field = conditionField(name);
  if (sign !== "=") return { field, operator: TEXT_SIGNS[sign as keyof typeof TEXT_SIGNS], values: [rest.trim()] };
  // `+` is "all of" on labels only; every other field reads it as part of a name.
  const allOf = field === "labels" && hasSeparator(rest, "+");
  if (allOf && hasSeparator(rest, ",")) throw new Error(`Invalid --where "${value}". Use either , (one of) or + (all of), not both.`);
  const values = splitEscaped(rest, allOf ? "+" : ",");
  if (values.some((item) => !item)) throw invalid();
  const resolve = isIdField(field) ? ID_FIELDS[field] : undefined;
  if (!resolve) return { field, operator: allOf ? "all_of" : "any_of", values };
  return { field, operator: "any_of", values: values.map((item) => resolve(item, options)) };
}

/**
 * Finds `value` among `rows` by ID, else by each of `names` in turn across every row, ignoring case: a List's ref wins over
 * another List's name, so a printed rule pastes back to its own List. Else names the ones there are.
 */
function resolveId<T extends { name: string }>(rows: T[], value: string, id: (row: T) => string, missing: (known: string) => string, names: (row: T) => string[] = (row) => [row.name]): string {
  const wanted = value.toLowerCase();
  const width = Math.max(0, ...rows.map((row) => names(row).length));
  const byName = Array.from({ length: width }, (_, at) => rows.find((row) => names(row)[at]?.toLowerCase() === wanted)).find(Boolean);
  const found = rows.find((row) => id(row) === value) ?? byName;
  if (!found) throw new Error(missing(rows.map((row) => names(row)[0]).join(", ")));
  return id(found);
}

/** The fields stored by ID, each resolved from what the user types. */
const ID_FIELDS: Record<string, (value: string, options: ConditionOptions | null) => string> = {
  repository: (value, options) =>
    resolveId(options?.repositories ?? [], value, (row) => row.id, (known) => `Repository "${value}" is not connected to this project${known ? `. Connected: ${known}` : ""}.`),
  // A List by its ref (NOW) or name.
  list: (value, options) =>
    resolveId(options?.lists ?? [], value, (row) => row.key, (known) => `List "${value}" not found${known ? `. Lists: ${known}` : ""}.`, (row) => [row.ref, row.name]),
  task_label: (value, options) => resolveId(options?.labels ?? [], value, (row) => row.id, (known) => `Label "${value}" not found${known ? `. Labels: ${known}` : ""}.`),
};

function isIdField(field: string): boolean {
  return Object.hasOwn(ID_FIELDS, field);
}

/** The names the conditions need: repositories only when one names a repository, Lists and labels only when one names either. */
async function readConditionNames(client: ConvoyClient, projectId: Id<"projects">, fields: string[]): Promise<ConditionOptions> {
  const needsTask = fields.some((field) => field === "list" || field === "task_label");
  const [repositories, task] = await Promise.all([
    fields.includes("repository") ? client.query(api.automations.core.repositories, { projectId }) : [],
    needsTask ? client.query(api.automations.core.taskConditionOptions, { projectId }) : null,
  ]);
  return { repositories, ...(task ? { lists: task.lists, labels: task.labels } : {}) };
}

/**
 * Names for printing these Automations' ID conditions. No read for JSON, when `known` has them, or when no condition
 * names an ID; a failed read prints the IDs, since what it decorates already succeeded.
 */
export async function conditionNamesFor(
  client: ConvoyClient,
  automations: Automation[],
  mode: "text" | "json",
  known?: ConditionOptions
): Promise<ConditionOptions> {
  const fields = automations.flatMap((automation) => automation.trigger.conditions.map((condition) => condition.field)).filter(isIdField);
  if (mode === "json" || fields.length === 0) return { repositories: [] };
  if (known) return known;
  return readConditionNames(client, automations[0].projectId, fields).catch(() => ({ repositories: [] }));
}

/** Each `--where`, parsed, and the names read for them: only what a condition names. */
export async function parseWheres(client: ConvoyClient, projectId: Id<"projects">, wheres: string[]): Promise<{ conditions: Condition[]; names: ConditionOptions | undefined }> {
  const fields = wheres.map((where) => conditionField(/^\s*([a-z-]+)\s*=/i.exec(where)?.[1] ?? "")).filter(isIdField);
  const names = fields.length > 0 ? await readConditionNames(client, projectId, fields) : undefined;
  return { conditions: wheres.map((where) => parseWhere(where, names ?? null)), names };
}

export function parseActionKind(value: string): Action["kind"] {
  return parseFlag(ACTION_FLAGS, "--do", value);
}

export interface AutomationFlags extends ThreadComposerFlags {
  name?: string;
  on?: string;
  do?: string;
  promptFile?: string;
  // false for --no-agent.
  agent?: string | false;
  // true for --foreground, false for --no-foreground.
  foreground?: boolean;
  // Repeated --where; false for --no-where.
  where?: string[] | false;
}

/** A Project agent of the project by ID or by name, ignoring case. */
export async function resolveProjectAgentId(client: ConvoyClient, projectId: Id<"projects">, value: string): Promise<Id<"projectAgents">> {
  const agents: { _id: Id<"projectAgents">; name: string }[] = await client.query(api.agents.projectAgents.listByProject, { projectId });
  const byId = agents.find((agent) => agent._id === value);
  if (byId) return byId._id;
  const named = agents.filter((agent) => agent.name.toLowerCase() === value.toLowerCase());
  if (named.length === 1) return named[0]._id;
  throw new Error(named.length > 1 ? `Several agents are named "${value}". Pass its ID.` : `Agent "${value}" not found (see \`project-agents list\`).`);
}

/**
 * The Start a thread Action from the flags over the stored one, or undefined when no flag changes it.
 * `projectAgentId` is the resolved `--agent`, null for `--no-agent`.
 */
export function buildStartThreadAction(
  flags: AutomationFlags,
  stored: Action | undefined,
  projectAgentId: Id<"projectAgents"> | null | undefined
): Action | undefined {
  const prompt = resolveOptionalStringInput({
    inlineValue: flags.prompt,
    filePath: flags.promptFile,
    inlineLabel: "--prompt",
    fileLabel: "--prompt-file",
    displayName: "prompt",
  });
  const composerFlags = { ...flags, prompt: flags.prompt === undefined && flags.promptFile === undefined ? undefined : prompt };
  // An Automation's composer has no workflow, so none comes back.
  const composer = buildThreadComposer(composerFlags, stored?.composer ?? null).thread ?? stored?.composer;
  if (!composer) throw new Error("--profile-id and --path-id are required.");
  if (composer === stored?.composer && projectAgentId === undefined && flags.foreground === undefined) return undefined;
  const agentId = projectAgentId === undefined ? stored?.projectAgentId : (projectAgentId ?? undefined);
  return {
    kind: "start_thread",
    composer,
    ...(agentId ? { projectAgentId: agentId } : {}),
    background: flags.foreground === undefined ? (stored?.background ?? true) : !flags.foreground,
  };
}
