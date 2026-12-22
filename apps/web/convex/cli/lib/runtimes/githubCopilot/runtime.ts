import type { CliRuntimeModel, RawCliChunk } from "../contracts";
import type { CliRuntimeDefinition } from "../registry";
import { getAcpContinuationIdFromIncomingChunks, isAcpEphemeralChunk } from "../acp/normalizeChunk";
import { ACP_DEFAULT_MODEL_SLOT } from "../acp/models";
import { success } from "../shared/parsing";
import { copilotEffort, copilotModels, resolveCopilotRunEffort } from "./models";
import { normalizeCopilotChunk } from "./normalizeChunk";
import { COPILOT_HIDDEN_COMMANDS, getCopilotSlashCommandsFromIncomingChunks } from "./slashCommands";

/** GitHub Copilot CLI over ACP, one `copilot --acp` process per run. Spec: docs/specs/cli-acp-runtime.md. */
export const githubCopilotRuntime: CliRuntimeDefinition = {
  type: "github-copilot",
  label: "Copilot",
  // Older CLIs ignore the thread's model, so a selection would run on Copilot's default.
  minAppVersion: "0.267.0",
  // Fail-soft like Antigravity's: a bad model is skipped, never the registration.
  parseAvailableCli: (cli: Record<string, unknown>, version: string) => {
    const models = copilotModels.parseModels(cli.models);
    return success({ type: "github-copilot", version, ...(models ? { models } : {}) });
  },
  normalizeStoredModel: copilotModels.normalize,
  isSupportedModel: copilotModels.isModel,
  getDefaultModel: () => ACP_DEFAULT_MODEL_SLOT,
  getModelOptions: copilotModels.getModelOptions,
  getModelOption: copilotModels.getModelOption,
  resolveRunModel: ({ cliModel }: { cliModel: CliRuntimeModel | undefined }) => copilotModels.resolveRunModel(cliModel),
  isSupportedEffort: copilotEffort.isSupportedEffort,
  getDefaultEffort: () => "default",
  getEffortOptions: copilotEffort.getEffortOptions,
  normalizeStoredEffort: copilotEffort.normalizeStoredEffort,
  resolveRunEffort: resolveCopilotRunEffort,
  normalizeChunk: (chunk: RawCliChunk) => normalizeCopilotChunk(chunk),
  isEphemeralChunk: (chunk: RawCliChunk) => isAcpEphemeralChunk(chunk),
  extractContinuationIdFromChunks: (chunks: RawCliChunk[]) => getAcpContinuationIdFromIncomingChunks(chunks),
  hiddenRuntimeCommands: COPILOT_HIDDEN_COMMANDS,
  extractSlashCommandsFromChunks: (chunks: RawCliChunk[]) => getCopilotSlashCommandsFromIncomingChunks(chunks),
};
