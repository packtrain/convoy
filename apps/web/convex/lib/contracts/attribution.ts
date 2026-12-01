import { parse } from "convex-helpers/validators";
import { v, type Infer } from "convex/values";
import { cliEffortValidator, cliModelValidator, cliTypeValidator } from "./validators";

/** Who wrote a row besides its member (docs/specs/agent-attribution.md#stored-shape). A snapshot: renames never change it. */
const threadAttributionValidator = v.object({
  kind: v.literal("thread"),
  // The thread's project, which can differ from the row's: the thread link needs it.
  projectId: v.id("projects"),
  threadId: v.id("cliThreads"),
  messageId: v.id("cliMessages"),
  cliType: cliTypeValidator,
  model: v.optional(cliModelValidator),
  effort: v.optional(cliEffortValidator),
  agent: v.optional(v.object({
    projectAgentId: v.id("projectAgents"),
    name: v.string(),
    color: v.string(),
  })),
  environment: v.optional(v.object({
    environmentId: v.id("environments"),
    name: v.string(),
  })),
});

const mcpClientAttributionValidator = v.object({
  kind: v.literal("mcpClient"),
  clientName: v.optional(v.string()),
});

export const attributionValidator = v.union(threadAttributionValidator, mcpClientAttributionValidator);

/** The signed CLI thread context: the thread attribution plus whose run it is and when it was issued. */
export const threadContextPayloadValidator = v.object({
  ...threadAttributionValidator.fields,
  userId: v.id("users"),
  issuedAt: v.number(),
});

export type ThreadAttribution = Infer<typeof threadAttributionValidator>;
export type Attribution = Infer<typeof attributionValidator>;
export type ThreadContextPayload = Infer<typeof threadContextPayloadValidator>;

/** The stored attribution: the payload without whose run it is and when. */
export function toThreadAttribution(payload: ThreadContextPayload): ThreadAttribution {
  return parse(threadAttributionValidator, payload);
}
