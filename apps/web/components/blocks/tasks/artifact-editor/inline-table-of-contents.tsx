"use client";

import { useEffect, useRef, useState } from "react";

import { Pin, PinOff } from "lucide-react";

import { TableOfContents, TocList } from "./table-of-contents";
import type { TocHeading } from "./toc-headings";
import { useTableOfContents } from "./use-table-of-contents";
import { cn } from "@/lib/utils";

const TOP_OFFSET = 96;
const defaultInlineInset = 16;
const markerHeight = 2;
const maxRailHeight = 360;
const PIN_BUTTON_CLASS =
  "inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";

function markerGap(markerCount: number) {
  if (markerCount < 2) {
    return 0;
  }

  const gap = (maxRailHeight - markerCount * markerHeight) / (markerCount - 1);

  return Math.min(10, Math.max(2, gap));
}

/** Pinned toolbar row height, in px, until the toolbar is measured. */
const UNMEASURED_TOOLBAR_HEIGHT = 41;

/** The editor toolbar's height, kept current, so the pinned header's bottom border lines up with it. */
function useToolbarHeight(editorRootRef: React.RefObject<HTMLElement | null>, enabled: boolean) {
  const [height, setHeight] = useState(UNMEASURED_TOOLBAR_HEIGHT);
  useEffect(() => {
    const toolbar = enabled ? editorRootRef.current?.querySelector('[role="toolbar"]') : null;
    if (!toolbar) return;
    const sync = () => setHeight(Math.round(toolbar.getBoundingClientRect().height));
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [editorRootRef, enabled]);
  return height;
}

/**
 * The desktop table of contents: a marker rail with a flyout, or, when `pinned`, a sidebar at the editor's left
 * (docs/specs/task-artifacts.md#table-of-contents). One component for both, so pinning doesn't replay the URL hash.
 */
export function InlineTableOfContents({
  headings,
  editorRootRef,
  scrollContainerRef,
  title = "Table of contents",
  pinned = false,
  onPinnedChange,
}: {
  headings: TocHeading[];
  editorRootRef: React.RefObject<HTMLElement | null>;
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
  title?: string;
  pinned?: boolean;
  onPinnedChange?: (pinned: boolean) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [scrollportHeight, setScrollportHeight] = useState<number | null>(null);
  const { scrollToHeading, visibleActiveHeadingId } = useTableOfContents({
    headings,
    editorRootRef,
    scrollContainerRef,
    topOffset: TOP_OFFSET,
    updateHash: true,
  });

  // Only the scrollport's size is measured (never its scroll offset), so the
  // rail never has to be repositioned while scrolling.
  useEffect(() => {
    const scrollContainer = scrollContainerRef?.current;

    if (!scrollContainer) {
      return;
    }

    const observer = new ResizeObserver(([entry]) => {
      setScrollportHeight(entry.contentRect.height);
    });

    observer.observe(scrollContainer);

    return () => observer.disconnect();
  }, [scrollContainerRef]);
  const toolbarHeight = useToolbarHeight(editorRootRef, pinned);

  // Escape closes the flyout wherever focus is (it also opens on hover); focus inside it returns to the trigger.
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // Claimed, so the task panel's Escape (window, bubble phase) doesn't also close the panel.
      event.preventDefault();
      if (wrapperRef.current?.contains(document.activeElement)) triggerRef.current?.focus();
      setIsOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOpen]);

  if (pinned) {
    return (
      <div className="hidden w-60 shrink-0 border-r border-border md:block">
        <TableOfContents
          headings={headings}
          title={title}
          activeHeadingId={visibleActiveHeadingId}
          onSelect={scrollToHeading}
          className="rounded-none border-none bg-transparent shadow-none lg:sticky lg:top-0"
          headerClassName="bg-card px-3 py-0"
          headerStyle={{ height: toolbarHeight }}
          action={
            <button
              type="button"
              aria-label="Unpin table of contents"
              title="Unpin table of contents"
              className={PIN_BUTTON_CLASS}
              onClick={() => onPinnedChange?.(false)}
            >
              <PinOff className="size-4" />
            </button>
          }
        />
      </div>
    );
  }

  if (headings.length === 0) {
    return null;
  }

  return (
    // Spans the editor root so a scrollport-tall sticky box can hold the rail centered through CSS
    // alone — nothing recomputes per frame, so it can't lag behind scrolling. Absolute, not fixed,
    // so overlay surfaces with transformed ancestors don't shift the rail's containing block.
    <div
      className="pointer-events-none absolute inset-y-0 z-30 hidden md:block"
      style={{ left: defaultInlineInset }}
    >
      <div
        className="sticky top-0 flex items-center"
        style={{ height: scrollportHeight ?? "100dvh" }}
      >
        <div
          ref={wrapperRef}
          className={cn(
            "pointer-events-auto relative flex max-h-[min(60vh,420px)] items-start justify-start"
          )}
          onBlur={(event) => {
            const nextTarget = event.relatedTarget;

            if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) {
              return;
            }

            setIsOpen(false);
          }}
          onClick={() => setIsOpen(true)}
          onMouseEnter={() => setIsOpen(true)}
          // Keyboard focus inside keeps it open; it would turn inert under the focused entry.
          onMouseLeave={(event) => !event.currentTarget.contains(document.activeElement) && setIsOpen(false)}
        >
          {/* The one Tab stop; the closed flyout is inert, so its entries add none. */}
          <button
            ref={triggerRef}
            type="button"
            aria-label="Table of contents"
            aria-expanded={isOpen}
            className="relative z-10 flex cursor-pointer flex-col items-start justify-center rounded-full px-1.5 py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span
              aria-hidden="true"
              className="flex flex-col items-start justify-center"
              // Every heading gets a marker so the rail maps the whole document;
              // the gap tightens as headings pile up to keep it from overflowing.
              style={{ gap: markerGap(headings.length) }}
            >
              {headings.map((heading) => {
                const depthOffset = Math.min(heading.depth - 1, 3) * 4;
                const width = Math.max(8, 18 - depthOffset);
                const isActive = heading.id === visibleActiveHeadingId;

                return (
                  <span
                    key={heading.id}
                    className={cn(
                      "h-0.5 rounded-full transition-colors",
                      isActive ? "bg-primary" : "bg-primary/25"
                    )}
                    style={{
                      width,
                    }}
                  />
                );
              })}
            </span>
          </button>

          <nav
            aria-label={title}
            inert={!isOpen}
            className={cn(
              "absolute left-5 top-[-10px] z-20 w-[248px] px-2.5 transition-all duration-200",
              isOpen
                ? "pointer-events-auto translate-x-0 opacity-100"
                : "pointer-events-none -translate-x-2 opacity-0"
            )}
          >
            <div className="max-h-96 overflow-auto rounded-2xl border border-border bg-popover p-3 text-popover-foreground shadow-[var(--shadow-elevated)]">
              <div className="mb-1 flex min-h-7 items-center gap-2">
                <p className="m-0 min-w-0 flex-1 truncate pl-2 text-sm font-semibold" title={title}>
                  {title}
                </p>
                {onPinnedChange && (
                  <button
                    type="button"
                    aria-label="Pin table of contents"
                    title="Pin table of contents"
                    className={PIN_BUTTON_CLASS}
                    onClick={(event) => {
                      // The wrapper's click would reopen the flyout, and it would come back open on unpin.
                      event.stopPropagation();
                      setIsOpen(false);
                      onPinnedChange(true);
                    }}
                  >
                    <Pin className="size-3.5" />
                  </button>
                )}
              </div>
              <TocList headings={headings} activeHeadingId={visibleActiveHeadingId} onSelect={scrollToHeading} />
            </div>
          </nav>
        </div>
      </div>
    </div>
  );
}
