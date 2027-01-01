import { v, type Infer } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import { attributionValidator } from "../../lib/contracts/attribution";
import { projectAgentAutomationValidator } from "../../lib/contracts/projectAgentAutomation";

export { projectAgentAutomationValidator };

export const agentAppearanceValidator = v.object({
  color: v.string(),
});

export const agentValidator = v.object({
  _id: v.id("agents"),
  _creationTime: v.number(),
  organizationId: v.id("organizations"),
  name: v.string(),
  description: v.optional(v.string()),
  prompt: v.optional(v.string()),
  category: v.optional(v.string()),
  appearance: agentAppearanceValidator,
  /** Always present in the API — legacy rows are defaulted to 1 on the way out (OS-1759). */
  version: v.number(),
  createdBy: v.id("users"),
  updatedBy: v.id("users"),
  createdAt: v.number(),
  updatedAt: v.number(),
  isDeleted: v.boolean(),
  deletedAt: v.optional(v.number()),
  deletedBy: v.optional(v.id("users")),
});

export const projectAgentValidator = v.object({
  _id: v.id("projectAgents"),
  _creationTime: v.number(),
  projectId: v.id("projects"),
  sourceAgentId: v.optional(v.id("agents")),
  name: v.string(),
  description: v.optional(v.string()),
  prompt: v.optional(v.string()),
  category: v.optional(v.string()),
  appearance: agentAppearanceValidator,
  automation: v.optional(projectAgentAutomationValidator),
  installedVersion: v.optional(v.number()),
  locallyEdited: v.optional(v.boolean()),
  createdBy: v.id("users"),
  updatedBy: v.id("users"),
  createdAt: v.number(),
  updatedAt: v.number(),
  isDeleted: v.boolean(),
  deletedAt: v.optional(v.number()),
  deletedBy: v.optional(v.id("users")),
});

/** One Agent file with its last change (docs/specs/agent-files.md). A missing row reads as empty, with no change. */
export const agentFileValidator = v.object({
  path: v.string(),
  content: v.string(),
  bytes: v.number(),
  updatedAt: v.optional(v.number()),
  updatedBy: v.optional(v.id("users")),
  updatedByName: v.optional(v.string()),
  updatedAttribution: v.optional(attributionValidator),
});

export const agentFileSummaryValidator = agentFileValidator
  .omit("content", "updatedBy", "updatedByName", "updatedAttribution")
  .extend({ heading: v.optional(v.string()) });

/** One edit in an ordered batch, applied in one transaction (docs/specs/agent-files.md#editing). */
export const agentFileEditValidator = v.union(
  v.object({ op: v.literal("write"), path: v.string(), content: v.string() }),
  v.object({ op: v.literal("append"), path: v.string(), content: v.string() }),
  v.object({
    op: v.literal("replace"),
    path: v.string(),
    oldString: v.string(),
    newString: v.string(),
    replaceAll: v.optional(v.boolean()),
  }),
  v.object({ op: v.literal("move"), path: v.string(), newPath: v.string() }),
  v.object({ op: v.literal("delete"), path: v.string() })
);

/** A `replace` that cannot be placed reports instead of throwing, as `update_skill` does. Nothing in the batch was saved. */
export const agentFileEditResultValidator = v.union(
  v.object({ ok: v.literal(true) }),
  v.object({
    ok: v.literal(false),
    index: v.number(),
    code: v.union(v.literal("old_string_not_found"), v.literal("multiple_matches")),
    message: v.string(),
    occurrences: v.number(),
  })
);

export type AgentFile = Infer<typeof agentFileValidator>;
export type AgentFileSummary = Infer<typeof agentFileSummaryValidator>;
export type AgentFileEdit = Infer<typeof agentFileEditValidator>;
export type AgentFileEditResult = Infer<typeof agentFileEditResultValidator>;
export type AgentAppearance = Infer<typeof agentAppearanceValidator>;
export type Agent = Infer<typeof agentValidator>;
export type ProjectAgent = Infer<typeof projectAgentValidator>;
export type ProjectAgentAutomation = Infer<typeof projectAgentAutomationValidator>;

/** What refreshing a copy from its template does to its files (docs/specs/agent-files.md#install-and-refresh). */
export const agentRefreshPlanValidator = v.object({
  replaced: v.array(v.string()),
  added: v.array(v.string()),
  local: v.array(v.string()),
});
export type AgentRefreshPlan = Infer<typeof agentRefreshPlanValidator>;

/** Whose files: an Agent template's or a Project agent's (docs/specs/agent-files.md#storage). */
export type AgentFileOwner = { agentId: Id<"agents"> } | { projectAgentId: Id<"projectAgents"> };
