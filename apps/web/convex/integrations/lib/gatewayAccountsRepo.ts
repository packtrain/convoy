import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";

export const gatewayAccountLimit = 20;

/** The organization's connected accounts. Disconnected rows only name a route, so they never count or show. */
export async function listGatewayAccounts(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const rows = await ctx.db
    .query("gatewayAccounts")
    .withIndex("by_organizationId", (range) => range.eq("organizationId", organizationId))
    .collect();
  return rows.filter((row) => row.sealed);
}

export function getGatewayAccount(ctx: QueryCtx, id: Id<"gatewayAccounts">) {
  return ctx.db.get("gatewayAccounts", id);
}

/** For an ID that came from outside. */
export function normalizeGatewayAccountId(ctx: QueryCtx, id: string) {
  return ctx.db.normalizeId("gatewayAccounts", id);
}

type Fields = Omit<Doc<"gatewayAccounts">, "_id" | "_creationTime">;

export function insertGatewayAccount(ctx: MutationCtx, fields: Fields) {
  return ctx.db.insert("gatewayAccounts", fields);
}

export function updateGatewayAccount(ctx: MutationCtx, id: Id<"gatewayAccounts">, fields: Partial<Fields>) {
  return ctx.db.patch("gatewayAccounts", id, fields);
}

/** Only for the key that was refused: a replacement made in the meantime stays in use. */
export async function rejectGatewayKey(ctx: MutationCtx, account: Doc<"gatewayAccounts"> | null, keyVersion: number) {
  if (account?.keyVersion === keyVersion) await updateGatewayAccount(ctx, account._id, { rejected: true });
}

export function getGatewayCatalog(ctx: QueryCtx, gatewayAccountId: Id<"gatewayAccounts">) {
  return ctx.db
    .query("gatewayCatalogs")
    .withIndex("by_gatewayAccountId", (range) => range.eq("gatewayAccountId", gatewayAccountId))
    .unique();
}

export async function saveGatewayCatalog(ctx: MutationCtx, fields: Omit<Doc<"gatewayCatalogs">, "_id" | "_creationTime">) {
  const row = await getGatewayCatalog(ctx, fields.gatewayAccountId);
  if (row) await ctx.db.replace("gatewayCatalogs", row._id, fields);
  else await ctx.db.insert("gatewayCatalogs", fields);
}

export async function deleteGatewayCatalog(ctx: MutationCtx, gatewayAccountId: Id<"gatewayAccounts">) {
  const row = await getGatewayCatalog(ctx, gatewayAccountId);
  if (row) await ctx.db.delete("gatewayCatalogs", row._id);
}

export function getGatewayEvents(ctx: QueryCtx, gatewayAccountId: Id<"gatewayAccounts">, service: string) {
  return ctx.db
    .query("gatewayEvents")
    .withIndex("by_gatewayAccountId_and_service", (range) => range.eq("gatewayAccountId", gatewayAccountId).eq("service", service))
    .unique();
}

export async function saveGatewayEvents(ctx: MutationCtx, fields: Omit<Doc<"gatewayEvents">, "_id" | "_creationTime">) {
  const row = await getGatewayEvents(ctx, fields.gatewayAccountId, fields.service);
  if (row) await ctx.db.replace("gatewayEvents", row._id, fields);
  else await ctx.db.insert("gatewayEvents", fields);
}

/** One row for each service that a connection of the account uses, so few. */
export async function deleteGatewayEvents(ctx: MutationCtx, gatewayAccountId: Id<"gatewayAccounts">) {
  const rows = ctx.db.query("gatewayEvents").withIndex("by_gatewayAccountId_and_service", (range) => range.eq("gatewayAccountId", gatewayAccountId));
  for await (const row of rows) await ctx.db.delete("gatewayEvents", row._id);
}

export function auditGateway(ctx: MutationCtx, entry: Omit<Doc<"gatewayAudit">, "_id" | "_creationTime">) {
  return ctx.db.insert("gatewayAudit", entry);
}
