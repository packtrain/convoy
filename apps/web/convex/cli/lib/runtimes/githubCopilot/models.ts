import { createAcpEffortCatalog } from "../acp/effort";
import { ACP_DEFAULT_MODEL_SLOT, createAcpModelCatalog } from "../acp/models";

/**
 * Stored values are `default` or a Copilot model id (`auto`, `gpt-5.4`, a BYOK `Provider/model`).
 * Keep the pattern in sync with `apps/cli/src/agent/runtimes/githubCopilot/models.ts`.
 */
export const copilotModels = createAcpModelCatalog({
  type: "github-copilot",
  // A BYOK id starts with the provider's name, which may hold spaces; none at either end, since clients trim.
  idPattern: /^[^\s\p{Cc}](?:[^\p{Cc}]{0,198}[^\s\p{Cc}])?$/u,
  defaultDescription: "Use Copilot's default model on this machine",
});

/** Copilot's `reasoning_effort` choices per model (category `thought_level`). */
export const copilotEffort = createAcpEffortCatalog(copilotModels, {
  noun: "reasoning effort",
  defaultDescription: "Use the model's default reasoning effort",
});

/**
 * Unlike Antigravity, a chosen level on a chosen model runs even when the catalog lacks it: the runner
 * fails it before the prompt instead of running another level. Spec: docs/specs/cli-acp-runtime.md#models-and-reasoning-effort.
 */
export const resolveCopilotRunEffort = (value: string | undefined, context?: { cliModel?: string }) =>
  value !== "default" && value !== undefined && context?.cliModel !== ACP_DEFAULT_MODEL_SLOT && copilotEffort.isSupportedEffort(value) ? value : undefined;
