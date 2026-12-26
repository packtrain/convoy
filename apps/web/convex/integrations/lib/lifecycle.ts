import { internal } from "../../_generated/api";
import type { Doc } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { deleteConnection } from "./connectorConnectionsRepo";
import { deleteConnectorSetup } from "./connectorSetupsRepo";

type Upstream = Pick<NonNullable<Doc<"connectorConnections">["route"]>, "gatewayAccountId" | "accountId">;

function revoke(ctx: MutationCtx, { gatewayAccountId, accountId }: Upstream) {
  return ctx.scheduler.runAfter(0, internal.integrations.setups.revoke, { gatewayAccountId, accountId });
}

/** Deletes the connection, and the authorization it had at a gateway. */
export async function removeConnection(ctx: MutationCtx, row: Doc<"connectorConnections">) {
  await deleteConnection(ctx, row._id);
  if (row.route) await revoke(ctx, row.route);
}

/** Drops an unused sign-in, and whatever it authorized. */
export async function discardSetup(ctx: MutationCtx, row: Doc<"connectorSetups">) {
  await deleteConnectorSetup(ctx, row._id);
  if (row.accountId) await revoke(ctx, { gatewayAccountId: row.gatewayAccountId, accountId: row.accountId });
}
