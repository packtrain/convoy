import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import type { ConvoyClient } from "../../lib/config/index.js";
import { resolveOptionalStringInput } from "../../lib/text-input.js";
import { buildThreadComposer, type ThreadComposerFlags } from "../tasks/parsers.js";
import { parseCliType } from "../threads/parsers.js";

// Spelled out: the generated API's types do not resolve in the CLI build.
export type Condition = { field: string; operator: "any_of" | "all_of" | (typeof TEXT_SIGNS)[keyof typeof TEXT_SIGNS]; values: string[]; label?: string };

/** The sign before the one value of each such operator. */
export const TEXT_SIGNS = { "~": "contains", "^=": "starts_with", "$=": "ends_with", ">=": "at_least", "<=": "at_most" } as const;
/** The event of a connection. The server checks it and fills in every name (docs/specs/connectors.md#events). */
export type EventSource = {
  connectionId: Id<"connectorConnections">;
  provider: string;
  service: string;
  event: string;
  name: string;
  version: string;
  settings: { name: string; label: string; value: string | number | boolean | string[]; shown?: string }[];
};
export type Trigger = { kind: (typeof TRIGGER_FLAGS)[keyof typeof TRIGGER_FLAGS] | "connection.event"; conditions: Condition[]; outsideAuthors?: boolean; source?: EventSource };
type Missing = "acting_user" | "cli_profile" | "agent" | "checkout" | "path" | "list" | "workspace" | "grant";
type SkipReason = "round_limit" | "unavailable" | "run_limit" | "failed" | "precheck" | "precheck_failed" | "has_task";
export type StartThreadAction = {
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
  checkScript?: string;
  checkTimeoutSeconds?: number;
  skipReason?: string;
};
export type CreateTaskAction = { kind: "create_task"; listKey: string; taskTypeKey?: string; labelId?: Id<"projectLabels">; title?: string; description?: string };
/** Its prompt is the Guide run's, built when it runs, so the stored one is empty; `guidePrompt` replaces the project's Guide prompt. */
export type GeneratePrGuideAction = { kind: "generate_pr_guide"; composer: StartThreadAction["composer"] | ProjectRunComposer; guidePrompt?: string };
/** A project run's runtime: the project's Space is its profile and path (docs/specs/automations.md#run-as-project). */
export type ProjectRunComposer = { cliType: string; cliModel?: string; cliEffort?: string; mode?: string };
export type RunAs = "member" | "project";
type Action = StartThreadAction | CreateTaskAction | GeneratePrGuideAction;
/** An Action as the server takes it: null takes a stored text away. */
type SentAction = StartThreadAction | (Omit<CreateTaskAction, "title" | "description"> & { title?: string | null; description?: string | null }) | GeneratePrGuideAction;
export type Automation = {
  _id: Id<"automations">;
  projectId: Id<"projects">;
  name: string;
  paused: boolean;
  trigger: Trigger;
  actions: Action[];
  actingUser: { _id: Id<"users">; name: string };
  runAs: RunAs;
  pauseReason?: "run_limit";
  lastRun?: { at: number; outcome: AutomationRun["outcome"]; reason?: SkipReason; missing?: Missing };
  runWindow?: { startedAt: number; count: number };
  /** Why it can't start on its connection's event. */
  startBlock?: "waiting" | "gone" | "resource";
  /** Why Composio doesn't deliver that event. */
  eventError?: string;
  toolsPaused?: true;
};
export type AutomationRun = {
  _id: string;
  at: number;
  aboutLabel: string;
  // `queued`: a project run waiting for the project's workspace.
  outcome: "ran" | "skipped" | "queued" | "pending";
  reason?: SkipReason;
  missing?: Missing;
  error?: string;
  threadId?: string;
  taskId?: string;
  taskRef?: string;
  actingUserName?: string;
};
/**
 * The names id-valued conditions are typed and printed with: repositories as `owner/name`, Lists by ref, labels by
 * name. A group left out was not read.
 */
export type ConditionOptions = {
  repositories?: { id: string; name: string }[];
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
  "issue-opened": "issue.opened",
  "issue-closed": "issue.closed",
  "issue-labeled": "issue.labeled",
  "checks-failed": "commit.checks_failed",
} as const;
/** `--do` values, one per Action. */
export const ACTION_FLAGS = { thread: "start_thread", task: "create_task", guide: "generate_pr_guide" } as const satisfies Record<string, Action["kind"]>;
/** `--run-as` values. */
export const RUN_AS_FLAGS = { member: "member", project: "project" } as const satisfies Record<string, RunAs>;

/** The Triggers the outside authors switch is for. */
export function isIssueTrigger(kind: Trigger["kind"]): boolean {
  return kind.startsWith("issue.");
}

function parseFlag<T extends Record<string, string>>(table: T, flag: string, value: string): T[keyof T] {
  const match = Object.entries(table).find(([key]) => key === value);
  if (!match) throw new Error(`Invalid ${flag} "${value}". Use ${Object.keys(table).join(", ")}.`);
  return match[1] as T[keyof T];
}

export function parseTrigger(value: string, conditions: Condition[] = [], outsideAuthors?: boolean): Trigger {
  const kind = parseFlag(TRIGGER_FLAGS, "--on", value);
  if (outsideAuthors && !isIssueTrigger(kind)) throw new Error("--outside-authors is for the issue triggers.");
  return { kind, conditions, ...(outsideAuthors ? { outsideAuthors } : {}) };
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

/** The name, sign and value of one `--where`. `hasAll`: whether `+` means "all of" for that field, or is a part of a name. */
export function readWhere(value: string, hasAll: (name: string) => boolean): { name: string; operator: Condition["operator"]; values: string[] } {
  const match = /^(.+?)\s*(\^=|\$=|>=|<=|[=~])\s*(.*)$/.exec(value.trim());
  const invalid = () => new Error(`Invalid --where "${value}". Use field=value, field=a,b, labels=a+b, field~text, field^=text, or field$=text. A number of a connection's event also takes field>=3 and field<=3.`);
  if (!match || !match[3].trim()) throw invalid();
  const [, name, sign, rest] = match;
  if (sign !== "=") return { name, operator: TEXT_SIGNS[sign as keyof typeof TEXT_SIGNS], values: [rest.trim()] };
  const allOf = hasAll(name) && hasSeparator(rest, "+");
  if (allOf && hasSeparator(rest, ",")) throw new Error(`Invalid --where "${value}". Use either , (one of) or + (all of), not both.`);
  const values = splitEscaped(rest, allOf ? "+" : ",");
  if (values.some((item) => !item)) throw invalid();
  return { name, operator: allOf ? "all_of" : "any_of", values };
}

/**
 * One `--where`: `field=value`, `field=a,b` for one of them, `labels=a+b` for all of them, and `field~text`, `field^=text`,
 * `field$=text` for contains, starts with, ends with
 * (docs/specs/automations.md#cli). A backslash keeps a literal `,` or `+`. A repository is named `owner/name` and sent as its ID.
 */
export function parseWhere(value: string, options: ConditionOptions | null): Condition {
  const { name, operator, values } = readWhere(value, (wanted) => conditionField(wanted) === "labels");
  const field = conditionField(name);
  const resolve = operator === "any_of" && isIdField(field) ? ID_FIELDS[field] : undefined;
  return { field, operator, values: resolve ? values.map((item) => resolve(item, options)) : values };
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
export async function readConditionNames(client: ConvoyClient, projectId: Id<"projects">, fields: string[]): Promise<ConditionOptions> {
  const needsTask = fields.some((field) => field === "list" || field === "task_label");
  const [repositories, task] = await Promise.all([
    fields.includes("repository") ? client.query(api.automations.core.repositories, { projectId }) : null,
    needsTask ? client.query(api.automations.core.taskConditionOptions, { projectId }) : null,
  ]);
  return { ...(repositories ? { repositories } : {}), ...(task ? { lists: task.lists, labels: task.labels } : {}) };
}

/**
 * Names for printing these Automations' ID conditions. No read for JSON, when `known` has them, or when no condition
 * names an ID; a failed read prints the IDs, since what it decorates already succeeded.
 */
export async function conditionNamesFor(
  client: ConvoyClient,
  automations: Automation[],
  mode: "text" | "json",
  known?: ConditionOptions,
  { taskTargets = true }: { taskTargets?: boolean } = {}
): Promise<ConditionOptions> {
  // Create a task's List and label print by name too, on the detail only: a list row shows no task target.
  const tasks = taskTargets && automations.some((automation) => automation.actions.some((action) => action.kind === "create_task")) ? ["list"] : [];
  const fields = [...automations.flatMap((automation) => automation.trigger.conditions.flatMap(({ field, label }) => (label === undefined && isIdField(field) ? [field] : []))), ...tasks];
  if (mode === "json") return {};
  // Only the groups `known` lacks are read.
  const missing = fields.filter((field) => (field === "repository" ? !known?.repositories : !known?.lists));
  if (missing.length === 0) return known ?? {};
  return readConditionNames(client, automations[0].projectId, missing)
    .then((read) => ({ ...known, ...read }))
    .catch(() => known ?? {});
}

/** The names two reads made, one for `--where` and one for `--list` and `--label`, so printing reads none again. */
export function mergeNames(...reads: (ConditionOptions | undefined)[]): ConditionOptions | undefined {
  const known = reads.filter((read) => read !== undefined);
  return known.length === 0 ? undefined : Object.assign({}, ...known);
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

export function parseRunAs(value: string | undefined): RunAs | undefined {
  return value === undefined ? undefined : parseFlag(RUN_AS_FLAGS, "--run-as", value);
}

/** A member's composer names their profile; a project run's does not. */
export function isMemberComposer(composer: GeneratePrGuideAction["composer"]): composer is StartThreadAction["composer"] {
  return "profileId" in composer;
}

export interface AutomationFlags extends Omit<ThreadComposerFlags, "prompt"> {
  // false for --no-prompt: a Guide goes back to the project's Guide prompt.
  prompt?: string | false;
  name?: string;
  allow?: string[];
  on?: string;
  // Repeated --set.
  set?: string[];
  do?: string;
  promptFile?: string;
  // false for --no-agent.
  agent?: string | false;
  // true for --foreground, false for --no-foreground.
  foreground?: boolean;
  checkScript?: string | false;
  checkTimeout?: number;
  checkPath?: string[];
  skipReason?: string;
  // Repeated --where; false for --no-where.
  where?: string[] | false;
  // true for --outside-authors, false for --no-outside-authors.
  outsideAuthors?: boolean;
  // Create a task; false clears the type, label, title or description, or drops the thread.
  list?: string;
  taskType?: string | false;
  label?: string | false;
  title?: string | false;
  description?: string | false;
  startThread?: boolean;
  runAs?: string;
}

/** `--list` and `--label` as stored: the list key and the label ID, read once only when either is given. */
export async function resolveTaskTargets(
  client: ConvoyClient,
  projectId: Id<"projects">,
  flags: AutomationFlags
): Promise<{ listKey?: string; labelId?: Id<"projectLabels"> | null; names?: ConditionOptions }> {
  const label = flags.label;
  if (flags.list === undefined && typeof label !== "string") return label === false ? { labelId: null } : {};
  const names = await readConditionNames(client, projectId, ["list"]);
  return {
    names,
    ...(flags.list !== undefined ? { listKey: ID_FIELDS.list(flags.list, names) } : {}),
    ...(typeof label === "string" ? { labelId: ID_FIELDS.task_label(label, names) as Id<"projectLabels"> } : label === false ? { labelId: null } : {}),
  };
}

/** The flags that change a thread: on a Create a task automation they need `--start-thread` or a stored thread. */
const THREAD_FLAGS = ["prompt", "promptFile", "profileId", "pathId", "cliType", "cliModel", "cliEffort", "cliMode", "runIn", "agent", "foreground", "checkScript", "checkTimeout", "skipReason"] as const;
const TASK_FLAGS = ["title", "description", "list", "taskType", "label", "startThread"] as const;
const anySet = (flags: AutomationFlags, names: readonly (keyof AutomationFlags)[]) => names.some((name) => flags[name] !== undefined);

/** JSON with object keys sorted, since Convex returns fields in its own order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item
  );
}

/**
 * The Actions from the flags over the stored ones, or undefined when no flag changes them. `--do task` is Create a
 * task, and `--start-thread` adds Start a thread after it (docs/specs/automations.md#cli). A thread the Automation did
 * not have gets a new one's defaults: the Trigger's prompt, from the server, and a worktree per run.
 */
export function buildActions(
  flags: AutomationFlags,
  stored: Action[] | undefined,
  resolved: { agentId: Id<"projectAgents"> | null | undefined; listKey?: string; labelId?: Id<"projectLabels"> | null },
  storedRunAs: RunAs = "member"
): SentAction[] | undefined {
  const storedThread = stored?.find((action): action is StartThreadAction => action.kind === "start_thread");
  const storedTask = stored?.find((action): action is CreateTaskAction => action.kind === "create_task");
  const storedGuide = stored?.find((action): action is GeneratePrGuideAction => action.kind === "generate_pr_guide");
  // A project run's composer has no profile, so it seeds no member's thread or Guide.
  const memberGuide = storedGuide && isMemberComposer(storedGuide.composer) ? storedGuide.composer : undefined;
  const kind = flags.do ? parseActionKind(flags.do) : (stored?.[0]?.kind ?? "start_thread");
  const runAs = parseRunAs(flags.runAs) ?? storedRunAs;
  const runAsChanged = runAs !== storedRunAs;
  if (flags.prompt === false && flags.promptFile !== undefined) throw new Error("Cannot use --no-prompt and --prompt-file together.");
  if (runAs === "project") {
    if (kind !== "generate_pr_guide") throw new Error("--run-as project is for --do guide: only a PR Guide runs as the project.");
    if (anySet(flags, ["profileId", "pathId", "runIn"]) || typeof flags.agent === "string" || flags.foreground === true) {
      throw new Error("--profile-id, --path-id, --run-in, --agent, and --foreground are not for --run-as project: it runs in the project's workspace, in a new worktree.");
    }
  }
  if (kind === "generate_pr_guide") {
    if (flags.checkScript !== undefined || flags.checkTimeout !== undefined || flags.skipReason !== undefined) throw new Error("Prechecks need a Start a thread action.");
    if (anySet(flags, TASK_FLAGS)) throw new Error("--title, --description, --list, --task-type, --label, and --start-thread are for --do task.");
    // --no-agent and --no-foreground ask for what a Guide already is.
    if (typeof flags.agent === "string" || flags.foreground === true) {
      throw new Error("--agent and --foreground are not for --do guide: a Guide runs in the background, without an agent.");
    }
    if (flags.runIn !== undefined && flags.runIn !== "worktree") throw new Error("A Guide runs in a new worktree, since its agent checks out the pull request.");
    if (stored && !flags.do && !runAsChanged && !anySet(flags, THREAD_FLAGS)) return undefined;
    // --prompt replaces only the project's Guide prompt; left out, a stored one stays (docs/specs/automations.md#generate-a-pr-guide).
    const guidePrompt = flags.prompt === false ? undefined : (readPrompt(flags) ?? storedGuide?.guidePrompt);
    if (runAs === "project") {
      const composer = buildProjectComposer(flags, (storedGuide ?? storedThread)?.composer);
      return unlessUnchanged([{ kind: "generate_pr_guide", composer, ...(guidePrompt !== undefined ? { guidePrompt } : {}) }], stored);
    }
    // A thread's profile and runtime carry over to a Guide; a project run's runtime only with a profile from the flags.
    const from = memberGuide ?? storedThread?.composer;
    const composer = buildThreadComposer({ ...flags, prompt: undefined }, from ?? storedGuide?.composer ?? null).thread ?? from;
    if (!composer) throw new Error("--profile-id and --path-id are required.");
    return unlessUnchanged(
      [{ kind: "generate_pr_guide", composer: { ...composer, prompt: { displayContent: "" }, workspace: "worktree" }, ...(guidePrompt !== undefined ? { guidePrompt } : {}) }],
      stored
    );
  }
  if (flags.prompt === false) throw new Error("--no-prompt is for --do guide: a thread needs its prompt.");
  // A Guide's profile, workspace, and runtime carry over to a thread; the server gives it the Trigger's prompt.
  const fromGuide: StartThreadAction | undefined = memberGuide && { kind: "start_thread", composer: memberGuide, background: true };
  const seed = storedThread ?? fromGuide;
  const thread = () =>
    seed
      ? (buildStartThreadAction(flags, seed, resolved.agentId) ?? seed)
      : requireThread(buildStartThreadAction({ ...flags, runIn: flags.runIn ?? "worktree" }, undefined, resolved.agentId));
  if (kind === "start_thread") {
    if (anySet(flags, TASK_FLAGS)) throw new Error("--title, --description, --list, --task-type, --label, and --start-thread are for --do task.");
    if (stored && !flags.do && !anySet(flags, THREAD_FLAGS)) return undefined;
    return unlessUnchanged([thread()], stored);
  }
  if (stored && !flags.do && !anySet(flags, [...TASK_FLAGS, ...THREAD_FLAGS])) return undefined;
  const listKey = resolved.listKey ?? storedTask?.listKey;
  if (!listKey) throw new Error("--list is required for --do task.");
  const taskTypeKey = flags.taskType === false ? undefined : (flags.taskType?.toLowerCase() ?? storedTask?.taskTypeKey);
  const labelId = resolved.labelId === null ? undefined : (resolved.labelId ?? storedTask?.labelId);
  // A flag over the stored text; `--no-title` and a blank title go back to the one Convoy writes, and an empty description is none.
  // Left out, a stored text would stay, so null takes it away.
  const title = (flags.title === false ? "" : (flags.title?.trim() ?? storedTask?.title)) || (storedTask?.title === undefined ? undefined : null);
  const description = flags.description === false ? (storedTask?.description === undefined ? undefined : null) : (flags.description ?? storedTask?.description);
  const task: SentAction = { kind: "create_task", listKey, ...(taskTypeKey ? { taskTypeKey } : {}), ...(labelId ? { labelId } : {}), ...(title !== undefined ? { title } : {}), ...(description !== undefined ? { description } : {}) };
  const withThread = flags.startThread ?? (storedTask !== undefined && storedThread !== undefined);
  if (!withThread && anySet(flags, THREAD_FLAGS)) throw new Error("The thread flags need --start-thread on a Create a task automation.");
  return unlessUnchanged(withThread ? [task, thread()] : [task], stored);
}

/** A project run's runtime from the flags over the stored one; `--cli-type` defaults to Claude Code. */
function buildProjectComposer(flags: AutomationFlags, stored: ProjectRunComposer | StartThreadAction["composer"] | undefined): ProjectRunComposer {
  // A new runtime drops the model and effort chosen for the old one, as the composer does.
  const kept = flags.cliType === undefined || flags.cliType === stored?.cliType ? stored : undefined;
  const composer = {
    cliType: parseCliType(flags.cliType) ?? stored?.cliType ?? "claude-code",
    cliModel: flags.cliModel ?? kept?.cliModel,
    cliEffort: flags.cliEffort ?? kept?.cliEffort,
    mode: flags.cliMode ?? kept?.mode,
  };
  return Object.fromEntries(Object.entries(composer).filter(([, value]) => value !== undefined)) as ProjectRunComposer;
}

function unlessUnchanged(next: SentAction[], stored: Action[] | undefined): SentAction[] | undefined {
  return stored && canonical(next) === canonical(stored) ? undefined : next;
}

function requireThread(thread: StartThreadAction | undefined): StartThreadAction {
  if (!thread) throw new Error("--profile-id and --path-id are required.");
  return thread;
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

type Connection = { connectionId: Id<"connectorConnections">; name: string; provider: string; service: string | null };
export type AllowedTool = { connectionId: Id<"connectorConnections">; operation: string };

/** By ID, name or service. An ID wins over a name, and a name over a service. */
export function findConnection<Item extends Connection>(connections: Item[], wanted: string, see = "`connectors list`"): Item {
  const same = (text: string | null) => text?.toLowerCase() === wanted.toLowerCase();
  const tests: ((item: Item) => boolean)[] = [(item) => item.connectionId === wanted, (item) => same(item.name), (item) => same(item.provider) || same(item.service)];
  const matches = tests.map((test) => connections.filter(test)).find((found) => found.length > 0) ?? [];
  if (matches.length === 1) return matches[0];
  throw new Error(
    matches.length > 1
      ? `Several connections match "${wanted}": ${matches.map((item) => `${item.connectionId} (${item.name})`).join(", ")}. Pass an ID.`
      : `Connection "${wanted}" not found (see ${see}).`
  );
}

/** `--allow connection:TOOL`, with the connection by ID, name or service. */
export async function resolveAllowedTools(client: ConvoyClient, projectId: Id<"projects">, values: string[] | undefined): Promise<AllowedTool[]> {
  if (!values?.length) return [];
  const connections: Connection[] = await client.query(api.integrations.connectors.list, { projectId });
  return values.map((value) => {
    // A tool's ID has no colon. A connection's name can.
    const at = value.lastIndexOf(":");
    const [wanted, operation] = [value.slice(0, Math.max(at, 0)), value.slice(at + 1)];
    if (!wanted || !operation) throw new Error(`Invalid --allow "${value}". Use connection:TOOL, e.g. linear:LINEAR_CREATE_LINEAR_ISSUE.`);
    return { connectionId: findConnection(connections, wanted).connectionId, operation };
  });
}

/** `--prompt` or `--prompt-file`, undefined when neither is given. */
function readPrompt(flags: AutomationFlags): string | undefined {
  const inlineValue = typeof flags.prompt === "string" ? flags.prompt : undefined;
  if (inlineValue === undefined && flags.promptFile === undefined) return undefined;
  return resolveOptionalStringInput({ inlineValue, filePath: flags.promptFile, inlineLabel: "--prompt", fileLabel: "--prompt-file", displayName: "prompt" });
}

/**
 * The Start a thread Action from the flags over the stored one, or undefined when no flag changes it.
 * `projectAgentId` is the resolved `--agent`, null for `--no-agent`.
 */
export function buildStartThreadAction(
  flags: AutomationFlags,
  stored: StartThreadAction | undefined,
  projectAgentId: Id<"projectAgents"> | null | undefined
): StartThreadAction | undefined {
  const composerFlags = { ...flags, prompt: readPrompt(flags) };
  // An Automation's composer has no workflow, so none comes back.
  const composer = buildThreadComposer(composerFlags, stored?.composer ?? null).thread ?? stored?.composer;
  if (!composer) throw new Error("--profile-id and --path-id are required.");
  if (flags.checkTimeout !== undefined && !flags.checkScript) throw new Error("Pass --check-timeout with --check-script and --check-path.");
  if (composer === stored?.composer && projectAgentId === undefined && flags.foreground === undefined && flags.checkScript === undefined && flags.skipReason === undefined) return undefined;
  const checkTimeoutSeconds = flags.checkTimeout ?? stored?.checkTimeoutSeconds;
  const checkScript = flags.checkScript ?? stored?.checkScript;
  if (typeof checkScript === "string" && !checkScript.trim()) throw new Error("Pass Bash to --check-script or remove it with --no-check-script.");
  if (!checkScript && flags.skipReason !== undefined) throw new Error("--skip-reason needs a precheck.");
  const skipReason = flags.skipReason ?? stored?.skipReason;
  const agentId = projectAgentId === undefined ? stored?.projectAgentId : (projectAgentId ?? undefined);
  return {
    kind: "start_thread",
    composer,
    ...(agentId ? { projectAgentId: agentId } : {}),
    background: flags.foreground === undefined ? (stored?.background ?? true) : !flags.foreground,
    ...(checkScript ? { checkScript, checkTimeoutSeconds, ...(skipReason ? { skipReason } : {}) } : {}),
  };
}
