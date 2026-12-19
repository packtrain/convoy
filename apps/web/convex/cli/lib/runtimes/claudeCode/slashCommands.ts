import type { RawCliChunk } from "../contracts";
import { toRuntimeSlashCommand, type RuntimeSlashCommand } from "../validators";
import { getSyntheticSlashCommandsFromIncomingChunks } from "../shared/syntheticCommands";

function toCommands(values: unknown[]): RuntimeSlashCommand[] {
  return values
    .map(toRuntimeSlashCommand)
    .filter((command): command is RuntimeSlashCommand => command !== null);
}

/**
 * Full command lists for the batch: the runner's synthetic `convoy.commands`
 * chunk (from `supportedCommands()`, OS-1806) wins, else the last mid-session
 * `system/commands_changed` event. Null when neither is there.
 * Spec: docs/specs/cli-runtime-commands.md.
 */
export function getClaudeCodeSlashCommandsFromIncomingChunks(
  incomingChunks: RawCliChunk[],
): RuntimeSlashCommand[] | null {
  return getSyntheticSlashCommandsFromIncomingChunks(incomingChunks) ?? lastSystemCommands(incomingChunks, "commands_changed");
}

/** Names from the `system/init` event's `slash_commands`, which carries no descriptions. */
export function getClaudeCodeInitSlashCommandsFromIncomingChunks(
  incomingChunks: RawCliChunk[],
): RuntimeSlashCommand[] | null {
  return lastSystemCommands(incomingChunks, "init");
}

function lastSystemCommands(incomingChunks: RawCliChunk[], subtype: "init" | "commands_changed"): RuntimeSlashCommand[] | null {
  const field = subtype === "init" ? "slash_commands" : "commands";
  let commands: RuntimeSlashCommand[] | null = null;

  for (const chunk of incomingChunks) {
    if (chunk.type !== "system") {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(chunk.data);
    } catch {
      continue;
    }

    if (typeof parsed !== "object" || parsed === null) {
      continue;
    }

    const obj = parsed as Record<string, unknown>;
    const values = obj[field];
    if (obj.subtype === subtype && Array.isArray(values)) {
      commands = toCommands(values);
    }
  }

  return commands;
}
