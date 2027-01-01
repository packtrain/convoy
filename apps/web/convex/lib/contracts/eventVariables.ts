import { eventParts } from "@convoy/integrations";
import { TRIGGER_CATALOG, TRIGGER_FIELDS, type AutomationAbout, type AutomationTriggerKind } from "./automations";
import type { EventField, VariableSource } from "./integrations";

// An event's fields as variables, `{{event.title}}`, in an automation's texts (docs/specs/automations.md#variables).

/** What every event can have, under one name. */
const SHARED = { title: "Title", description: "Description", link: "Link", author: "Author", number: "Number", date: "Date", time: "Time" };
type SharedName = keyof typeof SHARED;

/**
 * One field that a text can name, without the `event.` in front. `own`: the service's own, whose name starts with `OWN_FIELD`.
 * `repeats`: a shared name says the same, so the menu leaves it out.
 */
export type EventVariable = { name: string; label: string; own: boolean; repeats?: true };

/** In front of a name that is a service's own. */
export const OWN_FIELD = "data.";

// `${{ … }}` is GitHub's. A name ends at the first brace or line break.
const variable = /(?<!\$)\{\{event\.([^\s{}](?:[^{}\r\n\u2028\u2029]{0,198}[^\s{}])?)\}\}/g;

export const variableText = (name: string) => `{{event.${name}}}`;

/** The title and description of a created task in the form, until someone writes others. They aren't stored: the run makes the task as it always did. */
export const TASK_TEXTS: Record<AutomationAbout, { title: string; description: string }> = {
  pull_request: { title: variableText("title"), description: "" },
  issue: { title: variableText("title"), description: `${variableText("link")}\n\n${variableText("description")}` },
  commit: { title: variableText("title"), description: "" },
  task: { title: variableText("title"), description: "" },
  connection_event: { title: variableText("title"), description: variableText("description") },
};

/** The text in order, with each variable as its name. */
export function splitVariables(text: string): (string | { name: string })[] {
  const parts: (string | { name: string })[] = [];
  let end = 0;
  for (const match of text.matchAll(variable)) {
    if (match.index > end) parts.push(text.slice(end, match.index));
    parts.push({ name: match[1] });
    end = match.index + match[0].length;
  }
  return end < text.length ? [...parts, text.slice(end)] : parts;
}

/** The names in the texts, each once. */
export const variableNames = (texts: readonly string[]) => [...new Set(texts.flatMap(splitVariables).flatMap((part) => (typeof part === "string" ? [] : [part.name])))];

/** A value of a field's kind. Every other kind is a text. */
const SAMPLES: Partial<Record<EventField["kind"], unknown>> = { number: 1, boolean: true, list: ["a"] };

/** An object's name under a key that is no shared name, so it counts for the object only. */
const NAMED_SAMPLE = { display_name: "a" };

/** The shared names that a service's event has: what `eventParts` finds in data with a value of its kind at every field's path. */
function sharedOfSource({ provider, event, fields }: VariableSource) {
  // Without a prototype, a field called `__proto__` is a field like any other.
  const sample: Record<string, unknown> = Object.create(null);
  for (const { path, kind, named } of fields) {
    const keys = path.split(".");
    let item = sample;
    for (const key of keys.slice(0, -1)) item = (typeof item[key] === "object" ? item[key] : (item[key] = Object.create(null))) as Record<string, unknown>;
    item[keys.at(-1)!] ??= named ? NAMED_SAMPLE : (SAMPLES[kind] ?? "https://a.test");
  }
  return eventParts(provider, event, sample);
}

/** The variables of a Trigger, in the menu's order. Without fields in the catalog, a connection's event offers every shared name. */
export function eventVariables(kind: AutomationTriggerKind, source?: VariableSource): EventVariable[] {
  const shared = (has: (name: SharedName) => boolean) => (Object.keys(SHARED) as SharedName[]).filter(has).map((name) => ({ name, label: SHARED[name], own: false }));
  if (kind !== "connection.event") {
    const own = TRIGGER_CATALOG[kind].fields.filter((name) => !Object.hasOwn(SHARED, name));
    // Nobody wrote the failed checks.
    return [...shared((name) => name !== "author" || kind !== "commit.checks_failed"), ...own.map((name) => ({ name, label: TRIGGER_FIELDS[name].label, own: false }))];
  }
  if (!source || source.fields.length === 0) return shared(() => true);
  const parts = sharedOfSource(source);
  const same = new Set(Object.values(parts).map((part) => part?.path));
  const own = source.fields.map(({ path, label }) => ({ name: OWN_FIELD + path, label, own: true, ...(same.has(path) ? { repeats: true as const } : {}) }));
  return [...shared((name) => name === "date" || name === "time" || parts[name] !== null || !!source.shared?.includes(name)), ...own.filter(({ name }) => variableNames([variableText(name)])[0] === name)];
}

/** The names that the Trigger doesn't have. A service's own can't be checked when its catalog has no fields. */
export function unknownVariables(names: readonly string[], variables: readonly EventVariable[], source?: VariableSource): string[] {
  const known = new Set(variables.map(({ name }) => name));
  return names.filter((name) => !known.has(name) && !(source?.fields.length === 0 && name.startsWith(OWN_FIELD)));
}

/** The variables that a typed `{{` query finds, by label or by name. */
export function matchVariables(variables: readonly EventVariable[], text: string): EventVariable[] {
  const query = text.trim().toLowerCase();
  const search = query.replace(/^event\.(data\.)?/, "");
  return variables.filter(
    ({ name, label, repeats }) => !repeats && (`event.${name}`.toLowerCase().startsWith(query) || label.toLowerCase().includes(search) || name.replace(OWN_FIELD, "").toLowerCase().includes(search))
  );
}

/** A text with the values in place, as plain text on one surface that can't style them. */
export const withValues = (text: string, values: readonly { name: string; value: string }[] = []) =>
  splitVariables(text).map((part) => (typeof part === "string" ? part : (values.find(({ name }) => name === part.name)?.value ?? `{${variableLabel(part.name)}}`))).join("");

/** What people read for a name. One that no list has is made from the name: "data.priority_label" is "Priority". */
export function variableLabel(name: string, variables: readonly EventVariable[] = []): string {
  const known = variables.find((item) => item.name === name)?.label;
  if (known !== undefined) return known;
  if (Object.hasOwn(SHARED, name)) return SHARED[name as SharedName];
  if (Object.hasOwn(TRIGGER_FIELDS, name)) return TRIGGER_FIELDS[name as keyof typeof TRIGGER_FIELDS].label;
  const words = (name.split(".").at(-1) || name).replace(/(?<=.)_(label|name)$/, "").replaceAll("_", " ").trim() || name;
  return words[0].toUpperCase() + words.slice(1);
}
