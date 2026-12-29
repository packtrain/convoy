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

/** An Automation wrote it as its Acting user: "Alice, by the automation Triage bugs" (docs/specs/automations.md#who-an-automation-runs-as). */
export const automationAttributionValidator = v.object({
  kind: v.literal("automation"),
  automationId: v.id("automations"),
  name: v.string(),
});

export const attributionValidator = v.union(threadAttributionValidator, mcpClientAttributionValidator, automationAttributionValidator);

/** What a team Space context's git token may do; a context without it predates pushing and reads only. */
export const gitAccessValidator = v.union(v.literal("write"), v.literal("setup"), v.literal("outdatedCli"));
export type GitAccess = Infer<typeof gitAccessValidator>;

/** The signed CLI thread context: the thread attribution plus whose run it is and when it was issued. */
export const threadContextPayloadValidator = v.object({
  ...threadAttributionValidator.fields,
  userId: v.id("users"),
  issuedAt: v.number(),
  // A team Space's run: only this worker key may present it (cli-team-environments.md#agent-access-to-convoy).
  workerKeyId: v.optional(v.id("apiKeys")),
  // A team Space's git access: `write`, or why not, a setup script's context or a turn whose older CLI hands setup the
  // turn's (cli-team-environments.md#pushing-from-a-space).
  git: v.optional(gitAccessValidator),
});

/** What the MCP endpoint signs for a request with no CLI thread context. */
const mcpClientTokenPayloadValidator = v.object({
  ...mcpClientAttributionValidator.fields,
  userId: v.id("users"),
  issuedAt: v.number(),
  // The request named a thread, but the endpoint couldn't verify it. Never stored.
  unverified: v.optional(v.literal(true)),
});

/** Any signed attribution token: a CLI thread context or the MCP endpoint's own. */
export const attributionTokenPayloadValidator = v.union(threadContextPayloadValidator, mcpClientTokenPayloadValidator);

export type Attribution = Infer<typeof attributionValidator>;
export type ThreadContextPayload = Infer<typeof threadContextPayloadValidator>;
export type AttributionTokenPayload = Infer<typeof attributionTokenPayloadValidator>;

/** The stored attribution: the payload without whose it is and when. */
export function toAttribution(payload: AttributionTokenPayload): Attribution {
  return payload.kind === "thread" ? parse(threadAttributionValidator, payload) : parse(mcpClientAttributionValidator, payload);
}
