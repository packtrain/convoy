import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { AutomationTriggerKind } from "../../lib/contracts/automations";
import { MAX_AUTOMATIONS_PER_PROJECT } from "./constants";

type Ctx = QueryCtx | MutationCtx;
export type AutomationInsert = Omit<Doc<"automations">, "_id" | "_creationTime">;
export type AutomationPatch = Partial<Omit<AutomationInsert, "projectId">>;

/** An id from the CLI or a URL, or null when it is not an Automation's. */
export function normalizeAutomationId(ctx: Ctx, value: string): Id<"automations"> | null {
  return ctx.db.normalizeId("automations", value);
}

export async function getAutomationById(ctx: Ctx, automationId: Id<"automations">): Promise<Doc<"automations"> | null> {
  return ctx.db.get("automations", automationId);
}

/** Every Automation of the project, oldest first. A project holds at most 200. */
export async function listAutomationsByProject(ctx: Ctx, projectId: Id<"projects">): Promise<Doc<"automations">[]> {
  const rows = await ctx.db
    .query("automations")
    .withIndex("by_projectId_and_triggerKind_and_paused", (q) => q.eq("projectId", projectId))
    .take(MAX_AUTOMATIONS_PER_PROJECT + 1);
  return rows.sort((a, b) => a._creationTime - b._creationTime);
}

/** Up to `limit` of the project's Automations, for deleting them in batches. */
export async function takeAutomationsByProject(ctx: Ctx, projectId: Id<"projects">, limit: number): Promise<Doc<"automations">[]> {
  return ctx.db
    .query("automations")
    .withIndex("by_projectId_and_triggerKind_and_paused", (q) => q.eq("projectId", projectId))
    .take(limit);
}

/** The Automations an event of `kind` in the project sets off. */
export async function listActiveAutomationsForTrigger(ctx: Ctx, projectId: Id<"projects">, kind: AutomationTriggerKind): Promise<Doc<"automations">[]> {
  return ctx.db
    .query("automations")
    .withIndex("by_projectId_and_triggerKind_and_paused", (q) => q.eq("projectId", projectId).eq("trigger.kind", kind).eq("paused", false))
    .take(MAX_AUTOMATIONS_PER_PROJECT);
}

/** Whether an event of `kind` in the project sets any Automation off, for the bus handler to skip the fan-out. */
export async function hasActiveAutomationForTrigger(ctx: Ctx, projectId: Id<"projects">, kind: AutomationTriggerKind): Promise<boolean> {
  const first = await ctx.db
    .query("automations")
    .withIndex("by_projectId_and_triggerKind_and_paused", (q) => q.eq("projectId", projectId).eq("trigger.kind", kind).eq("paused", false))
    .first();
  return first !== null;
}

export async function insertAutomation(ctx: MutationCtx, automation: AutomationInsert): Promise<Id<"automations">> {
  return ctx.db.insert("automations", automation);
}

export async function patchAutomation(ctx: MutationCtx, automationId: Id<"automations">, patch: AutomationPatch): Promise<void> {
  await ctx.db.patch("automations", automationId, patch);
}

export async function deleteAutomation(ctx: MutationCtx, automationId: Id<"automations">): Promise<void> {
  await ctx.db.delete("automations", automationId);
}
