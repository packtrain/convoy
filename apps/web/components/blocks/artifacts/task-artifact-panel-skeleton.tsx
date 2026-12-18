import { Fragment } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

// The wide toolbar's button groups (undo/redo, blocks, marks, insert); "w-9.5" slots are its two dropdowns.
const TOOLBAR_GROUPS = [["w-8", "w-8"], ["w-9.5", "w-9.5", "w-8", "w-8"], Array<string>(7).fill("w-8"), ["w-8"]];

/** Editor placeholder in the live editor's shape: its 44px toolbar, then a heading and text lines at its padding. */
export function ArtifactEditorSkeleton({ fullWidth = false, tocPinned = false }: { fullWidth?: boolean; tocPinned?: boolean }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col" aria-label="Loading editor">
      {/* Each slot is a real button's width with a smaller block in it, so the row keeps the toolbar's width. */}
      <div className="flex h-11 items-center gap-1 overflow-hidden border-b border-border px-2">
        {TOOLBAR_GROUPS.map((slots, group) => (
          <Fragment key={group}>
            {group > 0 && <div className="h-6 w-px shrink-0 bg-border" />}
            <div className="flex items-center gap-0.5">
              {slots.map((width, index) => (
                <div key={index} className={cn("flex h-8 shrink-0 items-center justify-center", width)}>
                  <Skeleton className={cn("h-5 rounded-sm", width === "w-8" ? "w-5" : "w-6.5")} />
                </div>
              ))}
            </div>
          </Fragment>
        ))}
      </div>
      <div className={cn("space-y-3 px-4 py-6 md:py-10 md:pr-10", tocPinned ? "md:pl-10" : "md:pl-19", !fullWidth && "mx-auto w-full max-w-240")}>
        <Skeleton className="h-8 w-64 max-w-full rounded-sm" />
        <Skeleton className="h-4 w-full rounded-sm" />
        <Skeleton className="h-4 w-5/6 rounded-sm" />
        <Skeleton className="h-4 w-2/3 rounded-sm" />
      </div>
    </div>
  );
}

/** Artifact panel placeholder: the name header row above the editor body. */
export function TaskArtifactPanelSkeleton() {
  return (
    <div aria-label="Loading artifact" className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between border-b border-border px-4 py-1">
        <div className="flex h-8 min-w-0 flex-1 items-center gap-2 pr-2">
          <Skeleton className="size-4 rounded-sm" />
          <Skeleton className="h-4 w-48 max-w-full rounded-sm" />
        </div>
        {/* The save status slot, then the side panel's usual six: source, full page, download, history, comments,
            close. Width shows only where the editor is wide enough. */}
        <div className="flex items-center gap-1">
          <div className="w-18" />
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="size-7 rounded-md" />
          ))}
        </div>
      </div>
      <ArtifactEditorSkeleton />
    </div>
  );
}
