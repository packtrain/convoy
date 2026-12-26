import { createAcpEffortCatalog } from "../acp/effort";
import { antigravityModels } from "./models";

/** agy's `thought_level` choices per model. */
export const antigravityEffort = createAcpEffortCatalog(antigravityModels, {
  noun: "thinking",
  defaultDescription: "Use the model's default thinking level",
});
