import { renderCliIcon } from "@/lib/cli-runtime-ui/registry";
import type { ModelMention, ModelMentionRuntime } from "@/lib/threads/model-mentions";
import { cn } from "@/lib/utils";

const RUNTIME_CLASS: Record<ModelMentionRuntime, string> = {
  "claude-code": "text-[#D97757]",
  codex: "text-foreground",
  antigravity: "text-[#1C69FF] dark:text-[#5B9BFF]",
};

/** Runtime icon plus the label in the runtime's color; the slug stays hidden. */
export function ModelMentionPill({ mention, className }: { mention: ModelMention; className?: string }) {
  return (
    <span
      data-model-mention={`${mention.runtime}/${mention.model}`}
      // Plain inline, not inline-flex: a flex box takes its baseline from the leading icon and rides above the text.
      className={cn("mx-0.5 whitespace-nowrap font-medium", RUNTIME_CLASS[mention.runtime], className)}
    >
      {renderCliIcon(mention.runtime, "mr-1 inline-block size-3.5 align-[-0.125em]")}
      <span>{mention.label}</span>
    </span>
  );
}
