import type { CatalogTool } from "./catalog.ts";
import { eventExtras } from "./event-extras.ts";
import { idWords, inner, isIdName, joined, keyWords, nameOf, nounOf, plainText, toSchema, typeOf, type EventSetting } from "./events.ts";
import type { Fields } from "./gateway.ts";
import type { Resource } from "./index.ts";

// Finds the service's own tool that lists what a setting can be: `board_id` can be what "list boards" answers (docs/specs/connectors.md#the-values-of-a-setting).

/** The tool, and what it takes: a fixed `value`, or what was chosen for another `setting`. */
export type SettingList = { tool: string; inputs: { name: string; value?: string | number; setting?: string }[] };
/** The settings that have to be chosen first. */
export const parentsOf = (list?: SettingList | null) => (list?.inputs ?? []).flatMap(({ setting }) => setting ?? []);
/**
 * The settings that say where this one is, as a list is on a board: after a change of theirs its value means something else. Only what is certain counts:
 * what its list is read with, and by the name a sheet's spreadsheet or a space's workspace, as nothing may list those.
 */
export function belongsTo({ name, listTool }: Chosen, settings: Chosen[]): string[] {
  const noun = (setting: string) => (isIdName(setting) ? nounOf(setting).at(-1)! : "");
  const isIn = (other: string) => noun(name) !== "" && noun(other) !== noun(name) && noun(other).endsWith(noun(name));
  return listTool ? parentsOf(listTool) : settings.flatMap((other) => (isIn(other.name) ? [other.name] : []));
}
type Chosen = Pick<EventSetting, "name" | "listTool">;
type ListTool = Pick<CatalogTool, "slug" | "description" | "effect" | "paid" | "deprecated" | "input"> & { listsIds: boolean };

const isId = (key: string) => idWords.has(joined(key));

/** Words in a tool's name that say nothing about what it lists. */
const filler = new Set("list get find search fetch retrieve query all many multiple info by me my the of for in a id user member members accessible authorized available visible".split(" "));
/** Right after the noun these are what it lists: "groups members" are members. */
const people = /^(users?|members?)$/;
/** A tool with one of these only reads too, but not what there is to choose from. */
const isOther = (word: string) => /^(archived?|deleted|trashed|changes?|delta|count|batch|export|download)$/.test(word);
const plural = (word: string) => (/[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : /(s|x|ch|sh)$/.test(word) ? `${word}es` : `${word}s`);
const pageSize = /^(limit|count|size|top|first|page_size|per_page|max_results)$/;
const largestPage = 250;

/** The words before, between and `after` each run of them that spells `wanted`, such as "task lists" for "tasklists". Null when there is none. */
function without(words: string[], wanted: string): { rest: string[]; after: string[] } | null {
  for (let start = 0; start < words.length; start++)
    for (let end = start + 1; end <= Math.min(words.length, start + 3); end++)
      if (words.slice(start, end).join("") === wanted) {
        const after = words.slice(end);
        const next = without(after, wanted) ?? { rest: after, after };
        return { rest: [...words.slice(0, start), ...next.rest], after: next.after };
      }
  return null;
}

/** Whether a tool's answer can have a list of things with IDs, by its schema. One that leaves its lists open may. */
export function listsIds(output: unknown): boolean {
  const schema = inner(output);
  if (Object.keys(schema).length === 0) return true;
  const shapes = inner(schema.$defs);
  const seen = new Set<string>();
  const visit = (value: unknown, isRow: boolean): boolean => {
    const { $ref: ref } = inner(value);
    if (typeof ref === "string") {
      const key = `${ref} ${isRow}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return visit(shapes[ref.split("/").at(-1)!], isRow);
    }
    const node = toSchema(value);
    if (node.$ref && node !== value) return visit({ $ref: node.$ref }, isRow);
    if (typeOf(node) === "array") return Object.keys(inner(node.items)).length === 0 || visit(node.items, true);
    if (typeOf(node) !== "object" && !node.properties) return false;
    const properties = inner(node.properties);
    if (Object.keys(properties).length === 0) return true;
    return (isRow && Object.keys(properties).some(isId)) || Object.values(properties).some((item) => visit(item, isRow));
  };
  return visit(schema, false);
}

/** The best input to ask for a large page with: one that says how large it can be. */
function toPageSize(properties: Fields) {
  const sizes = Object.entries(properties).filter(([name, schema]) => pageSize.test(joined(name)) && ["integer", "number"].includes(String(typeOf(toSchema(schema)))));
  const maximum = ([, schema]: (typeof sizes)[number]) => Number(toSchema(schema).maximum) || 0;
  const [best] = sizes.sort((a, b) => maximum(b) - maximum(a));
  return best ? [{ name: best[0], value: Math.min(maximum(best) || 100, largestPage) }] : [];
}

/** How to list what a setting can be. Null when it takes no ID, or when no tool of the service clearly lists them. */
export function findList(service: string, { name }: Pick<EventSetting, "name">, settings: Pick<EventSetting, "name" | "required">[], tools: ListTool[]): SettingList | null {
  const known = Object.hasOwn(eventExtras, service) ? eventExtras[service].lists : undefined;
  if (known && Object.hasOwn(known, name)) return known[name];
  if (!isIdName(name)) return null;
  const noun = nounOf(name);
  const own = keyWords(service);
  // Only a required one surely has a value.
  const chosen = new Map(settings.filter((other) => other.required && other.name !== name && isIdName(other.name)).map((other) => [nounOf(other.name).join(""), other.name]));
  const found = tools.flatMap((tool) => {
    if (tool.effect !== "read" || tool.paid || tool.deprecated || !tool.listsIds || /\bone (is )?required\b/i.test(tool.description)) return [];
    const words = keyWords(tool.slug).slice(own.length);
    const exact = without(words, plural(noun.join("")));
    const named = exact ?? without(words, plural(noun.at(-1)!));
    if (!named || words.some(isOther)) return [];
    const properties = inner(tool.input.properties);
    const inputs: SettingList["inputs"] = [];
    for (const input of Array.isArray(tool.input.required) ? tool.input.required.map(String) : []) {
      const about = nounOf(input).join("");
      const setting = chosen.get(about);
      if (setting) inputs.push({ name: input, setting });
      // For services where a person can call themselves that.
      else if (/^(user|member)$/.test(about) && /(["'`])me\1/.test(`${inner(properties[input]).description ?? ""} ${tool.description}`)) inputs.push({ name: input, value: "me" });
      else return [];
    }
    const said = new Set(inputs.flatMap((input) => nounOf(input.name)).flatMap((word) => [word, plural(word)]));
    const extra = (words: string[]) => words.filter((word) => !filler.has(word) && !said.has(word) && !own.includes(word)).length;
    const given = inputs.filter(({ setting }) => setting).length;
    // "Shared drives" are drives. "Users settings" are no users.
    if (extra(named.rest) > 1 || extra(named.after) > 0 || people.test(named.after[0] ?? "")) return [];
    return [{ list: { tool: tool.slug, inputs: [...inputs, ...toPageSize(properties)] }, rank: [-given, extra(named.rest), exact ? 0 : 1, named.rest.length, tool.slug.length] }];
  });
  found.sort((a, b) => a.rank.map((value, index) => value - b.rank[index]).find((difference) => difference !== 0) ?? (a.list.tool < b.list.tool ? -1 : 1));
  return found[0]?.list ?? null;
}

const isOver = (key: string) => /^(is_)?(closed|archived|deleted|trashed|hidden)$/.test(joined(key));
/** What a thing is called: its own name, never that of something next to it. Some services have another word for it, and YouTube keeps it in "snippet". */
function toName(row: Fields, noun: string): string | null {
  const own = (item: Fields) => plainText(item[nameOf(item, (value) => plainText(value) !== null) ?? ""]);
  const other = () => Object.keys(row).filter((key) => [`${noun}_name`, "topic", "verified_name"].includes(joined(key))).map((key) => plainText(row[key])).find((name) => name !== null);
  return own(row) ?? other() ?? own(inner(row.snippet));
}

/** Monday's groups are in `raw_response.data.boards[].groups[]`. */
const deepest = 8;
/** A key that says only that a list follows, and not of what. */
const container = /^(|items?|data|values?|results?|rows|records|entries|nodes|edges|list|content|response(_data)?)$/;

/**
 * The things in an answer that a setting can be, without those that are closed or deleted. They are in the list that the setting's name says, or else in the
 * only one outside another list's rows. Null when that isn't clear, so nobody gets a real name of the wrong thing.
 */
export function readRows(answer: unknown, setting: string): Resource[] | null {
  const noun = nounOf(setting);
  const isExact = (key: string) => keyWords(key).join("") === plural(noun.join(""));
  const isNamed = (key: string) => isExact(key) || keyWords(key).at(-1) === plural(noun.at(-1)!);
  const idKeys = [...keyWords(setting).filter((word) => idWords.has(word)), ...idWords];
  const idOf = (row: Fields) => idKeys.flatMap((word) => Object.keys(row).filter((key) => joined(key) === word)).map((key) => plainText(row[key])).find((id) => id !== null) ?? null;
  const hasIds = (list: unknown[]) => list.some((row) => idOf(inner(row)) !== null);
  const toRows = (list: unknown[]) => {
    const open = list.map(inner).filter((row) => !Object.entries(row).some(([key, value]) => isOver(key) && value === true));
    const rows = open.flatMap((row) => {
      const id = idOf(row);
      return id === null || id.length > 500 ? [] : [[id, { id, name: (toName(row, noun.at(-1)!) ?? id).slice(0, 200) }] as const];
    });
    return [...new Map(rows).values()].slice(0, largestPage);
  };
  let level = [{ key: "", value: answer, inList: false, inRows: false, inFound: false }];
  let lists: (Omit<(typeof level)[number], "value"> & { value: unknown[]; depth: number })[] = [];
  for (let depth = 0; depth < deepest; depth++) {
    lists = lists.concat(level.flatMap((item) => (Array.isArray(item.value) ? [{ ...item, value: item.value as unknown[], depth }] : [])));
    level = level.flatMap(({ key, value, inList, inRows, inFound }) => {
      if (!Array.isArray(value)) return Object.entries(inner(value)).map(([name, item]) => ({ key: name, value: item, inList, inRows, inFound }));
      // Under "value" the rows are probably what was asked for. Under "boards" the groups may still come.
      const isRows = hasIds(value);
      return value.map((item: unknown) => ({ key: "", value: item, inList: true, inRows: inRows || isRows, inFound: inFound || (isRows && container.test(joined(key))) }));
    });
  }
  // Inside rows that could be it already, only the exact name counts, and then nothing says which of the two it is.
  const exact = lists.filter(({ key }) => isExact(key));
  const named = exact.length > 0 ? exact : lists.filter(({ key, inFound }) => !inFound && isNamed(key));
  if (named.length > 0) {
    // A group can have groups of its own.
    const first = named.filter(({ depth }) => depth === named[0].depth);
    const rows = first.flatMap(({ value }) => value);
    return first.some(({ inFound }) => inFound) || (rows.length > 0 && !hasIds(rows)) ? null : toRows(rows);
  }
  const others = lists.filter(({ value, inList, inRows }) => !inRows && (value.length === 0 ? !inList : hasIds(value)));
  const plain = others.filter(({ key }) => container.test(joined(key)));
  const full = others.filter(({ value }) => value.length > 0);
  const [found, second] = plain.length > 0 ? plain : full.length > 0 ? full : others.slice(0, 1);
  return found && !second ? toRows(found.value) : null;
}
