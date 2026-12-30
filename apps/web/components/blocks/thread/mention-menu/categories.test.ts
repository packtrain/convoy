import { expect, test, vi } from "vitest";
import { RESOURCE_MENTION_KINDS } from "@/lib/threads/constants";
import { serializeResourceMention, splitMentionLinks } from "@/lib/threads/mention-links";
import { getModelMentions } from "@/lib/threads/model-mentions";
import type { ResourceMentions } from "../resource-mentions";
import { MENTION_CATEGORIES, buildMentionMenu, mentionSearch, parseMentionQuery, type MentionSources } from "./categories";

const agents = (count: number): Exclude<ResourceMentions["items"]["agent"], Error | null | undefined> => Array.from({ length: count }, (_, index) => ({ kind: "agent", id: `a${index}`, label: `Agent ${index}` }));
const sources = (overrides: Partial<MentionSources> = {}): MentionSources => ({ attachments: [], artifacts: null, files: null, models: getModelMentions(), resources: null, ...overrides });
const sectionKeys = (menu: ReturnType<typeof buildMentionMenu>) => menu?.sections.map((section) => section.key);

test.each([
  ["agent", "agent", "a"],
  ["model", "model", "m"],
  ["file", "file", "f"],
  ["attachment", "attachment", "att"],
  ["artifact", "artifact", "art"],
  ["workflow", "workflow", "w"],
  ["automation", "automation", "au"],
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
  // Nothing is suggested before the first letter.
  expect(first("")).toBeUndefined();
});

test("caps a resource list only while it shares the menu", () => {
  const resources = { items: { agent: agents(12), workflow: null, automation: undefined }, setScope: vi.fn() };
  const mixed = buildMentionMenu(sources({ models: [], resources }), "");
  expect(sectionKeys(mixed)).toEqual(["agent", "automation"]);
  expect(mixed?.sections[0].rows).toHaveLength(8);
  expect(mixed?.sections[1].note).toEqual({ text: "Loading automations…", searching: true });
  expect(buildMentionMenu(sources({ resources }), "a:")?.sections[0].rows).toHaveLength(12);
  // CR round 1: a list that failed says so, and nothing else breaks.
  const failed = { ...resources, items: { ...resources.items, automation: new Error("read limit") } };
  expect(buildMentionMenu(sources({ models: [], resources: failed }), "")?.sections.map((section) => section.note?.text)).toEqual([undefined, "Couldn't load automations"]);
});

// CR round 1: what a kind added to the list still needs, checked for each.
test.each(RESOURCE_MENTION_KINDS)("%s has a filter, a source and a link that reads back", (kind) => {
  const mention = { kind, id: "abc1", label: "Thing" };
  const items = { agent: null, workflow: null, automation: null, [kind]: [mention] };
  const row = buildMentionMenu(sources({ resources: { items, setScope: vi.fn() } }), `${kind}:thing`)?.sections[0].rows[0];
  expect(MENTION_CATEGORIES.filter((category) => category.key === kind)).toHaveLength(1);
  expect(row?.pick.type === "insert" && row.pick.node()).toEqual({ type: "resourceMention", attrs: mention });
  expect(splitMentionLinks(serializeResourceMention(mention))).toEqual([{ type: "resource", mention }]);
});
