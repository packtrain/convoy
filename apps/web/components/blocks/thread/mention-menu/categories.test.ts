import { expect, test, vi } from "vitest";
import { RESOURCE_MENTION_KINDS } from "@/lib/threads/constants";
import { serializeResourceMention, splitMentionLinks } from "@/lib/threads/mention-links";
import { getModelMentions } from "@/lib/threads/model-mentions";
import { buildSkillComposerItems } from "@/lib/slash-commands/composer";
import type { Id } from "@/convex/_generated/dataModel";
import type { ResourceMentions } from "../resource-mentions";
import { MENTION_CATEGORIES, buildMentionMenu, mentionSearch, parseMentionQuery, type MentionSources } from "./categories";

const agents = (count: number): Exclude<ResourceMentions["items"]["agent"], Error | null | undefined> => Array.from({ length: count }, (_, index) => ({ kind: "agent", id: `a${index}`, label: `Agent ${index}` }));
const sources = (overrides: Partial<MentionSources> = {}): MentionSources => ({ attachments: [], artifacts: null, files: null, models: getModelMentions(), resources: null, skills: null, ...overrides });
const sectionKeys = (menu: ReturnType<typeof buildMentionMenu>) => menu?.sections.map((section) => section.key);

test.each([
  ["agent", "agent", "a"],
  ["model", "model", "m"],
  ["file", "file", "f"],
  ["attachment", "attachment", "att"],
  ["artifact", "artifact", "art"],
  ["workflow", "workflow", "w"],
  ["automation", "automation", "au"],
  ["person", "person", "p"],
  ["skill", "skill", "s"],
])("both %s prefixes open only that category, with or without a query", (key, prefix, alias) => {
  for (const token of [`${prefix}:`, `${alias}:`, `${alias.toUpperCase()}:x`]) {
    expect(parseMentionQuery(token)).toMatchObject({ category: { key }, query: token.endsWith("x") ? "x" : "" });
    expect(sectionKeys(buildMentionMenu(sources(), token))).toEqual([key]);
  }
});

test("a path, an unknown prefix and a bare name stay a mixed search", () => {
  for (const token of ["agent/review.ts", "foo:bar", ":m", "claude", ""]) {
    expect(parseMentionQuery(token)).toEqual({ category: null, query: token });
    expect(mentionSearch(token).queryFor("file")).toBe(token);
  }
  expect(mentionSearch("m:claude").queryFor("file")).toBeNull();
  expect(buildMentionMenu(sources({ models: [] }), "agent/review.ts")).toBeNull();
});

test("suggests the categories a token could mean, ahead of results", () => {
  const first = (text: string) => buildMentionMenu(sources({ models: [] }), text)?.sections[0].rows.map((row) => row.key);
  expect(first("a")).toEqual(["category:agent", "category:attachment", "category:artifact", "category:automation"]);
  expect(first("MODELS")).toEqual(["category:model"]);
  expect(first("peo")).toEqual(["category:person"]);
  expect(first("s")).toEqual(["category:skill"]);
  // Nothing is suggested before the first letter.
  expect(first("")).toBeUndefined();
});

test("caps a resource list only while it shares the menu", () => {
  const resources = { items: { agent: agents(12), workflow: null, automation: undefined, person: null }, setScope: vi.fn() };
  const mixed = buildMentionMenu(sources({ models: [], resources }), "");
  expect(sectionKeys(mixed)).toEqual(["agent", "automation"]);
  expect(mixed?.sections[0].rows).toHaveLength(8);
  expect(mixed?.sections[1].note).toEqual({ text: "Loading automations…", searching: true });
  expect(buildMentionMenu(sources({ resources }), "a:")?.sections[0].rows).toHaveLength(12);
  // CR round 1: a list that failed says so, and nothing else breaks.
  const failed = { ...resources, items: { ...resources.items, automation: new Error("read limit") } };
  expect(buildMentionMenu(sources({ models: [], resources: failed }), "")?.sections.map((section) => section.note?.text)).toEqual([undefined, "Couldn't load automations"]);
});

// OS-3441. Closest: the cap test above, whose lists come from a query of their own.
test("skills match by name only, and share the resource lists' cap and notes", () => {
  const items = buildSkillComposerItems([...Array(10).keys()].map((index) => ({ _id: `s${index}` as Id<"skills">, name: `pdf-${index}`, description: "Fill forms" })));
  const rows = (text: string) => buildMentionMenu(sources({ models: [], skills: { items } }), text)?.sections.flatMap((section) => section.rows.map((row) => row.key)) ?? [];
  expect(rows("pdf")).toHaveLength(8);
  expect(rows("s:pdf")).toHaveLength(10);
  expect(rows("S:PDF-3")).toEqual(["skill:s3"]);
  // The `/` menu's scope prefix ("skill:") is no part of the name.
  expect(rows("kill")).toEqual([]);
  const note = (skills: MentionSources["skills"]) => buildMentionMenu(sources({ skills }), "s:")?.sections[0].note?.text;
  expect([note({ items: undefined }), note({ items: [] }), note(null)]).toEqual(["Loading skills…", "No skills found", "Open a project to mention its skills"]);
});

// OS-3441 CR round 1. Closest: the skill test above, whose names all start with the query.
test("names that start with the query lead, and a match inside a word needs the category's own filter", () => {
  const people = ["Andrew Stone", "Carla de Resende", "Re", "Rea Kim", "Élodie-Rémi"].map((label, index) => ({ kind: "person" as const, id: `p${index}`, label }));
  const resources = { items: { agent: null, person: people, workflow: null, automation: null }, setScope: vi.fn() };
  const keys = (text: string) => buildMentionMenu(sources({ models: [], resources }), text)?.sections.flatMap((section) => section.rows.map((row) => row.key));
  expect(keys("re")).toEqual(["person:p2", "person:p3", "person:p1"]);
  expect(keys("p:re")).toEqual(["person:p2", "person:p3", "person:p1", "person:p0"]);
  expect(keys("ré")).toEqual(["person:p4"]);
  expect(keys("p:")).toEqual(people.map(({ id }) => `person:${id}`));
});

// CR round 1: what a kind added to the list still needs, checked for each.
test.each(RESOURCE_MENTION_KINDS)("%s has a filter, a source and a link that reads back", (kind) => {
  const mention = { kind, id: "abc1", label: "Thing" };
  const items = { agent: null, workflow: null, automation: null, person: null, [kind]: [mention] };
  const row = buildMentionMenu(sources({ resources: { items, setScope: vi.fn() } }), `${kind}:thing`)?.sections[0].rows[0];
  expect(MENTION_CATEGORIES.filter((category) => category.key === kind)).toHaveLength(1);
  expect(row?.pick.type === "insert" && row.pick.node()).toEqual({ type: "resourceMention", attrs: mention });
  expect(splitMentionLinks(serializeResourceMention(mention))).toEqual([{ type: "resource", mention }]);
});
