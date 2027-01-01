import { CLI_TYPE_MAP, getCliModelOptions, type AvailableCliInfo } from "@/lib/cli-runtime-ui/registry";
import { MODEL_MENTION_RUNTIMES, type ModelMention, type ModelMentionRuntime } from "./mention-links";

/** The models the composer's `@` menu lists (docs/specs/cli-composer-file-mentions.md#model-mentions-os-2739). */
const LABEL_PREFIX: Record<ModelMentionRuntime, string> = { "claude-code": "Claude ", codex: "", antigravity: "" };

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
