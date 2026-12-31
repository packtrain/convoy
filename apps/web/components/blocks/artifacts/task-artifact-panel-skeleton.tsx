import { Fragment } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { readLocalString } from "@/lib/browser/local-storage";
import { getStoredWidth } from "@/hooks/ui/use-resize-panel";
import { ARTIFACT_DETAILS_OPEN_STORAGE_KEY, ARTIFACT_DETAILS_RESIZE_BOUNDS } from "@/lib/tasks/constants";

// The wide toolbar's button groups (undo/redo, blocks, marks, insert); "w-9.5" slots are its dropdowns.
const TOOLBAR_GROUPS = [["w-8", "w-8"], ["w-9.5", "w-9.5", "w-8", "w-8"], Array<string>(7).fill("w-8"), ["w-8", "w-9.5"]];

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

/** Artifact panel placeholder: the name header row above the editor body, and on the full page the docked details rail. */
export function TaskArtifactPanelSkeleton({ details = false }: { details?: boolean }) {
  const showRail = details && readLocalString(ARTIFACT_DETAILS_OPEN_STORAGE_KEY) !== "false";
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
      <div className="flex min-h-0 flex-1">
        <ArtifactEditorSkeleton />
        {showRail ? <ArtifactDetailsSkeleton /> : null}
      </div>
    </div>
  );
}

/** The details rail's shape: the Properties header on the toolbar's 44px, four property rows (Type, Owner, Visibility or Task, Updated), then the Threads heading and composer. Mobile keeps it in a drawer. */
function ArtifactDetailsSkeleton() {
  return (
    <div style={{ width: getStoredWidth(ARTIFACT_DETAILS_RESIZE_BOUNDS) }} className="shrink-0 border-l border-border max-md:hidden">
      <div className="flex h-11 items-center border-b border-border px-5">
        <Skeleton className="h-4 w-20 rounded-sm" />
      </div>
      <div className="space-y-6 p-5">
        <div className="space-y-1">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="flex min-h-8 items-center gap-4">
              <Skeleton className="h-4 w-16 rounded-sm" />
              <Skeleton className="h-4 w-40 rounded-sm" />
            </div>
          ))}
        </div>
        <div>
          <Skeleton className="mb-2 h-5 w-16 rounded-sm" />
          <Skeleton className="h-32 w-full rounded-lg" />
        </div>
      </div>
    </div>
  );
}
