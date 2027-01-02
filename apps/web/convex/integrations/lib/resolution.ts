import { belongsTo, checkSettings, eventChoice, gatewayOperation, gatewayService, readsOutsiders, type CatalogEvent, type EventSettings } from "@convoy/integrations";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { getAutomationById } from "../../automations/lib/automationsRepo";
import { getThreadById, listUserThreadsByProcessingState } from "../../cli/threads/lib/cliThreadsRepo";
import { isThreadContextEnabled, readThreadContext } from "../../lib/access/threadContext";
import type { Attribution } from "../../lib/contracts/attribution";
import { usesIntegrations, type AutomationEventSource } from "../../lib/contracts/automations";
import { choiceName, choicesKey, coversTool, eventOperation, isEventOperation, readEventOperation, type EventBlock } from "../../lib/contracts/integrations";
import { ensure } from "../../lib/shared/ensure";
import { errors } from "../errors";
import { composioMode } from "./composio";
import { getAutomationTool } from "./connectorAutomationToolsRepo";
import { getConnection } from "./connectorConnectionsRepo";
import { hasKey } from "./credentials";
import { getEventChoices } from "./connectorEventsRepo";
import { getGatewayAccount, getGatewayEvents } from "./gatewayAccountsRepo";
import { toServiceName, type GatewayAccountInfo, type GatewayHealth } from "./validators";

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

/** The setting that names what a connection limited to one team or project is limited to. Such a connection has only the events with one. */
export const resourceSetting = <Setting extends { name: string }>(provider: string, settings: Setting[]) => settings.find(({ name }) => eventChoice(provider, name)?.resource);

/** Whether the connection has this event with these settings: one that is limited has only its own team's. */
function reachesEvent({ access, provider, resources }: Doc<"connectorConnections">, operation: string) {
  if (access) return true;
  const settings = Object.entries(readEventOperation(operation).settings).map(([name, value]) => ({ name, value }));
  const wanted = resourceSetting(provider, settings)?.value;
  return resources.some((id) => id === wanted);
}

/** Whether what is on an automation's list, or asked for, still counts. It covers a tool that can delete only if the admin knew that. An event is no tool, so none has to be on. */
export function onList(connection: Doc<"connectorConnections">, tool: Pick<Doc<"connectorAutomationTools">, "_creationTime" | "operation" | "destructive" | "route" | "identity">, destructive: boolean) {
  const { route, identity, writes } = connection;
  const isOn = isEventOperation(tool.operation) ? reachesEvent(connection, tool.operation) : !!writes?.includes(tool.operation);
  return !isEnded(connection, tool) && !!route && isOn && sameAccount({ route, identity }, tool) && coversTool(tool, tool.operation, destructive);
}

/** Refuses what stayed as it was while the setting that it belongs to changed, such as a list of another board. A client that is older than this can't say that it was chosen again. */
function requireChosenAgain(settings: CatalogEvent["settings"], source: AutomationEventSource, before: AutomationEventSource, now: EventSettings) {
  const old = new Map(before.settings.map(({ name, value }) => [name, value]));
  const isSame = (name: string) => String(old.get(name)) === String(now[name]);
  const chosen = new Set(source.settings.flatMap(({ name, chosen }) => (chosen ? [name] : [])));
  const moved = settings.filter(({ name }) => name in now && isSame(name) && !chosen.has(name))
    .map((setting) => ({ setting, parents: settings.filter(({ name }) => belongsTo(setting, settings).includes(name) && !isSame(name)) })).filter(({ parents }) => parents.length > 0);
  const labels = (items: CatalogEvent["settings"]) => [...new Set(items.map(({ label }) => label))];
  if (moved.length > 0) throw new ConvexError(errors.eventChoice(labels(moved.map(({ setting }) => setting)), labels(moved.flatMap(({ parents }) => parents))));
}

/**
 * The event an automation is saved with, checked against the service's catalog, with the names that people see. The client's own names never count.
 * `before` stays as it is while the event and its settings do, so an old automation can be edited after the catalog changed.
 */
export async function resolveEventSource(ctx: QueryCtx, project: Doc<"projects">, source: AutomationEventSource, before?: AutomationEventSource): Promise<AutomationEventSource> {
  const { connectionId } = source;
  if (before?.connectionId === connectionId && eventOperation(before) === eventOperation(source)) return before;
  const connection = await resolveConnection(ctx, { projectId: project._id, connectionId });
  const route = await ensure(connection.route ?? null).notNull(errors.event);
  await requireConnected(ctx, connection, project);
  const { provider } = connection;
  const stored = await getGatewayEvents(ctx, route.gatewayAccountId, provider);
  const event = await ensure(stored?.events.find(({ slug }) => slug === source.event) ?? null).notNull(errors.event);
  const checked = checkSettings(provider, event, Object.fromEntries(source.settings.map(({ name, value }) => [name, value])));
  if ("problem" in checked) throw new ConvexError(checked.problem);
  if (before?.connectionId === connectionId && before.event === event.slug) requireChosenAgain(event.settings, source, before, checked.settings);
  if (!connection.access) {
    const limit = await ensure(resourceSetting(provider, event.settings) ?? null).notNull(errors.event);
    ensure(connection.resources.includes(String(checked.settings[limit.name]))).isTrue(errors.eventResource(limit.label));
  }
  const settings = await Promise.all(Object.entries(checked.settings).map(async ([name, value]) => {
    const setting = event.settings.find((item) => item.name === name)!;
    const { label } = setting;
    const options = setting.listed || setting.listTool ? (await getEventChoices(ctx, connectionId, choicesKey(setting, checked.settings)))?.options : undefined;
    const shown = choiceName(options ?? [], value);
    return { name, label, value, ...(shown !== undefined && { shown }) };
  }));
  return { connectionId, provider, service: toServiceName(connection), event: event.slug, name: event.name, version: event.version, settings };
}

/**
 * The connection whose event may start the automation, or why none may. `waiting`: no admin allowed this event with these settings.
 * `resource`: the connection was limited to another team or project since, so only another setting helps.
 * The only place that says so; while the automation's list is paused it doesn't start either (docs/specs/connectors.md#who-may-use-an-event).
 */
export async function allowedEvent(ctx: QueryCtx, { _id: automationId, trigger: { source } }: Doc<"automations">, read: ConnectionReader): Promise<Doc<"connectorConnections"> | EventBlock> {
  const connection = source ? await read(source.connectionId) : null;
  if (!source || !connection) return "gone";
  const operation = eventOperation(source);
  if (!reachesEvent(connection, operation)) return "resource";
  const row = await getAutomationTool(ctx, { automationId, connectionId: connection._id, operation });
  return row && onList(connection, row, false) ? connection : "waiting";
}

/** Whether the automation starts on what this source delivers: it is its event, an admin allowed it, and nothing changed since. */
export async function startsOn(ctx: QueryCtx, automation: Doc<"automations">, { connectionId, operation }: Pick<Doc<"connectorEventSources">, "connectionId" | "operation">, read: ConnectionReader) {
  const { trigger: { source }, tools } = automation;
  if (!source || tools?.paused || source.connectionId !== connectionId || eventOperation(source) !== operation) return false;
  return typeof (await allowedEvent(ctx, automation, read)) !== "string";
}

/** Where people outside the team can write what the automation's threads read, in words. Null when only the team can. */
export function outsideText({ trigger: { source, outsideAuthors } }: Pick<Doc<"automations">, "trigger">) {
  if (outsideAuthors) return "GitHub issues";
  return source && readsOutsiders(source.provider) ? source.service : null;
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
