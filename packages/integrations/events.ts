import { eventExtras, type EventChoice } from "./event-extras.ts";
import { fields, optional, text, type Fields } from "./gateway.ts";

// What can happen in a service, from Composio's catalog, and what one delivery says. No service has code of its own (docs/specs/connectors.md#events).

/** One value the admin fills in, such as the team. */
export type EventSetting = {
  name: string;
  label: string;
  description: string;
  required: boolean;
  kind: "text" | "number" | "integer" | "boolean" | "choice";
  /** For `choice`. */
  options: string[];
  /** What applies when it's left out, as text. */
  default: string | null;
  /** Its values can be read from the service. */
  listed: boolean;
};

export type CatalogEvent = {
  slug: string;
  name: string;
  description: string;
  version: string;
  /** Composio looks for it every few minutes. Otherwise the service reports it at once. */
  timer: boolean;
  settings: EventSetting[];
};

const extrasOf = (service: string) => (Object.hasOwn(eventExtras, service) ? eventExtras[service] : {});
const own = <Value>(record: Record<string, Value> | undefined, key: string): Value | null => (record && Object.hasOwn(record, key) ? record[key] : null);

export const eventChoice = (service: string, setting: string): EventChoice | null => own(extrasOf(service).choices, setting);
/** Whether people outside the team could have written what an event says. True for a service nobody sorted yet. */
export const readsOutsiders = (service: string) => !extrasOf(service).inTeam;

/** "Issue Created Trigger" becomes "Issue created". The service's own name and abbreviations keep their capitals. */
function toEventName(name: string, service: string) {
  const kept = new Set(service.split(/\s+/));
  const words = name.trim().replace(/\s*trigger$/i, "").split(/\s+/);
  return words.map((word, index) => (index === 0 || /[A-Z0-9].*[A-Z]/.test(word) || kept.has(word) ? word : word.toLowerCase())).join(" ");
}

/** "Board Id" becomes "Board ID". */
const toLabel = (title: string) => toEventName(title.replaceAll("_", " "), "").replace(/^./, (letter) => letter.toUpperCase()).replace(/\bid\b/gi, "ID").replace(/\burl\b/gi, "URL");

/** Composio writes for agents. The sentences that name its tools say nothing to a person. */
const toHelp = (description: string) => description.split(/(?<=[.!?])\s+/).filter((sentence) => !/[A-Z]{2,}_[A-Z_]{2,}/.test(sentence)).join(" ").replace(/\s+/g, " ").trim().slice(0, 300);

const kinds: Record<string, EventSetting["kind"]> = { string: "text", number: "number", integer: "integer", boolean: "boolean" };

/** Null for one that the form can't show. */
function toSetting(service: string, name: string, schema: Fields, required: boolean): EventSetting | null {
  const options = Array.isArray(schema.enum) ? schema.enum.filter((item) => typeof item === "string") : [];
  const kind = options.length > 0 ? "choice" : own(kinds, String(schema.type));
  if (!kind) return null;
  const choice = eventChoice(service, name);
  const preset = ["string", "number", "boolean"].includes(typeof schema.default) ? String(schema.default) : null;
  return { name, label: choice?.label ?? toLabel(optional(schema.title) || name), description: toHelp(optional(schema.description) ?? ""), required, kind, options, default: preset || null, listed: choice !== null };
}

const secret = /((api|developer|access|private)_?key|secret|password|token)/i;

/** Null for an event that Convoy can't offer. The rules read only what the catalog says about it (docs/specs/connectors.md#which-events). */
export function toCatalogEvent(row: Fields, service: { slug: string; name: string }): CatalogEvent | null {
  const slug = text(row.slug);
  const { names, leftOut } = extrasOf(service.slug);
  const description = optional(row.description) ?? "";
  if (row.requires_webhook_endpoint_setup === true || /\bdeprecated\b/i.test(description) || own(leftOut, slug)) return null;
  const config = fields(row.config ?? {});
  const required = Array.isArray(config.required) ? config.required : [];
  const settings: EventSetting[] = [];
  for (const [name, value] of Object.entries(fields(config.properties ?? {}))) {
    const schema = fields(value);
    if (schema.deprecated === true) continue;
    if (schema.type === "string" && secret.test(name)) return null;
    const setting = toSetting(service.slug, name, schema, required.includes(name));
    if (setting) settings.push(setting);
    else if (required.includes(name)) return null;
  }
  return {
    slug,
    name: own(names, slug) ?? toEventName(optional(row.name) || slug, service.name),
    description: toHelp(description),
    version: text(row.version),
    timer: row.type === "poll",
    settings: settings.sort((a, b) => Number(b.required) - Number(a.required)),
  };
}

export type EventSettings = Record<string, string | number | boolean>;

/** The settings as Composio takes them, in one order. `problem` names the first that doesn't fit. */
export function checkSettings(event: Pick<CatalogEvent, "settings">, given: Record<string, unknown>): { settings: EventSettings } | { problem: string } {
  const settings: EventSettings = {};
  const unknown = Object.keys(given).find((name) => !event.settings.some((setting) => setting.name === name));
  if (unknown !== undefined) return { problem: `This event has no setting "${unknown}"` };
  for (const { name, label, kind, options, required } of [...event.settings].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const value = typeof given[name] === "string" ? given[name].trim() : given[name];
    if (value === undefined || value === "") {
      if (required) return { problem: `${label} is required` };
      continue;
    }
    if (kind === "boolean") {
      if (typeof value !== "boolean" && value !== "true" && value !== "false") return { problem: `${label} has to be true or false` };
      settings[name] = value === true || value === "true";
    } else if (kind === "number" || kind === "integer") {
      const number = Number(value);
      if (!Number.isFinite(number) || (kind === "integer" && !Number.isSafeInteger(number))) return { problem: `${label} has to be a ${kind === "integer" ? "whole " : ""}number` };
      settings[name] = number;
    } else {
      if (typeof value !== "string" || value.length > 500) return { problem: `${label} has to be a text of at most 500 characters` };
      if (kind === "choice" && !options.includes(value)) return { problem: `${label} has to be one of: ${options.join(", ")}` };
      settings[name] = value;
    }
  }
  return { settings };
}

/**
 * What Composio charges for events: how many a month are free with its own sign-ins, then dollars for one more that the service reports or that a timer finds.
 * From https://composio.dev/pricing, checked 2026-12-31.
 */
export const eventPrices = { free: 10_000, instant: 0.003, timer: 0.006 };

const encoder = new TextEncoder();
/** Older than this, or this far in the future, a delivery is refused: someone may have kept a copy. */
const freshSeconds = 300;

/** The kind of message that says something happened. */
export const delivered = "composio.trigger.message";

export type Delivery = { id: string; triggerId: string; accountId: string; slug: string; data: Fields };

/** What Composio delivered. Null when it isn't signed with `secret`, is too old or isn't an event. */
export async function readDelivery(body: string, headers: Pick<Headers, "get">, secret: string, now: number): Promise<Delivery | null> {
  const [id, timestamp, signatures] = ["webhook-id", "webhook-timestamp", "webhook-signature"].map((name) => headers.get(name) ?? "");
  if (!id || !(Math.abs(now / 1000 - Number(timestamp)) <= freshSeconds)) return null;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const signed = encoder.encode(`${id}.${timestamp}.${body}`);
  const checks = signatures.split(" ").slice(0, 5).map(async (item) => {
    const [version, value = ""] = item.split(",");
    if (version !== "v1") return false;
    try {
      return await crypto.subtle.verify("HMAC", key, Uint8Array.from(atob(value), (char) => char.charCodeAt(0)), signed);
    } catch {
      return false;
    }
  });
  if (!(await Promise.all(checks)).includes(true)) return null;
  try {
    const payload = fields(JSON.parse(body));
    if (payload.type !== delivered) return null;
    const metadata = fields(payload.metadata);
    return { id, triggerId: text(metadata.trigger_id), accountId: text(metadata.connected_account_id), slug: text(metadata.trigger_slug), data: fields(payload.data) };
  } catch {
    return null;
  }
}

/** The ID of what the event is about, for one that happens to it only once. */
export function eventItem(service: string, slug: string, data: Fields): string | null {
  const path = own(extrasOf(service).item, slug);
  const id = path ? data[path] : null;
  return typeof id === "string" || typeof id === "number" ? String(id) : null;
}

/** The first of `names` that an object near the top of the data has. The closest one wins, then one that the event is named after: `card` for a card. */
function near(data: Fields, slug: string, names: string[], fits: (value: unknown) => boolean): string | null {
  const isNamed = (name: string) => `_${slug}_`.includes(`_${name.toUpperCase()}_`);
  let level = [data];
  for (let depth = 0; depth < 3; depth++) {
    for (const name of names) for (const item of level) if (fits(item[name])) return String(item[name]);
    const inner = level.flatMap((item) => Object.entries(item)).sort(([a], [b]) => Number(isNamed(b)) - Number(isNamed(a)));
    level = inner.flatMap(([, value]) => (typeof value === "object" && value !== null && !Array.isArray(value) ? [value as Fields] : []));
  }
  return null;
}

const isLine = (value: unknown) => typeof value === "string" && value.trim() !== "";

/** What to call the item, and its link, by the field names that services use for them. Null when none fits. Where outsiders write, a link could be one of theirs. */
export function eventTitle(service: string, slug: string, data: Fields): { title: string | null; url: string | null } {
  const key = near(data, slug, ["identifier", "key", "ticket_number"], isLine);
  const title = near(data, slug, ["title", "name", "subject", "summary", "file_name"], isLine);
  const found = [key, title].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  const url = readsOutsiders(service) ? null : near(data, slug, ["url", "html_url", "web_url", "permalink", "web_view_link", "webViewLink", "link", "short_url"], (value) => typeof value === "string" && /^https:\/\/\S+$/.test(value));
  return { title: found ? (found.length > 200 ? `${found.slice(0, 199)}…` : found) : null, url: url && url.length <= 2000 ? url : null };
}

const longestText = 8_000;
const longest = 30_000;

/** The data as indented lines, without what is empty. Every line of a long text is indented too, so none looks like one of Convoy's own. */
export function eventLines(data: Fields): string {
  const lines: string[] = [];
  let size = 0;
  const add = (indent: string, line: string) => {
    size += indent.length + line.length + 1;
    if (size <= longest) lines.push(indent + line);
  };
  function write(name: string, value: unknown, indent: string, depth: number) {
    if (value === null || value === undefined || value === "" || size > longest) return;
    if (typeof value !== "object") {
      const whole = String(value);
      const parts = (whole.length > longestText ? `${whole.slice(0, longestText)}…` : whole).split(/\r\n|[\n\r\u2028\u2029]/);
      if (parts.length === 1) return add(indent, `${name} ${parts[0]}`);
      add(indent, name);
      for (const part of parts) add(`${indent}  `, part);
      return;
    }
    const entries = Array.isArray(value) ? value.map((item) => ["-", item] as const) : Object.entries(value).map(([key, item]) => [`${key.replace(/\s+/g, " ")}:`, item] as const);
    if (entries.length === 0) return;
    if (depth > 8) return add(indent, `${name} …`);
    add(indent, name);
    for (const [key, item] of entries) write(key, item, `${indent}  `, depth + 1);
  }
  for (const [key, item] of Object.entries(data)) write(`${key.replace(/\s+/g, " ")}:`, item, "  ", 0);
  if (size > longest) lines.push("  … The rest was too long and is left out.");
  return lines.join("\n");
}
