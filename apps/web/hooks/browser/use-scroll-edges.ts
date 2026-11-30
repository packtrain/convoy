"use client";

import { useEffect, useState } from "react";

/**
 * Fades whichever edge of a capped scroller still has content past it, reusing the tab
 * strip's `mask-image` language (interaction request cards, the scheduled messages strip).
 *
 * The peek alone is weak in a mini preview — a cut row can read as a cramped one. It
 * must follow scroll position, not just overflow: a fade left on at the bottom dims the
 * final option, which reads as disabled.
 */
// Each variant is a whole literal class: Tailwind only compiles arbitrary
// values it can see in the source, so these must never be built by
// interpolation.
const FADE_BOTTOM =
  "[mask-image:linear-gradient(to_bottom,black_calc(100%-2rem),transparent)]";
const FADE_TOP =
  "[mask-image:linear-gradient(to_bottom,transparent,black_2rem)]";
const FADE_BOTH =
  "[mask-image:linear-gradient(to_bottom,transparent,black_2rem,black_calc(100%-2rem),transparent)]";

export function scrollEdgeFadeClass(atTop: boolean, atBottom: boolean): string | false {
  if (atTop && atBottom) {
    return false;
  }
  if (atTop) {
    return FADE_BOTTOM;
  }
  return atBottom ? FADE_TOP : FADE_BOTH;
}

type EdgeState = { atTop: boolean; atBottom: boolean };

/**
 * Which edges of a scroller are flush against their content.
 *
 * Both `true` means the content fits and no fade is warranted — dimming the last row of
 * a short list advertises options that don't exist. Scroll position is read passively
 * and committed only when an edge flips, so scrolling doesn't rerender the owner on
 * every frame. Pass the content's `key` (a row count, say) to remeasure when rows change.
 */
export function useScrollEdges(contentKey?: unknown): [
  (node: HTMLElement | null) => void,
  EdgeState,
] {
  const [edges, setEdges] = useState<EdgeState>({ atTop: true, atBottom: true });
  const [node, setNode] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (!node) {
      return;
    }

    const measure = () => {
      // 1px tolerance: sub-pixel layout rounding otherwise reports a
      // pixel-perfect fit as a permanent overflow, and a fully scrolled box as
      // still having a pixel to go.
      const remaining = node.scrollHeight - node.clientHeight - node.scrollTop;
      const next = {
        atTop: node.scrollTop <= 1,
        atBottom: remaining <= 1,
      };
      setEdges((previous) =>
        previous.atTop === next.atTop && previous.atBottom === next.atBottom
          ? previous
          : next
      );
    };

    measure();
    node.addEventListener("scroll", measure, { passive: true });

    if (typeof ResizeObserver === "undefined") {
      return () => node.removeEventListener("scroll", measure);
    }
    // Remeasure as content or size changes: switching tabs, revealing the
    // `Other…` field, resizing the host.
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    // The box is capped, so growth shows up on the content, not the scroller.
    for (const child of Array.from(node.children)) {
      observer.observe(child);
    }
    return () => {
      node.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [node, contentKey]);

  return [setNode, edges];
}
