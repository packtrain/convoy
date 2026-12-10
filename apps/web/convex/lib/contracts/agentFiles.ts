import { v, type Infer } from "convex/values";
import type { Doc } from "../../_generated/dataModel";

/**
 * A thread's Agent files at creation, never changed (docs/specs/agent-files.md#snapshot). The agent's name is
 * snapshotted too, so a rename never changes a running thread's system prompt.
 */
export const threadAgentFilesValidator = v.object({
  agentName: v.string(),
  soul: v.optional(v.string()),
  memory: v.optional(v.string()),
  /** Every other file, listed and read on demand, never pushed. */
  files: v.optional(v.array(v.object({ path: v.string(), heading: v.optional(v.string()) }))),
});

export type ThreadAgentFiles = Infer<typeof threadAgentFilesValidator>;

/** Every snapshot field, so one added to the validator reaches the CLI and forks. */
export function toThreadAgentFiles(row: Doc<"cliThreadAgentFiles">): ThreadAgentFiles {
  const { _id, _creationTime, threadId, ...snapshot } = row;
  void _id;
  void _creationTime;
  void threadId;
  return snapshot;
}
