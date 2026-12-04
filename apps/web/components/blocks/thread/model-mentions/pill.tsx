import { renderCliIcon } from "@/lib/cli-runtime-ui/registry";
import { getModelMentionProvider, type ModelMention, type ModelProvider } from "@/lib/threads/model-mentions";
import { cn } from "@/lib/utils";

const PROVIDER_CLASS: Record<ModelProvider | "other", string> = {
  anthropic: "text-[#D97757]",
  google: "text-[#1C69FF] dark:text-[#5B9BFF]",
  openai: "text-foreground",
  other: "text-foreground",
};

/** Runtime icon plus the label in the model provider's color; the slug stays hidden. */
export function ModelMentionPill({ mention, className }: { mention: ModelMention; className?: string }) {
  const provider = getModelMentionProvider(mention) ?? "other";
  return (
    <span
      data-model-mention={`${mention.runtime}/${mention.model}`}
      data-model-provider={provider}
      // Plain inline, not inline-flex: a flex box takes its baseline from the leading icon and rides above the text.
      className={cn("mx-0.5 whitespace-nowrap font-medium", PROVIDER_CLASS[provider], className)}
    >
      {renderCliIcon(mention.runtime, "mr-1 inline-block size-3.5 align-[-0.125em]")}
      <span>{mention.label}</span>
    </span>
  );
}
