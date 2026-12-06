import { PullRequestStateIcon } from "@/components/blocks/integrations";
import { cn } from "@/lib/utils";
import type { PullRequestMentionItem } from "./use-pull-request-mentions";

/** The `#` menu's rows: state, number, title, then the repository. */
export function PullRequestMentionRows({
  items,
  activeIndex,
  activeItemRef,
  onSelect,
}: {
  items: readonly PullRequestMentionItem[];
  activeIndex: number;
  activeItemRef: (node: HTMLButtonElement | null) => void;
  onSelect: (item: PullRequestMentionItem) => void;
}) {
  return (
    <div className="flex flex-col gap-px" data-pull-request-suggestions>
      {items.map((item, index) => (
        <button
          key={item.id}
          type="button"
          ref={index === activeIndex ? activeItemRef : undefined}
          className={cn(
            "flex h-8 cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm transition-colors",
            index === activeIndex ? "bg-muted/80 text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
          )}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onSelect(item)}
        >
          <PullRequestStateIcon pr={item} />
          <span className="shrink-0 text-xs text-muted-foreground">#{item.number}</span>
          <span className="min-w-0 flex-1 truncate text-foreground">{item.title}</span>
          <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">{item.owner}/{item.name}</span>
        </button>
      ))}
    </div>
  );
}
