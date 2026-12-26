import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";

export const limit = 20;

export function listConnections(ctx: QueryCtx, projectId: Id<"projects">) {
  return ctx.db
    .query("connectorConnections")
    .withIndex("by_project", (range) => range.eq("projectId", projectId))
    .take(limit);
}

// ponytail: reads every row with its options, so thousands on one account near the read limit; store counts if one gets there.
/** The connections that run through the gateway account, in one project or in all. */
export function listGatewayConnections(ctx: QueryCtx, gatewayAccountId: Id<"gatewayAccounts">, projectId?: Id<"projects">) {
  return ctx.db
    .query("connectorConnections")
    .withIndex("by_route_gatewayAccountId_and_projectId", (range) => {
      const account = range.eq("route.gatewayAccountId", gatewayAccountId);
      return projectId ? account.eq("projectId", projectId) : account;
    })
    .collect();
}

export function getConnection(ctx: QueryCtx, id: Id<"connectorConnections">) {
  return ctx.db.get("connectorConnections", id);
}

type Fields = Omit<Doc<"connectorConnections">, "_id" | "_creationTime">;

export function insertConnection(ctx: MutationCtx, fields: Fields & { connectedBy: Id<"users"> }) {
  return ctx.db.insert("connectorConnections", fields);
}

export function updateConnection(ctx: MutationCtx, id: Id<"connectorConnections">, fields: Partial<Fields>) {
  return ctx.db.patch("connectorConnections", id, fields);
}

export function deleteConnection(ctx: MutationCtx, id: Id<"connectorConnections">) {
  return ctx.db.delete("connectorConnections", id);
}

export function audit(ctx: MutationCtx, entry: Omit<Doc<"connectorAudit">, "_id" | "_creationTime">) {
  return ctx.db.insert("connectorAudit", { outcome: "success", ...entry });
}

export function getAudit(ctx: QueryCtx, id: Id<"connectorAudit">) {
  return ctx.db.get("connectorAudit", id);
}

export function setAuditOutcome(ctx: MutationCtx, id: Id<"connectorAudit">, outcome: Doc<"connectorAudit">["outcome"]) {
  return ctx.db.patch("connectorAudit", id, { outcome });
}

export async function purgeAuditBatch(ctx: MutationCtx, projectId: Id<"projects">) {
  const entries = await ctx.db
    .query("connectorAudit")
    .withIndex("by_project", (range) => range.eq("projectId", projectId))
    .take(100);
  for (const entry of entries) await ctx.db.delete("connectorAudit", entry._id);
  return entries.length === 100;
}
