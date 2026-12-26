"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useHotkey } from "@tanstack/react-hotkeys";
import { MessageSquareQuote } from "lucide-react";
import { Kbd } from "@/components/ui/kbd";
import { formatHotkeyForPlatformLabel, isEditableHotkeyTarget, THREAD_QUOTE_SELECTION_SHORTCUT } from "@/lib/browser/hotkeys";
import { selectionToMarkdown } from "./selection-markdown";

const inlineForkOf = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest("[data-inline-fork]") ?? null;

/** The selection's range when it is non-empty and inside `root`, outside any editable field. */
function transcriptRange(root: HTMLElement | null): Range | null {
  const selection = document.getSelection();
  if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const ancestor = range.commonAncestorContainer;
  if (!root.contains(ancestor) || isEditableHotkeyTarget(ancestor) || !range.toString().trim()) return null;
  // Text inside an Inline fork is quoted into that fork's composer, not the host's.
  if (inlineForkOf(ancestor) !== inlineForkOf(root)) return null;
  return range;
}

const GUTTER = 8;
const TOUCH_HANDLES = 32;

/**
 * Above the visible part of the selection (below on touch screens, or when above would cover what
 * sits over the transcript), kept inside the transcript; null once no selected line is in view.
 */
function anchorFor(range: Range, root: HTMLElement): { top: number; x: number } | null {
  const bounds = root.getBoundingClientRect();
  // A transcript with no height has not been laid out (tests); nothing is clipped then.
  const laidOut = bounds.height > 0;
  let top = Infinity, bottom = -Infinity, left = Infinity, right = -Infinity;
  // Line by line, clipped to the transcript: text past an ellipsis or scrolled away doesn't count.
  for (const line of range.getClientRects()) {
    const clipped = laidOut
      ? { top: Math.max(line.top, bounds.top), bottom: Math.min(line.bottom, bounds.bottom), left: Math.max(line.left, bounds.left), right: Math.min(line.right, bounds.right) }
      : line;
    if (laidOut && (clipped.bottom < clipped.top || clipped.right < clipped.left)) continue;
    top = Math.min(top, clipped.top);
    bottom = Math.max(bottom, clipped.bottom);
    left = Math.min(left, clipped.left);
    right = Math.max(right, clipped.right);
  }
  if (top === Infinity) return null;
  const above = top - 36;
  // Touch: the OS copy menu takes the space above and the handles hang below, so go under the handles.
  const touch = window.matchMedia?.("(pointer: coarse)").matches ?? false;
  const y = touch ? bottom + TOUCH_HANDLES : above < Math.max(bounds.top, GUTTER) ? bottom + GUTTER : above;
  return { top: laidOut ? Math.max(bounds.top + GUTTER, Math.min(y, bounds.bottom - 36)) : y, x: (left + right) / 2 };
}

/**
 * "Add to chat" over a transcript selection, and Mod+L for the same.
 * Spec: docs/specs/thread-selection-quote.md.
 */
export function QuoteSelectionButton({ rootRef, onQuote }: { rootRef: RefObject<HTMLElement | null>; onQuote: (markdown: string) => void }) {
  const [anchor, setAnchor] = useState<{ top: number; x: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // Centred on the selection, clamped to the viewport once the button's width is known.
  useLayoutEffect(() => {
    const button = buttonRef.current;
    if (!button || !anchor) return;
    const width = button.offsetWidth;
    button.style.left = `${Math.max(GUTTER, Math.min(anchor.x - width / 2, window.innerWidth - width - GUTTER))}px`;
  }, [anchor]);

  const quote = useCallback(() => {
    const root = rootRef.current;
    const range = transcriptRange(root);
    if (!root || !range) return false;
    const markdown = selectionToMarkdown(range, root);
    document.getSelection()?.removeAllRanges();
    setAnchor(null);
    onQuote(markdown);
    return true;
  }, [onQuote, rootRef]);

  useEffect(() => {
    const place = () => {
      const root = rootRef.current;
      const range = transcriptRange(root);
      setAnchor(root && range ? anchorFor(range, root) : null);
    };
    document.addEventListener("selectionchange", place);
    // Follows the selection while the transcript scrolls.
    window.addEventListener("scroll", place, true);
    return () => {
      document.removeEventListener("selectionchange", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [rootRef]);

  // Taken only for a selection in this transcript; anywhere else the browser keeps Mod+L.
  useHotkey(
    THREAD_QUOTE_SELECTION_SHORTCUT,
    (event) => {
      if (quote()) event.preventDefault();
    },
    { preventDefault: false, stopPropagation: false, conflictBehavior: "allow" }
  );

  if (!anchor) return null;
  return createPortal(
    <button
      ref={buttonRef}
      type="button"
      aria-keyshortcuts="Control+L Meta+L"
      // mousedown would collapse the selection before the click lands.
      onMouseDown={(event) => event.preventDefault()}
      onClick={quote}
      style={{ top: anchor.top }}
      className="pointer-events-auto fixed z-50 inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md hover:bg-muted"
    >
      <MessageSquareQuote aria-hidden="true" className="size-3.5" />
      Add to chat
      {/* Touch screens have no keyboard to press it on. */}
      <Kbd aria-hidden="true" className="pointer-coarse:hidden">
        {formatHotkeyForPlatformLabel(THREAD_QUOTE_SELECTION_SHORTCUT)}
      </Kbd>
    </button>,
    document.body
  );
}

/**
 * "Add to chat" under selected code lines, and Mod+L for the same while it shows.
 * Spec: docs/specs/thread-selection-quote.md#code-lines.
 */
export function QuoteLinesButton({ onQuote }: { onQuote: () => void }) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  // A kept-mounted hidden pane (the PR reader behind another tab) leaves Mod+L alone.
  useHotkey(
    THREAD_QUOTE_SELECTION_SHORTCUT,
    (event) => {
      if (buttonRef.current?.checkVisibility?.() === false) return;
      event.preventDefault();
      onQuote();
    },
    { preventDefault: false, stopPropagation: false, conflictBehavior: "allow" }
  );
  return (
    <div className="px-3 py-1.5 font-sans">
      <button
        ref={buttonRef}
        type="button"
        aria-keyshortcuts="Control+L Meta+L"
        onClick={onQuote}
        className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-sm hover:bg-muted"
      >
        <MessageSquareQuote aria-hidden="true" className="size-3.5" />
        Add to chat
        <Kbd aria-hidden="true" className="pointer-coarse:hidden">
          {formatHotkeyForPlatformLabel(THREAD_QUOTE_SELECTION_SHORTCUT)}
        </Kbd>
      </button>
    </div>
  );
}
