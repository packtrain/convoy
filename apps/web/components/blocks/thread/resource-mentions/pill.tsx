import type { ResourceMention } from "@/lib/threads/mention-links";
import { cn } from "@/lib/utils";
import { RESOURCE_KINDS } from "./kinds";

/** Icon plus the name; the kind and ID show on hover, which tells two of the same name apart. */
export function ResourceMentionPill({ mention, className }: { mention: ResourceMention; className?: string }) {
  const { icon: Icon, name } = RESOURCE_KINDS[mention.kind];
  return (
    <span
      data-resource-mention={`${mention.kind}:${mention.id}`}
      title={`${name} ${mention.label} (${mention.id})`}
      // Plain inline, like the model pill, so its baseline stays the text's.
      className={cn("mx-0.5 font-medium text-info", className)}
    >
      <Icon className="mr-1 inline-block size-3.5 align-[-0.125em]" aria-hidden />
      <span>{mention.label}</span>
    </span>
  );
}
