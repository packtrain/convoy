import { expect, test } from "vitest";
import type { AvailableCliInfo } from "@/lib/cli-runtime-ui/registry";
import {
  getModelMentionProvider,
  getModelMentions,
  matchModelMentions,
  serializeModelMention,
  splitModelMentions,
} from "./model-mentions";

const antigravity: AvailableCliInfo[] = [
  {
    type: "antigravity",
    version: "1.5.13",
    models: [
      { slug: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
      { slug: "claude-opus-5-5", name: "Claude Opus 5.5" },
    ],
  },
];

test("lists Claude Code and Codex models without the default slot, Antigravity only once advertised", () => {
  const offline = getModelMentions();
  expect(offline.some((m) => m.model === "default")).toBe(false);
  expect(offline).toContainEqual({ runtime: "claude-code", model: "opus-5-5", label: "Claude Opus 5.5" });
  expect(offline.some((m) => m.runtime === "codex")).toBe(true);
  expect(offline.some((m) => m.runtime === "antigravity")).toBe(false);
  expect(getModelMentions(antigravity)).toContainEqual({ runtime: "antigravity", model: "gemini-3.8-flash", label: "Gemini 3.8 Flash" });
});

test("matches the label and the runtime name", () => {
  const mentions = getModelMentions(antigravity);
  expect(matchModelMentions(mentions, "opus 5.5").map((m) => m.runtime)).toEqual(["claude-code", "antigravity"]);
  expect(matchModelMentions(mentions, "ANTIGRAV").length).toBe(2);
  expect(matchModelMentions(mentions, "CLAUDE").every((m) => m.runtime !== "codex")).toBe(true);
});

test("round-trips the markdown-link wire format and leaves unknown runtimes as text", () => {
  const opus = { runtime: "claude-code", model: "opus-5-5", label: "Claude Opus 5.5" } as const;
  expect(serializeModelMention(opus)).toBe("@[Claude Opus 5.5](model:claude-code/opus-5-5)");
  expect(splitModelMentions("ask @[Claude Opus 5.5](model:claude-code/opus-5-5) and @[X](model:cursor/x).")).toEqual([
    { type: "text", value: "ask " },
    { type: "model", mention: opus },
    { type: "text", value: " and @[X](model:cursor/x)." },
  ]);
});

test("colors by model provider, not runtime", () => {
  expect(getModelMentionProvider({ runtime: "claude-code", model: "opus-5-5" })).toBe("anthropic");
  expect(getModelMentionProvider({ runtime: "codex", model: "gpt-6.2-sol" })).toBe("openai");
  expect(getModelMentionProvider({ runtime: "antigravity", model: "claude-opus-5-5" })).toBe("anthropic");
  expect(getModelMentionProvider({ runtime: "antigravity", model: "gemini-3.8-flash" })).toBe("google");
  expect(getModelMentionProvider({ runtime: "antigravity", model: "gpt-oss-120b" })).toBe("openai");
  expect(getModelMentionProvider({ runtime: "antigravity", model: "llama-4" })).toBeUndefined();
});
