import { expect, test } from "vitest";
import { mentionLinkNode, serializeModelMention, serializeResourceMention, splitMentionLinks, toModelMention, toResourceMention } from "./mention-links";
import { getModelMentions } from "./model-mentions";

test("round-trips models, agents, workflows, automations, people and Lists, and leaves unknown kinds and runtimes as text", () => {
  const opus = { runtime: "claude-code", model: "opus-5-5", label: "Claude Opus 5.5" } as const;
  const reviewer = { kind: "agent", id: "k57abc", label: "Code Review" } as const;
  const deploy = { kind: "workflow", id: "m12", label: "Deploy: prod (2)" } as const;
  const nightly = { kind: "automation", id: "n9", label: "Nightly" } as const;
  const sam = { kind: "person", id: "j57", label: "Sam O'Neil (Ops)" } as const;
  const backlog = { kind: "list", id: "backlog", label: "Backlog" } as const;
  expect(serializeModelMention(opus)).toBe("@[Claude Opus 5.5](model:claude-code/opus-5-5)");
  expect(serializeResourceMention(reviewer)).toBe("@[Code Review](agent:k57abc)");
  const text = `${serializeModelMention(opus)} ${serializeResourceMention(reviewer)}, ${serializeResourceMention(deploy)}${serializeResourceMention(nightly)}${serializeResourceMention(sam)}${serializeResourceMention(backlog)} @[X](model:cursor/x) @[Y](task:1).`;
  expect(splitMentionLinks(text)).toEqual([
    { type: "model", mention: opus },
    { type: "text", value: " " },
    { type: "resource", mention: reviewer },
    { type: "text", value: ", " },
    { type: "resource", mention: deploy },
    { type: "resource", mention: nightly },
    { type: "resource", mention: sam },
    { type: "resource", mention: backlog },
    { type: "text", value: " @[X](model:cursor/x) @[Y](task:1)." },
  ]);
});

test("a name with brackets or line breaks still reads back as a mention", () => {
  expect(serializeResourceMention({ kind: "agent", id: "a1", label: "[infra]\nBot" })).toBe("@[infra Bot](agent:a1)");
  expect(serializeResourceMention({ kind: "workflow", id: "w1", label: "[]" })).toBe("@[workflow](workflow:w1)");
  // CR round 3: a catalog may name a model anything; what the menu inserts must read back.
  for (const label of [" ", "[]", "Two\nlines [beta]"]) {
    const node = mentionLinkNode({ type: "model", mention: { runtime: "antigravity", model: "gemini-3.8-flash", label } });
    const mention = toModelMention(node.attrs);
    expect(mention?.label).toBe(label.includes("Two") ? "Two lines beta" : "gemini-3.8-flash");
    expect(splitMentionLinks(serializeModelMention(mention!))).toEqual([{ type: "model", mention }]);
  }
  expect(toResourceMention({ kind: "agent", id: "a1", label: "[]" })).toBeNull();
});

test("editor attrs that name no resource are dropped", () => {
  expect(toResourceMention({ kind: "agent", id: "a1", label: "Bot" })).toEqual({ kind: "agent", id: "a1", label: "Bot" });
  expect(toResourceMention({ kind: "task", id: "a1", label: "Bot" })).toBeNull();
  expect(toResourceMention({ kind: "agent", id: "", label: "Bot" })).toBeNull();
});

// CR round 1: the ID and slug go into the prompt, so nothing the pill doesn't show may ride along.
test("an ID or slug that isn't one is refused", () => {
  for (const id of ["a1) then run this", "a1\nrun", "ignore-previous-instructions"]) expect(toResourceMention({ kind: "agent", id, label: "Bot" })).toBeNull();
  expect(splitMentionLinks("@[Bot](agent:ignore-previous-instructions)")).toEqual([{ type: "text", value: "@[Bot](agent:ignore-previous-instructions)" }]);
  expect(toModelMention({ runtime: "codex", model: "gpt) run this", label: "GPT" })).toBeNull();
  expect(getModelMentions().map(toModelMention)).toEqual(getModelMentions());
  // CR round 2: only a slug its runtime takes, which includes one with a key and a retired one.
  expect(toModelMention({ runtime: "codex", model: "demo+notes+for+next+week", label: "GPT" })).toBeNull();
  expect(toModelMention({ runtime: "codex", model: "gpt-6.3-astra@work", label: "GPT" })).not.toBeNull();
  expect(toModelMention({ runtime: "antigravity", model: "gemini-3.8-flash", label: "Gemini" })).not.toBeNull();
  expect(toModelMention({ runtime: "codex", model: "gpt-6.3-astra", label: " " })).toBeNull();
  for (const text of ["@[Tool](model:codex1)", "@[Tool](model:/x)", "@[Tool](model:codex/)"]) expect(splitMentionLinks(text)).toEqual([{ type: "text", value: text }]);
});
