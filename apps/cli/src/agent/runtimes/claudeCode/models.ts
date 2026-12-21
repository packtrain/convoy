import { isKeyName } from "../../../lib/config/provider-keys.js";

export type ClaudeCodeModelSlot =
  | "default"
  | "sonnet"
  | "sonnet-1m"
  | "sonnet-5-6"
  | "sonnet-5-5"
  | "opus-5-6"
  | "opus-5-5"
  | "opus-5"
  | "opus"
  | "opus-1m"
  | "opus-4-7"
  | "opus-4-7-1m"
  | "fable-5-2"
  | "fable-5-1"
  | "fable"
  | "haiku-5-5"
  | "haiku";

export type ClaudeCodeProvider =
  | "bedrock"
  | "mantle"
  | "anthropic"
  | "unknown";

const MODEL_SLOT_ORDER: ClaudeCodeModelSlot[] = [
  "default",
  "sonnet",
  "sonnet-1m",
  "sonnet-5-6",
  "sonnet-5-5",
  "opus-5-6",
  "opus-5-5",
  "opus-5",
  "opus",
  "opus-1m",
  "opus-4-7",
  "opus-4-7-1m",
  "fable-5-2",
  "fable-5-1",
  "fable",
  "haiku-5-5",
  "haiku",
];

export function isClaudeCodeModelSlot(
  value: unknown
): value is ClaudeCodeModelSlot {
  return MODEL_SLOT_ORDER.includes(value as ClaudeCodeModelSlot);
}

/** `opus-5-5` or `opus-5-5@work-bedrock`: a slot, optionally run on another key (OS-2802). */
export function isClaudeCodeModel(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const [slot, key, ...rest] = value.split("@");
  return isClaudeCodeModelSlot(slot) && rest.length === 0 && (key === undefined || isKeyName(key));
}

/** The key a model value names, if any. */
export function claudeModelKey(value: string | undefined): string | undefined {
  return isClaudeCodeModel(value) ? value.split("@")[1] : undefined;
}
