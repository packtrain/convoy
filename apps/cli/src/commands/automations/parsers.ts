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
type Missing = "acting_user" | "cli_profile" | "agent" | "checkout";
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
export type ConditionOptions = { repositories: { id: string; name: string }[] };

/** `--on` values, one per Trigger; each arrives in its slice (docs/specs/automations.md#cli). */
export const TRIGGER_FLAGS = { "pr-opened": "pull_request.opened", "pr-merged": "pull_request.merged", "pr-closed": "pull_request.closed" } as const;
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
  const field = name.toLowerCase().replace(/-/g, "_");
  if (sign !== "=") return { field, operator: TEXT_SIGNS[sign as keyof typeof TEXT_SIGNS], values: [rest.trim()] };
  // `+` is "all of" on labels only; every other field reads it as part of a name.
  const allOf = field === "labels" && hasSeparator(rest, "+");
  if (allOf && hasSeparator(rest, ",")) throw new Error(`Invalid --where "${value}". Use either , (one of) or + (all of), not both.`);
  const values = splitEscaped(rest, allOf ? "+" : ",");
  if (values.some((item) => !item)) throw invalid();
  if (field !== "repository") return { field, operator: allOf ? "all_of" : "any_of", values };
  return { field, operator: "any_of", values: values.map((repository) => resolveRepositoryId(repository, options)) };
}

function resolveRepositoryId(value: string, options: ConditionOptions | null): string {
  const repositories = options?.repositories ?? [];
  const found = repositories.find((repository) => repository.id === value || repository.name.toLowerCase() === value.toLowerCase());
  if (!found) {
    const known = repositories.map((repository) => repository.name).join(", ");
    throw new Error(`Repository "${value}" is not connected to this project${known ? `. Connected: ${known}` : ""}.`);
  }
  return found.id;
}

/** The project's Connected repositories, read only when a condition names one. */
export async function readRepositories(client: ConvoyClient, projectId: Id<"projects">): Promise<ConditionOptions["repositories"]> {
  return client.query(api.automations.core.repositories, { projectId });
}

/**
 * Names for printing these Automations' repository conditions. No read for JSON, when `known` has them, or when no
 * condition names a repository; a failed read prints the IDs, since what it decorates already succeeded.
 */
export async function repositoriesFor(
  client: ConvoyClient,
  automations: Automation[],
  mode: "text" | "json",
  known?: ConditionOptions["repositories"]
): Promise<ConditionOptions["repositories"]> {
  const named = automations.find((automation) => automation.trigger.conditions.some((condition) => condition.field === "repository"));
  if (mode === "json" || !named) return [];
  if (known) return known;
  return readRepositories(client, named.projectId).catch(() => []);
}

/** Each `--where`, parsed, and the repositories read for them: only when one names a repository. */
export async function parseWheres(
  client: ConvoyClient,
  projectId: Id<"projects">,
  wheres: string[]
): Promise<{ conditions: Condition[]; repositories: ConditionOptions["repositories"] | undefined }> {
  const needsRepositories = wheres.some((where) => /^\s*repository\s*=/i.test(where));
  const repositories = needsRepositories ? await readRepositories(client, projectId) : undefined;
  return { conditions: wheres.map((where) => parseWhere(where, repositories ? { repositories } : null)), repositories };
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
