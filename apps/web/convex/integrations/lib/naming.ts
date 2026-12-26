import type { Id } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { ensure } from "../../lib/shared/ensure";
import { errors } from "../errors";
import { limit, listConnections } from "./connectorConnectionsRepo";
import { gatewayAccountLimit, listGatewayAccounts } from "./gatewayAccountsRepo";

function requireName<Row extends { _id: string; name: string }>(rows: Row[], value: string, max: number, own?: Row["_id"]) {
  const name = value.trim();
  ensure(name.length > 0 && name.length <= 80).isTrue(errors.name);
  if (!own) ensure(rows.length).lt(max, errors.limit);
  ensure(rows.some((row) => row._id !== own && row.name.toLowerCase() === name.toLowerCase())).isFalse(errors.duplicate);
  return name;
}

export async function requireConnectionName(
  ctx: QueryCtx,
  args: { projectId: Id<"projects">; connectionId?: Id<"connectorConnections">; name: string }
) {
  return requireName(await listConnections(ctx, args.projectId), args.name, limit, args.connectionId);
}

export async function requireGatewayName(
  ctx: QueryCtx,
  args: { organizationId: Id<"organizations">; gatewayAccountId?: Id<"gatewayAccounts">; name: string }
) {
  return requireName(await listGatewayAccounts(ctx, args.organizationId), args.name, gatewayAccountLimit, args.gatewayAccountId);
}
