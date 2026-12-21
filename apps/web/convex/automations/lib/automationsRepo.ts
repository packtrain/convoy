import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { AutomationTriggerKind } from "../../lib/contracts/automations";
import { syncAutomationGrants } from "../../lib/projectGrantsRepo";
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

// Every write that can change what the Automation may do keeps its grants in step (docs/specs/automations.md#run-as-project).

export async function insertAutomation(ctx: MutationCtx, automation: AutomationInsert): Promise<Id<"automations">> {
  const automationId = await ctx.db.insert("automations", automation);
  await syncAutomationGrants(ctx, automationId, automation);
  return automationId;
}

export async function patchAutomation(ctx: MutationCtx, automationId: Id<"automations">, patch: AutomationPatch): Promise<void> {
  await ctx.db.patch("automations", automationId, patch);
  if (patch.paused === undefined && patch.runAs === undefined && patch.actions === undefined) return;
  // The run limit's pause keeps the grants of threads already started.
  if (patch.pauseReason === "run_limit" && patch.runAs === undefined && patch.actions === undefined) return;
  // A pause keeps no grants, so it reads only them: archiving a project pauses 200 large rows in one transaction.
  const pauseOnly = patch.paused === true && patch.runAs === undefined && patch.actions === undefined;
  await syncAutomationGrants(ctx, automationId, pauseOnly ? null : await ctx.db.get("automations", automationId));
}

/**
 * A pause by hand, from Pause or archiving: a project run the run limit paused loses that reason, and so its grants.
 * Null when it changes nothing.
 */
export function pauseByHand(row: Doc<"automations">): AutomationPatch | null {
  const revokes = row.runAs === "project" && row.pauseReason === "run_limit";
  if (row.paused && !revokes) return null;
  return { paused: true, ...(revokes ? { pauseReason: undefined } : {}) };
}

export async function deleteAutomation(ctx: MutationCtx, automationId: Id<"automations">): Promise<void> {
  await ctx.db.delete("automations", automationId);
  await syncAutomationGrants(ctx, automationId, null);
}
