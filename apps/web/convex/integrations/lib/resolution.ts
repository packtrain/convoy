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
