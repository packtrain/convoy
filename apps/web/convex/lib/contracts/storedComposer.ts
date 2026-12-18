import { v, type Infer } from "convex/values";
import { composerContentValidator } from "./composerContent";
import { projectAgentAutomationWorkspaceValidator } from "./projectAgentAutomation";
import { cliEffortValidator, cliModelValidator, cliTypeValidator } from "./validators";

// A thread composer saved to start threads later, shared by Recurrences and Triggers
// (docs/specs/recurring-tasks.md#thread, docs/specs/automations.md#stored-composer).
// The agent and the workflow stay with their owner. Runtime overrides apply to one thread.
export const storedComposerValidator = v.object({
  // May be empty; slash command refs stay unexpanded until the thread starts.
  prompt: composerContentValidator,
  profileId: v.id("cliProfiles"),
  pathId: v.string(),
  workspace: v.optional(projectAgentAutomationWorkspaceValidator),
  cliType: v.optional(cliTypeValidator),
  cliModel: v.optional(cliModelValidator),
  cliEffort: v.optional(cliEffortValidator),
  mode: v.optional(v.string()),
});

export type StoredComposer = Infer<typeof storedComposerValidator>;
