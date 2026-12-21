"use client";

import { useEffect, useRef, type CSSProperties } from "react";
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
 * Two versions compared, older → newer. The next row picked replaces the side not pinned (the one picked earlier).
 * Current is the live doc serialized again, so its Source compares against a re-serialized older side.
 */
export type ComparePair = { older: ArtifactVersion; newer: ArtifactVersion; pinnedId: Id<"artifactVersions">; newerIsCurrent: boolean };

/**
 * An artifact's versions, newest (Current) first (docs/specs/project-artifacts.md#versions).
 * Selecting Current passes null: the panel shows the live artifact. In compare mode, rows pick the pair instead.
 * Pairs go by time and by the versions themselves, not by rows: a reopened rail loads only the first page.
 */
export function ArtifactVersionsRail({
  artifactId,
  selected,
  onSelect,
  compare,
  onCompareChange,
  headerHeight,
  headerClassName,
  onClose,
  style,
  className,
}: {
  artifactId: Id<"artifacts">;
  /** The viewed version; null on Current. */
  selected: ArtifactVersion | null;
  onSelect: (version: ArtifactVersion | null) => void;
  compare: ComparePair | null;
  onCompareChange: (pair: ComparePair | null) => void;
  headerHeight?: number;
  /** Beside a viewed version's banner, the header takes its background so the two read as one strip. */
  headerClassName?: string;
  /** Shows a close button, for mobile, where the rail covers the editor. */
  onClose?: () => void;
  style?: CSSProperties;
  className?: string;
}) {
  const ref = useRef<HTMLElement>(null);
  const { results, status, loadMore } = usePaginatedQuery(api.artifacts.artifacts.listArtifactVersions, { artifactId }, { initialNumItems: PAGE_SIZE });
  // By time. A write that keeps missed typing records two versions at one time: the history's newest-first order
  // breaks the tie, and a row it hasn't loaded is the older.
  const indexOf = (version: ArtifactVersion) => results.findIndex((row) => row._id === version._id);
  const isOlder = (x: ArtifactVersion, y: ArtifactVersion) =>
    x.createdAt !== y.createdAt ? x.createdAt < y.createdAt : indexOf(x) === -1 || (indexOf(y) !== -1 && indexOf(x) > indexOf(y));
  const order = (x: ArtifactVersion, y: ArtifactVersion, pinnedId: Id<"artifactVersions">): ComparePair => {
    const [older, newer] = isOlder(x, y) ? [x, y] : [y, x];
    return { older, newer, pinnedId, newerIsCurrent: newer._id === results[0]._id };
  };
  // The viewed version against Current, else the one before Current.
  const startCompare = () => {
    const viewed = selected && selected._id !== results[0]._id ? selected : null;
    onCompareChange(viewed ? order(viewed, results[0], viewed._id) : order(results[1], results[0], results[0]._id));
  };
  const pick = (version: ArtifactVersion, isCurrent: boolean) => {
    if (!compare) return onSelect(isCurrent ? null : version);
    const pinned = compare.older._id === compare.pinnedId ? compare.older : compare.newer;
    // The pinned row keeps the pair; reporting it still closes a floating rail.
    onCompareChange(pinned._id === version._id ? compare : order(pinned, version, version._id));
  };
  const compareSide = (version: ArtifactVersion) =>
    compare?.older._id === version._id ? "Older" : compare?.newer._id === version._id ? "Newer" : null;
  // A disabled button shows no tooltip, so its reason sits here.
  const hint = compare
    ? `Pick a version to replace ${compare.older._id === compare.pinnedId ? "Newer" : "Older"}.`
    : status !== "LoadingFirstPage" && results.length === 1
      ? "Compare needs two versions."
      : null;

  // Focus handed to the rail while its rows load moves on to the selected row.
  const loading = status === "LoadingFirstPage";
  useEffect(() => {
    if (!loading && document.activeElement === ref.current) {
      (ref.current?.querySelector<HTMLElement>('ol button[aria-current="true"]') ?? ref.current?.querySelector<HTMLElement>("ol button"))?.focus();
    }
  }, [loading]);

  return (
    <aside ref={ref} tabIndex={-1} aria-label="Version history" style={style} className={cn("flex min-h-0 flex-col bg-background outline-none", className)}>
      <div className={cn("flex shrink-0 items-center border-b border-border px-3 text-sm font-medium", headerClassName)} style={{ height: headerHeight ?? 44 }}>
        Version history
        <Button
          variant={compare ? "secondary" : "ghost"}
          size="xs"
          className="ml-auto cursor-pointer"
          aria-pressed={compare !== null}
          disabled={!compare && results.length < 2}
          onClick={() => (compare ? onCompareChange(null) : startCompare())}
        >
          Compare
        </Button>
        {onClose && (
          <Button variant="ghost" size="icon-sm" className="cursor-pointer text-muted-foreground hover:text-foreground" aria-label="Close version history" onClick={onClose}>
            <X />
          </Button>
        )}
      </div>
      {hint ? <p className="shrink-0 border-b border-border px-3 py-1.5 text-xs text-muted-foreground">{hint}</p> : null}
      <ol className="min-h-0 flex-1 overflow-y-auto py-1">
        {status === "LoadingFirstPage" ? (
          <VersionRowsSkeleton />
        ) : results.length === 0 ? (
          // The comments rail's empty state.
          <li className="px-3 pt-4 text-center text-sm text-muted-foreground">No history yet. Versions start with the next edit.</li>
        ) : (
          results.map((version, index) => {
            const isCurrent = index === 0;
            const side = compareSide(version);
            const isSelected = compare ? side !== null : isCurrent ? selected === null : selected?._id === version._id;
            return (
              <li key={version._id}>
                {/* The thread list's compact row: 16px lead, one text-sm line, text-xs meta. */}
                <button
                  type="button"
                  // In compare mode two rows are picked: pressed, not current.
                  aria-current={!compare && isSelected ? "true" : undefined}
                  aria-pressed={compare ? isSelected : undefined}
                  onClick={() => pick(version, isCurrent)}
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
                  {/* One badge a row: Current in the pair is always the newer side. */}
                  {side ? (
                    <Badge className="h-4 shrink-0 px-1 text-[10px]">{isCurrent ? `${side} · Current` : side}</Badge>
                  ) : isCurrent ? (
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
