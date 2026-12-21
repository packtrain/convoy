import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { PaginationOptions, PaginationResult } from "convex/server";
import { MAX_AUTOMATION_RUNS } from "./constants";

export type AutomationRunInsert = Omit<Doc<"automationRuns">, "_id" | "_creationTime">;

/**
 * Records a run and deletes the oldest until the cap holds; returns the new count to store on the Automation. A queued run
 * is the only copy of its event, so it stays, as does the new run (docs/specs/automations.md#run-as-project).
 */
export async function insertAutomationRun(ctx: MutationCtx, run: AutomationRunInsert, runCount: number) {
  const runId = await ctx.db.insert("automationRuns", run);
  let count = runCount + 1;
  // At most the cap of queued rows sit among them, so this reads at most twice the cap.
  for await (const row of ctx.db.query("automationRuns").withIndex("by_automationId", (q) => q.eq("automationId", run.automationId))) {
    if (count <= MAX_AUTOMATION_RUNS) break;
    if (row.outcome === "queued" || row._id === runId) continue;
    await ctx.db.delete("automationRuns", row._id);
    count--;
  }
  return { runId, runCount: count };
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

/** How many of the Automation's runs wait for the project's Space, counting up to `limit`. */
export async function countQueuedAutomationRuns(ctx: QueryCtx, automationId: Id<"automations">, limit: number): Promise<number> {
  const rows = await ctx.db
    .query("automationRuns")
    .withIndex("by_automationId_and_outcome", (q) => q.eq("automationId", automationId).eq("outcome", "queued"))
    .take(limit);
  return rows.length;
}

/** A row's outcome, in place: it keeps its place in the history. */
export async function replaceAutomationRun(ctx: MutationCtx, runId: Id<"automationRuns">, run: AutomationRunInsert): Promise<void> {
  await ctx.db.replace("automationRuns", runId, run);
}

/** Every run of the Automation: the history's cap, and at most as many queued on top. */
export async function deleteAutomationRuns(ctx: MutationCtx, automationId: Id<"automations">): Promise<void> {
  const rows = await ctx.db
    .query("automationRuns")
    .withIndex("by_automationId", (q) => q.eq("automationId", automationId))
    .take(2 * MAX_AUTOMATION_RUNS + 1);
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

export async function getNewestAutomationRun(ctx: QueryCtx, automationId: Id<"automations">): Promise<Doc<"automationRuns"> | null> {
  return ctx.db
    .query("automationRuns")
    .withIndex("by_automationId", (q) => q.eq("automationId", automationId))
    .order("desc")
    .first();
}

export async function deleteAutomationRun(ctx: MutationCtx, runId: Id<"automationRuns">): Promise<void> {
  await ctx.db.delete("automationRuns", runId);
}

/** The project's queued runs, a page at a time, those queued before `before` when given (docs/specs/automations.md#run-as-project). */
export async function listQueuedAutomationRuns(ctx: QueryCtx, projectId: Id<"projects">, limit: number, before?: number): Promise<Doc<"automationRuns">[]> {
  return ctx.db
    .query("automationRuns")
    .withIndex("by_projectId_and_outcome", (q) => {
      const queued = q.eq("projectId", projectId).eq("outcome", "queued");
      return before === undefined ? queued : queued.lt("_creationTime", before);
    })
    .take(limit);
}
