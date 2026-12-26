import { v, type Infer } from "convex/values";
import { cliCatalogModelValidator } from "../shared/validators";

/** `models` absent means the CLI's inventory failed: catalog unknown, not empty. */
export const availableGithubCopilotCliValidator = v.object({
  type: v.literal("github-copilot"),
  version: v.string(),
  models: v.optional(v.array(cliCatalogModelValidator)),
});
export type GithubCopilotAvailableCli = Infer<typeof availableGithubCopilotCliValidator>;
