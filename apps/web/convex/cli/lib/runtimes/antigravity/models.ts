import { ACP_DEFAULT_MODEL_SLOT, createAcpModelCatalog } from "../acp/models";

export const ANTIGRAVITY_DEFAULT_MODEL_SLOT = ACP_DEFAULT_MODEL_SLOT;

/**
 * Stored values are the default slot or an agy model id such as `gemini-3.8-flash`.
 * Keep the pattern in sync with `apps/cli/src/agent/runtimes/antigravity/models.ts`.
 */
export const antigravityModels = createAcpModelCatalog({
  type: "antigravity",
  idPattern: /^[\w][\w.:/-]{0,199}$/,
  defaultDescription: "Use the Antigravity account's default model",
});
