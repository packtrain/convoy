"use client";

import type { CSSProperties } from "react";
import { usePaginatedQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ArtifactVersion } from "@/convex/artifacts/lib/validators";
import { getAuthorLabel } from "@/convex/cli/lib/runtimes/registry";
import { AuthorAvatar } from "@/components/blocks/attribution";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatAbsoluteTime, formatRelativeTime } from "@/lib/format-relative-time";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 30;

const VERSION_REASON_LABELS = {
  edit: "Edited",
  agent: "Agent write",
  restore: "Restored an earlier version",
} as const satisfies Record<ArtifactVersion["reason"], string>;

// An API-key write outside a thread records no attribution; it still gets an agent's avatar, not the member's photo.
const versionAvatarAuthor = (version: ArtifactVersion) => ({
  attribution: version.attribution ?? (version.reason === "agent" ? ({ kind: "mcpClient" } as const) : undefined),
  memberName: version.authorName,
  memberAvatarUrl: version.authorAvatarUrl,
});

/**
 * An artifact's versions, newest (Current) first (docs/specs/project-artifacts.md#versions).
 * Selecting Current passes null: the panel shows the live artifact.
 */
export function ArtifactVersionsRail({
  artifactId,
  selectedId,
  onSelect,
  headerHeight,
  style,
  className,
}: {
  artifactId: Id<"artifacts">;
  selectedId: Id<"artifactVersions"> | null;
  onSelect: (version: ArtifactVersion | null) => void;
  headerHeight?: number;
  style?: CSSProperties;
  className?: string;
}) {
  const { results, status, loadMore } = usePaginatedQuery(api.artifacts.artifacts.listArtifactVersions, { artifactId }, { initialNumItems: PAGE_SIZE });

  return (
    <aside aria-label="Version history" style={style} className={cn("flex min-h-0 flex-col bg-background", className)}>
      <div className="flex shrink-0 items-center border-b border-border px-3 text-sm font-medium" style={{ height: headerHeight ?? 44 }}>
        Version history
      </div>
      <ol className="min-h-0 flex-1 overflow-y-auto p-2">
        {status === "LoadingFirstPage" ? (
          <VersionRowsSkeleton />
        ) : results.length === 0 ? (
          // The comments rail's empty state.
          <li className="px-3 pt-4 text-center text-sm text-muted-foreground">No history yet. Versions start with the next edit.</li>
        ) : (
          results.map((version, index) => {
            const isCurrent = index === 0;
            const isSelected = isCurrent ? selectedId === null : selectedId === version._id;
            return (
              <li key={version._id}>
                <button
                  type="button"
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() => onSelect(isCurrent ? null : version)}
                  className={cn(
                    "flex w-full cursor-pointer items-start gap-2 rounded-md p-2 text-left hover:bg-muted/50",
                    isSelected && "bg-accent hover:bg-accent"
                  )}
                >
                  <AuthorAvatar author={versionAvatarAuthor(version)} compact />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="min-w-0 truncate text-xs font-medium text-foreground">
                        {getAuthorLabel(version.authorName, version.attribution)}
                      </span>
                      {isCurrent ? (
                        <Badge variant="secondary" className="ml-auto h-4 shrink-0 px-1 text-[10px]">
                          Current
                        </Badge>
                      ) : null}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      <time title={formatAbsoluteTime(version.createdAt)}>{formatRelativeTime(version.createdAt)}</time>
                      {" · "}
                      {VERSION_REASON_LABELS[version.reason]}
                    </span>
                  </span>
                </button>
              </li>
            );
          })
        )}
        {status === "CanLoadMore" ? (
          <li className="px-2 py-1">
            <Button variant="ghost" size="sm" className="w-full cursor-pointer text-xs" onClick={() => loadMore(PAGE_SIZE)}>
              Show older versions
            </Button>
          </li>
        ) : null}
      </ol>
    </aside>
  );
}

/** The rows' shape: a 24px avatar beside a name line and a time line. */
function VersionRowsSkeleton() {
  return (
    <li aria-label="Loading versions">
      {[0, 1, 2].map((row) => (
        <div key={row} className="flex items-start gap-2 p-2">
          <Skeleton className="size-6 shrink-0 rounded-full" />
          <div className="flex-1 space-y-1.5 py-0.5">
            <Skeleton className="h-3 w-24 rounded-sm" />
            <Skeleton className="h-3 w-32 rounded-sm" />
          </div>
        </div>
      ))}
    </li>
  );
}
