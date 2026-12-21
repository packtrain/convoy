"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ConversationHandle } from "@/components/ai-elements/conversation";
import { rendersAsOwnRow } from "@/lib/threads/message-rows";

/** Live window bounds, in rows a message draws on its own (OS-3176). */
const LIVE_MIN_ROWS = 10;
const LIVE_MAX_ROWS = 30;
const SHOW_MORE_ROWS = 10;
/** A row never measured counts as a short one (84–92 px in OS-3174). */
const UNMEASURED_ROW_PX = 84;

interface ThreadDetailMessageLike {
  _id: string;
  role: "user" | "assistant";
  steeredAt?: number;
  processedAt?: number;
}

/** What the transcript looks like right now; `null` before it mounts. */
export interface TranscriptMeasure {
  /** The view follows the live end (stick-to-bottom lock). */
  following: boolean;
  viewportHeight: number;
  /** Row height including the gap below it, by message id. */
  heightById: Map<string, number>;
}

/**
 * Reads the mounted rows. A row's height runs to the next row's top, so the
 * gap and any divider count; a skipped `content-visibility` row counts as laid out.
 */
export function measureTranscriptRows(handle: ConversationHandle | null): TranscriptMeasure | null {
  const scroller = handle?.scrollElement();
  if (!handle || !scroller) {
    return null;
  }
  // The fork prefix shares the scroller; its rows are not this list's.
  const rows = [...scroller.querySelectorAll<HTMLElement>("[data-thread-message-row][data-message-id]")].filter(
    (row) => !row.closest("[data-thread-fork-prefix]")
  );
  const tops = rows.map((row) => row.getBoundingClientRect().top);
  const heightById = new Map<string, number>();
  rows.forEach((row, index) => {
    const height = (tops[index + 1] ?? tops[index] + row.getBoundingClientRect().height) - tops[index];
    heightById.set(row.dataset.messageId ?? "", height);
  });
  return { following: handle.isFollowing(), viewportHeight: scroller.clientHeight, heightById };
}

/**
 * Newest rows that fill the viewport plus one viewport above it, between 10
 * and 30. Uses only rows already loaded.
 */
function liveRowCount(
  idsNewestFirst: string[],
  heightById: Map<string, number>,
  viewportHeight: number
): { rows: number; exhausted: boolean } {
  let filled = 0;
  for (let index = 0; index < idsNewestFirst.length; index += 1) {
    if (index >= LIVE_MAX_ROWS || (index >= LIVE_MIN_ROWS && filled >= 2 * viewportHeight)) {
      return { rows: index, exhausted: false };
    }
    filled += heightById.get(idsNewestFirst[index]) ?? UNMEASURED_ROW_PX;
  }
  // Ran out of loaded rows: more loading above may still fill the window.
  return {
    rows: Math.min(LIVE_MAX_ROWS, Math.max(LIVE_MIN_ROWS, idsNewestFirst.length)),
    exhausted: idsNewestFirst.length < LIVE_MAX_ROWS,
  };
}

type WindowState = {
  threadId: string;
  liveRows: number;
  /** Rows kept above the live window: Show more, or rows that arrived while the reader was away. */
  pinnedRows: number;
  /** Newest own row already counted; rows after it are new. */
  newestId: string | null;
  olderRequestStartCount: number | null;
  /** The request has been seen loading; its end clears the marker. */
  olderRequestLoading: boolean;
};

function initialWindow(threadId: string, newestId: string | null): WindowState {
  return { threadId, liveRows: LIVE_MIN_ROWS, pinnedRows: 0, newestId, olderRequestStartCount: null, olderRequestLoading: false };
}

/** Own rows after `id`; 0 when `id` is gone (an edit replaced it) or null. */
function rowsAfter(ownRows: Array<{ _id: string }>, id: string | null): number {
  const index = id === null ? -1 : ownRows.findLastIndex((message) => message._id === id);
  return index < 0 ? 0 : ownRows.length - 1 - index;
}

/** Sizing-pass bookkeeping; never read while rendering. */
type SizingState = {
  threadId: string;
  sized: boolean;
  /** Newest own row of the last commit, to tell an append from a replacement. */
  committedNewestId: string | null;
  /** A row was appended since the last pass: the pass may slide. */
  appended: boolean;
  sizedForRows: number;
  /** The last pass ran out of loaded rows before filling the window. */
  exhausted: boolean;
  /** A second pass reads the rows the first one mounted. */
  remeasure: boolean;
  viewportChanged: boolean;
  heightById: Map<string, number>;
};

function initialSizing(threadId: string): SizingState {
  return {
    threadId,
    sized: false,
    committedNewestId: null,
    appended: false,
    sizedForRows: 0,
    exhausted: false,
    remeasure: false,
    viewportChanged: false,
    heightById: new Map(),
  };
}

type Committed = {
  ownRows: Array<{ _id: string }>;
  newestId: string | null;
  liveWindow: WindowState;
  measure?: () => TranscriptMeasure | null;
};

/**
 * Whether the live window needs a sizing pass: on open, after an appended row,
 * for the second pass, and while unpinned on a resize or when rows load into a
 * window that isn't full. A row leaving the top or a replaced last row is not one.
 */
function needsSizing(sizing: SizingState, { ownRows, liveWindow }: Committed): boolean {
  if (ownRows.length === 0) return false;
  if (!sizing.sized || sizing.remeasure || sizing.appended) return true;
  const filling =
    ownRows.length > sizing.sizedForRows && (sizing.exhausted || sizing.sizedForRows < liveWindow.liveRows);
  return liveWindow.pinnedRows === 0 && (sizing.viewportChanged || filling);
}

/** One sizing pass; the next window, or null when it stays as it is. */
function sizeLiveWindow(sizing: SizingState, committed: Committed): WindowState | null {
  const { ownRows, liveWindow, measure } = committed;
  if (!needsSizing(sizing, committed)) return null;
  const measured = measure?.() ?? null;
  measured?.heightById.forEach((height, id) => sizing.heightById.set(id, height));
  // Forget rows that left the list, so the memory stays at the loaded window.
  const ownIds = new Set(ownRows.map((message) => message._id));
  for (const id of sizing.heightById.keys()) {
    if (!ownIds.has(id)) sizing.heightById.delete(id);
  }
  const firstPass = !sizing.sized;
  const secondPass = sizing.remeasure;
  const slide = sizing.appended;
  sizing.sized = true;
  sizing.appended = false;
  sizing.sizedForRows = ownRows.length;
  sizing.remeasure = false;
  sizing.viewportChanged = false;
  if (!firstPass && measured?.following === false) {
    // The reader is away from the live end: nothing above them moves, new rows stay pinned.
    return null;
  }
  const idsNewestFirst = ownRows.map((message) => message._id).reverse();
  const counted = liveRowCount(idsNewestFirst, sizing.heightById, measured?.viewportHeight ?? 0);
  sizing.exhausted = counted.exhausted;
  // Only an append slides the window down; a resize or rows loading above only grow it.
  const growOnly = !firstPass && !secondPass && !slide;
  const liveRows = growOnly ? Math.max(liveWindow.liveRows, counted.rows) : counted.rows;
  // Revealed rows stay revealed until an append slides them out.
  const shownRows = liveWindow.liveRows + liveWindow.pinnedRows;
  const pinnedRows = slide || liveWindow.pinnedRows === 0 ? 0 : Math.max(0, shownRows - liveRows);
  if (liveRows === liveWindow.liveRows && pinnedRows === liveWindow.pinnedRows) return null;
  sizing.remeasure =
    !secondPass && measured !== null && idsNewestFirst.slice(0, liveRows).some((id) => !sizing.heightById.has(id));
  return { ...liveWindow, liveRows, pinnedRows };
}

interface UseThreadDetailMessageVisibilityArgs<T extends ThreadDetailMessageLike> {
  threadId: string;
  messages: T[];
  /** Queued and held messages sit in the composer strip, not the list. */
  queueInStrip?: boolean;
  loadedChunkCount: number;
  hasOlderChunks: boolean;
  /**
   * History exists above the capped envelope window (OS-1600). Chunk
   * pagination cannot reach it, so the cut stays visible as a truthful "there
   * is more above" marker rather than disappearing at the window edge.
   */
  hasOlderEnvelopes?: boolean;
  isLoadingOlderChunks: boolean;
  olderHistoryPaused?: boolean;
  loadOlderChunks: () => void;
  measure?: () => TranscriptMeasure | null;
  /** The scroller, observed for size changes. */
  scrollElement?: () => HTMLElement | null;
}

/**
 * The live transcript window: the newest own rows plus a viewport of buffer,
 * sliding by row at the live end. Spec: docs/specs/cli-thread-message-pagination.md.
 */
export function useThreadDetailMessageVisibility<
  T extends ThreadDetailMessageLike,
>({
  threadId,
  messages,
  queueInStrip = false,
  loadedChunkCount,
  hasOlderChunks,
  hasOlderEnvelopes = false,
  isLoadingOlderChunks,
  olderHistoryPaused = false,
  loadOlderChunks,
  measure,
  scrollElement,
}: UseThreadDetailMessageVisibilityArgs<T>) {
  const [storedWindow, setWindow] = useState(() => initialWindow(threadId, null));
  const sizingRef = useRef(initialSizing(threadId));

  const ownRows = useMemo(
    () => messages.filter((message) => rendersAsOwnRow(message, queueInStrip)),
    [messages, queueInStrip]
  );
  const newestId = ownRows.at(-1)?._id ?? null;

  // Adjusted while rendering, so new rows never unmount the top for a frame:
  // they count as pinned until the sizing pass decides whether to slide.
  let liveWindow = storedWindow.threadId === threadId ? storedWindow : initialWindow(threadId, newestId);
  if (liveWindow.newestId !== newestId) {
    const addedRows = rowsAfter(ownRows, liveWindow.newestId);
    liveWindow = { ...liveWindow, pinnedRows: liveWindow.pinnedRows + addedRows, newestId };
  }
  // The click's marker covers the render before the request starts loading.
  // It ends with that loading cycle, finished or cancelled, never on cache size alone.
  if (liveWindow.olderRequestStartCount !== null) {
    if (isLoadingOlderChunks && !liveWindow.olderRequestLoading) {
      liveWindow = { ...liveWindow, olderRequestLoading: true };
    } else if (
      (liveWindow.olderRequestLoading && !isLoadingOlderChunks) ||
      loadedChunkCount > liveWindow.olderRequestStartCount ||
      !hasOlderChunks
    ) {
      liveWindow = { ...liveWindow, olderRequestStartCount: null, olderRequestLoading: false };
    }
  }
  if (liveWindow !== storedWindow) {
    setWindow(liveWindow);
  }
  const shownRows = liveWindow.liveRows + liveWindow.pinnedRows;

  const { visibleMessages, hiddenCount } = useMemo(() => {
    const cutRow = ownRows.length > shownRows ? ownRows[ownRows.length - shownRows] : undefined;
    const startIdx = cutRow ? messages.indexOf(cutRow) : 0;
    return { visibleMessages: messages.slice(startIdx), hiddenCount: startIdx };
  }, [messages, ownRows, shownRows]);

  // A taller or shorter scroller re-sizes the live window from loaded rows.
  const [viewportChanges, setViewportChanges] = useState(0);
  useEffect(() => {
    const element = scrollElement?.();
    if (!element || typeof ResizeObserver === "undefined") {
      return;
    }
    let height = element.clientHeight;
    const observer = new ResizeObserver(() => {
      if (element.clientHeight === height) return;
      height = element.clientHeight;
      sizingRef.current.viewportChanged = true;
      setViewportChanges((count) => count + 1);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollElement, threadId]);

  // The sizing pass reads what the last commit showed, not the render that scheduled it.
  const committedRef = useRef({ threadId, ownRows, newestId, liveWindow, measure });
  const frameRef = useRef({ scheduled: false, handle: 0 });
  useEffect(() => {
    committedRef.current = { threadId, ownRows, newestId, liveWindow, measure };
    if (sizingRef.current.threadId !== threadId) {
      sizingRef.current = initialSizing(threadId);
    }
    // Compared commit to commit, so an anchor that later slides out of the
    // envelope window can't hide an append from a deferred pass.
    const sizing = sizingRef.current;
    if (sizing.committedNewestId !== newestId) {
      if (rowsAfter(ownRows, sizing.committedNewestId) > 0) sizing.appended = true;
      sizing.committedNewestId = newestId;
    }
    if (needsSizing(sizingRef.current, committedRef.current) && !frameRef.current.scheduled) {
      // Two frames on, `content-visibility` has decided which rows render, so heights
      // are laid out, not 240 px placeholders. Rows sized late sit above the viewport.
      // Scheduled once per trigger, so streamed renders between frames can't postpone it.
      const frame = frameRef.current;
      frame.scheduled = true;
      frame.handle = requestAnimationFrame(() => {
        frame.handle = requestAnimationFrame(() => {
          frame.scheduled = false;
          const latest = committedRef.current;
          if (latest.threadId !== sizingRef.current.threadId) return;
          const next = sizeLiveWindow(sizingRef.current, latest);
          if (next) setWindow(next);
        });
      });
    }
  }, [liveWindow, measure, newestId, ownRows, threadId, viewportChanges]);
  useEffect(
    () => () => {
      // Strict Mode replays effects: a cancelled pass must be schedulable again.
      if (frameRef.current.scheduled) cancelAnimationFrame(frameRef.current.handle);
      frameRef.current.scheduled = false;
    },
    []
  );

  const handleShowOlderMessages = useCallback(() => {
    // Loaded rows first: fetching while some are hidden would pay for pages
    // nobody asked to see yet.
    const fetchOlder = hiddenCount === 0 && hasOlderChunks;
    if (fetchOlder) {
      loadOlderChunks();
    }
    const visibleRows = Math.min(ownRows.length, shownRows);
    // A pass still pending for an earlier append must not clear these pins.
    sizingRef.current.appended = false;
    setWindow({
      ...liveWindow,
      pinnedRows: Math.max(0, visibleRows - liveWindow.liveRows) + SHOW_MORE_ROWS,
      olderRequestStartCount: fetchOlder ? loadedChunkCount : null,
      olderRequestLoading: false,
    });
  }, [hasOlderChunks, hiddenCount, loadOlderChunks, loadedChunkCount, ownRows.length, shownRows, liveWindow]);

  const showOlderMessagesPlaceholder =
    liveWindow.olderRequestStartCount !== null || isLoadingOlderChunks;
  /**
   * Label and clickability are one decision, derived once: a cut is actionable
   * exactly when clicking it can reveal or fetch something. Splitting them into
   * two expressions over the same conditions let a new label become an inert
   * button (or a clickable static marker) by omission (OS-1600).
   */
  const olderMessagesCut =
    hiddenCount > 0
      ? { label: "Show more messages", actionable: true }
      : hasOlderChunks
        ? {
            label: olderHistoryPaused
              ? "More history remains. Continue loading"
              : "Show more",
            actionable: true,
          }
        : // Nothing left to fetch, but the thread is longer than the envelope
          // window — say so instead of implying the history starts here.
          hasOlderEnvelopes
          ? { label: "Beginning of loaded history", actionable: false }
          : null;

  return {
    visibleMessages,
    showOlderMessagesCut: showOlderMessagesPlaceholder || olderMessagesCut !== null,
    showOlderMessagesLabel: olderMessagesCut?.label,
    showOlderMessagesPlaceholder,
    isOlderMessagesCutActionable: olderMessagesCut?.actionable ?? false,
    handleShowOlderMessages,
  };
}
