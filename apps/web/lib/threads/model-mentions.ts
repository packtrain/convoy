import { isRecord } from "@/lib/type-guards";
import { MODEL_MENTION_PATTERN } from "./constants";
import { CLI_TYPE_MAP, getCliModelOptions, type AvailableCliInfo } from "@/lib/cli-runtime-ui/registry";

/** Composer `@` model mentions (docs/specs/cli-composer-file-mentions.md#model-mentions-os-2739). */
export const MODEL_MENTION_RUNTIMES = ["claude-code", "codex", "antigravity"] as const;
export type ModelMentionRuntime = (typeof MODEL_MENTION_RUNTIMES)[number];
export type ModelProvider = "anthropic" | "google" | "openai";

export interface ModelMention {
  runtime: ModelMentionRuntime;
  /** The `--cli-model` value `convoy threads create` takes. */
  model: string;
  label: string;
}

export type ModelMentionTextPart = { type: "text"; value: string } | { type: "model"; mention: ModelMention };

const LABEL_PREFIX: Record<ModelMentionRuntime, string> = { "claude-code": "Claude ", codex: "", antigravity: "" };
// Antigravity runs other vendors' models, so its provider comes from the model id.
const RUNTIME_PROVIDER: Record<ModelMentionRuntime, ModelProvider | null> = { "claude-code": "anthropic", codex: "openai", antigravity: null };
const MODEL_ID_PREFIX: Record<ModelProvider, string> = { anthropic: "claude-", google: "gemini-", openai: "gpt-" };

export function isModelMentionRuntime(value: unknown): value is ModelMentionRuntime {
  return MODEL_MENTION_RUNTIMES.includes(value as ModelMentionRuntime);
}

/** Editor node attrs back to a mention, or null when they don't name a known runtime. */
export function toModelMention(attrs: unknown): ModelMention | null {
  if (!isRecord(attrs) || !isModelMentionRuntime(attrs.runtime) || typeof attrs.model !== "string" || typeof attrs.label !== "string") return null;
  return { runtime: attrs.runtime, model: attrs.model, label: attrs.label };
}

export function getModelMentions(availableClis?: readonly AvailableCliInfo[]): ModelMention[] {
  return MODEL_MENTION_RUNTIMES.flatMap((runtime) =>
    getCliModelOptions(runtime, availableClis)
      .filter((option) => option.value !== "default")
      .map((option) => ({ runtime, model: option.value, label: `${LABEL_PREFIX[runtime]}${option.label}` }))
  );
}

export function matchModelMentions(mentions: readonly ModelMention[], query: string): ModelMention[] {
  const needle = query.toLowerCase();
  return mentions.filter(
    (mention) => mention.label.toLowerCase().includes(needle) || CLI_TYPE_MAP[mention.runtime].toLowerCase().includes(needle)
  );
}

export function getModelMentionProvider({ runtime, model }: Omit<ModelMention, "label">): ModelProvider | undefined {
  return (
    RUNTIME_PROVIDER[runtime] ??
    (Object.keys(MODEL_ID_PREFIX) as ModelProvider[]).find((provider) => model.startsWith(MODEL_ID_PREFIX[provider]))
  );
}

export function serializeModelMention({ runtime, model, label }: ModelMention): string {
  return `@[${label.replace(/[[\]]/g, "")}](model:${runtime}/${model})`;
}

export function splitModelMentions(text: string): ModelMentionTextPart[] {
  const parts: ModelMentionTextPart[] = [];
  let end = 0;
  for (const match of text.matchAll(MODEL_MENTION_PATTERN)) {
    const [token, label, runtime, model] = match;
    if (!isModelMentionRuntime(runtime)) continue;
    if (match.index > end) parts.push({ type: "text", value: text.slice(end, match.index) });
    parts.push({ type: "model", mention: { runtime, model, label } });
    end = match.index + token.length;
  }
  if (end < text.length) parts.push({ type: "text", value: text.slice(end) });
  return parts;
}
