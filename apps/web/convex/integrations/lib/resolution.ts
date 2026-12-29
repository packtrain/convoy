import { gatewayOperation, gatewayService } from "@convoy/integrations";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { getAutomationById } from "../../automations/lib/automationsRepo";
import { getThreadById, listUserThreadsByProcessingState } from "../../cli/threads/lib/cliThreadsRepo";
import { isThreadContextEnabled, readThreadContext } from "../../lib/access/threadContext";
import type { Attribution } from "../../lib/contracts/attribution";
import { usesIntegrations } from "../../lib/contracts/automations";
import { coversTool } from "../../lib/contracts/integrations";
import { ensure } from "../../lib/shared/ensure";
import { errors } from "../errors";
import { composioMode } from "./composio";
import { getAutomationTool } from "./connectorAutomationToolsRepo";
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

/** Reads each connection once in a transaction, however many rows name it. */
export function connectionReader(ctx: QueryCtx) {
  const found = new Map<Id<"connectorConnections">, ReturnType<typeof getConnection>>();
  return (id: Id<"connectorConnections">) => found.get(id) ?? found.set(id, getConnection(ctx, id)).get(id)!;
}
export type ConnectionReader = ReturnType<typeof connectionReader>;

/** The project's own connection. Any other one looks missing. */
export async function resolveConnection(ctx: QueryCtx, args: { projectId: Id<"projects">; connectionId: Id<"connectorConnections"> }, read = connectionReader(ctx)) {
  const row = await ensure(read(args.connectionId)).notNull(errors.unavailable);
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

type Account = Pick<Doc<"connectorThreadGrants">, "route" | "identity">;
type Target = Account & { version: string };

/** Whether both send to the same account, through the same sign-in. */
const sameAccount = (a: Account, b: Account) =>
  a.route.gatewayAccountId === b.route.gatewayAccountId && a.route.accountId === b.route.accountId && a.route.userId === b.route.userId && a.identity?.id === b.identity?.id;

/** The same account and the same version of the tool. */
export const sameTarget = (a: Target, b: Target) => a.version === b.version && sameAccount(a, b);

/**
 * How the tool is marked now, whether the caller has to ask whatever the project allows, its row on the list of the automation that started its
 * thread, and what its person allowed in the thread.
 */
type Calling = { destructive: boolean; asks: boolean; listed: Doc<"connectorAutomationTools"> | null; grant: Doc<"connectorThreadGrants"> | null };
type Decision = { kind: "off" | "read" | "ask" } | { kind: "always" | "automation" | "thread"; by: Id<"users"> };

/**
 * Whether a call is refused, runs or asks: the only place that says so (docs/specs/connectors.md#ask-run-or-refuse).
 * That a tool changes data follows from how an admin turned it on, never from its marks today. Without `from`, every change asks.
 */
export function decideCall(row: Doc<"connectorConnections">, operation: string, from?: Calling): Decision {
  if (!allowedOperations(row).includes(operation)) return { kind: "off" };
  if (!row.writes?.includes(operation)) return { kind: "read" };
  const always = from && !from.asks ? row.always?.find((item) => coversTool(item, operation, from.destructive)) : undefined;
  if (always) return { kind: "always", by: always.by };
  if (from?.listed && onList(row, from.listed, from.destructive)) return { kind: "automation", by: from.listed.by };
  return from?.grant && holds(row, from.grant, from.destructive) ? { kind: "thread", by: from.grant.userId } : { kind: "ask" };
}

/** Whether it was given before its tool was turned off, and only waits to be deleted (`endPermissions`). */
const isEnded = ({ ended }: Doc<"connectorConnections">, { operation, _creationTime }: { operation: string; _creationTime: number }) =>
  !!ended?.some((item) => item.operation === operation && _creationTime <= item.until);

/** Whether what was allowed in a thread still is. It never covers a tool that can delete. */
export function holds(connection: Doc<"connectorConnections">, grant: Doc<"connectorThreadGrants">, destructive: boolean) {
  const { route, access, identity } = connection;
  return !destructive && !isEnded(connection, grant) && !!route && !!access && sameTarget({ route, version: access.version, identity }, grant);
}

/** Whether what is on an automation's list still is. It covers a tool that can delete only if the admin knew that. */
export function onList(connection: Doc<"connectorConnections">, tool: Pick<Doc<"connectorAutomationTools">, "_creationTime" | "operation" | "destructive" | "route" | "identity">, destructive: boolean) {
  const { route, identity, writes } = connection;
  return !isEnded(connection, tool) && !!route && !!writes?.includes(tool.operation) && sameAccount({ route, identity }, tool) && coversTool(tool, tool.operation, destructive);
}

/**
 * The tool's row on the list of the automation that started the thread. Null for a thread that started from a rule no admin saw, for one that isn't
 * the caller's, and while the list is paused (docs/specs/connectors.md#when-the-automation-changes).
 */
export async function listedTool(ctx: QueryCtx, thread: Doc<"cliThreads"> | null, call: Pick<Doc<"connectorApprovals">, "userId" | "connectionId" | "operation">) {
  if (!thread?.automationId || thread.automationRule === undefined || thread.userId !== call.userId) return null;
  const automation = await getAutomationById(ctx, thread.automationId);
  if (!automation?.tools || automation.tools.paused || thread.automationRule < automation.tools.from || !usesIntegrations(automation)) return null;
  return getAutomationTool(ctx, { ...call, automationId: automation._id });
}

/** The automation that started the thread, while a card there can add to its list: it still does what it did then, so the admin sees what they allow it for. */
export async function openAutomation(ctx: QueryCtx, thread: Doc<"cliThreads"> | null, { userId, projectId }: Pick<Doc<"connectorApprovals">, "userId" | "projectId">) {
  const automation = thread?.automationId && thread.userId === userId ? await getAutomationById(ctx, thread.automationId) : null;
  return automation && automation.projectId === projectId && !automation.tools?.paused && thread?.automationRule === (automation.ruleNumber ?? 0) && usesIntegrations(automation) ? automation : null;
}

/** More than anyone runs at once. */
const runningLimit = 100;

/**
 * Whether a call has to ask whatever the project allows: it comes from a thread that an automation started, or it could.
 * One that names no thread could while such a thread of the same user runs (docs/specs/connectors.md#ask-run-or-refuse).
 */
export async function alwaysAsks(ctx: QueryCtx, userId: Id<"users">, token: string | undefined, attribution: Attribution | undefined) {
  if (!isThreadContextEnabled() || (token && !attribution)) return true;
  if (attribution?.kind === "thread") return startedByAutomation(await getThreadById(ctx, attribution.threadId));
  const context = await readThreadContext(token);
  if (context?.kind === "mcpClient" && context.unverified) return true;
  for (const processingState of ["streaming", "claimed"] as const) {
    const running = await listUserThreadsByProcessingState(ctx, { userId, processingState, limit: runningLimit });
    if (running.length === runningLimit || running.some(startedByAutomation)) return true;
  }
  return false;
}

/** Also for a thread that is gone: nobody knows then. */
export const startedByAutomation = (thread: Doc<"cliThreads"> | null) => !thread || thread.automationId !== undefined;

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
