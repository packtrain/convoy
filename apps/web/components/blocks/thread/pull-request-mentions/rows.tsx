import { PullRequestStateIcon } from "@/components/blocks/integrations";
import { cn } from "@/lib/utils";
import type { PullRequestMentionItem } from "./use-pull-request-mentions";

const MUTED_ROW = "rounded-md px-2.5 py-2 text-sm text-muted-foreground";

/** The `#` menu's rows: state, number, title, and the repository when rows span several. GitHub search hits follow under a heading. */
export function PullRequestMentionRows({
  items,
  note,
  activeIndex,
  activeItemRef,
  onSelect,
}: {
  items: readonly PullRequestMentionItem[];
  /** Pending or failed GitHub search, shown as one muted row. */
  note: string | null;
  activeIndex: number;
  activeItemRef: (node: HTMLButtonElement | null) => void;
  onSelect: (item: PullRequestMentionItem) => void;
}) {
  const showRepository = new Set(items.map((item) => item.repositoryId)).size > 1;
  return (
    <div className="flex flex-col gap-px" data-pull-request-suggestions>
      {items.map((item, index) => [
        item.source === "github" && items[index - 1]?.source !== "github" ? (
          <div key="github" className="px-3 pb-0.5 pt-1 text-xs font-medium text-muted-foreground">
            GitHub
          </div>
        ) : null,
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
          <span className="min-w-9 shrink-0 text-xs tabular-nums text-muted-foreground">#{item.number}</span>
          <span className="min-w-0 flex-1 truncate text-foreground" title={item.title}>
            {item.title}
          </span>
          {showRepository ? (
            <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">
              {item.owner}/{item.name}
            </span>
          ) : null}
        </button>,
      ])}
      {note ? <div className={MUTED_ROW}>{note}</div> : null}
    </div>
  );
}
