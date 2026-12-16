import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import type { ConvoyClient } from "../../lib/config/index.js";
import { resolveOptionalStringInput } from "../../lib/text-input.js";
import { buildThreadComposer, type ThreadComposerFlags } from "../tasks/parsers.js";

// Spelled out: the generated API's types do not resolve in the CLI build.
type Trigger = { kind: "pull_request.opened"; conditions: [] };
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
};

/** `--on` values, one per Trigger; each arrives in its slice (docs/specs/automations.md#cli). */
export const TRIGGER_FLAGS = { "pr-opened": "pull_request.opened" } as const satisfies Record<string, Trigger["kind"]>;
/** `--do` values, one per Action. */
export const ACTION_FLAGS = { thread: "start_thread" } as const satisfies Record<string, Action["kind"]>;

function parseFlag<T extends Record<string, string>>(table: T, flag: string, value: string): T[keyof T] {
  const match = Object.entries(table).find(([key]) => key === value);
  if (!match) throw new Error(`Invalid ${flag} "${value}". Use ${Object.keys(table).join(", ")}.`);
  return match[1] as T[keyof T];
}

export function parseTrigger(value: string): Trigger {
  return { kind: parseFlag(TRIGGER_FLAGS, "--on", value), conditions: [] };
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
