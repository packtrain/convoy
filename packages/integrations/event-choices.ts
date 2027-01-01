import type { CatalogTool } from "./catalog.ts";
import { eventExtras } from "./event-extras.ts";
import { idWords, inner, isIdName, joined, keyWords, nameOf, nounOf, plainText, toSchema, typeOf, type EventSetting } from "./events.ts";
import type { Fields } from "./gateway.ts";
import type { Resource } from "./index.ts";

// Finds the service's own tool that lists what a setting can be: `board_id` can be what "list boards" answers (docs/specs/connectors.md#the-values-of-a-setting).

/** The tool, and what it takes: a fixed `value`, or what was chosen for another `setting`. */
export type SettingList = { tool: string; inputs: { name: string; value?: string | number; setting?: string }[] };
type ListTool = Pick<CatalogTool, "slug" | "description" | "effect" | "paid" | "deprecated" | "input"> & { listsIds: boolean };

const isId = (key: string) => idWords.has(joined(key));

/** Words in a tool's name that say nothing about what it lists. */
const filler = new Set("list get find search fetch retrieve query all many multiple info by me my the of for in a id user member members accessible authorized available visible".split(" "));
/** A tool with one of these only reads too, but not what there is to choose from. */
const isOther = (word: string) => /^(archived?|deleted|trashed|changes?|delta|count|batch|export|download)$/.test(word);
const plural = (word: string) => (/[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : /(s|x|ch|sh)$/.test(word) ? `${word}es` : `${word}s`);
const pageSize = /^(limit|count|size|top|first|page_size|per_page|max_results)$/;
const largestPage = 250;

/** The words without each run of them that spells `wanted`, such as "task lists" for "tasklists". Null when there is none. */
function without(words: string[], wanted: string): string[] | null {
  for (let start = 0; start < words.length; start++)
    for (let end = start + 1; end <= Math.min(words.length, start + 3); end++)
      if (words.slice(start, end).join("") === wanted) {
        const rest = words.toSpliced(start, end - start);
        return without(rest, wanted) ?? rest;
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
    const rest = exact ?? without(words, plural(noun.at(-1)!));
    if (!rest || words.some(isOther)) return [];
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
    const extra = rest.filter((word) => !filler.has(word) && !said.has(word) && !own.includes(word)).length;
    const given = inputs.filter(({ setting }) => setting).length;
    return extra > 1 ? [] : [{ list: { tool: tool.slug, inputs: [...inputs, ...toPageSize(properties)] }, rank: [-given, extra, exact ? 0 : 1, rest.length, tool.slug.length] }];
  });
  found.sort((a, b) => a.rank.map((value, index) => value - b.rank[index]).find((difference) => difference !== 0) ?? 0);
  return found[0]?.list ?? null;
}

const isOver = (key: string) => /^(is_)?(closed|archived|deleted|trashed|hidden)$/.test(joined(key));
/** Who made it, or what it's in, has a name of its own. */
const isAside = (key: string) => /(^|_)(by|owner|creator|author|user|parent|workspace|team|organization)$/.test(joined(key));

/** The name of a thing, also where the service keeps it one level down or has its own word for it. */
function toName(row: Fields): string | null {
  const own = (item: Fields) => plainText(item[nameOf(item, (value) => plainText(value) !== null) ?? "topic"]);
  const nested = () => Object.entries(row).filter(([key]) => !isAside(key)).map(([, value]) => own(inner(value))).find((name) => name !== null);
  const other = () => Object.entries(row).filter(([key]) => /_name$/.test(joined(key)) && !isAside(joined(key).replace(/_name$/, ""))).map(([, value]) => plainText(value)).find((name) => name !== null);
  return own(row) ?? nested() ?? other() ?? null;
}

/** Monday's groups are in `raw_response.data.boards[].groups[]`. */
const deepest = 8;

/** The things in an answer, by the first list of them that have IDs, without those that are closed or deleted. Null when it has no list at all. */
export function readRows(answer: unknown): Resource[] | null {
  let level = [answer];
  let isEmpty = false;
  for (let depth = 0; depth < deepest; depth++) {
    for (const value of level) {
      if (!Array.isArray(value)) continue;
      const rows = value.map(inner).flatMap((row) => {
        const id = plainText(row[Object.keys(row).find(isId) ?? ""]);
        return id === null ? [] : [{ row, id }];
      });
      if (rows.length > 0) return rows.filter(({ row }) => !Object.entries(row).some(([key, value]) => isOver(key) && value === true)).map(({ row, id }) => ({ id, name: (toName(row) ?? id).slice(0, 200) }));
      isEmpty ||= value.length === 0;
    }
    level = level.flatMap((value) => (Array.isArray(value) ? value : Object.values(inner(value)))).filter((value) => typeof value === "object" && value !== null);
  }
  return isEmpty ? [] : null;
}
