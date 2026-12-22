import type { AcpConfigOption } from "../acp/client.js";
import { currentAcpModel } from "../acp/models.js";
import type { RunnerExecutionOptions } from "../contracts.js";
import { copilotModelDefaults } from "./detect.js";

/**
 * Stored values are `default` or a Copilot model id; a BYOK id starts with the provider's name.
 * Keep in sync with `apps/web/convex/cli/lib/runtimes/githubCopilot/models.ts`.
 */
const MODEL_ID_PATTERN = /^[^\s\p{Cc}](?:[^\p{Cc}]{0,198}[^\s\p{Cc}])?$/u;

export function isCopilotModel(value: unknown): value is string {
  return typeof value === "string" && MODEL_ID_PATTERN.test(value);
}

export const DEFAULT_UNKNOWN_MESSAGE =
  "Copilot didn't report its default model on this machine, so a follow-up on Default can't run. Pick a model in the composer, or check that Copilot is signed in (`convoy acp login github-copilot`).";

/**
 * Default always means the model a new session gets, set explicitly: on a new session the one it
 * reports, on a loaded one (which keeps its last model and level) the inventory's. Spec:
 * docs/specs/cli-acp-runtime.md#models-and-reasoning-effort.
 */
export async function copilotModelSelection(
  options: Pick<RunnerExecutionOptions, "continuationId" | "resolvedCliModel" | "resolvedCliEffort">,
  configOptions: AcpConfigOption[]
): Promise<{ model?: string; effort?: string; defaultModel: boolean }> {
  const { resolvedCliModel, resolvedCliEffort } = options;
  const defaultModel = resolvedCliModel === undefined;
  if (!options.continuationId) return { model: resolvedCliModel ?? currentAcpModel(configOptions), effort: resolvedCliEffort, defaultModel };
  if (resolvedCliModel && resolvedCliEffort) return { model: resolvedCliModel, effort: resolvedCliEffort, defaultModel };
  const defaults = await copilotModelDefaults();
  const model = resolvedCliModel ?? defaults?.model;
  if (!model) throw new Error(DEFAULT_UNKNOWN_MESSAGE);
  // ponytail: without an inventory, Default effort leaves the loaded session's level.
  return { model, effort: resolvedCliEffort ?? defaults?.efforts[model], defaultModel };
}
