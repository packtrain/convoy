import { isRecord } from "@/lib/type-guards";
import type { RawCliChunk } from "../contracts";
import { toRuntimeSlashCommand, type RuntimeSlashCommand } from "../validators";

/** Agents send bare hint text ("args"); the menu shows it after the name, so it gets brackets unless it has its own. */
const bracketed = (hint: unknown) => (typeof hint === "string" && hint && !/^[[<(]/.test(hint) ? `[${hint}]` : hint);

/**
 * Commands from the agent's own ACP `available_commands_update`, the last one in the batch, minus `hidden`
 * (lowercase names, matched without case, as `send` matches them).
 * Null when the chunks carry none. Spec: docs/specs/cli-runtime-commands.md.
 */
export function getAcpSlashCommandsFromIncomingChunks(chunks: RawCliChunk[], hidden: ReadonlySet<string>): RuntimeSlashCommand[] | null {
  let commands: RuntimeSlashCommand[] | null = null;
  for (const chunk of chunks) {
    if (chunk.type !== "session/update") continue;
    let data: unknown;
    try {
      data = JSON.parse(chunk.data);
    } catch {
      continue;
    }
    const update = isRecord(data) && isRecord(data.update) ? data.update : {};
    if (update.sessionUpdate !== "available_commands_update" || !Array.isArray(update.availableCommands)) continue;
    commands = update.availableCommands.flatMap((entry: unknown) => {
      if (!isRecord(entry)) return [];
      const command = toRuntimeSlashCommand({ ...entry, argumentHint: isRecord(entry.input) ? bracketed(entry.input.hint) : undefined });
      return command && !hidden.has(command.name.toLowerCase()) ? [command] : [];
    });
  }
  return commands;
}
