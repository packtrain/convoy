import { Check, FileCode, FileText, Lock } from "lucide-react";
import { Spinner } from "@/components/custom/spinner";
import { cn } from "@/lib/utils";
import type { ArtifactMentionItem, ArtifactMentions } from "./use-artifact-mentions";

const SOURCE_HINT: Record<ArtifactMentionItem["source"], string | null> = { task: "Task", pinned: "Pinned", project: null };

/** The `@` menu's Artifacts section; `rowOffset` is the index of its first row in the whole menu. */
export function ArtifactMentionRows({
  items,
  status,
  rowOffset,
  activeIndex,
  activeItemRef,
  onSelect,
}: {
  items: readonly ArtifactMentionItem[];
  status: ArtifactMentions["status"];
  rowOffset: number;
  activeIndex: number;
  activeItemRef: (node: HTMLButtonElement | null) => void;
  onSelect: (item: ArtifactMentionItem) => void;
}) {
  if (items.length === 0 && status === null) return null;
  return (
    <div className="flex flex-col gap-px" data-artifact-suggestions>
      <div className="px-3 pb-0.5 pt-1 text-xs font-medium text-muted-foreground">Artifacts</div>
      {/* Like Files: the section holds its place while searching, so arriving rows don't jump the menu. */}
      {items.length === 0 ? (
        <div className="flex h-8 items-center px-3 text-sm text-muted-foreground">
          {status === "searching" ? <Spinner text="Searching artifacts…" textPlacement="inline" /> : "No artifacts found"}
        </div>
      ) : null}
      {items.map((item, itemIndex) => {
        const index = rowOffset + itemIndex;
        const Icon = item.contentType === "html" ? FileCode : FileText;
        const hint = item.isAttached ? "Attached" : SOURCE_HINT[item.source];
        return (
          <button
            key={item.artifactId}
            type="button"
            ref={index === activeIndex ? activeItemRef : undefined}
            className={cn(
              "flex h-8 cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm transition-colors",
              index === activeIndex ? "bg-muted/80 text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
            )}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onSelect(item)}
          >
            <Icon className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate font-medium text-foreground" title={item.name}>
              {item.name}
            </span>
            {item.isPrivate ? <Lock className="size-3.5 shrink-0" aria-label="Private" /> : null}
            {item.isAttached ? <Check className="size-3.5 shrink-0" aria-hidden /> : null}
            {hint ? <span className="shrink-0 text-xs text-muted-foreground">{hint}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
