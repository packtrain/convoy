import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { PaginationOptions, PaginationResult } from "convex/server";
import { MAX_AUTOMATION_RUNS } from "./constants";

export type AutomationRunInsert = Omit<Doc<"automationRuns">, "_id" | "_creationTime">;

/** Records a run and deletes the oldest past the cap; returns the new count to store on the Automation. */
export async function insertAutomationRun(ctx: MutationCtx, run: AutomationRunInsert, runCount: number) {
  const runId = await ctx.db.insert("automationRuns", run);
  if (runCount < MAX_AUTOMATION_RUNS) return { runId, runCount: runCount + 1 };
  const oldest = await ctx.db
    .query("automationRuns")
    .withIndex("by_automationId", (q) => q.eq("automationId", run.automationId))
    .first();
  if (oldest) await ctx.db.delete("automationRuns", oldest._id);
  return { runId, runCount };
}

export async function findEventRun(ctx: MutationCtx, automationId: Id<"automations">, eventId: Id<"events">) {
  return ctx.db.query("automationRuns").withIndex("by_automationId_and_eventId", (query) => query.eq("automationId", automationId).eq("eventId", eventId)).first();
}

export async function getAutomationRun(ctx: MutationCtx, runId: Id<"automationRuns">) {
  return ctx.db.get("automationRuns", runId);
}

export async function finishAutomationRun(ctx: MutationCtx, runId: Id<"automationRuns">, result: Partial<AutomationRunInsert>) {
  await ctx.db.patch("automationRuns", runId, { ...result, precheck: undefined });
}

/** Every run of the Automation, at most the cap. */
export async function deleteAutomationRuns(ctx: MutationCtx, automationId: Id<"automations">): Promise<void> {
  const rows = await ctx.db
    .query("automationRuns")
    .withIndex("by_automationId", (q) => q.eq("automationId", automationId))
    .take(MAX_AUTOMATION_RUNS + 1);
  for (const row of rows) await ctx.db.delete("automationRuns", row._id);
}

/** The Automation's runs, newest first. */
export async function paginateAutomationRuns(
  ctx: QueryCtx,
  automationId: Id<"automations">,
  paginationOpts: PaginationOptions
): Promise<PaginationResult<Doc<"automationRuns">>> {
  return ctx.db
    .query("automationRuns")
    .withIndex("by_automationId", (q) => q.eq("automationId", automationId))
    .order("desc")
    .paginate(paginationOpts);
}
