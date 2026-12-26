import { gatewayOperation, gatewayService } from "@convoy/integrations";
import type { Doc } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { composioMode } from "./composio";
import { hasKey } from "./credentials";
import { getGatewayAccount } from "./gatewayAccountsRepo";
import type { GatewayAccountInfo, GatewayHealth } from "./validators";

/** Whether the account works at all, whoever may use it. */
export function accountHealth(account: Doc<"gatewayAccounts">): GatewayAccountInfo["health"] {
  if (account.mode !== composioMode()) return "off";
  return account.rejected || !account.sealed || !hasKey(account.sealed.keyId) ? "expired" : "connected";
}

/** Whether the project may use the account right now. Nothing about it is stored on a connection. */
export function gatewayHealth(
  account: Doc<"gatewayAccounts"> | null,
  project: Pick<Doc<"projects">, "_id" | "organizationId">
): GatewayHealth {
  if (!account?.sealed) return "disconnected";
  if (account.organizationId !== project.organizationId || !account.projectIds.includes(project._id)) return "blocked";
  return accountHealth(account);
}

export async function resolveRoute(
  ctx: QueryCtx,
  route: NonNullable<Doc<"connectorConnections">["route"]>,
  project: Pick<Doc<"projects">, "_id" | "organizationId">
) {
  const account = await getGatewayAccount(ctx, route.gatewayAccountId);
  return { account, health: gatewayHealth(account, project) };
}

/** The operation and its service, when Convoy reviewed it for that service. */
export function reviewedRead(provider: string, id: string) {
  const service = gatewayService(provider);
  const operation = service && gatewayOperation(service, id);
  return service && operation ? { service, operation } : null;
}

/** The reads agents may run through a gateway-backed connection. One that Convoy adds later stays off until an admin turns it on. */
export function allowedReads(row: Pick<Doc<"connectorConnections">, "provider" | "operations">) {
  return (row.operations ?? []).flatMap((id) => {
    const read = reviewedRead(row.provider, id);
    return read ? [{ id, operation: read.operation }] : [];
  });
}
