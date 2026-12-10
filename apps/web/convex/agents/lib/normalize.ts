import { ConvexError } from "convex/values";
import { AGENT_COLOR_PALETTE } from "@/lib/colors/palette";
import { ensure } from "../../lib/shared/ensure";
import { errors } from "../errors";
import type { AgentAppearance, ProjectAgentAutomation } from "./validators";

function normalizeWhitespace(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

export function normalizeAgentName(name: string): string {
  const normalized = normalizeWhitespace(name);
  ensure(normalized.length).gte(1, errors.AGENT_NAME_REQUIRED);
  return normalized;
}

export function normalizeAgentNameKey(name: string): string {
  return normalizeAgentName(name).toLowerCase();
}

export function normalizeOptionalAgentPrompt(prompt: string | null | undefined): string | undefined {
  if (prompt == null) {
    return undefined;
  }
  const normalized = prompt.trim();
  return normalized || undefined;
}

export function normalizeOptionalAgentText(value: string | null | undefined): string | undefined {
  if (value == null) {
    return undefined;
  }
  const normalized = normalizeWhitespace(value);
  return normalized || undefined;
}

export function isAgentPaletteColor(color: string): boolean {
  return AGENT_COLOR_PALETTE.some((paletteColor) => paletteColor === color);
}

export function normalizeAgentAppearance(appearance: AgentAppearance): AgentAppearance {
  ensure(appearance.color).satisfies(
    isAgentPaletteColor,
    errors.AGENT_COLOR_INVALID
  );
  return { color: appearance.color };
}

/**
 * Normalize assignment-automation config: drops an empty prompt (no trimmed
 * display text and no slash-command refs) and preserves refs unexpanded.
 */
export function normalizeProjectAgentAutomation(
  automation: ProjectAgentAutomation | null | undefined
): ProjectAgentAutomation | undefined {
  if (automation == null) {
    return undefined;
  }

  const displayContent = automation.prompt?.displayContent.trim() ?? "";
  const refs = automation.prompt?.composerDocument?.refs ?? [];
  const prompt =
    displayContent.length === 0 && refs.length === 0
      ? undefined
      : { displayContent, composerDocument: automation.prompt?.composerDocument };

  return {
    enabled: automation.enabled,
    prompt,
    cliType: automation.cliType,
    cliModel: automation.cliModel,
    cliEffort: automation.cliEffort,
    mode: automation.mode,
    workspace: automation.workspace,
  };
}

/** The Agent files this slice accepts (docs/specs/agent-files.md#path-rules). */
export const AGENT_SOUL_PATH = "SOUL.md";
export const AGENT_MEMORY_PATH = "MEMORY.md";
export const AGENT_FILE_PATHS = [AGENT_SOUL_PATH, AGENT_MEMORY_PATH] as const;
export type AgentFilePath = (typeof AGENT_FILE_PATHS)[number];

/** Soul and memory both go into every thread's prompt. */
export const MAX_AGENT_FILE_BYTES = 16 * 1024;
const capErrors: Record<AgentFilePath, string> = { [AGENT_SOUL_PATH]: errors.AGENT_SOUL_BYTES, [AGENT_MEMORY_PATH]: errors.AGENT_MEMORY_BYTES };

export function normalizeAgentFilePath(input: string): AgentFilePath {
  const path = input.trim();
  const known = AGENT_FILE_PATHS.find((candidate) => candidate === path);
  if (!known) throw new ConvexError(errors.AGENT_FILE_PATH_UNSUPPORTED);
  return known;
}

export function agentFileByteLength(content: string): number {
  return new TextEncoder().encode(content).length;
}

/** The saved content, delivered inside the agent's `<agent-*>` tags and so unable to close one (docs/specs/agent-files.md#who-can-read-and-write). */
export function ensureAgentFileContent(path: AgentFilePath, content: string): void {
  ensureAgentFileFits(path, agentFileByteLength(content));
  ensure(/<\/agent-/i.test(content)).eq(false, errors.AGENT_FILE_CLOSING_TAG);
}

/** Checked before a `replace` builds its result, so a huge `newString` fails on the cap, not on memory. */
export function ensureAgentFileFits(path: AgentFilePath, bytes: number): void {
  ensure(bytes).lte(MAX_AGENT_FILE_BYTES, capErrors[path]);
}
