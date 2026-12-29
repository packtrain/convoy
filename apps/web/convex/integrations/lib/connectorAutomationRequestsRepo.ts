import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { automationToolLimit } from "./connectorAutomationToolsRepo";

type Request = Doc<"connectorAutomationRequests">;

/** What waits for one automation, oldest first. */
export function listAutomationRequests(ctx: QueryCtx, automationId: Id<"automations">) {
  return ctx.db
    .query("connectorAutomationRequests")
    .withIndex("by_automationId", (range) => range.eq("automationId", automationId))
    .take(automationToolLimit);
}

/** The most requests one card is made from. */
const shown = 1000;

export function listThreadRequests(ctx: QueryCtx, threadId: Id<"cliThreads">) {
  return ctx.db
    .query("connectorAutomationRequests")
    .withIndex("by_threadId", (range) => range.eq("threadId", threadId))
    .take(shown);
}

export function listProjectRequests(ctx: QueryCtx, projectId: Id<"projects">) {
  return ctx.db
    .query("connectorAutomationRequests")
    .withIndex("by_projectId", (range) => range.eq("projectId", projectId))
    .take(shown);
}

export function insertAutomationRequest(ctx: MutationCtx, fields: Omit<Request, "_id" | "_creationTime">) {
  return ctx.db.insert("connectorAutomationRequests", fields);
}

export function deleteAutomationRequest(ctx: MutationCtx, id: Id<"connectorAutomationRequests">) {
  return ctx.db.delete("connectorAutomationRequests", id);
}

export async function clearAutomationRequests(ctx: MutationCtx, automationId: Id<"automations">) {
  for (const { _id } of await listAutomationRequests(ctx, automationId)) await deleteAutomationRequest(ctx, _id);
}

/** Ends the requests for a connection's tools: every one, or the ones that aren't in `kept`. */
export async function endAutomationRequests(ctx: MutationCtx, connectionId: Id<"connectorConnections">, kept: string[] = []) {
  const requests = await ctx.db
    .query("connectorAutomationRequests")
    .withIndex("by_connectionId", (range) => range.eq("connectionId", connectionId))
    .collect();
  for (const { _id, operation } of requests) if (!kept.includes(operation)) await deleteAutomationRequest(ctx, _id);
}
