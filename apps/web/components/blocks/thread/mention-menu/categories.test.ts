import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { RESOURCE_MENTION_KINDS } from "@/lib/threads/constants";
import { serializeResourceMention, splitMentionLinks } from "@/lib/threads/mention-links";
import { getModelMentions } from "@/lib/threads/model-mentions";
import { buildSkillComposerItems } from "@/lib/slash-commands/composer";
import type { Id } from "@/convex/_generated/dataModel";
import type { ResourceMentions } from "../resource-mentions";
import { MENTION_CATEGORIES, buildMentionMenu, mentionSearch, parseMentionQuery, type MentionSources } from "./categories";
import type { ThreadSettingControls } from "./settings";

const agents = (count: number): Exclude<ResourceMentions["items"]["agent"], Error | null | undefined> => Array.from({ length: count }, (_, index) => ({ kind: "agent", id: `a${index}`, label: `Agent ${index}` }));
const sources = (overrides: Partial<MentionSources> = {}): MentionSources => ({ attachments: [], acceptsFiles: false, artifacts: null, files: null, models: getModelMentions(), resources: null, skills: null, settings: null, ...overrides });
const sectionKeys = (menu: ReturnType<typeof buildMentionMenu>) => menu?.sections.map((section) => section.key);

test.each([
  ["agent", "agent", "a"],
  ["model", "model", "m"],
  ["file", "file", "f"],
  ["attachment", "attachment", "att"],
  ["artifact", "artifact", "art"],
  ["workflow", "workflow", "w"],
  ["automation", "automation", "au"],
  ["list", "list", "l"],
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
    expect(parseMentionQuery(token)).toEqual({ trigger: "@", category: null, query: token });
    expect(mentionSearch(token).queryFor("file")).toBe(token);
  }
  expect(mentionSearch("m:claude").queryFor("file")).toBeNull();
  expect(buildMentionMenu(sources({ models: [] }), "agent/review.ts")).toBeNull();
});

test("suggests the categories a token could mean, ahead of results", () => {
  const artifacts = { items: [], status: null, setQuery: vi.fn(), select: vi.fn() };
  const first = (text: string) => buildMentionMenu(sources({ models: [], artifacts, acceptsFiles: true }), text)?.sections[0].rows.map((row) => row.key);
  expect(first("a")).toEqual(["category:agent", "category:attachment", "category:artifact", "category:automation"]);
  expect(first("MODELS")).toEqual(["category:model"]);
  expect(first("peo")).toEqual(["category:person"]);
  expect(first("s")).toEqual(["category:skill"]);
  // Nothing is suggested before the first letter.
  expect(first("")).toBeUndefined();
});

// OS-3441. Closest: the test above, whose suggestion rows carry their own prefixes.
test("a section's heading says what opens it, alone and in the mixed list", () => {
  const shortcuts = (text: string) => buildMentionMenu(sources({ skills: { items: buildSkillComposerItems([{ _id: "s1" as Id<"skills">, name: "sql-review" }]) } }), text)?.sections.map(({ shortcut }) => shortcut);
  expect(shortcuts("skill:")).toEqual(["@s:"]);
  expect(shortcuts("s")).toEqual([undefined, "@s:", "@m:"]);
});

test("caps a resource list only while it shares the menu", () => {
  const resources = { items: { agent: agents(12), workflow: null, automation: undefined, person: null, list: null }, setScope: vi.fn() };
  const mixed = buildMentionMenu(sources({ models: [], resources }), "");
  expect(sectionKeys(mixed)).toEqual(["agent", "automation"]);
  expect(mixed?.sections[0].rows).toHaveLength(4);
  expect(buildMentionMenu(sources({ models: [], resources }), "agent")?.sections[1].rows).toHaveLength(8);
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
  expect([note({ items: undefined }), note({ items: [] }), note(null)]).toEqual(["Loading skills…", "No skills found", "Open a workspace to mention its skills"]);
});

// OS-3441 CR round 1. Closest: the skill test above, whose names all start with the query.
test("names that start with the query lead, and a match inside a word needs the category's own filter", () => {
  const people = ["Andrew Stone", "Carla de Resende", "Re", "Rea Kim", "Élodie-Rémi"].map((label, index) => ({ kind: "person" as const, id: `p${index}`, label }));
  const resources = { items: { agent: null, person: people, workflow: null, automation: null, list: null }, setScope: vi.fn() };
  const keys = (text: string) => buildMentionMenu(sources({ models: [], resources }), text)?.sections.flatMap((section) => section.rows.map((row) => row.key));
  expect(keys("re")).toEqual(["person:p2", "person:p3", "person:p1"]);
  expect(keys("p:re")).toEqual(["person:p2", "person:p3", "person:p1", "person:p0"]);
  expect(keys("ré")).toEqual(["person:p4"]);
  expect(keys("p:")).toEqual(people.map(({ id }) => `person:${id}`));
});

// CR round 1: what a kind added to the list still needs, checked for each.
test.each(RESOURCE_MENTION_KINDS)("%s has a filter, a source and a link that reads back", (kind) => {
  const mention = { kind, id: "abc1", label: "Thing" };
  const items = { agent: null, workflow: null, automation: null, person: null, list: null, [kind]: [mention] };
  const row = buildMentionMenu(sources({ resources: { items, setScope: vi.fn() } }), `${kind}:thing`)?.sections[0].rows[0];
  expect(MENTION_CATEGORIES.filter((category) => category.key === kind)).toHaveLength(1);
  expect(row?.pick.type === "insert" && row.pick.node()).toEqual({ type: "resourceMention", attrs: mention });
  expect(splitMentionLinks(serializeResourceMention(mention))).toEqual([{ type: "resource", mention }]);
});

// OS-3446. Closest: the tests above, whose rows only insert.
const controls = (overrides: Partial<ThreadSettingControls> = {}): ThreadSettingControls => {
  const runtime = { cliType: "claude-code" as const, cliModel: "opus-5-5", availableClis: undefined };
  return {
    agent: { agents: [{ _id: "a1", name: "Code Review", appearance: { color: "#888888" } }], value: undefined, onChange: vi.fn() },
    workflow: { value: null, onChange: vi.fn() },
    model: { ...runtime, onCliTypeChange: vi.fn(), onCliModelChange: vi.fn() },
    mode: { cliType: "claude-code", value: "agent", onChange: vi.fn() },
    effort: { ...runtime, value: undefined, onChange: vi.fn() },
    ...overrides,
  };
};
const workflowResources = { items: { agent: null, person: null, automation: null, workflow: [{ kind: "workflow" as const, id: "w1", label: "Review and fix" }], list: null }, setScope: vi.fn() };
const settingRows = (settings: ThreadSettingControls, text: string) =>
  buildMentionMenu(sources({ settings, resources: workflowResources }), text)?.sections.flatMap((section) => section.rows.filter((row) => row.pick.type === "set")) ?? [];
function setFirst(settings: ThreadSettingControls, text: string, prefix = "") {
  const pick = settingRows(settings, text).find((row) => row.key.startsWith(prefix))?.pick;
  if (pick?.type !== "set") throw new Error(`${text} found no setting`);
  pick.set(settings);
}

test.each([
  ["agent", ["@agent:", "@a:"]],
  ["workflow", ["@workflow:", "@w:"]],
  ["model", ["@model:", "@M:"]],
  ["mode", ["@mode:"]],
  ["effort", ["@effort:"]],
])("@@ prefixes of %s open only that setting", (key, tokens) => {
  for (const token of tokens) {
    expect(parseMentionQuery(token)).toMatchObject({ trigger: "@@", category: { key }, query: "" });
    expect(sectionKeys(buildMentionMenu(sources({ settings: controls(), resources: workflowResources }), token))).toEqual([key]);
  }
});

test("a mixed @@ search finds every kind of setting and nothing to mention", () => {
  expect(settingRows(controls(), "@review").map((row) => row.key)).toEqual(["workflow:w1", "agent:a1"]);
  const opus = settingRows(controls(), "@opus").map((row) => row.key);
  expect(opus.length).toBeGreaterThan(0);
  expect(opus.every((key) => key.startsWith("model:"))).toBe(true);
  // A match inside a word counts here: there is no file below to steal Enter from.
  expect(settingRows(controls(), "@eview")).toHaveLength(2);
  expect(mentionSearch("@review").queryFor("file")).toBeNull();
  const loading = { ...workflowResources, items: { ...workflowResources.items, workflow: undefined } };
  expect(buildMentionMenu(sources({ settings: controls(), resources: loading }), "@zzz")?.sections.map((section) => section.note?.text)).toContain("Loading workflows…");
  expect(buildMentionMenu(sources({ settings: controls({ workflow: null }) }), "@zzz")?.sections.map((section) => section.note?.text)).toEqual(["No settings found"]);
});

test("a setting the composer can't change has no filter or result, and its prefix says so", () => {
  const settings = controls({ agent: null, workflow: null });
  const menu = buildMentionMenu(sources({ settings, resources: workflowResources }), "@agent:code");
  expect(menu?.filters.map((filter) => filter.key)).toEqual(["model", "mode", "effort"]);
  expect(menu?.sections).toMatchObject([{ rows: [], note: { text: "This thread's agent can't be changed" } }]);
  expect(settingRows(settings, "@review")).toEqual([]);
  // Workflows are the only list `@@` reads itself.
  expect([mentionSearch("@", settings).scope, mentionSearch("@", controls()).scope, mentionSearch("@m:", controls()).scope]).toEqual([null, "workflow", null]);
  // Disabled controls: `@@` is plain text.
  expect(buildMentionMenu(sources(), "@agent:")).toBeNull();
});

test("picking calls the control's own handler, and the current value changes nothing", () => {
  const settings = controls({ agent: { ...controls().agent!, value: "a1" }, workflow: { value: { _id: "w1" as Id<"workflows">, name: "Review and fix" }, onChange: vi.fn() } });
  setFirst(settings, "@a:code");
  setFirst(settings, "@w:review");
  expect(settings.agent?.onChange).not.toHaveBeenCalled();
  expect(settings.workflow?.onChange).not.toHaveBeenCalled();
  setFirst(settings, "@a:no");
  setFirst(settings, "@w:no");
  setFirst(settings, "@mode:plan");
  setFirst(settings, "@effort:high");
  expect(settings.agent?.onChange).toHaveBeenCalledWith(undefined);
  expect(settings.workflow?.onChange).toHaveBeenCalledWith(null);
  expect(settings.mode?.onChange).toHaveBeenCalledWith("plan");
  expect(settings.effort?.onChange).toHaveBeenCalledWith("high");
});

test("a model switches the runtime first, keeps the runtime's key, and stays on a fixed runtime", () => {
  const calls: string[] = [];
  const model = { ...controls().model!, onCliTypeChange: (slug: string) => void calls.push(slug), onCliModelChange: (value: string) => void calls.push(value) };
  setFirst(controls({ model }), "@m:codex", "model:codex/");
  expect(calls[0]).toBe("codex");
  expect(calls).toHaveLength(2);

  const keyed = { ...model, cliModel: "opus-5-5@work", availableClis: [{ type: "claude-code", version: "2.1.0", keys: [{ name: "work", provider: "anthropic", auth: "api-key" }] }] as never };
  calls.length = 0;
  setFirst(controls({ model: keyed }), "@m:sonnet");
  expect(calls).toEqual([expect.stringMatching(/^sonnet.*@work$/)]);

  const fixed = settingRows(controls({ model: { ...model, onCliTypeChange: undefined } }), "@m:");
  expect(fixed.length).toBeGreaterThan(0);
  expect(fixed.every((row) => row.key.startsWith("model:claude-code/"))).toBe(true);
});

// CR OS-3446 round 1 #3. Closest: the mixed search above, where no two settings compete.
test("the best match leads a mixed @@ search, whatever setting it belongs to", () => {
  const agent = { ...controls().agent!, agents: [{ _id: "a1", name: "Release planner", appearance: { color: "#888888" } }] };
  expect(settingRows(controls({ agent }), "@plan").map((row) => row.key)).toEqual(["mode:plan", "agent:a1"]);
  // The same quality keeps the menu's order.
  expect(settingRows(controls({ agent: { ...agent, agents: [{ ...agent.agents[0], name: "Planner" }] } }), "@pla").map((row) => row.key)).toEqual(["agent:a1", "mode:plan"]);
  expect(sectionKeys(buildMentionMenu(sources({ settings: controls(), resources: workflowResources }), "@"))).toEqual(["agent", "workflow", "model", "mode", "effort"]);
  // A list that is loading could still hold the best match, so it holds Enter unless an exact one leads.
  const loading = { ...workflowResources, items: { ...workflowResources.items, workflow: undefined } };
  expect(sectionKeys(buildMentionMenu(sources({ settings: controls({ agent }), resources: loading }), "@pla"))).toEqual(["workflow", "mode", "agent"]);
});

// CR OS-3446 round 3 #1. Closest: the ranking above. "agent" is the value behind the full-access mode "Act".
test("a mode is found by the name it shows, so @@agent never leaves Plan", () => {
  const settings = (name: string) => controls({ agent: { ...controls().agent!, agents: [{ _id: "a1", name, appearance: { color: "#888888" } }] }, mode: { cliType: "claude-code", value: "plan", onChange: vi.fn() } });
  expect(settingRows(settings("Agent Smith"), "@agent").map((row) => row.key)).toEqual(["agent:a1", "agent:"]);
  // "No agent" matches; the mode doesn't.
  expect(settingRows(settings("Reviewer"), "@agent").map((row) => row.key)).toEqual(["agent:"]);
  expect(settingRows(settings("Reviewer"), "@act")[0].key).toBe("mode:agent");
  expect(settingRows(settings("Reviewer"), "@mode:act")[0].key).toBe("mode:agent");
});

// CR OS-3446 round 1 #4. Closest: the runtime switch above, where every runtime is offered.
test("models come only from runtimes the machine offers, unless the thread's runtime is fixed", () => {
  const model = { ...controls().model!, availableClis: [{ type: "codex", version: "0.150.0" }] as never };
  const runtimes = (settings: ThreadSettingControls) => new Set(settingRows(settings, "@m:").map((row) => row.key.split(/[:/]/)[1]));
  expect(runtimes(controls({ model }))).toEqual(new Set(["codex"]));
  expect(runtimes(controls({ model: { ...model, onCliTypeChange: undefined } }))).toEqual(new Set(["claude-code"]));
});

// CR OS-3446 round 1 #5. Closest: the runtime switch above, whose names are unique.
test("models two providers share say which provider they are from", () => {
  const models = ["openai/example", "openrouter/example"].map((slug) => ({ slug, name: "Example" }));
  const model = { ...controls().model!, cliType: "opencode" as const, cliModel: undefined, availableClis: [{ type: "opencode", version: "1.0.0", models }] as never };
  const rows = settingRows(controls({ model }), "@m:example");
  expect(rows.map((row) => row.key)).toEqual(["model:opencode/openai/example", "model:opencode/openrouter/example"]);
  expect(new Set(rows.map((row) => renderToStaticMarkup(row.content).replace(/<[^>]+>/g, " "))).size).toBe(2);
  setFirst(controls({ model }), "@m:example", "model:opencode/openrouter");
  expect(model.onCliModelChange).toHaveBeenCalledExactlyOnceWith("openrouter/example");
});

// CR OS-3446 round 1 #7. Closest: the unavailable setting above, whose control is missing.
test("a workflow list nobody reads isn't loading, and the workflow can still be cleared", () => {
  const workflow = { value: { _id: "w1" as Id<"workflows">, name: "Review" }, onChange: vi.fn() };
  const menu = (value: typeof workflow.value | null) => buildMentionMenu(sources({ settings: controls({ workflow: { ...workflow, value } }) }), "@w:");
  expect(menu(null)?.sections[0].note).toEqual({ text: "No workflows found", searching: false });
  setFirst(controls({ workflow }), "@w:no");
  expect(workflow.onChange).toHaveBeenCalledExactlyOnceWith(null);
});

const person = (label: string, index = 0) => ({ kind: "person" as const, id: `p${index}`, label });
const people = (...labels: string[]) => ({ items: { agent: null, person: labels.map(person), workflow: null, automation: null, list: null }, setScope: vi.fn() });
const artifactSource = (status: "searching" | "done" = "done") => ({ items: [], status, setQuery: vi.fn(), select: vi.fn() });
const online = { isOnline: true, isLoading: false, paths: [] };
const notes = (menu: ReturnType<typeof buildMentionMenu>) => menu?.sections.map((section) => section.note?.text);

// UXR OS-3440 round 1. Closest: the ranking test above, whose queries are one word.
test("a filtered search takes a second word while it matches, then lets go of the message", () => {
  const resources = people("Maria Santos", "Mark Stone");
  const menu = (text: string) => buildMentionMenu(sources({ resources, settings: controls() }), text);
  expect(menu("p:maria s")?.sections[0].rows.map((row) => row.key)).toEqual(["person:p0"]);
  expect(menu("@m:opus 5.6")?.sections[0].rows.length).toBeGreaterThan(0);
  expect(menu("p:maria santos please")).toBeNull();
  // One word that finds nothing says so.
  expect(notes(menu("p:zzz"))).toEqual(["No people found"]);
  // An answer on its way keeps the menu.
  expect(notes(buildMentionMenu(sources({ artifacts: artifactSource("searching") }), "art:release plan"))).toEqual(["Searching artifacts…"]);
});

// UXR OS-3440 round 1. Closest: the @@ test above, which already says "No settings found".
test("a mixed search that finds nothing says so once, unless a list is still loading or failed", () => {
  const empty = { models: [], artifacts: artifactSource(), files: online };
  expect(notes(buildMentionMenu(sources(empty), "zzzz"))).toEqual(["No results found"]);
  expect(buildMentionMenu(sources(empty), "zzzz")?.sections[0].label).toBeUndefined();
  expect(notes(buildMentionMenu(sources({ ...empty, artifacts: artifactSource("searching") }), "zzzz"))).toContain("Searching artifacts…");
  const failed = { ...people(), items: { ...people().items, agent: new Error("read limit") } };
  expect(notes(buildMentionMenu(sources({ ...empty, resources: failed }), "zzzz"))).toContain("Couldn't load agents");
  // Nothing was searched: plain text.
  expect(buildMentionMenu(sources({ models: [] }), "zzzz")).toBeNull();
});

// UXR OS-3440 round 1. Closest: the cap test above, whose lists have a query or a filter.
test("a bare menu shows a few rows of each kind, the current value first", () => {
  const agent = { agents: agents(12).map(({ id, label }) => ({ _id: id, name: label, appearance: { color: "#888888" } })), value: "a9", onChange: vi.fn() };
  const menu = (text: string) => buildMentionMenu(sources({ settings: controls({ agent }), resources: workflowResources }), text);
  expect(menu("@")?.sections.every((section) => section.rows.length <= 4)).toBe(true);
  expect(menu("@")?.sections[0].rows[0]).toMatchObject({ key: "agent:a9", current: true });
  expect(menu("@a:")?.sections[0].rows).toHaveLength(13);
});

// UXR OS-3440 round 1. Closest: the unavailable setting above, which hides a `@@` filter.
test("a composer that takes no attachments or artifacts has no filter for them", () => {
  const keys = (overrides: Partial<MentionSources>) => buildMentionMenu(sources(overrides), "")?.filters.map((filter) => filter.key);
  expect(keys({})).not.toContain("artifact");
  expect(keys({})).not.toContain("attachment");
  expect(keys({ artifacts: artifactSource() })).toContain("artifact");
  // CR round 1: an edited message takes files but no artifacts.
  expect(keys({ acceptsFiles: true })).toContain("attachment");
  expect(notes(buildMentionMenu(sources({ acceptsFiles: true }), "att:"))).toEqual(["No attachments found"]);
  // Its prefix still says why.
  expect(notes(buildMentionMenu(sources(), "att:"))).toEqual(["This message can't take attachments"]);
  expect(notes(buildMentionMenu(sources(), "art:"))).toEqual(["This message can't take artifacts"]);
});

// UXR OS-3440 round 1. Closest: the mixed @@ search above, which reads keys only.
test("a setting's row names its action only where rows of different settings meet", () => {
  const html = (text: string) => settingRows(controls(), text).map((row) => renderToStaticMarkup(row.content)).join();
  expect(html("@review")).toContain("Set agent");
  for (const text of ["@", "@a:", "@mode:plan"]) expect(html(text)).not.toContain("Set ");
});
