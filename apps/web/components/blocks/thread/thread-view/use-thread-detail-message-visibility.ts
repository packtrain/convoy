"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { ConversationHandle } from "@/components/ai-elements/conversation";
import { holdsRow } from "@/components/blocks/thread/message-parts/components/offscreen-rows";
import { rendersAsOwnRow } from "@/lib/threads/message-rows";

/** Live window bounds, in rows a message draws on its own (OS-3176). */
const LIVE_MIN_ROWS = 10;
const LIVE_MAX_ROWS = 30;
const SHOW_MORE_ROWS = 10;
/** One label for revealing loaded rows and fetching a page: the reader can't tell them apart. */
const SHOW_EARLIER = "Show earlier messages";
/** A static marker where a cut stood once the thread's first message is loaded. */
const THREAD_START = "Start of thread";
/** A row never measured counts as a short one (84–92 px in OS-3174). */
const UNMEASURED_ROW_PX = 84;
const NO_FAR_ROWS: ReadonlyMap<string, number> = new Map();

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
  /** Each row's edges relative to the viewport top, and whether it must stay rendered. */
  boxById?: Map<string, RowBox>;
}

type RowBox = { top: number; bottom: number; held: boolean };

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
  const viewportTop = scroller.getBoundingClientRect().top;
  const rects = rows.map((row) => row.getBoundingClientRect());
  const heightById = new Map<string, number>();
  const boxById = new Map<string, RowBox>();
  rows.forEach((row, index) => {
    const { top, height } = rects[index];
    const bottom = top + height;
    const id = row.dataset.messageId ?? "";
    heightById.set(id, (rects[index + 1]?.top ?? bottom) - top);
    boxById.set(id, { top: top - viewportTop, bottom: bottom - viewportTop, held: holdsRow(row) });
  });
  return { following: handle.isFollowing(), viewportHeight: scroller.clientHeight, heightById, boxById };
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

/**
 * While the reader is away, the shown rows that render: the visible ones, then
 * the nearest within one viewport until 30 render. The rest, unless held, come
 * back as id → height to render as empty rows (OS-3177).
 */
export function farRows(shownIds: string[], { boxById, viewportHeight }: TranscriptMeasure): ReadonlyMap<string, number> {
  if (!boxById || shownIds.length <= LIVE_MAX_ROWS) return NO_FAR_ROWS;
  const boxes = shownIds.map((id) => boxById.get(id));
  const gap = (box: RowBox | undefined) =>
    box ? Math.max(0, -box.bottom, box.top - viewportHeight) : Number.POSITIVE_INFINITY;
  const visible = boxes.flatMap((box, index) => (box && box.bottom > 0 && box.top < viewportHeight ? [index] : []));
  const nearest = boxes.reduce((best, box, index) => (gap(box) < gap(boxes[best]) ? index : best), 0);
  let first = visible[0] ?? nearest;
  let last = visible.at(-1) ?? nearest;
  while (last - first + 1 < LIVE_MAX_ROWS) {
    const above = first > 0 ? gap(boxes[first - 1]) : Number.POSITIVE_INFINITY;
    const below = last < boxes.length - 1 ? gap(boxes[last + 1]) : Number.POSITIVE_INFINITY;
    if (Math.min(above, below) > viewportHeight) break;
    if (above <= below) first -= 1;
    else last += 1;
  }
  const far = new Map<string, number>();
  boxes.forEach((box, index) => {
    if (box && !box.held && (index < first || index > last)) far.set(shownIds[index], box.bottom - box.top);
  });
  return far;
}

function sameFarRows(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) {
  return a.size === b.size && [...a].every(([id, height]) => b.get(id) === height);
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
  /** Shown rows rendered empty at this height while the reader is away. */
  far: ReadonlyMap<string, number>;
  /** A cut was shown: when history runs out it becomes the start marker. */
  cutSeen: boolean;
};

function initialWindow(threadId: string, newestId: string | null, liveRows = LIVE_MIN_ROWS): WindowState {
  return {
    threadId,
    liveRows,
    pinnedRows: 0,
    newestId,
    olderRequestStartCount: null,
    olderRequestLoading: false,
    far: NO_FAR_ROWS,
    cutSeen: false,
  };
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
  /** The reader left the live end since the window last slid; their return slides it. */
  away: boolean;
  /** The reader came back to the live end; the pass slides unless a revealed row holds. */
  returned: boolean;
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
    away: false,
    returned: false,
    heightById: new Map(),
  };
}

type Committed = {
  ownRows: Array<{ _id: string }>;
  newestId: string | null;
  liveWindow: WindowState;
  measure?: () => TranscriptMeasure | null;
  isFollowing?: () => boolean;
  onSlideToLive?: (oldestShownId: string | undefined) => void;
};

/**
 * Whether the live window needs a sizing pass: on open, after an appended row,
 * for the second pass, and while unpinned on a resize or when rows load into a
 * window that isn't full. A row leaving the top or a replaced last row is not one.
 */
function needsSizing(sizing: SizingState, { ownRows, liveWindow }: Committed): boolean {
  if (ownRows.length === 0) return false;
  if (!sizing.sized || sizing.remeasure || sizing.appended || sizing.returned) return true;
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
  // A far row's height is its placeholder's: it counts as unmeasured until it renders again.
  liveWindow.far.forEach((_, id) => sizing.heightById.delete(id));
  // Forget rows that left the list, so the memory stays at the loaded window.
  const ownIds = new Set(ownRows.map((message) => message._id));
  for (const id of sizing.heightById.keys()) {
    if (!ownIds.has(id)) sizing.heightById.delete(id);
  }
  const firstPass = !sizing.sized;
  const secondPass = sizing.remeasure;
  const appended = sizing.appended;
  const returned = sizing.returned;
  const slide = appended || returned;
  sizing.sized = true;
  sizing.appended = false;
  sizing.returned = false;
  sizing.sizedForRows = ownRows.length;
  sizing.remeasure = false;
  sizing.viewportChanged = false;
  if (!firstPass && measured?.following === false) {
    // The reader is away from the live end: nothing above them moves, new rows stay pinned.
    return null;
  }
  const idsNewestFirst = ownRows.map((message) => message._id).reverse();
  const counted = liveRowCount(idsNewestFirst, sizing.heightById, measured?.viewportHeight ?? 0);
  const cutRows = idsNewestFirst.slice(counted.rows, liveWindow.liveRows + liveWindow.pinnedRows);
  if (returned && !appended && cutRows.some((id) => measured?.boxById?.get(id)?.held)) {
    // A revealed row holds an unsent form: it stays until an append slides the window.
    sizing.away = false;
    return null;
  }
  sizing.exhausted = counted.exhausted;
  // Only an append slides the window down; a resize or rows loading above only grow it.
  const growOnly = !firstPass && !secondPass && !slide;
  const liveRows = growOnly ? Math.max(liveWindow.liveRows, counted.rows) : counted.rows;
  // Rows above the live size are gone from the view, so the cache may let them go.
  if (slide) committed.onSlideToLive?.(idsNewestFirst[liveRows - 1]);
  // Revealed rows stay revealed until an append slides them out.
  const shownRows = liveWindow.liveRows + liveWindow.pinnedRows;
  const pinnedRows = slide || liveWindow.pinnedRows === 0 ? 0 : Math.max(0, shownRows - liveRows);
  if (slide) sizing.away = false;
  if (liveRows === liveWindow.liveRows && pinnedRows === liveWindow.pinnedRows && liveWindow.far.size === 0) return null;
  sizing.remeasure =
    !secondPass && measured !== null && idsNewestFirst.slice(0, liveRows).some((id) => !sizing.heightById.has(id));
  return { ...liveWindow, liveRows, pinnedRows, far: NO_FAR_ROWS };
}

/**
 * The reader pass, on scroll and after rows change: away from the live end,
 * far rows render empty; back at it, the window slides to its live size.
 * Returns the far rows, or null when they stay as they are.
 */
function placeReader(
  sizing: SizingState,
  { ownRows, liveWindow, measure, isFollowing }: Committed
): ReadonlyMap<string, number> | null {
  if (isFollowing?.() ?? true) {
    // Back at the live end: slide as an append would, in the sizing pass.
    if (sizing.away) sizing.returned = true;
    return null;
  }
  sizing.away = true;
  const shownIds = ownRows.slice(-(liveWindow.liveRows + liveWindow.pinnedRows)).map((message) => message._id);
  if (shownIds.length <= LIVE_MAX_ROWS && liveWindow.far.size === 0) return null;
  const measured = measure?.() ?? null;
  if (!measured) return null;
  const far = farRows(shownIds, measured);
  return sameFarRows(far, liveWindow.far) ? null : far;
}

interface UseThreadDetailMessageVisibilityArgs<T extends ThreadDetailMessageLike> {
  threadId: string;
  messages: T[];
  /** Queued and held messages sit in the composer strip, not the list. */
  queueInStrip?: boolean;
  loadedChunkCount: number;
  /** More history is fetchable, back to the thread's first message. */
  hasOlderChunks: boolean;
  isLoadingOlderChunks: boolean;
  olderHistoryPaused?: boolean;
  /** The request in flight has not answered for a while; `loadOlderChunks` retries it. */
  olderHistoryStalled?: boolean;
  loadOlderChunks: () => void;
  measure?: () => TranscriptMeasure | null;
  /** The view follows the live end; read on every scroll, so it must be cheap. */
  isFollowing?: () => boolean;
  /** The scroller, observed for size changes and scrolling. */
  scrollElement?: () => HTMLElement | null;
  /** Keep the live end visible when a strip below the transcript grows. */
  onViewportShrink?: () => void;
  /** The window slid back to its live size at the live end; the id is its oldest row. */
  onSlideToLive?: (oldestShownId: string | undefined) => void;
  /** Open on this many rows and only ever grow: an Inline fork, which has no scroller to size a window by. */
  fixedStartRows?: number;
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
  isLoadingOlderChunks,
  olderHistoryPaused = false,
  olderHistoryStalled = false,
  loadOlderChunks,
  measure,
  isFollowing,
  scrollElement,
  onViewportShrink,
  onSlideToLive,
  fixedStartRows,
}: UseThreadDetailMessageVisibilityArgs<T>) {
  const [storedWindow, setWindow] = useState(() => initialWindow(threadId, null, fixedStartRows));
  const sizingRef = useRef(initialSizing(threadId));

  const ownRows = useMemo(
    () => messages.filter((message) => rendersAsOwnRow(message, queueInStrip)),
    [messages, queueInStrip]
  );
  const newestId = ownRows.at(-1)?._id ?? null;

  // Adjusted while rendering, so new rows never unmount the top for a frame:
  // they count as pinned until the sizing pass decides whether to slide.
  let liveWindow = storedWindow.threadId === threadId ? storedWindow : initialWindow(threadId, newestId, fixedStartRows);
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
  if (!liveWindow.cutSeen && (hasOlderChunks || ownRows.length > liveWindow.liveRows + liveWindow.pinnedRows)) {
    liveWindow = { ...liveWindow, cutSeen: true };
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

  // The passes read what the last commit showed, not the render that scheduled them.
  const committedRef = useRef({ threadId, ownRows, newestId, liveWindow, measure, isFollowing, onSlideToLive });
  const frameRef = useRef({ scheduled: false, handle: 0 });
  const readerFrameRef = useRef({ scheduled: false, handle: 0 });
  const scheduleSizing = useCallback(() => {
    const frame = frameRef.current;
    if (fixedStartRows !== undefined || frame.scheduled || !needsSizing(sizingRef.current, committedRef.current)) return;
    // Two frames on, `content-visibility` has decided which rows render, so heights
    // are laid out, not 240 px placeholders. Rows sized late sit above the viewport.
    // Scheduled once per trigger, so streamed renders between frames can't postpone it.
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
  }, [fixedStartRows]);
  const scheduleReader = useCallback(() => {
    const frame = readerFrameRef.current;
    if (frame.scheduled) return;
    frame.scheduled = true;
    frame.handle = requestAnimationFrame(() => {
      frame.scheduled = false;
      const latest = committedRef.current;
      if (latest.threadId !== sizingRef.current.threadId) return;
      const far = placeReader(sizingRef.current, latest);
      // Applied to the current window, so a slide not yet committed isn't undone.
      // Committed before this frame paints: later, a jump shows its rows empty for a frame.
      if (far) flushSync(() => setWindow((current) => (current.threadId === latest.threadId ? { ...current, far } : current)));
      scheduleSizing();
    });
  }, [scheduleSizing]);

  // A taller or shorter scroller re-sizes the live window from loaded rows; scrolling places the reader.
  const [viewportChanges, setViewportChanges] = useState(0);
  useEffect(() => {
    const element = scrollElement?.();
    if (!element) {
      return;
    }
    // Stick-to-bottom updates its lock 1 ms after a scroll event, so look again after it.
    let retry: ReturnType<typeof setTimeout> | undefined;
    const handleScroll = () => {
      scheduleReader();
      clearTimeout(retry);
      retry = setTimeout(scheduleReader, 2);
    };
    element.addEventListener("scroll", handleScroll, { passive: true });
    let height = element.clientHeight;
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            const nextHeight = element.clientHeight;
            if (nextHeight === height) return;
            if (nextHeight > 0 && nextHeight < height && isFollowing?.()) {
              onViewportShrink?.();
            }
            height = nextHeight;
            sizingRef.current.viewportChanged = true;
            setViewportChanges((count) => count + 1);
          });
    observer?.observe(element);
    // A disclosure that opens or closes moves rows with no scroll: place them again.
    const content =
      typeof ResizeObserver === "undefined" || !element.firstElementChild
        ? null
        : new ResizeObserver(() => {
            if (sizingRef.current.away) scheduleReader();
          });
    if (element.firstElementChild) content?.observe(element.firstElementChild);
    return () => {
      element.removeEventListener("scroll", handleScroll);
      clearTimeout(retry);
      observer?.disconnect();
      content?.disconnect();
    };
  }, [isFollowing, onViewportShrink, scheduleReader, scrollElement, threadId]);

  useEffect(() => {
    committedRef.current = { threadId, ownRows, newestId, liveWindow, measure, isFollowing, onSlideToLive };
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
    scheduleSizing();
    // Rows joined or left while the reader is away: place them.
    if (sizing.away) scheduleReader();
  }, [isFollowing, liveWindow, measure, newestId, onSlideToLive, ownRows, scheduleReader, scheduleSizing, threadId, viewportChanges]);
  useEffect(
    () => () => {
      // Strict Mode replays effects: a cancelled pass must be schedulable again.
      for (const frame of [frameRef.current, readerFrameRef.current]) {
        if (frame.scheduled) cancelAnimationFrame(frame.handle);
        frame.scheduled = false;
      }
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

  // Rows a slide hid need no request, so a stalled one gives way to them.
  const showOlderMessagesPlaceholder =
    (liveWindow.olderRequestStartCount !== null || isLoadingOlderChunks) && !(olderHistoryStalled && hiddenCount > 0);
  /**
   * Label and clickability are one decision, derived once: a cut is actionable
   * exactly when clicking it can reveal or fetch something. Splitting them into
   * two expressions over the same conditions let a new label become an inert
   * button (or a clickable static marker) by omission (OS-1600).
   */
  const olderMessagesCut =
    hiddenCount > 0
      ? { label: SHOW_EARLIER, actionable: true }
      : hasOlderChunks
        ? {
            label: olderHistoryPaused
              ? "More history remains. Continue loading"
              : SHOW_EARLIER,
            actionable: true,
          }
        : liveWindow.cutSeen
          ? { label: THREAD_START, actionable: false }
          : null;

  return {
    visibleMessages,
    farRowHeights: liveWindow.far,
    showOlderMessagesCut: showOlderMessagesPlaceholder || olderMessagesCut !== null,
    showOlderMessagesLabel: olderMessagesCut?.label,
    showOlderMessagesPlaceholder,
    showOlderMessagesStalled: showOlderMessagesPlaceholder && olderHistoryStalled,
    isOlderMessagesCutActionable: olderMessagesCut?.actionable ?? false,
    handleShowOlderMessages,
  };
}
