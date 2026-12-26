import type { CliRuntimeModel, ParseResult, RawCliChunk } from "../contracts";
import type { CliRuntimeAvailableCli, CliRuntimeDefinition } from "../registry";
import { extractAntigravityCostUsage } from "./costUsage";
import { getAcpContinuationIdFromIncomingChunks, isAcpEphemeralChunk } from "../acp/normalizeChunk";
import { antigravityEffort } from "./effort";
import { ANTIGRAVITY_DEFAULT_MODEL_SLOT, antigravityModels } from "./models";
import { normalizeAntigravityChunk } from "./normalizeChunk";
import { parseAntigravityAvailableCli } from "./parseAvailableCli";
import { ANTIGRAVITY_HIDDEN_COMMANDS, getAntigravitySlashCommandsFromIncomingChunks } from "./slashCommands";

/**
 * Antigravity CLI over ACP, one `agy acp` process per run. Models and thinking levels
 * come from the per-machine catalog. Spec: docs/specs/cli-antigravity-runtime.md.
 */
export const antigravityRuntime: CliRuntimeDefinition = {
  type: "antigravity",
  label: "Antigravity",
  // 0.151.0 skips every permission; 0.152.x ignores the model; 0.153.x sends slash commands as prose.
  minAppVersion: "0.154.0",
  // The system prompt rides in session/new `_meta`, so a raw first message displaces nothing.
  supportsFirstMessageRuntimeCommand: true,
  // A second session/prompt steers the open turn (CLI 0.155.0 advertises it in steeringCliTypes).
  supportsSteering: true,
  parseAvailableCli: (cli: Record<string, unknown>, version: string): ParseResult<CliRuntimeAvailableCli> =>
    parseAntigravityAvailableCli(cli, version),
  normalizeStoredModel: antigravityModels.normalize,
  isSupportedModel: antigravityModels.isModel,
  getDefaultModel: () => ANTIGRAVITY_DEFAULT_MODEL_SLOT,
  getModelOptions: antigravityModels.getModelOptions,
  getModelOption: antigravityModels.getModelOption,
  resolveRunModel: ({ cliModel }: { cliModel: CliRuntimeModel | undefined }) => antigravityModels.resolveRunModel(cliModel),
  isSupportedEffort: antigravityEffort.isSupportedEffort,
  getDefaultEffort: () => "default",
  getEffortOptions: antigravityEffort.getEffortOptions,
  normalizeStoredEffort: antigravityEffort.normalizeStoredEffort,
  resolveRunEffort: antigravityEffort.resolveRunEffort,
  normalizeChunk: (chunk: RawCliChunk) => normalizeAntigravityChunk(chunk),
  isEphemeralChunk: (chunk: RawCliChunk) => isAcpEphemeralChunk(chunk),
  extractContinuationIdFromChunks: (chunks: RawCliChunk[]) => getAcpContinuationIdFromIncomingChunks(chunks),
  hiddenRuntimeCommands: ANTIGRAVITY_HIDDEN_COMMANDS,
  extractSlashCommandsFromChunks: (chunks: RawCliChunk[]) => getAntigravitySlashCommandsFromIncomingChunks(chunks),
  extractCostUsageFromChunks: (chunks: RawCliChunk[]) => {
    const usage = extractAntigravityCostUsage(chunks);
    return usage ? { usage } : null;
  },
  // The ACP session id is an agy conversation id (verified on 1.5.13).
  buildResumeCommand: (continuationId: string) => `agy --conversation ${continuationId}`,
};
