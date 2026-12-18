"use client";

import type { CSSProperties } from "react";
import { X } from "lucide-react";
import { usePaginatedQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ArtifactVersion } from "@/convex/artifacts/lib/validators";
import { getAuthorLabel } from "@/convex/cli/lib/runtimes/registry";
import { AuthorAvatar } from "@/components/blocks/attribution";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatAbsoluteTime, formatCompactRelativeTime } from "@/lib/format-relative-time";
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
  headerClassName,
  onClose,
  style,
  className,
}: {
  artifactId: Id<"artifacts">;
  selectedId: Id<"artifactVersions"> | null;
  onSelect: (version: ArtifactVersion | null) => void;
  headerHeight?: number;
  /** Beside a viewed version's banner, the header takes its background so the two read as one strip. */
  headerClassName?: string;
  /** Shows a close button, for mobile, where the rail covers the editor. */
  onClose?: () => void;
  style?: CSSProperties;
  className?: string;
}) {
  const { results, status, loadMore } = usePaginatedQuery(api.artifacts.artifacts.listArtifactVersions, { artifactId }, { initialNumItems: PAGE_SIZE });

  return (
    <aside aria-label="Version history" style={style} className={cn("flex min-h-0 flex-col bg-background", className)}>
      <div className={cn("flex shrink-0 items-center border-b border-border px-3 text-sm font-medium", headerClassName)} style={{ height: headerHeight ?? 44 }}>
        Version history
        {onClose && (
          <Button variant="ghost" size="icon-sm" className="ml-auto cursor-pointer text-muted-foreground hover:text-foreground" aria-label="Close version history" onClick={onClose}>
            <X />
          </Button>
        )}
      </div>
      <ol className="min-h-0 flex-1 overflow-y-auto py-1">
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
                {/* The thread list's compact row: 16px lead, one text-sm line, text-xs meta. */}
                <button
                  type="button"
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() => onSelect(isCurrent ? null : version)}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-muted",
                    isSelected && "bg-primary/10 hover:bg-primary/10"
                  )}
                >
                  <AuthorAvatar author={versionAvatarAuthor(version)} compact className="size-4" />
                  <span className="min-w-0 flex-1 truncate text-sm leading-5">
                    <span className="font-medium text-foreground">{getAuthorLabel(version.authorName, version.attribution)}</span>
                    <span className="text-muted-foreground"> · {VERSION_REASON_LABELS[version.reason]}</span>
                  </span>
                  {isCurrent ? (
                    <Badge variant="secondary" className="h-4 shrink-0 px-1 text-[10px]">
                      Current
                    </Badge>
                  ) : null}
                  <time title={formatAbsoluteTime(version.createdAt)} className="shrink-0 text-xs text-muted-foreground/70">
                    {formatCompactRelativeTime(version.createdAt)}
                  </time>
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

/** The rows' shape: a 16px avatar, one text line, and the time. */
function VersionRowsSkeleton() {
  return (
    <li aria-label="Loading versions">
      {[0, 1, 2].map((row) => (
        <div key={row} className="flex items-center gap-2 px-3 py-2">
          <Skeleton className="size-4 shrink-0 rounded-full" />
          <Skeleton className="h-3.5 w-40 rounded-sm" />
          <Skeleton className="ml-auto h-3 w-6 rounded-sm" />
        </div>
      ))}
    </li>
  );
}
