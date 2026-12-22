import type { RawCliChunk } from "../contracts";
import { getAcpSlashCommandsFromIncomingChunks } from "../acp/slashCommands";
import type { RuntimeSlashCommand } from "../validators";

/**
 * Copilot commands a thread can't run: they change what Convoy controls (model, mode, approvals, directories),
 * change settings past the thread (sandbox, memory, MCP, skills, plugins, saved approvals, sharing, remote, sign-in,
 * GitHub indexing) or do nothing in a process that ends with the run.
 * Recheck when the tested Copilot version changes. Spec: docs/specs/cli-acp-runtime.md#slash-commands.
 */
export const COPILOT_HIDDEN_COMMANDS: ReadonlySet<string> = new Set([
  "model", "autopilot", "plan", "allow-all", "permissions", "cwd", "add-dir", "remove-dir",
  "reset-allowed-tools", "sandbox", "memory", "mcp", "skills", "plugin", "index", "share", "remote", "login", "logout",
  "every", "after", "fleet", "escalate",
]);

export function getCopilotSlashCommandsFromIncomingChunks(chunks: RawCliChunk[]): RuntimeSlashCommand[] | null {
  return getAcpSlashCommandsFromIncomingChunks(chunks, COPILOT_HIDDEN_COMMANDS);
}
