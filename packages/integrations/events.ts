import type { SettingList } from "./event-choices.ts";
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
  /** It takes several of them. */
  many?: true;
  /** For `choice`. */
  options: string[];
  /** What applies when it's left out, as text. */
  default: string | null;
  /** Its values can be read from the service. */
  listed: boolean;
  /** Its values can probably be read too, with a tool found by its name. Otherwise its ID is typed. */
  listTool?: SettingList;
};

/**
 * One thing that an event says, by its path in the data. `name`: a short text, or an object that has one. `list`: several of them.
 * `id`, `link` and `time` are for programs, so nobody compares them.
 */
export type EventField = {
  path: string;
  label: string;
  kind: "text" | "name" | "list" | "number" | "boolean" | "choice" | "id" | "link" | "time";
  /** For `choice`. */
  options: string[];
  /** Its values can be read from the service. */
  listed: boolean;
  /** An object, which counts as its name. Only what reads a name can read it. */
  named?: true;
};

export type CatalogEvent = {
  slug: string;
  name: string;
  description: string;
  version: string;
  /** Composio looks for it every few minutes. Otherwise the service reports it at once. */
  timer: boolean;
  settings: EventSetting[];
  fields: EventField[];
  /** What `eventParts` can find in its data, which has more than `fields`. */
  shared?: EventPartName[];
};

const extrasOf = (service: string) => (Object.hasOwn(eventExtras, service) ? eventExtras[service] : {});
const own = <Value>(record: Record<string, Value> | undefined, key: string): Value | null => (record && Object.hasOwn(record, key) ? record[key] : null);

/** How to read the values of a setting, or with `field` of a field. */
export function eventChoice(service: string, name: string, field = false): EventChoice | null {
  const choice = own(extrasOf(service).choices, name);
  return choice && !!choice.field === field ? choice : null;
}
/** Whether people outside the team could have written what an event says. True for a service nobody sorted yet. */
export const readsOutsiders = (service: string) => !extrasOf(service).inTeam;

/** "Issue Created Trigger" becomes "Issue created". The service's own name and abbreviations keep their capitals. */
function toEventName(name: string, service: string) {
  const kept = new Set(service.split(/\s+/));
  const words = name.trim().replace(/\s*trigger$/i, "").split(/\s+/);
  // "No-Show" has two capitals, and is no abbreviation.
  const isAbbreviation = (word: string) => /[A-Z0-9].*[A-Z]/.test(word) && !/^[A-Z][a-z]+(-[A-Z][a-z]+)+$/.test(word);
  return words.map((word, index) => (index === 0 || isAbbreviation(word) || kept.has(word) ? word : word.toLowerCase())).join(" ");
}

/** "Board Id" becomes "Board ID". */
const toLabel = (title: string) => toEventName(title.replaceAll("_", " "), "").replace(/^./, (letter) => letter.toUpperCase()).replace(/\bid\b/gi, "ID").replace(/\burl\b/gi, "URL");

/** Composio writes for agents. The sentences that name its tools say nothing to a person. */
const toHelp = (description: string) => description.split(/(?<=[.!?])\s+/).filter((sentence) => !/[A-Z]{2,}_[A-Z_]{2,}/.test(sentence)).join(" ").replace(/\s+/g, " ").trim().slice(0, 300);

const kinds: Record<string, EventSetting["kind"]> = { string: "text", number: "number", integer: "integer", boolean: "boolean" };

/** Null for one that the form can't show. */
function toSetting(service: string, name: string, given: Fields, required: boolean): EventSetting | null {
  const isMany = given.type === "array";
  const schema = isMany ? inner(given.items) : given;
  const options = Array.isArray(schema.enum) ? schema.enum.filter((item) => typeof item === "string") : [];
  const kind = options.length > 0 ? "choice" : own(kinds, String(schema.type));
  if (!kind || (isMany && kind !== "choice" && kind !== "text")) return null;
  const choice = eventChoice(service, name);
  const preset = Array.isArray(given.default) ? given.default.join(", ") : ["string", "number", "boolean"].includes(typeof given.default) ? String(given.default) : null;
  // Nobody who picks a board calls it a board ID.
  const label = toLabel(optional(given.title) || name);
  return { name, label: choice?.label ?? (isIdName(name) ? label.replace(/ (ID|GID|URI)$/i, "") : label), description: toHelp(optional(given.description) ?? ""), required, kind, ...(isMany && { many: true as const }), options, default: preset || null, listed: choice !== null };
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
    if ([schema, inner(schema.items)].some(({ type }) => type === "string") && secret.test(name)) return null;
    const setting = toSetting(service.slug, name, schema, required.includes(name));
    if (setting) settings.push(setting);
    else if (required.includes(name)) return null;
  }
  const parts = eventParts(service.slug, slug, inner(toSample(row.payload)));
  return {
    slug,
    name: own(names, slug) ?? toEventName(optional(row.name) || slug, service.name),
    description: toHelp(description),
    version: text(row.version),
    timer: row.type === "poll",
    settings: settings.sort((a, b) => Number(b.required) - Number(a.required)),
    fields: toFields(service.slug, inner(row.payload)),
    shared: (Object.keys(parts) as EventPartName[]).filter((name) => parts[name] !== null),
  };
}

/** Data that fits a schema, with a value in every field. */
function toSample(value: unknown): unknown {
  const schema = toSchema(value);
  const type = typeOf(schema);
  if (type === "object" || schema.properties) return Object.fromEntries(Object.entries(inner(schema.properties)).map(([key, item]) => [key, toSample(item)]));
  return type === "array" ? [] : type === "boolean" ? true : type === "string" ? "https://a.test" : 1;
}

/** "teamIDs" is "team ids". */
export const keyWords = (key: string) => key.replace(/([A-Z]{2,})s(?![a-z])/g, "$1S").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
export const joined = (key: string) => keyWords(key).join("_");
export const idWords = new Set(["id", "gid", "uri"]);
/** What an ID is of. `idBoard` and `board_id` are both of a board. */
export const nounOf = (name: string) => keyWords(name).filter((word) => !idWords.has(word));
/** Whether a setting takes an ID, by its name. */
export const isIdName = (name: string) => keyWords(name).some((word) => idWords.has(word)) && nounOf(name).length > 0;
/** Whether a link to the thing can stand for its ID. A setting that takes a URI takes the link as it is. */
export const takesLink = (name: string) => isIdName(name) && !keyWords(name).includes("uri");
/** "roadmap-for-q4-2026", but no UUID. */
const isSlug = (part: string) => /^[a-z0-9]+(-[a-z0-9]+)+$/.test(part) && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(part);
/** What an ID looks like in a link. A short number counts only after its word. */
const looksLikeId = (part: string) => /^(\d{4,}|(?=.*\d)[\w:@.-]{20,}|(?=.*\d)(?=.*[A-Z])\w{6,})$/.test(part) && !isSlug(part);
/** The short words in links that mean one thing only, and what follows them. Others, such as "c" or "j", mean several. */
const shortWords: Record<string, { noun: string; id: RegExp }> = { b: { noun: "board", id: /^\w{8}$/ }, li: { noun: "list", id: /^\d+$/ } };
/** The same for a parameter: YouTube's "list" is a playlist. */
const shortParameters: Record<string, string> = { list: "playlist" };
/** Todoist puts the thing's name before its ID: "work-6Jf8VQXxpwv56VQ7". */
const withoutName = (part: string) => part.replace(/^(?:[a-z][a-z0-9]*-)+(?=[A-Za-z0-9]{10,}$)(?=.*\d)(?=.*[A-Z])/, "");

function decoded(part: string) {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** The path of a link in parts, and what follows its "?". Null when the text is no link. */
function toLink(text: string) {
  if (!/^https?:\/\//i.test(text.trim()) || !URL.canParse(text.trim())) return null;
  const { hostname, pathname, searchParams } = new URL(text.trim());
  // Discord writes "channels" before the server, so its links never say which ID is the channel.
  if (/(^|\.)discord(app)?\.com\.?$/.test(hostname)) return { parts: [], query: [] };
  const isTodoist = /(^|\.)todoist\.com$/.test(hostname);
  // Google puts "/u/1" and "/d" between the word and the ID.
  const path = pathname.replace(/\/u\/\d+(?=\/)/, "").replace(/\/d(?=\/)/, "");
  return { parts: path.split("/").filter(Boolean).map(decoded).map((part) => (isTodoist ? withoutName(part) : part)), query: [...searchParams] };
}

/**
 * The ID that a link has for a setting: the one right after the word for it (docs/specs/connectors.md#the-values-of-a-setting). Null when there is none,
 * or several: an ID without its word can be another thing's. Undefined when the text is no link, or the setting takes none.
 */
export function idInLink(name: string, text: string): string | null | undefined {
  const link = takesLink(name) ? toLink(text) : null;
  if (!link) return undefined;
  const { parts, query } = link;
  const noun = nounOf(name).at(-1)!;
  const isNoun = (part = "") => [noun, `${noun}s`, nounOf(name).join("")].includes(part.toLowerCase());
  const isNamedId = (part: string) => /^\d+$/.test(part) || looksLikeId(part);
  const inPath = parts.filter((part, index) => {
    const before = parts[index - 1] ?? "";
    const short = own(shortWords, before);
    // With two IDs in a row the word doesn't say which one it means.
    return short ? short.noun === noun && short.id.test(part) : isNoun(before) && isNamedId(part) && !looksLikeId(parts[index + 1] ?? "");
  });
  const isAsked = (key: string) => joined(key) === noun || own(shortParameters, key) === noun || (joined(key) === "id" && isNoun(parts.at(-1)));
  // "board_id" says itself that an ID follows.
  const isIdOf = (key: string, wanted: string) => isIdName(key) && nounOf(key).join("") === wanted;
  const exact = query.filter(([key, value]) => isIdOf(key, nounOf(name).join("")) && /^\S+$/.test(value));
  const inQuery = exact.length > 0 ? exact : query.filter(([key, value]) => (isIdOf(key, noun) ? /^\S+$/.test(value) : isAsked(key) && isNamedId(value)));
  const found = new Set([...inPath, ...inQuery.map(([, value]) => value)]);
  return found.size === 1 ? [...found][0] : null;
}

/** What services call the name of something, the best one first. */
const nameKeys = ["name", "title", "display_name", "full_name", "subject", "summary"];
/** The key of an item's name: the first that is a plain value, in its schema or in its data. */
export const nameOf = (item: Fields, isPlain: (value: unknown) => boolean) => nameKeys.flatMap((name) => Object.keys(item).filter((key) => joined(key) === name)).find((key) => isPlain(item[key]));
/** A text or a number as text. */
export const plainText = (value: unknown) => (isPlainData(value) ? String(value).trim() : null);
const isPlainData = (value: unknown) => typeof value === "number" || (typeof value === "string" && value.trim() !== "");
const isPlainSchema = (value: unknown) => ["string", "integer", "number"].includes(String(typeOf(toSchema(value))));
/** The last word of a long text's key. Any other text is short. */
const prose = new Set(["title", "subject", "summary", "description", "desc", "body", "text", "content", "message", "comment", "comments", "note", "notes", "snippet", "preview", "question", "answer", "query", "bio"]);
/** No kind: only a program can use it. */
const wordKinds = new Map<string, "id" | "link" | "time" | null>([
  ...["number", "identifier", "key"].map((word) => [word, "id"] as const),
  ...["url", "urls", "uri", "link", "links", "href", "permalink"].map((word) => [word, "link"] as const),
  ...["at", "time", "timestamp", "ts", "created", "updated", "modified"].map((word) => [word, "time"] as const),
  ...["color", "colour", "hash", "sha", "md5", "checksum", "token", "secret", "password", "signature", "etag", "cursor", "avatar", "icon", "image", "photo", "logo", "thumbnail", "picture", "timezone", "offset", "locale", "mime", "raw", "html", "json", "base64", "version"].map((word) => [word, null] as const),
]);
const ids = new Set(["id", "ids", "uuid", "guid", "gid", "sid", "uid"]);
const formats: Record<string, "id" | "link" | "time"> = { "date-time": "time", date: "time", time: "time", uri: "link", url: "link", uuid: "id" };

export const typeOf = ({ type }: Fields) => (Array.isArray(type) ? type.find((item) => item !== "null") : type);
export const inner = (value: unknown): Fields => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : {});
/** `anyOf: [{ type: "string" }, { type: "null" }]` is a text that can be missing. */
export function toSchema(value: unknown): Fields {
  const schema = inner(value);
  const [either, ...others] = [schema.anyOf, schema.oneOf].flatMap((item) => (Array.isArray(item) ? item : [])).map(inner).filter(({ type }) => type !== "null");
  return either && others.length === 0 ? { ...schema, ...either } : schema;
}

/** Whether a condition can test it. Nobody knows an ID, a link or a time by heart. */
const isUseful = (found: Pick<EventField, "kind"> | null) => !!found && !["id", "link", "time"].includes(found.kind);
/** The name of an object, which is one word or a fixed choice, unless it's only for a program. */
function toNameKind(key: string, schema: Fields) {
  const found = toFieldKind(key, schema);
  return isUseful(found) && found?.kind !== "choice" ? { kind: "name" as const, options: [] } : found;
}

/** What a field is, from its key and its schema. Null for one that means nothing to a person. */
function toFieldKind(key: string, schema: Fields): Pick<EventField, "kind" | "options"> | null {
  const type = typeOf(schema);
  const words = keyWords(key);
  const last = words.at(-1) ?? "";
  const kind = (kind: EventField["kind"] | null, options: string[] = []) => kind && { kind, options };
  // Composio adds its own name for the event.
  if (/^(event|webhook)_(type|name)$|^object$/.test(joined(key))) return null;
  if (type === "boolean") return kind("boolean");
  const isTime = words.some((word) => /^dates?$/.test(word)) || (typeOf(toSchema(schema.items)) !== "object" && /ISO.?8601|RFC.?3339|\btimestamp\b/i.test(optional(schema.description) ?? ""));
  if (type === "array") {
    const item = toSchema(schema.items);
    const properties = inner(item.properties);
    const name = nameOf(properties, isPlainSchema);
    // `colors` are left out as `color` is. But a list of versions is what a release has.
    const one = last === "versions" ? last : last.replace(/(?<=sh)es$|s$/, "");
    const isCode = [...words, one].some((word) => ids.has(word)) || [last, one].some((word) => wordKinds.has(word));
    const part = name !== undefined ? toFieldKind(name, toSchema(properties[name])) : typeOf(item) === "string" ? toFieldKind("item", item) : null;
    return kind(!isCode && !isTime && isUseful(part) ? "list" : null);
  }
  if (type !== "string" && type !== "integer" && type !== "number") return null;
  if (words.some((word) => ids.has(word))) return kind("id");
  const known = own(formats, String(schema.format)) ?? wordKinds.get(last);
  if (known !== undefined) return kind(known);
  const options = Array.isArray(schema.enum) ? schema.enum.filter((item) => typeof item === "string") : [];
  if (options.length > 0) return kind("choice", options);
  if (isTime) return kind("time");
  return kind(type === "string" ? (prose.has(last) ? "text" : "name") : "number");
}

const deepest = 4;
/** One event has more than 200. Nobody looks through that many. */
const mostFields = 100;

/**
 * An object with a title is what the event is about, so an object in it is only a reference, which counts as its name. One without a title is a
 * wrapper, whose own fields count (docs/specs/connectors.md#an-events-fields).
 */
function toFields(service: string, payload: Fields): EventField[] {
  const found: { field: Omit<EventField, "label">; names: string[][] }[] = [];
  function walk(properties: Fields, above: string[]) {
    const isItem = nameOf(properties, isPlainSchema) !== undefined;
    /** "priority_label" says in words what "priority" says as a number. */
    const isSaid = (key: string) => ["label", "name"].some((word) => isUseful(toFieldKind(`${key}_${word}`, toSchema(properties[`${key}_${word}`]))));
    for (const [key, value] of Object.entries(properties)) {
      const schema = toSchema(value);
      const keys = [...above, key];
      if (key.includes(".") || isSaid(key)) continue;
      const nested = inner(schema.properties);
      const isObject = typeOf(schema) === "object";
      if (isObject && !isItem && above.length < deepest) walk(nested, keys);
      const isWord = nameKeys.includes(joined(key)) && !prose.has(joined(key));
      const name = isObject && isItem ? nameOf(nested, isPlainSchema) : undefined;
      const kind = name !== undefined ? toNameKind(name, toSchema(nested[name])) : isObject ? null : (isWord && above.length > 0 && typeOf(schema) === "string" ? toNameKind : toFieldKind)(key, schema);
      if (!kind) continue;
      const short = key.replace(/_(label|name)$/, "");
      const path = keys.join(".");
      // The name of a card is called "Card". Each next name is longer, for when another field has the one before.
      const names = isWord && above.length > 0 ? [above.slice(-1), keys.slice(-2), keys] : [[short in properties ? short : key], keys.slice(-2), keys];
      found.push({ field: { path, ...kind, listed: eventChoice(service, path, true) !== null, ...(name !== undefined ? { named: true as const } : {}) }, names });
    }
  }
  walk(inner(payload.properties), []);
  const shown = found.slice(0, mostFields).map(({ field, names }) => ({ field, labels: names.map((keys) => toLabel(keys.flatMap(keyWords).join(" "))) }));
  // The CLI writes "From status" as "from-status", and takes a path too. So no name can read like another one or like another field's path.
  const written = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const used = new Set(shown.map(({ field }) => field.path));
  const isFree = (path: string, label: string) => written(label) !== "" && (written(label) === path || !used.has(written(label)));
  const isTwin = (level: number, label: string) => shown.filter(({ labels }) => written(labels[level]) === written(label)).length > 1;
  return shown.map(({ field, labels }) => {
    const label = labels.find((item, level) => isFree(field.path, item) && !isTwin(level, item)) ?? labels.find((item) => isFree(field.path, item)) ?? field.path;
    used.add(written(label));
    return { ...field, label };
  });
}

/** A number as JavaScript writes it. Null for what isn't one, or has more digits than JavaScript keeps. */
export function exactNumber(text: string): string | null {
  const number = Number(text);
  const digits = /[1-9](?:.*[1-9])?/.exec(text.split(/e/i)[0].replaceAll(".", ""))?.[0] ?? "";
  const isKept = Number.isFinite(number) && (number !== 0 || digits === "") && (digits.length <= 15 || String(number) === text.trim());
  return text.trim() !== "" && isKept ? String(number) : null;
}

type Reviver = (key: string, value: unknown, context: { source: string }) => unknown;
/** `JSON.parse`, but a number that JavaScript would round is what `keep` makes of its digits. */
const parse = (json: string, keep: (digits: string) => unknown): unknown =>
  JSON.parse(json, ((_, value, { source }) => (typeof value === "number" && exactNumber(source) === null ? keep(source) : value)) as Reviver as (key: string, value: unknown) => unknown);
/** Any JSON to read. A number with too many digits is a text. */
export const readExact = (json: string) => parse(json, (digits) => digits);
/** An event's data to read, by `readExact`. */
export const readData = (json: string): Fields => fields(readExact(json));
/** An event's data to write again with `JSON.stringify`, which gives each number the digits it had. */
export const rawData = (json: string): Fields => fields(parse(json, (JSON as typeof JSON & { rawJSON(digits: string): unknown }).rawJSON));

/** A plain value as text, or the name of an object. Empty for what has neither. */
function toText(item: unknown): string[] {
  const plain = typeof item === "object" && item !== null ? inner(item)[nameOf(inner(item), isPlainData) ?? ""] : item;
  return typeof plain === "string" || typeof plain === "number" || typeof plain === "boolean" ? [String(plain)] : [];
}

/** What the data says at a field's path, as text: one value, or several for a list. Null when it says nothing there. A number, or a yes or no, is never the name of an object or an item of a list. */
export function fieldValues(data: Fields, path: string, kind?: EventField["kind"]): string[] | null {
  let value: unknown = data;
  for (const key of path.split(".")) value = own(inner(value), key);
  if ((kind === "number" || kind === "boolean") && typeof value === "object") return null;
  if (kind === "number") return toText(value).flatMap((text) => (text.trim() === "" || Number.isNaN(Number(text)) ? [] : [exactNumber(text) ?? text]));
  if (Array.isArray(value)) return value.flatMap(toText);
  return toText(value).length > 0 ? toText(value) : null;
}

export type EventSettings = Record<string, string | number | boolean | string[]>;

/** The settings as Composio takes them, in one order. `problem` names the first that doesn't fit. */
export function checkSettings(event: Pick<CatalogEvent, "settings">, given: Record<string, unknown>): { settings: EventSettings } | { problem: string } {
  const settings: EventSettings = {};
  const unknown = Object.keys(given).find((name) => !event.settings.some((setting) => setting.name === name));
  if (unknown !== undefined) return { problem: `This event has no setting "${unknown}"` };
  for (const { name, label, kind, many, options, required } of [...event.settings].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (many) {
      // A text has them with commas, as the CLI takes them.
      const values: unknown = typeof given[name] === "string" ? given[name].split(",") : (given[name] ?? []);
      if (!Array.isArray(values) || values.some((value) => typeof value !== "string")) return { problem: `${label} has to be a list of texts` };
      // In one order, so automations that pick the same ones share the event.
      const picked = [...new Set((values as string[]).map((value) => value.trim()).filter(Boolean))].sort();
      if (picked.length === 0 && required) return { problem: `${label} is required` };
      if (picked.join().length > 500) return { problem: `${label} has to have at most 500 characters in all` };
      if (kind === "choice" && picked.some((value) => !options.includes(value))) return { problem: `${label} has to be some of: ${options.join(", ")}` };
      if (picked.length > 0) settings[name] = picked;
      continue;
    }
    const typed = typeof given[name] === "string" ? given[name].trim() : given[name];
    const linked = typeof typed === "string" ? idInLink(name, typed) : undefined;
    if (linked === null) return { problem: `${label} needs its ID. This link doesn’t show clearly which one that is.` };
    const value = linked ?? typed;
    if (typeof value === "object") return { problem: `${label} has to be one value` };
    if (value === undefined || value === "") {
      if (required) return { problem: `${label} is required` };
      continue;
    }
    if (kind === "boolean") {
      if (typeof value !== "boolean" && value !== "true" && value !== "false") return { problem: `${label} has to be true or false` };
      settings[name] = value === true || value === "true";
    } else if (kind === "number" || kind === "integer") {
      const number = Number(exactNumber(String(value)) ?? NaN);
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

/** `data` is JSON, with each number as the service wrote it. */
export type Delivery = { id: string; triggerId: string; accountId: string; slug: string; data: string };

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
    const payload = rawData(body);
    if (payload.type !== delivered) return null;
    const metadata = fields(payload.metadata);
    return { id, triggerId: text(metadata.trigger_id), accountId: text(metadata.connected_account_id), slug: text(metadata.trigger_slug), data: JSON.stringify(fields(payload.data)) };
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

/** The end of an event's name doesn't say what it is about: "created", "created or updated", "moved to board". */
const place = /_(to|from|in|out|on|at|for|between|matching|via)_.*/;
const verb = /_(update|change|sent|read|paid|found|won|lost|split|[a-z]+ed(_or_[a-z]+ed)?)$/;
const change = /_(update|updated|change|changed|modified|edited|moved|renamed)$/;
/** What an item only has, so "task status updated" is about the task. */
const trait = /_(status|state|stage|priority|assignee|due_date|time_estimate|name|title|description|details|properties|metadata|content|information|profile|tag|label)$/;
const idKeys = ["id", "gid", "sid", "uuid", "guid"];
const idEnd = /_(id|gid|sid|uuid|guid|key)$/;
const readId = (value: unknown) => (isPlainData(value) ? String(value) : null);
const idAt = (item: Fields, names: string[]) => names.flatMap((name) => Object.keys(item).filter((key) => joined(key) === name)).map((key) => readId(item[key])).find((id) => id !== null) ?? null;
/** The ID of the card that `item` is about: `card_id`, `card.id` or `card.card_id`. */
function namedId(item: Fields, name: string): string | null {
  const names = [...idKeys, "key"].map((key) => `${name}_${key}`);
  const nested = inner(item[Object.keys(item).find((key) => joined(key) === name) ?? ""]);
  return idAt(item, names) ?? idAt(nested, [...idKeys, "key", ...names]);
}

/** The name of an event up to its verb, and what it can be about, the best first: "private_team_issue", "team_issue", "issue". */
function aboutOf(slug: string) {
  const name = slug.toLowerCase().replace(/_trigger$/, "").replace(/(?<=ed)_event$/, "");
  const start = name.replace(place, "");
  const subject = start.replace(verb, "");
  // "Label added to card" is as much about the card. "Card moved to board" isn't about the board.
  return { name, isPair: start !== name && !change.test(start), subjects: [subject, ...(change.test(start) ? [subject.replace(trait, "")] : [])].flatMap((text) => text.split("_").map((_, index, words) => words.slice(index).join("_"))) };
}

/**
 * The item that an event is about, so an automation makes one task for it. Null when the data doesn't clearly say: a wrong ID, such as the
 * board's, would allow one task ever. What `settings` name is always the same, so it doesn't count (docs/specs/connectors.md#the-item-of-an-event).
 */
export function eventItemKey(service: string, slug: string, data: Fields, settings: EventSettings): string | null {
  if (extrasOf(service).noItem?.includes(slug)) return null;
  const { name, subjects } = aboutOf(slug);
  const plain = (name: string) => name.replaceAll("_", "");
  const chosen = Object.keys(settings).map(joined);
  // By the setting's name, as its value can be a short link or "me" for the ID, and issue 7 isn't project 7.
  const isWatched = (text: string | null) =>
    chosen.some((setting) => {
      const noun = plain(setting.replace(idEnd, ""));
      return text === null ? idEnd.test(setting) && subjects.some((subject) => plain(subject) === noun) : plain(text) === noun || plain(text.replace(trait, "")) === noun;
    });
  // Some services put `data` or `object` around what they say.
  for (let item = data, depth = 0; depth < 3; depth++) {
    const about = subjects.find((text) => namedId(item, text) !== null) ?? null;
    // "Label added to card" happens to the two together. A reply has its own ID next to the one of what it answers.
    const others = Object.keys(item).map((key) => joined(key).replace(idEnd, "")).filter((text) => `_${name}_reply_`.includes(`_${text}_`) && !`_${about}`.endsWith(`_${text}`));
    const found = about ? [about, ...[...new Set(others)].sort()].map((text) => ({ text, id: namedId(item, text) })) : [{ text: null, id: idAt(item, idKeys) }];
    if (found[0].id !== null) {
      const ids = found.flatMap(({ text, id }) => (id === null || isWatched(text) ? [] : [id]));
      const key = JSON.stringify(ids);
      return ids.length === 0 || key.length > 500 ? null : key;
    }
    item = inner(item.data ?? item.object);
  }
  return null;
}

/** A value that the data has, as text, and its path. */
type EventPart = { path: string; text: string };

/** What was there before, and who did it: neither is what the event is about. Only of what is deleted is there nothing else. */
const before = /^(previous|old)(_|$)/;
/** These never have a title. What they are on has one. */
const untitled = /_(comment|note|reply|message|update|response|submission)$/;
/** What a service puts around the fields of an item. A new name can be in `value`, and what a deleted item had in `previous_data`. */
const wrapper = /^((previous_)?data|object|fields|attributes|properties|value)$/;
const person = /(^|_)(user|creator|author|sender|owner|assignee|assigned_to|reporter|actor|member|committer|by)$/;

const anyId = /(^|_)(id|gid|sid|uuid|guid)(_|$)/;

type Place = { path: string; item: Fields };

/** The objects in one, those that the event is about first, then those in its name. Without who did it and what was there before, and no more than 3 deep. */
function placesIn(slug: string) {
  const { name, subjects, isPair } = aboutOf(slug);
  const isGone = /_(deleted|removed)$/.test(name);
  const isNamed = (key: string) => `_${name}_`.includes(`_${key}_`);
  // "check_item" is a checklist item too, after one with exactly the event's word.
  const rankOf = (key: string) => {
    const [exact, like] = isPair ? [-1, -1] : [subjects.indexOf(key), subjects.findIndex((subject) => key.endsWith(`_${subject}`))];
    return exact >= 0 ? exact : like >= 0 ? like + 0.5 : subjects.length + (isNamed(key) ? 0 : 1);
  };
  return (places: Place[]) => places.filter(({ path }) => path.split(".").length <= 3).flatMap(({ path, item }) => Object.entries(item).flatMap(([key, value]) => {
    const text = joined(key);
    const isLeftOut = (!isGone && before.test(text)) || (person.test(text) && !isNamed(text));
    return isLeftOut || typeof value !== "object" || value === null || Array.isArray(value) ? [] : [{ path: `${path}${key}.`, item: value as Fields, rank: rankOf(text) }];
  })).sort((a, b) => a.rank - b.rank);
}

/** The first of `names` that an object near the top of the data has. The closest one wins. */
function near(data: Fields, slug: string, names: string[], read: (value: unknown) => string | null): EventPart | null {
  const inside = placesIn(slug);
  let level: Place[] = [{ path: "", item: data }];
  for (let depth = 0; depth < 3; depth++) {
    for (const field of names) for (const { path, item } of level) {
      const text = read(item[field]);
      if (text !== null) return { path: path + field, text };
    }
    level = inside(level);
  }
  return null;
}

/**
 * The first of `names` that the event's item itself has. Null when it has none, as what stands around it, such as its board or its project, is another
 * thing (docs/specs/connectors.md#the-title-and-the-link).
 */
function ownPart(data: Fields, slug: string, names: string[], read: (value: unknown) => string | null): EventPart | null {
  const { subjects, isPair } = aboutOf(slug);
  const inside = placesIn(slug);
  const isWrapped = ({ path }: Place) => wrapper.test(path.split(".").at(-2) ?? "");
  const withWrapped = (place: Place): Place[] => [place, ...inside([place]).filter(isWrapped).flatMap(withWrapped)];
  /** `isOn`: this only says what the item is on, as a comment does. Undefined when the next one may be the item. */
  function search(start: Place, isOn: boolean, isItem: boolean): EventPart | null | undefined {
    const places = withWrapped(start);
    for (const { path, item } of places) for (const field of names) {
      const text = read(item[field]);
      if (text !== null) return { path: path + field, text };
    }
    // It has the field, and nothing in it. A comment's own link can be missing.
    if ((!isOn || isPair) && places.some(({ item }) => names.some((field) => item[field] === null || typeof item[field] === "string"))) return null;
    const others = inside(places).filter((place) => !isWrapped(place));
    const about = others.filter(({ rank }) => rank < subjects.length);
    const named = others.find(({ rank }) => rank === subjects.length);
    // Services have their own words for the item in its ID, such as "pulse_id". So with an ID of anything, no other object is surely the item.
    const hasId = places.some(({ item }) => Object.entries(item).some(([key, value]) => anyId.test(joined(key)) && readId(value) !== null));
    const next =
      // What a task, a share or a version without a title field is for.
      isItem ? others.filter(({ path }) => /\.(item|page)\.$/.test(path))
      : !isOn && about.length > 0 ? about.filter(({ rank }) => rank === about[0].rank)
      : !isOn && hasId ? []
      : [...about, ...(named ? [named] : isOn || others.length === 1 ? others.filter(({ rank }) => rank >= subjects.length) : [])];
    for (const place of next) {
      const isComment = isOn && place.rank < subjects.length;
      const found = search(place, isComment, isItem || (isOn ? !isComment : about.length > 0));
      if (found !== undefined) return found;
    }
    return undefined;
  }
  return search({ path: "", item: data }, isPair || untitled.test(`_${subjects[0]}`), false) ?? null;
}

const readLine = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value : null);
const readLink = (value: unknown) => (typeof value === "string" && /^https:\/\/\S+$/.test(value) ? value : null);
const readNumber = (value: unknown) => readLine(typeof value === "number" ? String(value) : value);
const readName = (value: unknown) => readLine(toText(value)[0]);
const oneLine = (part: EventPart | null) => part && { ...part, text: part.text.replace(/\s+/g, " ").trim() };

const numbers = ["identifier", "key", "ticket_number"];

/** At most `max` characters, and no half of an emoji. */
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max).replace(/[\ud800-\udbff]$/, "")}…` : text);

export type EventPartName = "title" | "description" | "link" | "author" | "number";

/** What an event is about, by the field names that services use. Null for what none fits. Where outsiders write, a link could be one of theirs. */
export function eventParts(service: string, slug: string, data: Fields): Record<EventPartName, EventPart | null> {
  // "sheet_name" is the sheet's own.
  const named = aboutOf(slug).subjects.flatMap((subject) => [`${subject}_title`, `${subject}_name`]);
  const link = readsOutsiders(service) ? null : ownPart(data, slug, ["url", "html_url", "web_url", "permalink", "web_view_link", "webViewLink", "webuiLink", "link", "short_url"], readLink);
  return {
    title: oneLine(ownPart(data, slug, ["title", "name", "subject", "summary", "file_name", "display_name", "topic", "document_title", ...named], readLine)),
    description: near(data, slug, ["description", "desc", "body", "text", "content", "message", "message_text", "comment", "note", "snippet", "preview"], readLine),
    link: link && link.text.length <= 2000 ? link : null,
    author: oneLine(near(data, slug, ["creator", "author", "sender", "created_by", "reporter", "from"], readName)),
    number: oneLine(near(data, slug, numbers, readNumber)),
  };
}

/** What to call the item, and its link. Null when the data has none. */
export function eventTitle(service: string, slug: string, data: Fields): { title: string | null; url: string | null } {
  const { title, link } = eventParts(service, slug, data);
  // A plain number says too little in front of a title.
  const number = oneLine(near(data, slug, numbers, readLine));
  const found = [number?.text, title?.text].filter(Boolean).join(" ");
  return { title: found ? (found.length > 200 ? cut(found, 199) : found) : null, url: link?.text ?? null };
}

const longestText = 8_000;
const longest = 30_000;

/** The data as lines, without what is empty. `margin` is in front of each, for data that isn't Convoy's. Every line of a long text is indented too, so none looks like one of Convoy's own. */
export function eventLines(data: Fields, margin = "  "): string {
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
      const parts = cut(whole, longestText).split(/\r\n|[\n\r\u2028\u2029]/);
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
  for (const [key, item] of Object.entries(data)) write(`${key.replace(/\s+/g, " ")}:`, item, margin, 0);
  if (size > longest) lines.push(`${margin}… The rest was too long and is left out.`);
  return lines.join("\n");
}
