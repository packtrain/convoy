import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import type { ConvoyClient } from "../../lib/config/index.js";
import { findConnection, isIssueTrigger, parseTrigger, parseWheres, readWhere, type AutomationFlags, type Condition, type ConditionOptions, type EventSource, type Trigger } from "./parsers.js";

type Setting = { name: string; label: string; description: string; required: boolean; kind: string; options: string[]; default: string | null; listed: boolean; listTool?: { inputs: { setting?: string }[] }; takesLink?: true };
type Field = { path: string; label: string; kind: string; options: string[] };
type CatalogEvent = { slug: string; name: string; description: string; version: string; timer: boolean; settings: Setting[]; fields: Field[]; shared?: string[] };
type ConnectionEvents = { connectionId: Id<"connectorConnections">; name: string; provider: string; service: string; outsiders: boolean; takesChosen?: true; events: CatalogEvent[] | null };

/** "Issue created" is written "issue-created". */
export const flagName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
/** How `--where` names a field of an event. One that has no name of its own has its path as its label. */
export const fieldName = (path: string, label: string) => (label === path ? path : flagName(label));
const same = (wanted: string, ...names: string[]) => names.some((name) => flagName(name) === flagName(wanted));
type Target = { projectId: Id<"projects">; connectionId: Id<"connectorConnections"> };
/** The settings that say which list this one is picked from, such as the board of a list. */
const parentsOf = ({ listTool }: Setting) => (listTool?.inputs ?? []).flatMap(({ setting }) => setting ?? []);
/** An older Convoy has no `listTool`, and refuses what only that needs. */
const choicesOf = (client: ConvoyClient, target: Target, event: string, setting: Setting, values: Map<string, { value: unknown }>): Promise<{ id: string; name: string }[]> =>
  client.action(api.integrations.events.choices, {
    ...target, setting: setting.name,
    ...(setting.listTool && { event, settings: Object.fromEntries(parentsOf(setting).flatMap((name) => (values.has(name) ? [[name, String(values.get(name)!.value)]] : []))) }),
  });

/** The signs that `--where` takes for each kind of field. An ID, a link or a time is no condition. */
const WHERE_SIGNS: Partial<Record<string, string>> = { text: "~ ^= $=", name: "= ^= ~", list: "= +", number: "= >= <=", boolean: "=", choice: "=" };
const filterable = (event: Pick<CatalogEvent, "fields">) => event.fields.filter(({ kind }) => WHERE_SIGNS[kind]);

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

/** One event with its settings, and the values of those that the service lists, or how to ask for them. */
export async function describeEvent(client: ConvoyClient, target: Target, { slug, version: _version, timer, name, settings, ...rest }: CatalogEvent) {
  const { fields: _fields, shared: _shared, ...event } = rest;
  return {
    event: flagName(name),
    name,
    ...event,
    checkedOnTimer: timer,
    settings: await Promise.all(settings.map(async (setting) => {
      const { listed, listTool, options, ...shown } = setting;
      const ask = [`--values ${setting.name}`, ...parentsOf(setting).map((parent) => `--set ${parent}=<value>`)].join(" ");
      return {
        ...shown,
        ...(options.length > 0 ? { options } : {}),
        ...(listed ? { values: await choicesOf(client, target, slug, setting, new Map()).catch(() => null) } : listTool ? { valuesWith: ask } : {}),
      };
    })),
    fields: filterable(rest).map(({ label, path, kind, options }) => ({ field: fieldName(path, label), label, where: WHERE_SIGNS[kind], ...(options.length > 0 ? { options } : {}) })),
  };
}

const findSetting = (event: CatalogEvent, wanted: string): Setting => {
  const find = (toName: (setting: Setting) => string) => event.settings.filter((setting) => same(wanted, toName(setting)));
  // "Calendar" was "Calendar ID" before.
  const [setting, ...others] = [find(({ name }) => name), find(({ label }) => label), find(({ label }) => `${label} ID`)].find((found) => found.length > 0) ?? [];
  if (others.length > 0) throw new Error(`Several settings are named "${wanted}": ${[setting!, ...others].map(({ name }) => name).join(", ")}. Use one of these.`);
  if (!setting) throw new Error(`"${event.name}" has no setting "${wanted}". It has: ${event.settings.map(({ name }) => name).join(", ") || "none"}.`);
  return setting;
};

/** What one setting can be, for the board or the team that `sets` names. */
export async function listValues(client: ConvoyClient, target: Target, event: CatalogEvent, wanted: string, sets: string[]) {
  const setting = findSetting(event, wanted);
  if (!setting.listed && !setting.listTool) throw new Error(`Nothing lists what ${setting.label} can be.`);
  const values = new Map<string, EventSource["settings"][number]>();
  await applySets(client, target, event, values, sets);
  const missing = event.settings.find(({ name }) => parentsOf(setting).includes(name) && !values.has(name));
  if (missing) throw new Error(`${setting.label} depends on ${missing.label}. Pass --set ${missing.name}=<value>.`);
  return choicesOf(client, target, event.slug, setting, values);
}

/** Puts each `--set setting=value` in `settings`. A value can be the ID or the name of what the service lists. */
async function applySets(client: ConvoyClient, target: Target, event: CatalogEvent, settings: Map<string, EventSource["settings"][number]>, sets: string[]) {
  const given = sets.map((item) => {
    const [wanted, value] = [item.slice(0, Math.max(item.indexOf("="), 0)).trim(), item.slice(item.indexOf("=") + 1).trim()];
    if (!wanted) throw new Error(`Invalid --set "${item}". Use setting=value.`);
    return { setting: findSetting(event, wanted), value };
  });
  // A list is looked up on its board, so the board goes first.
  for (const { setting, value } of given.sort((a, b) => parentsOf(a.setting).length - parentsOf(b.setting).length)) {
    const { name, label, listed, listTool } = setting;
    // Convoy refuses it too, but only after the lists on that board couldn't be read.
    if (!setting.takesLink && /(^|_)g?id$|[a-z]Id$/.test(name) && /^https?:\/\//i.test(value)) throw new Error(`${label} needs its ID, not a link`);
    if (!value) settings.delete(name);
    else {
      const found = listed || listTool ? await choicesOf(client, target, event.slug, setting, settings).catch(() => {
        if (listed) throw new Error(`Couldn't read the values of ${label}. Try again.`);
        // A name stored as an ID would give an event that never comes.
        if (!/^\S*[\d@:]\S*$/.test(value)) throw new Error(`Couldn't read what ${label} can be. Pass its ID, or try again.`);
        console.error(`Couldn't read what ${label} can be, so "${value}" counts as its ID.`);
        return [];
      }) : [];
      const matches = found.some(({ id }) => id === value) ? [] : found.filter((choice) => choice.name.toLowerCase() === value.toLowerCase());
      if (matches.length > 1) throw new Error(`Several values are named "${value}": ${matches.map(({ id }) => id).join(", ")}. Pass an ID.`);
      settings.set(name, { name, label, value: matches[0]?.id ?? value });
    }
  }
}

/** `--on connection:event` with its `--set setting=value`, or `--set` over what is stored. */
async function resolveSource(client: ConvoyClient, projectId: Id<"projects">, on: string | undefined, sets: string[], stored?: EventSource): Promise<{ source: EventSource; event: CatalogEvent }> {
  const connections = await readEvents(client, projectId);
  // An event's name has no colon. A connection's can.
  const at = on?.lastIndexOf(":") ?? -1;
  // Without `--on` only the stored one will do, never another one with that name.
  const gone = (what: string) => new Error(`The ${what} it starts on isn't available. Choose an event with --on.`);
  if (on === undefined && !connections.some((item) => item.connectionId === stored!.connectionId)) throw gone("connection");
  const connection = findEvents(connections, on === undefined ? stored!.connectionId : on.slice(0, at));
  const { connectionId, provider, service, takesChosen } = connection;
  if (on === undefined && !connection.events.some(({ slug }) => slug === stored!.event)) throw gone("event");
  const event = findEvent(connection, on === undefined ? stored!.event : on.slice(at + 1));
  const isStored = stored?.connectionId === connectionId && stored.event === event.slug;
  // What the catalog doesn't have anymore can't be saved again.
  const kept = isStored ? stored.settings.filter((item) => event.settings.some(({ name }) => name === item.name)) : [];
  const settings = new Map(kept.map((item) => [item.name, item]));
  await applySets(client, { projectId, connectionId }, event, settings, sets);
  // Conditions alone leave the event as it is stored.
  if (on === undefined && sets.length === 0) return { source: stored!, event };
  // Says what was named, as Convoy refuses a list that stays while its board changes. An older one refuses to be told.
  const named = [...settings.values()].map((item) => (takesChosen && !kept.includes(item) ? { ...item, chosen: true } : item));
  return { source: { connectionId, provider, service, event: event.slug, name: event.name, version: event.version, settings: named }, event };
}

/** One `--where` of a connection's event: its field by name or by path. */
function parseEventWhere(event: CatalogEvent, where: string): Condition {
  const fields = filterable(event);
  // Only a path has a dot. One that the catalog lost can't become the field whose label reads like it.
  const find = (wanted: string) => fields.find(({ path }) => path === wanted) ?? (wanted.includes(".") ? undefined : fields.find(({ path, label }) => label !== path && same(wanted, label)));
  const { name, operator, values } = readWhere(where, (wanted) => find(wanted)?.kind === "list");
  const found = find(name);
  if (!found) throw new Error(`"${event.name}" has no field "${name}" to filter on. It has: ${fields.map(({ path, label }) => fieldName(path, label)).join(", ") || "none"}.`);
  return { field: found.path, operator, values, label: found.label };
}

/** The Trigger from `--on`, `--set`, `--where` and what they leave as it is stored, with the names that `--where` read. */
export async function resolveTrigger(
  client: ConvoyClient,
  projectId: Id<"projects">,
  flags: Pick<AutomationFlags, "on" | "set" | "where" | "outsideAuthors">,
  stored?: Trigger
): Promise<{ trigger: Trigger; names?: ConditionOptions }> {
  const { on, set = [], where, outsideAuthors } = flags;
  const isEvent = on === undefined ? !!stored?.source : on.includes(":");
  // Both kinds can have a field with one name, such as "repository", that means something else.
  if (where === undefined && stored?.conditions.length && isEvent !== !!stored.source) throw new Error("Its conditions are for another kind of trigger. Pass --where or --no-where.");
  const kept = where === undefined ? (stored?.conditions ?? []) : [];
  if (isEvent) {
    if (outsideAuthors) parseTrigger("task-created", [], true);
    const wheres = where || [];
    if (on === undefined && set.length === 0 && wheres.length === 0) return { trigger: { kind: "connection.event", conditions: kept, source: stored!.source! } };
    const { source, event } = await resolveSource(client, projectId, on, set, stored?.source);
    return { trigger: { kind: "connection.event", conditions: where === undefined ? kept : wheres.map((item) => parseEventWhere(event, item)), source } };
  }
  if (set.length > 0) throw new Error("--set is for an event of a connection: --on <connection>:<event>.");
  const kind = on === undefined ? stored!.kind : parseTrigger(on).kind;
  const { conditions, names } = where === undefined ? { conditions: kept, names: undefined } : await parseWheres(client, projectId, where || []);
  // A new issue Trigger keeps the stored switch; any other Trigger has none.
  const outside = outsideAuthors ?? (isIssueTrigger(kind) ? stored?.outsideAuthors : undefined);
  return { trigger: on === undefined ? { ...stored!, conditions, outsideAuthors: outside } : parseTrigger(on, conditions, outside), names };
}
