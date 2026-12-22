import type { RawCliChunk } from "../contracts";
import { getAcpSlashCommandsFromIncomingChunks } from "../acp/slashCommands";
import type { RuntimeSlashCommand } from "../validators";

/** Would sign the machine's agy out, outside the thread. */
export const ANTIGRAVITY_HIDDEN_COMMANDS: ReadonlySet<string> = new Set(["logout"]);

/** agy's own command list. Spec: docs/specs/cli-antigravity-runtime.md. */
export function getAntigravitySlashCommandsFromIncomingChunks(chunks: RawCliChunk[]): RuntimeSlashCommand[] | null {
  return getAcpSlashCommandsFromIncomingChunks(chunks, ANTIGRAVITY_HIDDEN_COMMANDS);
}
