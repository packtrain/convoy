import type { ResourceMention } from "@/lib/threads/mention-links";
import { cn } from "@/lib/utils";
import { RESOURCE_KINDS } from "./kinds";
import { ListMentionIcon } from "./list-icon";

const ICON_CLASS = "mr-1 inline-block size-3.5 align-[-0.125em]";

/** Icon plus the name; the kind and ID show on hover, which tells two of the same name apart. */
export function ResourceMentionPill({ mention, className }: { mention: ResourceMention; className?: string }) {
  const { icon: Icon, name, pillClass } = RESOURCE_KINDS[mention.kind];
  return (
    <span
      data-resource-mention={`${mention.kind}:${mention.id}`}
      title={`${name} ${mention.label} (${mention.id})`}
      // Plain inline, like the model pill, so its baseline stays the text's.
      // The icon stays on the line of the name's first word; a long name still wraps.
      className={cn("mx-0.5 whitespace-nowrap font-medium", pillClass, className)}
    >
      {mention.kind === "list" ? <ListMentionIcon id={mention.id} className={ICON_CLASS} /> : <Icon className={ICON_CLASS} aria-hidden />}
      <span className="whitespace-normal">{mention.label}</span>
    </span>
  );
}
