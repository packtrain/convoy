"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

/** The newest rows, live output included, never unmount. */
const ALWAYS_RENDERED_ROWS = 50;
const ESTIMATED_ROW_HEIGHT_PX = 32;
/** One viewport above and below the visible transcript. */
const NEAR_VIEWPORT_MARGIN = "100% 0px";

interface OffscreenRowsProps {
  count: number;
  /** Stable React key of row `index`; see `anchoredRowKeys`. */
  rowKey: (index: number) => string;
  /** Row `index`'s content, built only while the row renders. */
  renderRow: (index: number) => ReactNode;
  /** The wrapper each row already had. */
  rowClassName: string;
  /** Rows that never unmount: remounting them would read data again. */
  keepRow?: (index: number) => boolean;
}

/**
 * Rows of an oversized list mount only near the viewport (OS-3182). Rows stay
 * flat keyed siblings, so loading earlier rows keeps every mounted row's state.
 * Spec: docs/specs/cli-thread-message-pagination.md#oversized-reply-rule
 */
export function OffscreenRows({ count, rowKey, renderRow, rowClassName, keepRow }: OffscreenRowsProps) {
  const [observer] = useState(createRowObserver);
  useEffect(() => () => observer.disconnect(), [observer]);
  return (
    <>
      {Array.from({ length: count }, (_, index) => (
        <Row
          key={rowKey(index)}
          observer={observer}
          className={rowClassName}
          alwaysRendered={index >= count - ALWAYS_RENDERED_ROWS || (keepRow?.(index) ?? false)}
          render={() => renderRow(index)}
        />
      ))}
    </>
  );
}

/**
 * A row with an id is keyed by it; a row without one by the nearest id above
 * plus its offset, or before the first id by that id minus its distance.
 * `memory` keeps a row's key when the ids around it change: a tool group that
 * grows at either end, or a row that earlier rows loading above now follow.
 */
export function anchoredRowKeys(
  count: number,
  rowIds: (index: number) => readonly string[],
  memory?: Map<string, string>
): string[] {
  const ids = Array.from({ length: count }, (_, index) => rowIds(index));
  // A row without ids is also named by the next id below, so a prepend can find it again.
  const below: (string | undefined)[] = new Array(count);
  for (let index = count - 1, next: string | undefined, distance = 0; index >= 0; index -= 1) {
    if (ids[index].length > 0) {
      next = ids[index][0];
      distance = 0;
    } else {
      distance += 1;
      below[index] = next === undefined ? undefined : `id:${next}~-${distance}`;
    }
  }
  const keys: string[] = [];
  const used = new Set<string>();
  let above: string | undefined;
  let offset = 0;
  for (let index = 0; index < count; index += 1) {
    const own = ids[index];
    let names: string[];
    let fallback: string;
    if (own.length > 0) {
      names = [...own];
      fallback = `id:${own[0]}`;
      offset = 0;
    } else {
      offset += 1;
      const up = above === undefined ? undefined : `${above}~${offset}`;
      names = [up, below[index]].filter((name): name is string => name !== undefined);
      fallback = names[0] ?? `start~${index + 1}`;
    }
    const remembered = names.map((name) => memory?.get(name)).find((key) => key !== undefined && !used.has(key));
    const key = remembered ?? (used.has(fallback) ? `${fallback}#${index}` : fallback);
    used.add(key);
    for (const name of names) {
      memory?.set(name, key);
    }
    if (own.length > 0) {
      above = key;
    }
    keys.push(key);
  }
  return keys;
}

/** Renders every loaded row before a print snapshot (docs/specs/cli-thread-print.md). */
export function renderEveryOffscreenRow() {
  printing = true;
  flushSync(() => {
    for (const row of liveRows) {
      row.reveal();
    }
  });
}

/** Returns rows to the viewport bound after printing. */
export function releaseOffscreenRows() {
  printing = false;
  for (const row of liveRows) {
    row.release();
  }
}

type LiveRow = { reveal: () => void; release: () => void };
/** Rows that can leave the DOM, for printing and selection changes. */
const liveRows = new Set<LiveRow>();
let printing = false;

interface RowProps {
  observer: RowObserver;
  className: string;
  alwaysRendered: boolean;
  render: () => ReactNode;
}

function Row({ observer, className, alwaysRendered, render }: RowProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState(() => ({
    near: alwaysRendered || printing || typeof IntersectionObserver === "undefined",
    // Measured when the row last left the viewport; null until then.
    height: null as number | null,
  }));
  const show = alwaysRendered || view.near;

  useEffect(() => {
    const element = ref.current;
    if (alwaysRendered || !element) {
      return;
    }
    let intersecting = false;
    const leave = (measured?: number) => {
      // An open disclosure or a selection inside keeps the row mounted.
      if (intersecting || printing || element.querySelector('[aria-expanded="true"]') || isSelected(element)) {
        return;
      }
      const height = measured ?? element.getBoundingClientRect().height;
      setView((previous) => (previous.near ? { near: false, height } : previous));
    };
    const row: LiveRow = {
      reveal: () => setView((previous) => (previous.near ? previous : { ...previous, near: true })),
      release: () => leave(),
    };
    liveRows.add(row);
    const stopObserving = observer.observe(element, (entry) => {
      intersecting = entry.isIntersecting;
      if (intersecting) {
        setView((previous) => (previous.near ? previous : { ...previous, near: true }));
      } else {
        leave(entry.boundingClientRect.height);
      }
    });
    return () => {
      liveRows.delete(row);
      stopObserving?.();
    };
  }, [alwaysRendered, observer]);

  useEffect(() => (ref.current ? watchHeight(ref.current) : undefined), []);

  return (
    <div
      ref={ref}
      data-offscreen-row=""
      className={className}
      style={show ? undefined : { height: view.height ?? ESTIMATED_ROW_HEIGHT_PX }}
    >
      {show ? render() : null}
    </div>
  );
}

function isSelected(element: HTMLElement): boolean {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed) {
    return false;
  }
  for (let index = 0; index < selection.rangeCount; index += 1) {
    if (selection.getRangeAt(index).intersectsNode(element)) {
      return true;
    }
  }
  return false;
}

let releasesOnSelectionChange = false;
/** A row held by a selection leaves once the selection clears. */
function releaseOnSelectionChange() {
  if (releasesOnSelectionChange) {
    return;
  }
  releasesOnSelectionChange = true;
  document.addEventListener("selectionchange", () => {
    if (document.getSelection()?.isCollapsed ?? true) {
      for (const row of liveRows) {
        row.release();
      }
    }
  });
}

type RowObserver = ReturnType<typeof createRowObserver>;

/** One IntersectionObserver per list. */
function createRowObserver() {
  let intersections: IntersectionObserver | null = null;
  const onIntersection = new Map<Element, (entry: IntersectionObserverEntry) => void>();

  return {
    observe(element: HTMLElement, callback: (entry: IntersectionObserverEntry) => void) {
      if (typeof IntersectionObserver === "undefined") {
        return undefined;
      }
      releaseOnSelectionChange();
      intersections ??= new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            onIntersection.get(entry.target)?.(entry);
          }
        },
        { root: findScroller(element), rootMargin: NEAR_VIEWPORT_MARGIN }
      );
      onIntersection.set(element, callback);
      intersections.observe(element);
      return () => {
        onIntersection.delete(element);
        intersections?.unobserve(element);
      };
    },
    disconnect() {
      intersections?.disconnect();
      onIntersection.clear();
    },
  };
}

let sizes: ResizeObserver | null = null;
let watched = 0;
const heights = new Map<Element, number>();

/**
 * Where the browser lacks scroll anchoring (`overflow-anchor`), a row above
 * the viewport that changes height shifts its scroller by the change. One
 * observer for the page, so a nested row inside a row wholly above the
 * viewport is left to its parent instead of counted twice.
 */
function watchHeight(element: HTMLElement) {
  if (typeof ResizeObserver === "undefined" || (typeof CSS !== "undefined" && CSS.supports("overflow-anchor", "auto"))) {
    return undefined;
  }
  sizes ??= new ResizeObserver((entries) => {
    const before = new Map(heights);
    for (const entry of entries) {
      const target = entry.target as HTMLElement;
      const height = target.offsetHeight;
      const previous = before.get(target);
      heights.set(target, height);
      const scroller = findScroller(target);
      if (previous === undefined || previous === height || !scroller) {
        continue;
      }
      const viewportTop = scroller.getBoundingClientRect().top;
      const wasAbove = (row: Element, rowHeight: number | undefined) =>
        rowHeight !== undefined && row.getBoundingClientRect().top + rowHeight <= viewportTop;
      const parent = target.parentElement?.closest("[data-offscreen-row]");
      if (!wasAbove(target, previous) || (parent && wasAbove(parent, before.get(parent)))) {
        continue;
      }
      scroller.scrollTop += height - previous;
    }
  });
  sizes.observe(element);
  watched += 1;
  return () => {
    heights.delete(element);
    sizes?.unobserve(element);
    watched -= 1;
    if (watched === 0) {
      sizes?.disconnect();
      sizes = null;
    }
  };
}

function findScroller(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") {
      return node;
    }
  }
  return null;
}
