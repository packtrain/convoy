import { gatewayOperation, gatewayService } from "@convoy/integrations";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { ensure } from "../../lib/shared/ensure";
import { errors } from "../errors";
import { composioMode } from "./composio";
import { getConnection } from "./connectorConnectionsRepo";
import { hasKey } from "./credentials";
import { getGatewayAccount } from "./gatewayAccountsRepo";
import type { GatewayAccountInfo, GatewayHealth } from "./validators";

/** Why the account can't be called in the deployment's current mode. */
export function modeProblem({ mode }: Pick<Doc<"gatewayAccounts">, "mode">) {
  const current = composioMode();
  if (!current) return "off";
  if (mode === current) return null;
  return mode === "live" ? "addedInLive" : "addedInTest";
}

/** Whether the account works at all, whoever may use it. */
export function accountHealth(account: Doc<"gatewayAccounts">): GatewayAccountInfo["health"] {
  const problem = modeProblem(account);
  if (problem) return problem;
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

export const routeErrors = {
  expired: errors.expired,
  blocked: errors.blocked,
  disconnected: errors.blocked,
  off: errors.gatewayOff,
  addedInTest: errors.addedInTest,
  addedInLive: errors.addedInLive,
} as const satisfies Record<Exclude<GatewayHealth, "connected">, string>;

/** A gateway-backed connection only gains access while it works, so nothing comes back unnoticed with the account. */
export async function requireConnected(ctx: QueryCtx, row: Doc<"connectorConnections">, project: Doc<"projects">) {
  if (!row.route) return;
  const { health } = await resolveRoute(ctx, row.route, project);
  if (health !== "connected") throw new ConvexError(routeErrors[health]);
}

export function granted(row: Doc<"connectorConnections">, project: Id<"projects">) {
  return row.projectId === project && row.owner.kind === "project" && row.owner.projectId === project;
}

/** The project's own connection. Any other one looks missing. */
export async function resolveConnection(ctx: QueryCtx, args: { projectId: Id<"projects">; connectionId: Id<"connectorConnections"> }) {
  const row = await ensure(getConnection(ctx, args.connectionId)).notNull(errors.unavailable);
  ensure(granted(row, args.projectId)).isTrue(errors.unavailable);
  return row;
}

/** The operation and its service, when Convoy reviewed it for that service. */
export function reviewedRead(provider: string, id: string) {
  const service = gatewayService(provider);
  const operation = service && gatewayOperation(service, id);
  return service && operation ? { service, operation } : null;
}

/** What agents may use through a gateway-backed connection, by ID. A tool from the catalog is checked again when it runs. */
export function allowedOperations(row: Pick<Doc<"connectorConnections">, "provider" | "operations" | "writes" | "access">) {
  return row.access ? [...(row.operations ?? []), ...(row.writes ?? [])] : allowedReads(row).map(({ id }) => id);
}

/** Whether each run of the tool needs a person's approval. That follows from how an admin turned it on, never from its marks today. */
export function needsApproval(row: Pick<Doc<"connectorConnections">, "writes">, operation: string) {
  return (row.writes ?? []).includes(operation);
}

/** False for a sign-in that asked only for reading. Its connection never gets a tool that changes data. */
export function canWrite({ readOnly, scopes, limited }: NonNullable<Doc<"connectorConnections">["access"]>) {
  return !limited && (!readOnly || scopes.length === 0);
}

/** Convoy's own reads that are on. One that Convoy adds later stays off until an admin turns it on. */
export function allowedReads(row: Pick<Doc<"connectorConnections">, "provider" | "operations">) {
  return (row.operations ?? []).flatMap((id) => {
    const read = reviewedRead(row.provider, id);
    return read ? [{ id, operation: read.operation }] : [];
  });
}
