"use client";

import type { TocHeading } from "./toc-headings";
import { cn } from "@/lib/utils";

type TocListProps = {
  headings: TocHeading[];
  activeHeadingId: string | null;
  onSelect: (index: number) => void;
};

/** The heading buttons; the caller owns scrolling and the active heading (`useTableOfContents`). */
export function TocList({ headings, activeHeadingId, onSelect }: TocListProps) {
  return (
    <ol className="m-0 grid list-none gap-1 p-0">
      {headings.map((heading, index) => {
        const isActive = heading.id === activeHeadingId;

        return (
          <li key={heading.id} className="min-w-0">
            <button
              type="button"
              aria-current={isActive ? "location" : undefined}
              title={heading.title}
              className={cn(
                "flex min-h-8 w-full cursor-pointer items-center rounded-md px-2 py-1.5 text-left text-sm leading-5 transition-colors",
                "text-muted-foreground hover:bg-accent hover:text-foreground",
                isActive && "bg-accent text-foreground",
                heading.depth === 2 && "pl-5",
                heading.depth === 3 && "pl-8",
                heading.depth >= 4 && "pl-11"
              )}
              onClick={() => onSelect(index)}
            >
              <span className="min-w-0 truncate">{heading.title}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** The heading list in a titled card, for the mobile drawer and the pinned sidebar. */
export function TableOfContents({
  title,
  className,
  action,
  headerClassName,
  headerStyle,
  ...list
}: TocListProps & {
  title: string;
  className?: string;
  action?: React.ReactNode;
  headerClassName?: string;
  headerStyle?: React.CSSProperties;
}) {
  return (
    <aside className={cn("min-w-0 rounded-[20px] border border-border bg-card shadow-[var(--shadow-soft)]", className)}>
      <div className={cn("flex items-center gap-2 border-b border-border bg-muted px-4 py-3", headerClassName)} style={headerStyle}>
        <h2 className="m-0 flex-1 truncate text-sm font-semibold">{title}</h2>
        {action}
      </div>
      {list.headings.length === 0 ? (
        <p className="m-0 px-4 py-4 text-sm leading-6 text-muted-foreground">Add headings in the editor to populate this outline.</p>
      ) : (
        <nav aria-label={title} className="p-2">
          <TocList {...list} />
        </nav>
      )}
    </aside>
  );
}
