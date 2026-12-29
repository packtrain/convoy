"use client";

import { type PointerEvent as ReactPointerEvent, type Ref } from "react";
import { ArrowUp } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  ARROW_STROKE,
  DOT_BASELINE,
  DOT_FONT,
  DOT_RADIUS,
  DOT_RING,
  FILLED_RADIUS,
  HANDLE_RADIUS,
  HANDLE_STROKE,
  INK,
  PEN_STROKE,
  RECT_STROKE,
  arrowHead,
  arrowHeadPoints,
  markScale,
  rectBox,
  shaftEnd,
  type Handle,
  type Band,
  type ImageSize,
  type Shape,
} from "./model";

const END_HANDLES: Handle[] = [{ x: "from", y: "from" }, { x: "to", y: "to" }];
const RECT_HANDLES: Handle[] = [...END_HANDLES, { x: "from", y: "to" }, { x: "to", y: "from" }];

/** One SVG for image and ink, so the editor shows the picture the agent receives. */
export function AnnotatedImage({
  src,
  size,
  shapes,
  draft,
  selectedId,
  svgRef,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onShapePointerDown,
}: {
  src: string;
  size: ImageSize;
  shapes: Shape[];
  draft?: Shape | null;
  selectedId?: string | null;
  svgRef?: Ref<SVGSVGElement>;
  onPointerDown?: (e: ReactPointerEvent<SVGSVGElement>) => void;
  onPointerMove?: (e: ReactPointerEvent<SVGSVGElement>) => void;
  onPointerUp?: (e: ReactPointerEvent<SVGSVGElement>) => void;
  onShapePointerDown?: (id: string, e: ReactPointerEvent<SVGElement>, handle?: Handle) => void;
}) {
  const { width, height } = size;
  const k = markScale(size);
  let n = 0;
  const all = [...shapes, ...(draft ? [draft] : [])];
  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${width} ${height}`}
      className="block h-auto w-full touch-none select-none"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      <image href={src} width={width} height={height} />
      {/* Notes last, like the burned-in copy, so no mark covers a number. */}
      {[...all.filter((s) => s.kind !== "note"), ...all.filter((s) => s.kind === "note")].map((s) => {
        const selected = s.id === selectedId;
        const grab = onShapePointerDown && s !== draft ? (e: ReactPointerEvent<SVGGElement>) => (e.stopPropagation(), onShapePointerDown(s.id, e)) : undefined;
        if (s.kind === "note") {
          n += 1;
          return (
            <g key={s.id} onPointerDown={grab} className={grab ? "cursor-move touch-none" : undefined}>
              {selected ? <circle cx={s.at.x} cy={s.at.y} r={(DOT_RADIUS + 7) * k} fill={INK} opacity={0.25} /> : null}
              <circle cx={s.at.x} cy={s.at.y} r={DOT_RADIUS * k} fill={INK} stroke="#fff" strokeWidth={DOT_RING * k} />
              <text x={s.at.x} y={s.at.y + DOT_BASELINE * k} textAnchor="middle" fontSize={DOT_FONT * k} fontWeight={700} fill="#fff" fontFamily="system-ui, sans-serif">
                {n}
              </text>
            </g>
          );
        }
        const handles =
          selected && (s.kind === "arrow" || s.kind === "line" || s.kind === "rect") && onShapePointerDown
            ? (s.kind === "rect" ? RECT_HANDLES : END_HANDLES).map((h) => (
                <circle
                  key={`${h.x}-${h.y}`}
                  data-handle={`${h.x}-${h.y}`}
                  cx={s[h.x].x}
                  cy={s[h.y].y}
                  r={HANDLE_RADIUS * k}
                  fill="#fff"
                  stroke={INK}
                  strokeWidth={HANDLE_STROKE * k}
                  className="cursor-grab"
                  onPointerDown={(e) => (e.stopPropagation(), onShapePointerDown(s.id, e, h))}
                />
              ))
            : null;
        if (s.kind === "rect") {
          const box = rectBox(s.from, s.to);
          // An outline grabs by its edge only, so a note can still go inside it.
          const edge = { ...box, fill: s.filled ? INK : "none", pointerEvents: s.filled ? "all" : "stroke" } as const;
          return (
            <g key={s.id} onPointerDown={grab} className={grab ? "cursor-move touch-none" : undefined}>
              {grab && !s.filled ? <rect {...edge} fill="none" stroke="transparent" strokeWidth={30 * k} /> : null}
              {selected ? <rect {...box} fill="none" stroke={INK} strokeOpacity={0.25} strokeWidth={22 * k} strokeLinejoin="round" /> : null}
              {s.filled ? <rect {...edge} rx={FILLED_RADIUS * k} /> : <rect {...edge} stroke={INK} strokeWidth={RECT_STROKE * k} strokeLinejoin="round" />}
              {handles}
            </g>
          );
        }
        const head = s.kind === "arrow" ? arrowHead(s.from, s.to, k) : 0;
        const shaft = s.kind === "arrow" ? shaftEnd(s.from, s.to, head) : null;
        const line = s.kind !== "pen" ? { x1: s.from.x, y1: s.from.y, x2: s.to.x, y2: s.to.y } : { points: s.points.map((p) => `${p.x},${p.y}`).join(" ") };
        const Stroke = s.kind !== "pen" ? "line" : "polyline";
        return (
          <g key={s.id} onPointerDown={grab} className={grab ? "cursor-move touch-none" : undefined}>
            {/* A wide invisible stroke so a thin line is easy to grab. */}
            {grab ? <Stroke {...line} fill="none" stroke="transparent" strokeWidth={30 * k} strokeLinecap="round" /> : null}
            {selected ? <Stroke {...line} fill="none" stroke={INK} strokeOpacity={0.25} strokeWidth={22 * k} strokeLinecap="round" strokeLinejoin="round" /> : null}
            <Stroke
              {...line}
              {...(shaft ? { x2: shaft.x, y2: shaft.y } : null)}
              fill="none"
              stroke={INK}
              strokeWidth={(s.kind === "arrow" ? ARROW_STROKE : PEN_STROKE) * k}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {s.kind === "arrow" ? <polygon points={arrowHeadPoints(s.from, s.to, head).map((p) => `${p.x},${p.y}`).join(" ")} fill={INK} /> : null}
            {handles}
          </g>
        );
      })}
    </svg>
  );
}

/** Crop frames over the image; outside them is dimmed. Without `onEdgeDown` they're read-only. */
export function CropFrames({ size, frames, onEdgeDown }: { size: ImageSize; frames: Band[]; onEdgeDown?: (index: number, edge: keyof Band, e: ReactPointerEvent<Element>) => void }) {
  const pct = (y: number) => `${(y / size.height) * 100}%`;
  const edges = [0, ...frames.flatMap((f) => [f.y0, f.y1]), size.height];
  const gaps = Array.from({ length: frames.length + 1 }, (_, i) => ({ y0: edges[2 * i], y1: edges[2 * i + 1] })).filter((g) => g.y1 > g.y0);
  return (
    <div className="pointer-events-none absolute inset-0">
      {gaps.map((g) => (
        <div key={g.y0} className="absolute inset-x-0 bg-black/60" style={{ top: pct(g.y0), height: pct(g.y1 - g.y0) }} />
      ))}
      {frames.map((f, i) => (
        <div key={i} data-crop={i} className="absolute inset-x-0 border-2 border-dashed border-zinc-900" style={{ top: pct(f.y0), height: pct(f.y1 - f.y0) }}>
          <span className="absolute top-2 left-2 rounded-full border border-border bg-background/90 px-2.5 py-0.5 text-xs text-foreground shadow-sm backdrop-blur-sm">
            Crop {i + 1} <span className="tabular-nums text-muted-foreground">· {Math.round(f.y1 - f.y0)}px</span>
          </span>
          {(onEdgeDown ? (["y0", "y1"] as const) : []).map((edge) => (
            <div
              key={edge}
              role="separator"
              aria-label={`Resize crop ${i + 1} ${edge === "y0" ? "top" : "bottom"}`}
              onPointerDown={(e) => (e.stopPropagation(), onEdgeDown?.(i, edge, e))}
              className={cn("pointer-events-auto absolute inset-x-0 flex h-4 cursor-ns-resize touch-none items-center justify-center", edge === "y0" ? "-top-px -translate-y-1/2" : "-bottom-px translate-y-1/2")}
            >
              <span className="h-1.5 w-10 rounded-full bg-zinc-900 ring-2 ring-white" />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** The comment box above its number (below it near the top edge), like the thread comment input without attachments or mentions. */
/** `zoom`: the touch zoom on the image, undone here so the box keeps its size. */
export function NotePopover({ size, note, zoom = 1, onChange, onDone, onRemove }: { size: ImageSize; note: Extract<Shape, { kind: "note" }>; zoom?: number; onChange: (comment: string) => void; onDone: () => void; onRemove: () => void }) {
  const below = note.at.y < size.height * 0.12;
  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      style={{ left: `${(note.at.x / size.width) * 100}%`, top: `${(note.at.y / size.height) * 100}%`, scale: 1 / zoom, transformOrigin: below ? "50% 0" : "50% 100%" }}
      className={cn(
        "absolute z-10 flex w-80 max-w-[90vw] -translate-x-1/2 items-end gap-2 rounded-xl border border-border bg-popover py-2 pr-2 pl-3 text-popover-foreground shadow-lg",
        below ? "mt-6" : "-mt-6 -translate-y-full"
      )}
    >
      <Textarea
        autoFocus
        rows={1}
        value={note.comment}
        maxLength={500}
        placeholder="Add a comment…"
        aria-label="Comment"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          // Not on repeat: holding Backspace to clear the text stops at the empty box.
          if (e.key === "Backspace" && !note.comment && !e.repeat) {
            e.preventDefault();
            return onRemove();
          }
          if (e.key !== "Enter" || e.shiftKey) return;
          e.preventDefault();
          onDone();
        }}
        className="field-sizing-content max-h-40 min-h-0 resize-none border-0 bg-transparent p-0 py-1 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
      />
      <button
        type="button"
        onClick={onDone}
        aria-label="Done"
        disabled={!note.comment.trim()}
        className="flex size-7 shrink-0 items-center justify-center rounded-full bg-foreground text-background disabled:bg-muted-foreground/40"
      >
        <ArrowUp className="size-4" />
      </button>
    </div>
  );
}
