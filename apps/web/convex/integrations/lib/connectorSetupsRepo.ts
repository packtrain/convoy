import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";

export const setupLifetimeMs = 30 * 60_000;

export function getConnectorSetup(ctx: QueryCtx, id: Id<"connectorSetups">) {
  return ctx.db.get("connectorSetups", id);
}

type Fields = Omit<Doc<"connectorSetups">, "_id" | "_creationTime">;

export function insertConnectorSetup(ctx: MutationCtx, fields: Fields) {
  return ctx.db.insert("connectorSetups", fields);
}

export function updateConnectorSetup(ctx: MutationCtx, id: Id<"connectorSetups">, fields: Partial<Fields>) {
  return ctx.db.patch("connectorSetups", id, fields);
}

export function deleteConnectorSetup(ctx: MutationCtx, id: Id<"connectorSetups">) {
  return ctx.db.delete("connectorSetups", id);
}
