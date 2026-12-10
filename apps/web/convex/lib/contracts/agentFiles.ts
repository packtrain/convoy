import { v, type Infer } from "convex/values";

/**
 * A thread's Agent files at creation, never changed (docs/specs/agent-files.md#snapshot). The agent's name is
 * snapshotted too, so a rename never changes a running thread's system prompt.
 */
export const threadAgentFilesValidator = v.object({
  agentName: v.string(),
  memory: v.optional(v.string()),
});

export type ThreadAgentFiles = Infer<typeof threadAgentFilesValidator>;
