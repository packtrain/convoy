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

export function auditGateway(ctx: MutationCtx, entry: Omit<Doc<"gatewayAudit">, "_id" | "_creationTime">) {
  return ctx.db.insert("gatewayAudit", entry);
}
