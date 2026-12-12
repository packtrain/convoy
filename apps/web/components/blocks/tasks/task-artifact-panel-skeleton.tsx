import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

// Button groups of the editor toolbar (undo/redo, blocks, marks, insert).
const TOOLBAR_GROUPS = [2, 4, 5, 2];

/** Editor placeholder in the live editor's shape: its 44px toolbar, then a heading and text lines at its padding. */
export function ArtifactEditorSkeleton({ fullWidth = false, tocPinned = false }: { fullWidth?: boolean; tocPinned?: boolean }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col" aria-label="Loading editor">
      <div className="flex h-11 items-center gap-1 overflow-hidden border-b border-border px-2">
        {TOOLBAR_GROUPS.map((count, group) => (
          <div key={group} className="flex items-center gap-0.5">
            {group > 0 && <div className="mx-1 h-6 w-px bg-border" />}
            {Array.from({ length: count }, (_, index) => (
              <Skeleton key={index} className="size-8 shrink-0 rounded-md" />
            ))}
          </div>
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
        {/* The save status slot, then the side panel's usual five: source, full page, download, comments, close.
            Width shows only where the editor is wide enough. */}
        <div className="flex items-center gap-1">
          <div className="w-18" />
          {Array.from({ length: 5 }, (_, index) => (
            <Skeleton key={index} className="size-7 rounded-md" />
          ))}
        </div>
      </div>
      <ArtifactEditorSkeleton />
    </div>
  );
}
