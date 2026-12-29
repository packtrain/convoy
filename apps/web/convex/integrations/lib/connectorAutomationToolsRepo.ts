import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";

type Tool = Doc<"connectorAutomationTools">;

/** The most tools one automation can have on its list. */
export const automationToolLimit = 200;

export function getAutomationTool(ctx: QueryCtx, { automationId, connectionId, operation }: Pick<Tool, "automationId" | "connectionId" | "operation">) {
  return ctx.db
    .query("connectorAutomationTools")
    .withIndex("by_automationId_and_connectionId_and_operation", (range) => range.eq("automationId", automationId).eq("connectionId", connectionId).eq("operation", operation))
    .unique();
}

export function listAutomationTools(ctx: QueryCtx, automationId: Id<"automations">) {
  return ctx.db
    .query("connectorAutomationTools")
    .withIndex("by_automationId_and_connectionId_and_operation", (range) => range.eq("automationId", automationId))
    .take(automationToolLimit);
}

export function insertAutomationTool(ctx: MutationCtx, fields: Omit<Tool, "_id" | "_creationTime">) {
  return ctx.db.insert("connectorAutomationTools", fields);
}

export function deleteAutomationTool(ctx: MutationCtx, id: Id<"connectorAutomationTools">) {
  return ctx.db.delete("connectorAutomationTools", id);
}

/** Ends an automation's whole list, in the transaction that ends what it was for. */
export async function clearAutomationTools(ctx: MutationCtx, automationId: Id<"automations">) {
  for (const { _id } of await listAutomationTools(ctx, automationId)) await deleteAutomationTool(ctx, _id);
}

/** Ends what automations may use on a connection: every tool, or the ones that aren't in `kept`. Unlike `endGrants`, a new version ends nothing. */
export async function endAutomationTools(ctx: MutationCtx, connectionId: Id<"connectorConnections">, kept: string[] = []) {
  const tools = await ctx.db
    .query("connectorAutomationTools")
    .withIndex("by_connectionId", (range) => range.eq("connectionId", connectionId))
    .collect();
  for (const { _id, operation } of tools) if (!kept.includes(operation)) await deleteAutomationTool(ctx, _id);
}
