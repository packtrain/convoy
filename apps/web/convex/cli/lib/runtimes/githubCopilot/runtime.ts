import type { RawCliChunk } from "../contracts";
import type { CliRuntimeDefinition } from "../registry";
import { getAcpContinuationIdFromIncomingChunks, isAcpEphemeralChunk } from "../acp/normalizeChunk";
import { createGenericCliRuntime } from "../shared/genericRuntime";
import { normalizeCopilotChunk } from "./normalizeChunk";
import { COPILOT_HIDDEN_COMMANDS, getCopilotSlashCommandsFromIncomingChunks } from "./slashCommands";

/** GitHub Copilot CLI over ACP, one `copilot --acp` process per run. Spec: docs/specs/cli-acp-runtime.md. */
export const githubCopilotRuntime: CliRuntimeDefinition = {
  ...createGenericCliRuntime({ type: "github-copilot", label: "Copilot" }),
  normalizeChunk: (chunk: RawCliChunk) => normalizeCopilotChunk(chunk),
  isEphemeralChunk: (chunk: RawCliChunk) => isAcpEphemeralChunk(chunk),
  extractContinuationIdFromChunks: (chunks: RawCliChunk[]) => getAcpContinuationIdFromIncomingChunks(chunks),
  hiddenRuntimeCommands: COPILOT_HIDDEN_COMMANDS,
  extractSlashCommandsFromChunks: (chunks: RawCliChunk[]) => getCopilotSlashCommandsFromIncomingChunks(chunks),
};
