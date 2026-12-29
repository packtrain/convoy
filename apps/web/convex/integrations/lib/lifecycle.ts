import { internal } from "../../_generated/api";
import type { Doc } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { endAutomationRequests } from "./connectorAutomationRequestsRepo";
import { endAutomationTools } from "./connectorAutomationToolsRepo";
import { deleteConnection } from "./connectorConnectionsRepo";
import { deleteConnectorSetup } from "./connectorSetupsRepo";
import { endGrants } from "./connectorThreadGrantsRepo";

type Upstream = Pick<NonNullable<Doc<"connectorConnections">["route"]>, "gatewayAccountId" | "accountId">;

/** A service without sign-in authorized nothing. */
async function revoke(ctx: MutationCtx, { gatewayAccountId, accountId }: Upstream) {
  if (accountId === undefined) return;
  await ctx.scheduler.runAfter(0, internal.integrations.setups.revoke, { gatewayAccountId, accountId });
}

/** Deletes the connection, what threads and automations were allowed on it, and the authorization it had at a gateway. */
export async function removeConnection(ctx: MutationCtx, row: Doc<"connectorConnections">) {
  await deleteConnection(ctx, row._id);
  await endGrants(ctx, row._id);
  await endAutomationTools(ctx, row._id);
  await endAutomationRequests(ctx, row._id);
  if (row.route) await revoke(ctx, row.route);
}

/** Drops an unused sign-in, and whatever it authorized. */
export async function discardSetup(ctx: MutationCtx, row: Doc<"connectorSetups">) {
  await deleteConnectorSetup(ctx, row._id);
  await revoke(ctx, row);
}
