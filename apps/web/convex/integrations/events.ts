import { eventItem, GatewayError, idInLink, parentsOf, readData, readsOutsiders, type CatalogEvent, type GatewayFailure } from "@convoy/integrations";
import { ConvexError, v, type Infer, type ObjectType } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { action, env, internalAction, internalMutation, internalQuery, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { getAutomationById, listActiveAutomationsForTrigger } from "../automations/lib/automationsRepo";
import { emitEvent } from "../lib/events";
import { getOptionalAuthenticatedAccess } from "../lib/access/auth";
import { authorizeProjectAccess } from "../lib/access/permissions";
import { ProjectPermission } from "../../lib/authz/permissions";
import { automationEventSourceValidator } from "../lib/contracts/automations";
import { catalogEvent, choicesKey, eventBlock, eventField, eventOperation, namedResource, readEventOperation, sealedCredential, settingList, settingValue, variableSource, type EventBlock } from "../lib/contracts/integrations";
import { ensure } from "../lib/shared/ensure";
import { getActiveProjectById } from "../projects/lib/projectsRepo";
import { errors } from "./errors";
import { eventsPath } from "./httpHandlers";
import { composioMode, gatewayFailures, openComposio, toGatewayKey, webhookBinding, withComposio } from "./lib/composio";
import { getConnection, listConnections } from "./lib/connectorConnectionsRepo";
import {
  countEvent,
  countOf,
  countOfConnection,
  deleteEventSource,
  findEventSource,
  findTriggerSource,
  firstEventSource,
  getEventSource,
  insertConnectorEvent,
  insertEventSource,
  listEventSources,
  purgeChoicesBatch,
  purgeEventsBatch,
  purgeSourceBatch,
  saveEventChoices,
  updateEventSource,
} from "./lib/connectorEventsRepo";
import { seal } from "./lib/credentials";
import { getGatewayAccount, getGatewayEvents, normalizeGatewayAccountId, saveGatewayEvents, updateGatewayAccount } from "./lib/gatewayAccountsRepo";
import { authorizeChange } from "./lib/permissions";
import { allowedEvent, connectionReader, requireConnected, resolveConnection, resolveEventSource, resolveRoute, resourceSetting, startsOn } from "./lib/resolution";
import { connectionEvents, gatewayKey, toServiceName, type ConnectionEvents } from "./lib/validators";

// The events of a connection that start automations (docs/specs/connectors.md#events).

const dayMs = 24 * 60 * 60_000;
/** How soon the events are read again when the service's tools weren't. */
const soonMs = 5 * 60_000;
const isFresh = ({ syncedAt, isWhole }: Pick<Doc<"gatewayEvents">, "syncedAt" | "isWhole">) => Date.now() - syncedAt < (isWhole ? dayMs : soonMs);
const gatewayAccountId = v.id("gatewayAccounts");
const sourceId = v.id("connectorEventSources");
const target = { projectId: v.id("projects"), apiKey: v.optional(v.string()) };

const events = v.array(catalogEvent);
const working = connectionEvents.omit("events").extend({ limited: v.boolean(), list: v.string() });

/** The project's connections that work, and each service's stored events once. */
export const stored = internalQuery({
  args: target,
  returns: v.object({
    connections: v.array(working),
    lists: v.array(v.object({ list: v.string(), slug: v.string(), name: v.string(), key: gatewayKey, stored: v.union(v.object({ isFresh: v.boolean(), events }), v.null()) })),
  }),
  handler: async (ctx, args) => {
    const { project } = await authorizeChange(ctx, args);
    const rows = composioMode() ? await listConnections(ctx, project._id) : [];
    const found = await Promise.all(rows.map(async (row) => {
      // A delivery names the sign-in it is for, so a service without one has no events.
      const { account, health } = row.route?.accountId ? await resolveRoute(ctx, row.route, project) : { account: null, health: null };
      return account && health === "connected" ? [{ row, account, list: `${account._id} ${row.provider}` }] : [];
    }));
    const lists = new Map(found.flat().map(({ row, account, list }) => [list, { row, account }]));
    return {
      connections: found.flat().map(({ row, list }) => ({ connectionId: row._id, name: row.name, provider: row.provider, service: toServiceName(row), outsiders: readsOutsiders(row.provider), takesChosen: true as const, limited: !row.access, list })),
      lists: await Promise.all([...lists].map(async ([list, { row, account }]) => {
        const saved = await getGatewayEvents(ctx, account._id, row.provider);
        return { list, slug: row.provider, name: toServiceName(row), key: toGatewayKey(account), stored: saved && { isFresh: isFresh(saved), events: saved.events } };
      })),
    };
  },
});

/** What can start an automation, by connection. One without usable events is left out; `events` is null when they couldn't be read. Each list is read again at most once a day. */
export const list = action({
  args: target,
  returns: v.array(connectionEvents),
  handler: async (ctx, args): Promise<ConnectionEvents[]> => {
    const { connections, lists } = await ctx.runQuery(internal.integrations.events.stored, args);
    const found = new Map<string, CatalogEvent[] | null>(await Promise.all(lists.map(async ({ list, slug, name, key, stored }) => {
      if (stored?.isFresh) return [list, stored.events] as const;
      try {
        const read = await withComposio(ctx, key, (client) => client.events({ slug, name }));
        const saved: CatalogEvent[] = await ctx.runMutation(internal.integrations.events.save, { gatewayAccountId: key.gatewayAccountId, service: slug, ...read });
        return [list, saved] as const;
      } catch (error) {
        console.error("Reading a service's events failed", slug, error);
        return [list, stored?.events ?? null] as const;
      }
    })));
    return connections.flatMap(({ list, limited, ...row }) => {
      const all = found.get(list) ?? null;
      // One that is limited doesn't list what else the account has.
      const own = ({ listTool: _listTool, ...setting }: CatalogEvent["settings"][number]) => setting;
      const events = limited && all ? all.filter(({ settings }) => resourceSetting(row.provider, settings)).map((event) => ({ ...event, settings: event.settings.map(own) })) : all;
      return events?.length === 0 ? [] : [{ ...row, events }];
    });
  },
});

const settingsOf = (events: CatalogEvent[]) => new Map(events.flatMap(({ slug, settings }) => settings.map((setting) => [`${slug} ${setting.name}`, setting] as const)));

/** The events as they are now, with what listed their settings `before`: the service's tools couldn't be read. Only where the setting and those it needs are as they were. */
function withToolsOf(before: CatalogEvent[], now: CatalogEvent[]): CatalogEvent[] {
  const known = settingsOf(before);
  return now.map((event) => {
    const isSame = ({ name, kind, many, listed }: CatalogEvent["settings"][number]) => {
      const old = known.get(`${event.slug} ${name}`);
      return old?.kind === kind && old.many === many && old.listed === listed;
    };
    const canGive = (parent: string) => event.settings.some((setting) => setting.name === parent && setting.required && isSame(setting));
    return { ...event, settings: event.settings.map((setting) => {
      const listTool = isSame(setting) ? known.get(`${event.slug} ${setting.name}`)?.listTool : undefined;
      return listTool && parentsOf(listTool).every(canGive) ? { ...setting, listTool } : setting;
    }) };
  });
}

/** Nobody notices when a setting lists other things than yesterday, so the log says it. */
function warnOfOtherTools(service: string, before: CatalogEvent[], now: CatalogEvent[]) {
  const known = settingsOf(before);
  for (const [setting, { listTool }] of settingsOf(now)) {
    const old = known.get(setting)?.listTool?.tool;
    if (old && old !== listTool?.tool) console.warn("A setting is listed by another tool now", service, setting, old, listTool?.tool ?? "none");
  }
}

/** Keeps what was read, and returns the events that count now. `isWhole` is false when the service's tools couldn't be read. */
export const save = internalMutation({
  args: { gatewayAccountId, service: v.string(), events, isWhole: v.boolean() },
  returns: events,
  handler: async (ctx, { events: read, isWhole, ...args }) => {
    const before = await getGatewayEvents(ctx, args.gatewayAccountId, args.service);
    // Someone else's read got everything in the meantime.
    if (!isWhole && before?.isWhole && isFresh(before)) return before.events;
    const now = isWhole || !before ? read : withToolsOf(before.events, read);
    if (before) warnOfOtherTools(args.service, before.events, now);
    // Disconnected in the meantime: nothing would ever delete the row.
    if ((await getGatewayAccount(ctx, args.gatewayAccountId))?.sealed) await saveGatewayEvents(ctx, { ...args, events: now, isWhole, syncedAt: Date.now() });
    return now;
  },
});

/** Whether the project may use the connection's gateway account now. */
async function isConnected(ctx: QueryCtx, { projectId, route }: Doc<"connectorConnections">) {
  const project = await getActiveProjectById(ctx, projectId);
  return !!project && !!route && (await resolveRoute(ctx, route, project)).health === "connected";
}

const options = v.array(namedResource);
const binding = v.object({ accountId: v.optional(v.string()), userId: v.string() });

const asker = { ...target, connectionId: v.id("connectorConnections") };

async function requireAsker(ctx: QueryCtx, args: ObjectType<typeof asker>) {
  const { project } = await authorizeChange(ctx, args);
  const row = await resolveConnection(ctx, args);
  const route = await ensure(row.route ?? null).notNull(errors.event);
  await requireConnected(ctx, row, project);
  return { project, row, route };
}

/** The values that a connection limited to one resource has for the setting that names it. Null when only the service knows them. */
function grantedOptions({ access, provider, options = [], resources }: Doc<"connectorConnections">, setting: string) {
  return access || !resourceSetting(provider, [{ name: setting }]) ? null : options.filter(({ id }) => resources.includes(id));
}

export const opened = internalQuery({
  args: { ...asker, setting: v.string(), event: v.optional(v.string()) },
  returns: v.object({ provider: v.string(), limited: v.boolean(), granted: v.union(options, v.null()), listTool: v.union(settingList, v.null()), key: gatewayKey, binding }),
  handler: async (ctx, { setting, event, ...args }) => {
    const { project, row, route } = await requireAsker(ctx, args);
    const { account } = await resolveRoute(ctx, route, project);
    const found = event === undefined ? undefined : (await storedEvent(ctx, row, event)).settings.find(({ name }) => name === setting);
    return {
      provider: row.provider, limited: !row.access, granted: grantedOptions(row, setting), listTool: (row.access && found?.listTool) || null,
      key: toGatewayKey(account!), binding: { accountId: route.accountId, userId: route.userId },
    };
  },
});

const values = v.record(v.string(), settingValue);

/**
 * The values that a `listed` setting can have, or one with a `listTool`: that one needs its `event`, and the `settings` that its tool takes.
 * For a connection limited to one resource that is what it was granted, without a call.
 */
export const choices = action({
  args: { ...asker, setting: v.string(), event: v.optional(v.string()), settings: v.optional(values) },
  returns: options,
  handler: async (ctx, { settings: given = {}, event, ...args }): Promise<Infer<typeof options>> => {
    // As long as a setting's own text can be.
    ensure(Object.values(given).every((value) => String(value).length <= 500)).isTrue(errors.event);
    const { provider, granted, listTool, key, binding } = await ctx.runQuery(internal.integrations.events.opened, { ...args, event });
    const linked = Object.entries(given).map(([name, value]) => [name, value, typeof value === "string" ? idInLink(provider, name, value) : undefined] as const);
    ensure(linked.every(([, , id]) => id !== null)).isTrue(errors.event);
    const settings = Object.fromEntries(linked.map(([name, value, id]) => [name, id ?? value]));
    const found = granted ?? (await withComposio(ctx, key, async (client) => ensure(await (listTool ? client.listWith(provider, listTool, binding, args.setting, settings) : client.choices(provider, args.setting, binding))).notNull(errors.event)));
    return ctx.runMutation(internal.integrations.events.saveChoices, { ...args, ...(listTool && { key: choicesKey({ name: args.setting, listTool }, settings) }), options: found });
  },
});

/** The names that a `listed` field of an event can have, such as Linear's labels. For the whole account only: they can be of another team. Nothing stores them. */
export const fieldNames = action({
  args: { ...asker, field: v.string(), settings: values },
  returns: v.array(v.string()),
  handler: async (ctx, { field, settings, ...asked }): Promise<string[]> => {
    const args = { ...asked, setting: field };
    const { provider, limited, key, binding } = await ctx.runQuery(internal.integrations.events.opened, args);
    ensure(limited).isFalse(errors.event);
    const found = await withComposio(ctx, key, async (client) => ensure(await client.choices(provider, field, binding, settings)).notNull(errors.event));
    // Someone who lost access while the service answered doesn't get the answer.
    const now = await ctx.runQuery(internal.integrations.events.opened, args);
    ensure(now.limited).isFalse(errors.event);
    return [...new Set(found.map(({ name }) => name))];
  },
});

/** Returns what the connection has now. Fails for someone who lost access while the service answered, so they don't get the answer. */
export const saveChoices = internalMutation({
  args: { ...asker, setting: v.string(), key: v.optional(v.string()), options },
  returns: options,
  handler: async (ctx, { setting, key, options: found, ...args }) => {
    const { row } = await requireAsker(ctx, args);
    ensure(key === undefined || !!row.access).isTrue(errors.event);
    const options = grantedOptions(row, setting) ?? found;
    await saveEventChoices(ctx, { connectionId: row._id, setting: key ?? setting, options });
    return options;
  },
});

// What `automations` asks, whose rows these are.

const automationIds = v.array(v.id("automations"));

/** The event an automation is saved with, checked, with the names that people see and the fields that its conditions can test. */
export const resolve = internalQuery({
  args: { projectId: v.id("projects"), source: automationEventSourceValidator, before: v.optional(automationEventSourceValidator) },
  returns: v.object({ source: automationEventSourceValidator, fields: v.array(eventField) }),
  handler: async (ctx, { projectId, before, ...args }) => {
    const source = await resolveEventSource(ctx, await ensure(getActiveProjectById(ctx, projectId)).notNull(errors.event), args.source, before);
    return { source, fields: (await storedEvent(ctx, await getConnection(ctx, source.connectionId), source.event)).fields };
  },
});

/** What the catalog says that an event has. Empty when it says nothing, or the connection is gone. */
async function storedEvent(ctx: QueryCtx, connection: Doc<"connectorConnections"> | null, event: string) {
  const saved = connection?.route && (await getGatewayEvents(ctx, connection.route.gatewayAccountId, connection.provider));
  const { fields = [], settings = [], shared } = saved?.events.find(({ slug }) => slug === event) ?? {};
  return { fields, settings, shared };
}

/** The fields of an event of one of the project's connections, for the variables of an automation. The caller checked access. */
export const fieldsOfEvent = internalQuery({
  args: { projectId: v.id("projects"), connectionId: v.id("connectorConnections"), event: v.string() },
  returns: v.union(variableSource, v.null()),
  handler: async (ctx, { projectId, connectionId, event }) => {
    const connection = await getConnection(ctx, connectionId);
    const { fields, shared } = await storedEvent(ctx, connection, event);
    return connection?.projectId === projectId ? { provider: connection.provider, event, fields, shared } : null;
  },
});

/** Those of these automations that can't start on their event, and why: what an admin or an edit has to change (`block`), or why Composio doesn't deliver (`error`). */
export const blocked = internalQuery({
  args: { automationIds },
  returns: v.array(v.object({ automationId: v.id("automations"), block: v.optional(eventBlock), error: v.optional(v.string()) })),
  handler: async (ctx, args): Promise<{ automationId: Id<"automations">; block?: EventBlock; error?: string }[]> => {
    const read = connectionReader(ctx);
    const found = await Promise.all(args.automationIds.map(async (automationId) => {
      const automation = await getAutomationById(ctx, automationId);
      const allowed = automation && (await allowedEvent(ctx, automation, read));
      if (!allowed) return [];
      if (typeof allowed === "string") return [{ automationId, block: allowed }];
      const source = await findEventSource(ctx, allowed._id, eventOperation(automation.trigger.source!));
      return source?.wanted && source.error && !automation.paused ? [{ automationId, error: source.error }] : [];
    }));
    return found.flat();
  },
});

/** Those of these automations that start on what a source delivers. None once the project lost the gateway account. */
export const starting = internalQuery({
  args: { automationIds, sourceId },
  returns: automationIds,
  handler: async (ctx, args) => {
    const source = await getEventSource(ctx, args.sourceId);
    const read = connectionReader(ctx);
    const connection = source && (await read(source.connectionId));
    if (!connection || !(await isConnected(ctx, connection))) return [];
    const found = await Promise.all(args.automationIds.map(async (automationId) => {
      const automation = await getAutomationById(ctx, automationId);
      return automation && (await startsOn(ctx, automation, source, read)) ? [automationId] : [];
    }));
    return found.flat();
  },
});

/** How many events arrived in a month, for a connection or for one automation. Null when none was ever asked for. */
export const usage = query({
  args: { automationId: v.optional(v.id("automations")), connectionId: v.optional(v.id("connectorConnections")), month: v.string(), apiKey: v.optional(v.string()) },
  returns: v.union(v.object({ events: v.number() }), v.null()),
  handler: async (ctx, { automationId, month, apiKey, ...args }) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, apiKey);
    const source = automationId && (await getAutomationById(ctx, automationId))?.trigger.source;
    const connectionId = automationId ? source?.connectionId : args.connectionId;
    const row = auth && connectionId ? await getConnection(ctx, connectionId) : null;
    if (!auth || !row || !(await authorizeProjectAccess(ctx, auth.principal, row.projectId, ProjectPermission.PROJECT_VIEW))) return null;
    if (!source) return (await firstEventSource(ctx, row._id)) && { events: await countOfConnection(ctx, row._id, month) };
    const found = await findEventSource(ctx, row._id, eventOperation(source));
    return found && { events: await countOf(ctx, found._id, month) };
  },
});

// What Composio delivers (docs/specs/connectors.md#turning-an-event-on-and-off).

/** When `sync` last started over. What was scheduled before that doesn't count anymore. */
const triedAt = ({ triedAt }: Pick<Doc<"connectorEventSources">, "triedAt">) => triedAt ?? 0;
/** Looks at what the event needs now, and asks Composio for it. */
function schedule(ctx: MutationCtx, source: Pick<Doc<"connectorEventSources">, "_id" | "triedAt">, { delay, attempt } = { delay: 0, attempt: 0 }) {
  return ctx.scheduler.runAfter(delay, internal.integrations.events.apply, { sourceId: source._id, attempt, since: triedAt(source) });
}

/** The events that the project's automations may start on now, by connection and event. The oldest automation's version counts. */
async function wantedEvents(ctx: QueryCtx, projectId: Id<"projects">) {
  const project = await getActiveProjectById(ctx, projectId);
  const automations = project ? await listActiveAutomationsForTrigger(ctx, projectId, "connection.event") : [];
  const read = connectionReader(ctx);
  const wanted = new Map<string, Pick<Doc<"connectorEventSources">, "connectionId" | "provider" | "route" | "operation" | "version">>();
  for (const automation of automations) {
    const { source } = automation.trigger;
    const connection = automation.tools?.paused ? "waiting" : await allowedEvent(ctx, automation, read);
    if (!source || typeof connection === "string" || (await resolveRoute(ctx, connection.route!, project!)).health !== "connected") continue;
    const row = { connectionId: connection._id, provider: connection.provider, route: connection.route!, operation: eventOperation(source), version: source.version };
    if (!wanted.has(eventKey(row))) wanted.set(eventKey(row), row);
  }
  return wanted;
}

const eventKey = ({ connectionId, operation }: Pick<Doc<"connectorEventSources">, "connectionId" | "operation">) => `${connectionId} ${operation}`;

/** What Composio has to be asked for next. Null when it has on what it should. */
function nextStep({ wanted, triggerId, asked, renew }: Doc<"connectorEventSources">) {
  if (wanted) return !triggerId || asked || renew ? "on" : null;
  // One whose ID never arrived has to be asked for again, to turn it off.
  return triggerId ? "off" : asked ? "on" : null;
}

/** Turns on the events that the project's automations may start on, and the others off. `renew`: asks for each of that account again, as nothing sealed before may open anymore. */
export const sync = internalMutation({
  args: { projectId: v.id("projects"), renew: v.optional(gatewayAccountId) },
  returns: v.null(),
  handler: async (ctx, { projectId, renew }) => {
    const wanted = await wantedEvents(ctx, projectId);
    const known = new Map((await listEventSources(ctx, projectId)).map((row) => [eventKey(row), row]));
    for (const [key, { connectionId, operation }] of wanted) {
      const row = known.get(key) ?? (await findEventSource(ctx, connectionId, operation));
      if (row) known.set(key, row);
    }
    for (const [key, row] of known) {
      const now = wanted.get(key);
      wanted.delete(key);
      const isRenewed = !!now && renew === row.route.gatewayAccountId;
      const next = { ...row, wanted: !!now, ...(isRenewed && { renew: true as const }) };
      // One that failed is tried again whenever something is saved.
      if (next.wanted === row.wanted && !row.error && !nextStep(next)) continue;
      const { wanted: isWanted, call } = next;
      const startedAt = Math.max(Date.now(), triedAt(row) + 1);
      await updateEventSource(ctx, row, {
        wanted: isWanted, renew: next.renew, triedAt: startedAt, error: undefined, ...(call && { call: { ...call, again: true } }),
      });
      await schedule(ctx, { _id: row._id, triedAt: startedAt });
    }
    for (const fields of wanted.values()) await schedule(ctx, { _id: await insertEventSource(ctx, { ...fields, projectId, wanted: true }) });
    return null;
  },
});

/** How long after an unclear answer Convoy asks again, and up to a fifth more, so an account's events don't all ask at once. Asking twice gives one trigger. */
const retries = [30_000, 5 * 60_000, 30 * 60_000];
/** Longer than an action can run. */
const callMs = 11 * 60_000;

/**
 * Claims the event for one call to Composio. Null when there is nothing to do, when Convoy may not call, or while another call runs, which looks again
 * at its end. `lost`: only if that call never ended. `since`: only if nothing started over in the meantime.
 */
export const begin = internalMutation({
  args: { sourceId, attempt: v.number(), lost: v.optional(v.number()), since: v.optional(v.number()) },
  returns: v.union(v.object({ on: v.boolean(), triggerId: v.optional(v.string()), asked: v.boolean(), operation: v.string(), provider: v.string(), key: gatewayKey, seal: v.string(), binding }), v.null()),
  handler: async (ctx, { attempt, lost, since, ...args }) => {
    const source = await getEventSource(ctx, args.sourceId);
    if (!source) return null;
    const isOld = since !== undefined && since !== triedAt(source);
    if (lost === undefined ? isOld || (source.call && source.call.until > Date.now()) : source.call?.until !== lost) return null;
    // What was saved during a call that never ended gets all of its own tries.
    if (lost !== undefined && source.call?.again) {
      await endCall(ctx, source, {});
      return null;
    }
    const { route, wanted, triggerId, operation, provider } = source;
    const account = await getGatewayAccount(ctx, route.gatewayAccountId);
    const isGone = !(await getConnection(ctx, source.connectionId));
    const step = nextStep(source);
    if (isGone && (!step || !account?.sealed)) await dropSource(ctx, source);
    if (!step || !account?.sealed || account.mode !== composioMode()) return null;
    // The last call never ended either. What was decided meanwhile gets a new one.
    if (attempt > retries.length) {
      await endCall(ctx, source, { error: errors.gatewayUnreachable });
      return null;
    }
    // Someone changed that since. `sync` is on its way then.
    if (wanted !== (await wantedEvents(ctx, source.projectId)).has(eventKey(source))) return null;
    const until = Date.now() + callMs;
    // It can be off from here on, so resuming it asks again.
    await updateEventSource(ctx, source, { call: { until }, ...(step === "off" && { renew: true }) });
    await ctx.scheduler.runAfter(callMs, internal.integrations.events.apply, { ...args, attempt: attempt + 1, lost: until });
    return { on: step === "on", triggerId, asked: !!source.asked, operation, provider, key: toGatewayKey(account), seal: webhookBinding(account), binding: { accountId: route.accountId, userId: route.userId } };
  },
});

export const apply = internalAction({
  args: { sourceId, attempt: v.number(), lost: v.optional(v.number()), since: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { attempt, ...args }) => {
    const job = await ctx.runMutation(internal.integrations.events.begin, { ...args, attempt });
    if (!job) return null;
    const { sourceId } = args;
    const { key, binding, operation, provider: service, triggerId } = job;
    const { gatewayAccountId, keyVersion } = key;
    const settle = (result: { triggerId?: string; off?: boolean; known?: boolean; error?: string; refused?: boolean; missing?: boolean; attempt?: number }) => ctx.runMutation(internal.integrations.events.settle, { sourceId, ...result });
    try {
      const client = await openComposio(key.sealed, key.binding);
      if (!job.on) {
        await settle({ off: true, known: await client.turnOff(triggerId!) });
        return null;
      }
      const url = `${env.CONVEX_SITE_URL}${eventsPath}${gatewayAccountId}`;
      const webhook = await seal({ kind: "apiKey", token: await client.webhookSecret(url) }, job.seal);
      // Before the event is on, so its first delivery can be checked.
      await ctx.runMutation(internal.integrations.events.saveWebhook, { gatewayAccountId, webhook });
      const version = await ctx.runMutation(internal.integrations.events.asking, { sourceId });
      if (version === null) return null;
      const { event: slug, settings } = readEventOperation(operation);
      const answer = await client.turnOn({ slug, version, service }, binding, settings, url);
      await settle("triggerId" in answer ? answer : { error: refusedText(answer.said), missing: true });
    } catch (error) {
      // The stored key can't be opened. Its message is for the admin.
      if (error instanceof ConvexError) {
        await settle({ error: String(error.data) });
        return null;
      }
      if (!(error instanceof GatewayError)) throw error;
      const { reason, said, isBusy } = error;
      // A refusal says nothing about an earlier question without an answer.
      const refused = reason === "rejected" && !job.asked;
      if (reason === "credential") await ctx.runMutation(internal.integrations.setups.rejectKey, { gatewayAccountId, keyVersion });
      if ((reason === "uncertain" || isBusy) && attempt < retries.length) await settle({ attempt, refused });
      else await settle({ error: isBusy ? errors.eventBusy(said) : reason === "rejected" ? refusedText(said) : (turnErrors[reason] ?? gatewayFailures[reason].error), refused });
    }
    return null;
  },
});

const refusedText = (said: string | null) => (said ? errors.eventRefusedWhy(said) : errors.eventRefused);

const turnErrors: Partial<Record<GatewayFailure, string>> = {
  gone: errors.eventWebhook,
  uncertain: errors.gatewayUnreachable,
};

/** Ends the call, and looks again after `delay`, or at once when something was decided while it ran. */
async function endCall(ctx: MutationCtx, source: Doc<"connectorEventSources">, fields: Parameters<typeof updateEventSource>[2], retry?: { delay: number; attempt: number }) {
  const next = await updateEventSource(ctx, source, { ...fields, call: undefined });
  if (source.call?.again) await schedule(ctx, source);
  else if (retry) await schedule(ctx, source, retry);
  else if (!next.error && nextStep(next)) await schedule(ctx, source);
  else if (next.idle && !(await getConnection(ctx, next.connectionId))) await dropSource(ctx, next);
}

/** Deletes an event of a connection that is gone, or what it delivered first. */
async function dropSource(ctx: MutationCtx, { _id, connectionId }: Doc<"connectorEventSources">) {
  if (await purgeSourceBatch(ctx, _id)) await ctx.scheduler.runAfter(0, internal.integrations.events.purgeConnection, { connectionId });
  else await deleteEventSource(ctx, _id);
}

export const saveWebhook = internalMutation({
  args: { gatewayAccountId, webhook: sealedCredential },
  returns: v.null(),
  handler: async (ctx, { gatewayAccountId, webhook }) => {
    if ((await getGatewayAccount(ctx, gatewayAccountId))?.sealed) await updateGatewayAccount(ctx, gatewayAccountId, { webhook });
    return null;
  },
});

/**
 * Notes that Composio is asked to turn it on, so it isn't forgotten when the answer gets lost. Returns the version to ask for. Null when it isn't needed
 * anymore, or the access ended: `sync` is on its way then.
 */
export const asking = internalMutation({
  args: { sourceId },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { sourceId }) => {
    const source = await getEventSource(ctx, sourceId);
    if (!source) return null;
    const { triggerId, asked, wanted, call } = source;
    const now = wanted ? (await wantedEvents(ctx, source.projectId)).get(eventKey(source)) : undefined;
    if (wanted ? !now : !asked) {
      await updateEventSource(ctx, source, { call: undefined });
      if (call?.again) await schedule(ctx, source);
      return null;
    }
    // One that is on, or may be, keeps its version.
    const { version } = triggerId || asked ? source : (now ?? source);
    await updateEventSource(ctx, source, { version, asked: true });
    return version;
  },
});

/** Keeps what Composio answered: the ID of the one that is on now, that it is `off` and if Composio still knew it, an error and if Composio is `missing` what it's about, or no answer to this `attempt`. */
export const settle = internalMutation({
  args: { sourceId, triggerId: v.optional(v.string()), off: v.optional(v.boolean()), known: v.optional(v.boolean()), error: v.optional(v.string()), refused: v.optional(v.boolean()), missing: v.optional(v.boolean()), attempt: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { sourceId, triggerId, off, known, error, refused, missing, attempt }) => {
    const source = await getEventSource(ctx, sourceId);
    if (!source) return null;
    if (attempt !== undefined) await endCall(ctx, source, refused ? { asked: undefined } : {}, { delay: retries[attempt] * (1 + Math.random() / 5), attempt: attempt + 1 });
    else if (error !== undefined) await endCall(ctx, source, { error, ...((refused || missing) && { asked: undefined }), ...(missing && { triggerId: undefined, renew: undefined }) });
    // One that was still there is also the one that an unanswered question was about.
    else if (off) await endCall(ctx, source, { triggerId: undefined, renew: undefined, error: undefined, ...(known && { asked: undefined }) });
    // A new key that arrived meanwhile still has to ask.
    else await endCall(ctx, source, { triggerId, asked: undefined, error: undefined, ...(!source.call?.again && { renew: undefined }) });
    return null;
  },
});

// What arrives (docs/specs/connectors.md#receiving-an-event).

/** The sealed secret that signs an account's deliveries. */
export const receiver = internalQuery({
  args: { gatewayAccountId: v.string() },
  returns: v.union(v.object({ gatewayAccountId, webhook: sealedCredential, binding: v.string() }), v.null()),
  handler: async (ctx, args) => {
    const id = normalizeGatewayAccountId(ctx, args.gatewayAccountId);
    const account = id && (await getGatewayAccount(ctx, id));
    return account?.sealed && account.webhook ? { gatewayAccountId: account._id, webhook: account.webhook, binding: webhookBinding(account) } : null;
  },
});

/** Stores a delivery whose signature was checked, and tells the automations. False when nothing knows its trigger yet, so Composio tries again. */
export const accept = internalMutation({
  args: { gatewayAccountId, delivery: v.object({ id: v.string(), triggerId: v.string(), accountId: v.string(), slug: v.string(), data: v.string() }) },
  returns: v.boolean(),
  handler: async (ctx, { gatewayAccountId, delivery }) => {
    const { slug, data } = delivery;
    const source = await findTriggerSource(ctx, delivery.triggerId);
    const connection = source && (await getConnection(ctx, source.connectionId));
    const route = connection?.route;
    if (!source || !connection || route?.gatewayAccountId !== gatewayAccountId || route.accountId !== delivery.accountId || readEventOperation(source.operation).event !== slug) return false;
    // An automation can have been resumed since `sync` looked.
    const isWanted = source.wanted ? await isConnected(ctx, connection) : (await wantedEvents(ctx, source.projectId)).has(eventKey(source));
    const row = { sourceId: source._id, messageId: delivery.id };
    // Only its ID is kept, so a repeat isn't new once the automation is resumed.
    if (!isWanted) {
      await insertConnectorEvent(ctx, { ...row, data: "{}" });
      return true;
    }
    const stored = await insertConnectorEvent(ctx, { ...row, itemId: eventItem(connection.provider, slug, readData(data)) ?? undefined, data });
    if (!stored) return true;
    await countEvent(ctx, source, new Date().toISOString().slice(0, 7));
    if (!stored.isRepeat) await emitEvent(ctx, { type: "connection.event", projectId: source.projectId, subject: { kind: "connection_event", id: stored.id }, payload: {} });
    return true;
  },
});

/** How long a delivery is kept. A thread that started has what it said. */
const keptMs = 7 * dayMs;

export const purge = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    if (await purgeEventsBatch(ctx, Date.now() - keptMs)) await ctx.scheduler.runAfter(0, internal.integrations.events.purge, {});
    return null;
  },
});

/** Deletes the lists of a connection that is gone, then what its events delivered, one event after the other, and the events once they are off. */
export const purgeConnection = internalMutation({
  args: { connectionId: v.id("connectorConnections"), after: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { connectionId, after }) => {
    if (await purgeChoicesBatch(ctx, connectionId)) {
      await ctx.scheduler.runAfter(0, internal.integrations.events.purgeConnection, { connectionId, after });
      return null;
    }
    const source = await firstEventSource(ctx, connectionId, after);
    if (!source) return null;
    const { _id, operation, call } = source;
    const isEmpty = !(await purgeSourceBatch(ctx, _id));
    if (isEmpty) {
      await updateEventSource(ctx, source, { wanted: false, error: undefined, ...(call && { call: { ...call, again: true } }) });
      await schedule(ctx, source);
    }
    await ctx.scheduler.runAfter(0, internal.integrations.events.purgeConnection, { connectionId, after: isEmpty ? operation : after });
    return null;
  },
});
