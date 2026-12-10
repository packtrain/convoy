"use client";

import { useRef, type CSSProperties, type ReactNode } from "react";
import { ArrowDownWideNarrow, ArrowLeft, ArrowUpNarrowWide, CalendarPlus, Clock, ListFilter } from "lucide-react";
import { DropdownSearchInput } from "@/components/custom/dropdown-search-input";
import { SidebarResizeHandle } from "@/components/custom/sidebar-resize-handle";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useResizePanel } from "@/hooks/ui/use-resize-panel";
import { formatCompactRelativeTime } from "@/lib/format-relative-time";
import { AppLink, type RouteTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import type { IntegrationStatus } from "./use-integration-status";

type Connection = IntegrationStatus["connections"][number];

const widthFromPointer = ({ clientX, containerRect }: { clientX: number; containerRect: DOMRect }) => clientX - containerRect.left;

/**
 * A reader's left pane, shared by pull requests and issues: back link, title, filter menu,
 * search row, then the scrolling list. Without `backHref` or `search` it draws their skeletons.
 */
export function BrowserPane({
  noun,
  widthStorageKey,
  className,
  backHref,
  filterMenu,
  search,
  children,
}: {
  /** Plural, capitalized: "Pull requests", "Issues". */
  noun: string;
  widthStorageKey: string;
  /** Where the pane shows, e.g. `md:flex`; it is hidden otherwise. */
  className: string;
  backHref?: RouteTarget;
  filterMenu?: ReactNode;
  search?: { query: string; onChange: (query: string) => void };
  children: ReactNode;
}) {
  const asideRef = useRef<HTMLDivElement>(null);
  const lower = noun.toLowerCase();
  const singular = lower.replace(/s$/, "");
  const bounds = { min: 256, max: 560, default: 320, storageKey: widthStorageKey };
  const resize = useResizePanel(asideRef, { bounds, getWidthFromPointer: widthFromPointer });
  return (
    <aside
      ref={asideRef}
      aria-label={`${singular.charAt(0).toUpperCase()}${singular.slice(1)} browser`}
      style={{ "--browser-width": `${resize.width}px` } as CSSProperties}
      className={cn("relative hidden w-(--browser-width) shrink-0 flex-col border-r", className)}
    >
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3">
        {backHref ? (
          <Button variant="ghost" size="icon-sm" aria-label={`Back to ${lower}`} title={`Back to ${lower}`} asChild>
            <AppLink href={backHref}>
              <ArrowLeft />
            </AppLink>
          </Button>
        ) : (
          <Skeleton className="size-7" />
        )}
        <span className="flex-1 text-sm font-medium">{noun}</span>
        {filterMenu}
      </header>
      {/* h-[41px] with its border matches the reader's tab row, so the two lines meet. */}
      <div
        data-search-bar
        className="flex h-[41px] shrink-0 items-center border-b px-1 [&_[data-slot=dropdown-search-input-wrapper]]:w-full [&_[data-slot=dropdown-search-input-wrapper]]:p-0"
      >
        {search ? (
          <DropdownSearchInput
            aria-label={`Search ${lower}`}
            placeholder={`Search ${lower}…`}
            value={search.query}
            onChange={(event) => search.onChange(event.target.value)}
            showClearButton={search.query !== ""}
            onClear={() => search.onChange("")}
          />
        ) : (
          <Skeleton className="mx-2 h-4 w-40" />
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      {backHref ? (
        <SidebarResizeHandle
          ariaLabel={`Resize ${singular} list`}
          currentWidth={resize.width}
          bounds={bounds}
          expandDirection="right"
          onResizeMouseDown={resize.handleMouseDown}
          onResizeByStep={resize.adjustWidthBy}
          className="absolute inset-y-0 right-0 hidden md:block"
        />
      ) : null}
    </aside>
  );
}

/** The header's filter button; highlighted while `filtered`. */
export function BrowserFilterMenu({ noun, filtered, onOpenChange, children }: { noun: string; filtered: boolean; onOpenChange?: (open: boolean) => void; children: ReactNode }) {
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Filter ${noun}`}
          title={`Filter ${noun}`}
          className={filtered ? "bg-accent text-foreground" : "text-muted-foreground"}
        >
          <ListFilter />
          {filtered ? <span className="sr-only">Filters active</span> : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const SORT_OPTIONS = [
  { value: "updated", label: "Last updated", icon: Clock },
  { value: "created", label: "Created on", icon: CalendarPlus },
] as const;
const ORDER_OPTIONS = [
  { value: "desc", label: "Newest", icon: ArrowDownWideNarrow },
  { value: "asc", label: "Oldest", icon: ArrowUpNarrowWide },
] as const;

type SortFilters = { sort: "updated" | "created"; order: "asc" | "desc" };

/** Sort by and Order, then Repository while more than one is connected. */
export function SortAndRepositoryItems({
  filters,
  onFiltersChange,
  active,
  repositoryId,
}: {
  filters: SortFilters;
  onFiltersChange: (change: Partial<SortFilters & { repositoryId: string | undefined }>) => void;
  active: Connection[];
  repositoryId: string | undefined;
}) {
  return (
    <>
      <DropdownMenuLabel className="text-xs text-muted-foreground">Sort by</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={filters.sort} onValueChange={(value) => onFiltersChange({ sort: value === "created" ? "created" : "updated" })}>
        {SORT_OPTIONS.map(({ value, label, icon: Icon }) => (
          <DropdownMenuRadioItem key={value} value={value}>
            <Icon className="size-4" />
            {label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="text-xs text-muted-foreground">Order</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={filters.order} onValueChange={(value) => onFiltersChange({ order: value === "asc" ? "asc" : "desc" })}>
        {ORDER_OPTIONS.map(({ value, label, icon: Icon }) => (
          <DropdownMenuRadioItem key={value} value={value}>
            <Icon className="size-4" />
            {label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      {active.length > 1 ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs text-muted-foreground">Repository</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={repositoryId ?? "all"} onValueChange={(value) => onFiltersChange({ repositoryId: value === "all" ? undefined : value })}>
            <DropdownMenuRadioItem value="all">All repositories</DropdownMenuRadioItem>
            {active.map((connection) => (
              <DropdownMenuRadioItem key={connection.repositoryId} value={connection.repositoryId}>
                <span className="truncate">{`${connection.repository.owner}/${connection.repository.name}`}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </>
      ) : null}
    </>
  );
}

/** A flat one-line row, like a compact thread row: glyph, `#n`, title, extras, short age. The title link covers the row. */
export function BrowserRow({
  href,
  selected,
  number,
  title,
  updatedAt,
  icon,
  badges,
  tooltip,
}: {
  href: RouteTarget;
  selected: boolean;
  number: number;
  title: string;
  updatedAt: number;
  icon?: ReactNode;
  badges?: ReactNode;
  tooltip?: string;
}) {
  return (
    <div
      data-browser-row
      title={tooltip || undefined}
      className={cn("relative flex min-w-0 items-center gap-2 px-3 py-2 transition-colors hover:bg-muted", selected && "bg-primary/10 hover:bg-primary/10")}
    >
      {icon}
      <BrowserRowNumber number={number} />
      <BrowserRowLink href={href} selected={selected} title={title} />
      {badges}
      <span className="shrink-0 text-xs text-muted-foreground/70">{formatCompactRelativeTime(updatedAt)}</span>
    </div>
  );
}

export function BrowserRowNumber({ number }: { number: number }) {
  return <span className="shrink-0 font-mono text-xs font-medium text-muted-foreground">#{number}</span>;
}

/** The title link, stretched over its row. */
export function BrowserRowLink({ href, selected, title, rounded }: { href: RouteTarget; selected: boolean; title: string; rounded?: boolean }) {
  return (
    <AppLink
      href={href}
      aria-current={selected ? "page" : undefined}
      title={title}
      className={cn(
        "min-w-0 flex-1 truncate text-sm leading-5 font-medium after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring",
        rounded && "after:rounded-lg"
      )}
    >
      {title}
    </AppLink>
  );
}

/** Rows shaped like the pane's, card or flat. */
export function BrowserRowsSkeleton({ compact, label }: { compact: boolean; label: string }) {
  return (
    <div className={compact ? undefined : "px-2 pt-2"} aria-label={label}>
      {[0, 1, 2, 3].map((index) =>
        compact ? (
          <div key={index} data-browser-row-skeleton="compact" className="flex h-9 items-center gap-2 px-3">
            <Skeleton className="h-3 w-7" />
            <Skeleton className="h-3.5 flex-1" />
            <Skeleton className="h-3 w-5" />
          </div>
        ) : (
          <div key={index} data-browser-row-skeleton="card" className="mb-1 rounded-lg bg-muted/50 px-3 py-2.5">
            <div className="flex h-5 items-center gap-2">
              <Skeleton className="h-3 w-7" />
              <Skeleton className="h-3.5 flex-1" />
              <Skeleton className="h-3 w-10" />
            </div>
            <div className="mt-1.5 flex h-4 items-center">
              <Skeleton className="h-3 w-1/3" />
            </div>
          </div>
        )
      )}
    </div>
  );
}
