import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import type { ConvoyClient } from "../../lib/config/index.js";
import { findConnection, isIssueTrigger, parseTrigger, type AutomationFlags, type Condition, type EventSource, type Trigger } from "./parsers.js";

type Setting = { name: string; label: string; description: string; required: boolean; kind: string; options: string[]; default: string | null; listed: boolean };
type CatalogEvent = { slug: string; name: string; description: string; version: string; timer: boolean; settings: Setting[] };
type ConnectionEvents = { connectionId: Id<"connectorConnections">; name: string; provider: string; service: string; outsiders: boolean; events: CatalogEvent[] | null };

/** "Issue created" is written "issue-created". */
export const flagName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const same = (wanted: string, ...names: string[]) => names.some((name) => flagName(name) === flagName(wanted));
const choicesOf = (client: ConvoyClient, projectId: Id<"projects">, connectionId: Id<"connectorConnections">, setting: string): Promise<{ id: string; name: string }[]> =>
  client.action(api.integrations.events.choices, { projectId, connectionId, setting });

/** What the project's connections can start an automation on. */
export const readEvents = (client: ConvoyClient, projectId: Id<"projects">): Promise<ConnectionEvents[]> => client.action(api.integrations.events.list, { projectId });

export function findEvents(connections: ConnectionEvents[], wanted: string): ConnectionEvents & { events: CatalogEvent[] } {
  const found = findConnection(connections, wanted, "`connectors events`");
  if (!found.events) throw new Error(`Couldn't read what can happen in "${found.name}". Try again.`);
  return { ...found, events: found.events };
}

export function findEvent({ name, events }: { name: string; events: CatalogEvent[] }, wanted: string): CatalogEvent {
  const event = events.find((item) => item.slug === wanted) ?? events.find((item) => same(wanted, item.name));
  if (!event) throw new Error(`"${name}" has no event "${wanted}" (see \`connectors events\`).`);
  return event;
}

/** One event with its settings, and the values of those that the service lists. */
export async function describeEvent(client: ConvoyClient, projectId: Id<"projects">, connectionId: Id<"connectorConnections">, { slug: _slug, version: _version, timer, name, settings, ...event }: CatalogEvent) {
  return {
    event: flagName(name),
    name,
    ...event,
    checkedOnTimer: timer,
    settings: await Promise.all(settings.map(async ({ listed, options, ...setting }) => ({
      ...setting,
      ...(options.length > 0 ? { options } : {}),
      ...(listed ? { values: await choicesOf(client, projectId, connectionId, setting.name).catch(() => null) } : {}),
    }))),
  };
}

/** `--on connection:event` with its `--set setting=value`, or `--set` over what is stored. A value can be the ID or the name of what the service lists. */
async function resolveSource(client: ConvoyClient, projectId: Id<"projects">, on: string | undefined, sets: string[], stored?: EventSource): Promise<EventSource> {
  const connections = await readEvents(client, projectId);
  // An event's name has no colon. A connection's can.
  const at = on?.lastIndexOf(":") ?? -1;
  // Without `--on` only the stored one will do, never another one with that name.
  const gone = (what: string) => new Error(`The ${what} it starts on isn't available. Choose an event with --on.`);
  if (on === undefined && !connections.some((item) => item.connectionId === stored!.connectionId)) throw gone("connection");
  const connection = findEvents(connections, on === undefined ? stored!.connectionId : on.slice(0, at));
  const { connectionId, provider, service } = connection;
  if (on === undefined && !connection.events.some(({ slug }) => slug === stored!.event)) throw gone("event");
  const event = findEvent(connection, on === undefined ? stored!.event : on.slice(at + 1));
  const isStored = stored?.connectionId === connectionId && stored.event === event.slug;
  // What the catalog doesn't have anymore can't be saved again.
  const kept = isStored ? stored.settings.filter((item) => event.settings.some(({ name }) => name === item.name)) : [];
  const settings = new Map(kept.map((item) => [item.name, item]));
  for (const item of sets) {
    const [wanted, value] = [item.slice(0, Math.max(item.indexOf("="), 0)).trim(), item.slice(item.indexOf("=") + 1).trim()];
    const setting = event.settings.find(({ name, label }) => same(wanted, name, label));
    if (!wanted) throw new Error(`Invalid --set "${item}". Use setting=value.`);
    if (!setting) throw new Error(`"${event.name}" has no setting "${wanted}". It has: ${event.settings.map(({ name }) => name).join(", ") || "none"}.`);
    const { name, label, listed } = setting;
    if (!value) {
      settings.delete(name);
      continue;
    }
    const failed = (): never => {
      throw new Error(`Couldn't read the values of ${label}. Try again.`);
    };
    const found = listed ? await choicesOf(client, projectId, connectionId, name).catch(failed) : [];
    const matches = found.some(({ id }) => id === value) ? [] : found.filter((choice) => choice.name.toLowerCase() === value.toLowerCase());
    if (matches.length > 1) throw new Error(`Several values are named "${value}": ${matches.map(({ id }) => id).join(", ")}. Pass an ID.`);
    settings.set(name, { name, label, value: matches[0]?.id ?? value });
  }
  return { connectionId, provider, service, event: event.slug, name: event.name, version: event.version, settings: [...settings.values()] };
}

/** The Trigger from `--on`, `--set` and what they leave as it is stored. */
export async function resolveTrigger(client: ConvoyClient, projectId: Id<"projects">, flags: Pick<AutomationFlags, "on" | "set" | "outsideAuthors">, conditions: Condition[], stored?: Trigger): Promise<Trigger> {
  const { on, set = [], outsideAuthors } = flags;
  if (on === undefined ? stored?.source : on.includes(":")) {
    if (outsideAuthors) parseTrigger("task-created", [], true);
    const source = on === undefined && set.length === 0 ? stored!.source! : await resolveSource(client, projectId, on, set, stored?.source);
    return { kind: "connection.event", conditions, source };
  }
  if (set.length > 0) throw new Error("--set is for an event of a connection: --on <connection>:<event>.");
  const kind = on === undefined ? stored!.kind : parseTrigger(on).kind;
  // A new issue Trigger keeps the stored switch; any other Trigger has none.
  const kept = outsideAuthors ?? (isIssueTrigger(kind) ? stored?.outsideAuthors : undefined);
  return on === undefined ? { ...stored!, conditions, outsideAuthors: kept } : parseTrigger(on, conditions, kept);
}
