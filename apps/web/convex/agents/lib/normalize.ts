import { AGENT_COLOR_PALETTE } from "@/lib/colors/palette";
import { ensure } from "../../lib/shared/ensure";
import { clampChars, isRelativePosixPath } from "../../lib/shared/strings";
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

/** Reserved paths: always listed, never moved or deleted (docs/specs/agent-files.md#path-rules). */
export const AGENT_SOUL_PATH = "SOUL.md";
export const AGENT_MEMORY_PATH = "MEMORY.md";
export const AGENT_FILE_PATHS = [AGENT_SOUL_PATH, AGENT_MEMORY_PATH] as const;
export type AgentFilePath = (typeof AGENT_FILE_PATHS)[number];

export function isReservedAgentFilePath(path: string): path is AgentFilePath {
  return AGENT_FILE_PATHS.some((reserved) => reserved === path);
}

/** Soul and memory both go into every thread's prompt; other files are read on demand. */
export const MAX_AGENT_FILE_BYTES = 16 * 1024;
export const MAX_AGENT_OTHER_FILE_BYTES = 256 * 1024;
export const MAX_AGENT_FILES = 50;
export const MAX_AGENT_TOTAL_BYTES = 1024 * 1024;
const MAX_AGENT_FILE_PATH_LENGTH = 200;
const MAX_AGENT_FILE_HEADING_LENGTH = 200;
const capErrors: Record<AgentFilePath, string> = { [AGENT_SOUL_PATH]: errors.AGENT_SOUL_BYTES, [AGENT_MEMORY_PATH]: errors.AGENT_MEMORY_BYTES };

const CLOSING_TAG_PATTERN = /<\/agent-/i;

/** Skill path rules; a path is listed inside `<agent-files>`, so it cannot close an agent tag either. */
export function normalizeAgentFilePath(input: string): string {
  const path = input.trim();
  ensure(path.length >= 1 && path.length <= MAX_AGENT_FILE_PATH_LENGTH && isRelativePosixPath(path) && !CLOSING_TAG_PATTERN.test(path)).isTrue(
    errors.AGENT_FILE_PATH_FORMAT
  );
  // `memory.md` beside `MEMORY.md` would make "update your memory" ambiguous.
  const reserved = AGENT_FILE_PATHS.find((candidate) => candidate.toLowerCase() === path.toLowerCase());
  ensure(reserved === undefined || reserved === path).isTrue(errors.AGENT_FILE_RESERVED);
  return path;
}

/** A file's path with its first line starting `# `, clamped; the thread's file list shows it beside the path. */
export function withHeading(path: string, content: string): { path: string; heading?: string } {
  const heading = /^# +(.*\S)/m.exec(content)?.[1];
  return heading === undefined ? { path } : { path, heading: clampChars(heading, MAX_AGENT_FILE_HEADING_LENGTH) };
}

export function agentFileByteLength(content: string): number {
  return new TextEncoder().encode(content).length;
}

/** The saved content, delivered inside the agent's `<agent-*>` tags and so unable to close one (docs/specs/agent-files.md#who-can-read-and-write). */
export function ensureAgentFileContent(path: string, content: string): void {
  ensureAgentFileFits(path, agentFileByteLength(content));
  ensure(CLOSING_TAG_PATTERN.test(content)).eq(false, errors.AGENT_FILE_CLOSING_TAG);
}

/** Checked before a `replace` builds its result, so a huge `newString` fails on the cap, not on memory. */
export function ensureAgentFileFits(path: string, bytes: number): void {
  if (isReservedAgentFilePath(path)) ensure(bytes).lte(MAX_AGENT_FILE_BYTES, capErrors[path]);
  else ensure(bytes).lte(MAX_AGENT_OTHER_FILE_BYTES, errors.AGENT_FILE_BYTES);
}

/** Caps bind the whole set, never one file alone; soul and memory always count (docs/specs/agent-files.md#caps). */
export function ensureAgentFileSetFits(files: { path: string; content: string }[]): void {
  const others = files.filter((file) => !isReservedAgentFilePath(file.path)).length;
  ensure(others + AGENT_FILE_PATHS.length).lte(MAX_AGENT_FILES, errors.AGENT_FILE_COUNT);
  ensure(files.reduce((total, file) => total + agentFileByteLength(file.content), 0)).lte(MAX_AGENT_TOTAL_BYTES, errors.AGENT_FILES_TOTAL_BYTES);
}
