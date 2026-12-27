"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** The longest `head…tail` of `text` that `fits`; just `…tail` when none does. */
function cutMiddle(text: string, tailLength: number, fits: (text: string) => boolean) {
  const tail = `…${text.slice(-tailLength).trimStart()}`;
  for (let end = text.length - tailLength - 1; end > 0; end--) {
    const cut = text.slice(0, end).trimEnd() + tail;
    if (fits(cut)) return cut;
  }
  return tail;
}

/**
 * Truncates in the middle so a long name keeps its distinctive end visible (`feat/os-22…agent-attached`).
 * Measured and drawn as one run of text: two spans lose the space they split at and leave a gap after the ellipsis.
 */
export function MiddleTruncate({ text, tailLength = 15, className }: { text: string; tailLength?: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState<{ text: string; label: string } | null>(null);
  const splits = text.length > tailLength * 2;

  useLayoutEffect(() => {
    const element = ref.current;
    if (!splits || !element || typeof ResizeObserver === "undefined") return;
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return;
    const observer = new ResizeObserver(([entry]) => {
      const { fontWeight, fontSize, fontFamily } = getComputedStyle(element);
      context.font = `${fontWeight} ${fontSize} ${fontFamily}`;
      const fits = (label: string) => context.measureText(label).width <= entry.contentRect.width + 0.5;
      setCut(fits(text) ? null : { text, label: cutMiddle(text, tailLength, fits) });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, tailLength, splits]);

  if (!splits) return <span className={cn("min-w-0 truncate", className)}>{text}</span>;
  const label = cut?.text === text ? cut.label : undefined;
  return (
    <span ref={ref} className={cn("grid min-w-0 grid-cols-[minmax(0,1fr)] overflow-hidden", className)}>
      {/* The full name keeps its natural width, and is what screen readers and Copy get. */}
      <span className={cn("col-start-1 row-start-1 truncate", label && "opacity-0")}>{text}</span>
      {label && <span aria-hidden data-slot="middle-truncate-cut" className="pointer-events-none col-start-1 row-start-1 truncate select-none">{label}</span>}
    </span>
  );
}
