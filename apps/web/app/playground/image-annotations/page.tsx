"use client";

import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ArrowLeft, ArrowUp, FileImage, ArrowUpRight, MapPin, MousePointer2, Paperclip, PenLine, Pencil, Trash2, Undo2, X } from "lucide-react";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { PromptInput, PromptInputFooter, PromptInputHeader, PromptInputSubmit, PromptInputTools } from "@/components/ai-elements/prompt-input";
import { ThreadAttachmentPill } from "@/components/blocks/thread/thread-attachment-pill";
import { Button } from "@/components/ui/button";
import { Dialog as DialogPrimitive } from "radix-ui";
import { Dialog, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { AppLink, routeTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";

/** Every fixture is 1200px wide, so mark sizes below are relative to that width. */
const W = 1200;
/** Fixed ink: the flattened copy looks the same in light and dark threads. */
const INK = "#e11d48";

type Point = { x: number; y: number };
type Shape =
  | { kind: "marker"; id: string; at: Point; comment: string }
  | { kind: "arrow"; id: string; from: Point; to: Point }
  | { kind: "pen"; id: string; points: Point[] };
type ArrowEnd = "from" | "to";
type Tool = "select" | "marker" | "arrow" | "pen";
type Img = { fileName: string; src: string; w: number; h: number };
/** A vertical slice of the original, in image pixels. */
type Band = { y0: number; y1: number };
/** `frames`: crop frames the user resized. `whole`: the Send whole image toggle. */
type Marks = { shapes: Shape[]; frames?: Band[]; whole?: boolean };
type Attachment = Marks & { id: string; image: Img };
type Sent = { text: string; attachments: Attachment[] };

/** A fake app screenshot, so the mockup needs no binary fixture. Grows taller with more rows. */
function page(fileName: string, title: string, sections: { heading?: string; rows: string[] }[]): Img {
  let y = 150;
  const body = sections
    .map(({ heading, rows }) => {
      let out = "";
      if (heading) {
        out += `<text x="300" y="${y + 24}" font-size="20" font-weight="600" fill="#18181b">${heading}</text>`;
        y += 48;
      }
      for (const row of rows) {
        out += `<rect x="300" y="${y}" width="860" height="60" rx="8" fill="#fff" stroke="#e4e4e7"/><circle cx="332" cy="${y + 30}" r="8" fill="#6366f1"/><text x="356" y="${y + 36}" font-size="17" fill="#18181b">${row}</text><rect x="1040" y="${y + 18}" width="96" height="24" rx="12" fill="#f4f4f5"/><text x="1088" y="${y + 35}" font-size="12" fill="#71717a" text-anchor="middle">Enabled</text>`;
        y += 76;
      }
      return out;
    })
    .join("");
  const h = Math.max(750, y + 40);
  const nav = ["Inbox", "My tasks", "Threads", "Settings"]
    .map((label, i) => `<rect x="20" y="${110 + i * 44}" width="220" height="34" rx="6" fill="${i === 3 ? "#e4e4e7" : "none"}"/><text x="36" y="${133 + i * 44}" font-size="15" fill="#3f3f46">${label}</text>`)
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${h}" viewBox="0 0 ${W} ${h}" font-family="system-ui, sans-serif"><rect width="${W}" height="${h}" fill="#fafafa"/><rect width="260" height="${h}" fill="#f4f4f5"/><rect x="20" y="28" width="32" height="32" rx="8" fill="#18181b"/><text x="64" y="50" font-size="17" font-weight="600" fill="#18181b">Opensana</text>${nav}<text x="300" y="92" font-size="28" font-weight="600" fill="#18181b">${title}</text><rect x="1020" y="64" width="140" height="40" rx="8" fill="#18181b"/><text x="1090" y="90" font-size="15" fill="#fff" text-anchor="middle">Save</text>${body}</svg>`;
  return { fileName, src: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`, w: W, h };
}

const AGENT_IMAGE = page("automations-settings.png", "Automations", [
  { rows: ["When a PR opens → Generate a PR guide", "When a check fails → Start a fix thread", "Every weekday 9:00 → Triage new issues", "When a task moves to Done → Post to Slack"] },
]);
/** The kind of full-page capture agents send: thousands of pixels tall. */
const FULL_PAGE_IMAGE = page("project-settings-full-page.png", "Project settings", [
  { heading: "General", rows: ["Project name · Opensana", "Task prefix · OS", "Default list · Backlog", "Time zone · Europe/Berlin", "Week starts on · Monday"] },
  { heading: "Members", rows: ["Alex Kim · Admin", "Sam Rivera · Member", "Jordan Lee · Member", "Priya Shah · Member", "Chris Novak · Guest", "Taylor Brooks · Guest"] },
  { heading: "Automations", rows: ["When a PR opens → Generate a PR guide", "When a check fails → Start a fix thread", "Every weekday 9:00 → Triage new issues", "When a task moves to Done → Post to Slack"] },
  { heading: "Integrations", rows: ["GitHub · opensana/convoy", "Slack · #convoy-alerts", "Linear import · finished", "Sentry · not connected", "Vercel previews · on"] },
  { heading: "Agents", rows: ["Default runtime · Claude", "Reviewer agent · on", "Max parallel threads · 4", "Worktrees · one per thread", "Usage alerts · 80%"] },
  { heading: "Webhooks", rows: ["task.created → hooks.opensana.dev", "thread.finished → hooks.opensana.dev", "pr.merged → ci.opensana.dev", "check.failed → pager.opensana.dev"] },
  { heading: "Danger zone", rows: ["Archive project", "Transfer ownership", "Delete project"] },
]);
const AGENT_ATTACHMENTS: Attachment[] = [
  { id: "agent", image: AGENT_IMAGE, shapes: [] },
  { id: "agent-full", image: FULL_PAGE_IMAGE, shapes: [] },
];
const DRAFT_IMAGE = page("Screenshot 2026-12-15 at 10.12.png", "Recurring tasks", [{ rows: ["Weekly dependency bump", "Monthly invoice review", "Daily standup notes"] }]);

const markers = (shapes: Shape[]) => shapes.filter((s): s is Extract<Shape, { kind: "marker" }> => s.kind === "marker");
const newId = () => Math.random().toString(36).slice(2);
const isAnnotated = (a: Marks) => a.shapes.length > 0;
const annotatedName = (image: Img, part?: number) => image.fileName.replace(/(\.\w+)?$/, `-annotated${part ? `-${part}` : ""}.png`);

/** Taller than twice its width: only these get cut into crops. */
const isTall = (image: Img) => image.h > image.w * 2;
/** Context kept above and below a mark. ponytail: both numbers are guesses, tune on real agent screenshots. */
const context = (image: Img) => Math.max(300, image.w / 4);
const MERGE_GAP = 120;

function extent(s: Shape): Band {
  const ys = s.kind === "marker" ? [s.at.y - 22, s.at.y + 22] : s.kind === "arrow" ? [s.from.y, s.to.y] : s.points.map((p) => p.y);
  return { y0: Math.min(...ys), y1: Math.max(...ys) };
}
const overlaps = (a: Band, b: Band) => a.y0 < b.y1 && b.y0 < a.y1;

/** Bands that overlap or nearly touch become one. */
function merge(bands: Band[]): Band[] {
  const out: Band[] = [];
  for (const b of [...bands].sort((a, z) => a.y0 - z.y0)) {
    const last = out.at(-1);
    if (last && b.y0 - last.y1 < MERGE_GAP) last.y1 = Math.max(last.y1, b.y1);
    else out.push({ ...b });
  }
  return out;
}

/** What goes to the agent: the whole image, or for a tall one, full-width bands around the marks. A mark always stays whole in one band. */
function cropsFor(image: Img, { shapes, frames = [], whole }: Marks): Band[] {
  if (!isTall(image) || whole || !shapes.length) return [{ y0: 0, y1: image.h }];
  const marks = shapes.map(extent);
  const kept = frames.filter((f) => marks.some((m) => overlaps(f, m)));
  const pad = context(image);
  const loose = marks
    .filter((m) => !kept.some((f) => f.y0 <= m.y0 && m.y1 <= f.y1))
    .map((m) => ({ y0: Math.max(0, m.y0 - pad), y1: Math.min(image.h, m.y1 + pad) }));
  return merge([...kept, ...loose]);
}

type SentFile = { name: string; crop: Band; notes: { n: number; comment: string }[] };

/** One file per crop. Note numbers run across the crops of one image. */
function filesFor(a: Attachment): SentFile[] {
  if (!isAnnotated(a)) return [{ name: a.image.fileName, crop: { y0: 0, y1: a.image.h }, notes: [] }];
  const crops = cropsFor(a.image, a);
  const numbered = markers(a.shapes).map((m, i) => ({ n: i + 1, y: m.at.y, comment: m.comment.trim() }));
  return crops.map((crop, i) => ({
    name: annotatedName(a.image, crops.length > 1 ? i + 1 : undefined),
    crop,
    notes: numbered.filter((m) => crop.y0 <= m.y && m.y <= crop.y1).map(({ n, comment }) => ({ n, comment })),
  }));
}

/** The text block the CLI puts before each inline image. Today it holds the quoted name and MIME type; annotated crops add where they came from and their notes. */
function label(a: Attachment, f: SentFile) {
  const lines = [`attachment: ${JSON.stringify(f.name)} (image/png)`];
  if (!isAnnotated(a)) return lines[0];
  const whole = f.crop.y0 === 0 && f.crop.y1 === a.image.h;
  const from = JSON.stringify(a.image.fileName);
  lines.push(whole ? `annotated copy of ${from}` : `crop of ${from}: y ${Math.round(f.crop.y0)}–${Math.round(f.crop.y1)} of ${a.image.h}px`);
  if (f.notes.length) lines.push("notes, numbered as on the image:", ...f.notes.map((m) => `${m.n}. ${m.comment || "(no comment)"}`));
  return lines.join("\n");
}

/** Arrowhead length in image pixels: marker width 4 × stroke 7. */
const HEAD = 28;
function shaftEnd(from: Point, to: Point): Point {
  const len = Math.hypot(to.x - from.x, to.y - from.y);
  if (len <= HEAD) return from;
  return { x: to.x - ((to.x - from.x) / len) * HEAD, y: to.y - ((to.y - from.y) / len) * HEAD };
}

/** One SVG for image and ink, so a thumbnail is the same picture the agent receives, just smaller. */
function AnnotatedImage({
  image,
  shapes,
  crop,
  draft,
  selectedId,
  className,
  svgRef,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onShapePointerDown,
}: {
  image: Img;
  shapes: Shape[];
  /** Show only this band, as the agent receives it. */
  crop?: Band;
  draft?: Shape | null;
  selectedId?: string | null;
  className?: string;
  svgRef?: React.Ref<SVGSVGElement>;
  onPointerDown?: (e: ReactPointerEvent<SVGSVGElement>) => void;
  onPointerMove?: (e: ReactPointerEvent<SVGSVGElement>) => void;
  onPointerUp?: (e: ReactPointerEvent<SVGSVGElement>) => void;
  onShapePointerDown?: (id: string, e: ReactPointerEvent<SVGElement>, end?: ArrowEnd) => void;
}) {
  const head = useId();
  const { w, h } = image;
  let n = 0;
  return (
    <svg
      ref={svgRef}
      viewBox={crop ? `0 ${crop.y0} ${w} ${crop.y1 - crop.y0}` : `0 0 ${w} ${h}`}
      className={cn("block h-auto w-full touch-none select-none", className)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      <defs>
        <marker id={head} viewBox="0 0 10 10" refX="0" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" fill={INK} />
        </marker>
      </defs>
      <image href={image.src} width={w} height={h} />
      {[...shapes, ...(draft ? [draft] : [])].map((s) => {
        const selected = s.id === selectedId;
        const grab = onShapePointerDown && s !== draft ? (e: ReactPointerEvent<SVGGElement>) => (e.stopPropagation(), onShapePointerDown(s.id, e)) : undefined;
        if (s.kind === "marker") n += 1;
        // The head starts where the shaft stops, so its tip lands exactly on `to`, under the end handle.
        const shaft = s.kind === "arrow" ? shaftEnd(s.from, s.to) : null;
        const line =
          s.kind === "arrow"
            ? { x1: s.from.x, y1: s.from.y, x2: s.to.x, y2: s.to.y }
            : s.kind === "pen"
              ? { points: s.points.map((p) => `${p.x},${p.y}`).join(" ") }
              : null;
        const Stroke = s.kind === "arrow" ? "line" : "polyline";
        return (
          <g key={s.id} onPointerDown={grab} className={grab ? "cursor-move" : undefined}>
            {line ? (
              <>
                {/* A wide invisible stroke so a thin line is easy to grab. */}
                {grab ? <Stroke {...line} fill="none" stroke="transparent" strokeWidth={30} strokeLinecap="round" /> : null}
                {selected ? <Stroke {...line} fill="none" stroke={INK} strokeOpacity={0.25} strokeWidth={22} strokeLinecap="round" strokeLinejoin="round" /> : null}
                <Stroke
                  {...line}
                  {...(shaft ? { x2: shaft.x, y2: shaft.y } : null)}
                  fill="none"
                  stroke={INK}
                  strokeWidth={s.kind === "arrow" ? 7 : 6}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  markerEnd={s.kind === "arrow" ? `url(#${head})` : undefined}
                />
                {selected && s.kind === "arrow" && onShapePointerDown
                  ? (["from", "to"] as const).map((end) => (
                      <circle
                        key={end}
                        cx={s[end].x}
                        cy={s[end].y}
                        r={11}
                        fill="#fff"
                        stroke={INK}
                        strokeWidth={4}
                        className="cursor-grab"
                        onPointerDown={(e) => (e.stopPropagation(), onShapePointerDown(s.id, e, end))}
                      />
                    ))
                  : null}
              </>
            ) : s.kind === "marker" ? (
              <>
                {selected ? <circle cx={s.at.x} cy={s.at.y} r={22} fill={INK} opacity={0.25} /> : null}
                <circle cx={s.at.x} cy={s.at.y} r={15} fill={INK} stroke="#fff" strokeWidth={3} />
                <text x={s.at.x} y={s.at.y + 5} textAnchor="middle" fontSize={15} fontWeight={700} fill="#fff" fontFamily="system-ui, sans-serif">
                  {n}
                </text>
              </>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

const TOOLS: { tool: Tool; label: string; key: string; icon: typeof MapPin }[] = [
  { tool: "select", label: "Select", key: "V", icon: MousePointer2 },
  { tool: "marker", label: "Note", key: "N", icon: MapPin },
  { tool: "arrow", label: "Arrow", key: "A", icon: ArrowUpRight },
  { tool: "pen", label: "Draw", key: "D", icon: PenLine },
];

/** Moves the whole shape, or with `end` only that end of an arrow. */
const moveShape = (s: Shape, dx: number, dy: number, end?: ArrowEnd): Shape => {
  const m = (p: Point) => ({ x: p.x + dx, y: p.y + dy });
  if (s.kind === "marker") return { ...s, at: m(s.at) };
  if (s.kind === "arrow") return end ? { ...s, [end]: m(s[end]) } : { ...s, from: m(s.from), to: m(s.to) };
  return { ...s, points: s.points.map(m) };
};

/** Limits a move so the shape stays inside the image; otherwise a mark dragged off the edge is lost. */
function clampMove(s: Shape, dx: number, dy: number, image: Img, end?: ArrowEnd) {
  const pts = s.kind === "marker" ? [s.at] : s.kind === "arrow" ? (end ? [s[end]] : [s.from, s.to]) : s.points;
  const r = s.kind === "marker" ? 18 : 4;
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const clamp = (d: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, d));
  return { dx: clamp(dx, r - Math.min(...xs), image.w - r - Math.max(...xs)), dy: clamp(dy, r - Math.min(...ys), image.h - r - Math.max(...ys)) };
}

/** The comment box sits above its number (below it near the top edge), like a thread comment input without attachments or mentions. */
function NotePopover({ image, marker, onChange, onDone }: { image: Img; marker: Extract<Shape, { kind: "marker" }>; onChange: (comment: string) => void; onDone: () => void }) {
  const below = marker.at.y < 150;
  return (
    <form
      onSubmit={(e) => (e.preventDefault(), onDone())}
      onPointerDown={(e) => e.stopPropagation()}
      style={{ left: `${(marker.at.x / image.w) * 100}%`, top: `${(marker.at.y / image.h) * 100}%` }}
      className={cn(
        "absolute z-10 flex w-80 -translate-x-1/2 items-end gap-2 rounded-xl border border-border bg-popover py-2 pr-2 pl-3 text-popover-foreground shadow-lg",
        below ? "mt-6" : "-mt-6 -translate-y-full"
      )}
    >
      <Textarea
        autoFocus
        rows={1}
        value={marker.comment}
        placeholder="Add a comment…"
        aria-label="Comment"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey) return;
          e.preventDefault();
          onDone();
        }}
        className="field-sizing-content max-h-40 min-h-0 resize-none border-0 bg-transparent p-0 py-1 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
      />
      <button
        type="submit"
        aria-label="Done"
        disabled={!marker.comment.trim()}
        className="flex size-7 shrink-0 items-center justify-center rounded-full bg-foreground text-background disabled:bg-muted-foreground/40"
      >
        <ArrowUp className="size-4" />
      </button>
    </form>
  );
}

/** Crop frames over the image (they're editor chrome, never sent). Outside the frames is dimmed. */
/** Without `onEdgeDown` the frames are read-only (view mode). */
function CropFrames({ image, frames, onEdgeDown }: { image: Img; frames: Band[]; onEdgeDown?: (index: number, edge: keyof Band, e: ReactPointerEvent<Element>) => void }) {
  const pct = (y: number) => `${(y / image.h) * 100}%`;
  const edges = [0, ...frames.flatMap((f) => [f.y0, f.y1]), image.h];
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
              className={cn("pointer-events-auto absolute inset-x-0 flex h-4 cursor-ns-resize items-center justify-center", edge === "y0" ? "-top-px -translate-y-1/2" : "-bottom-px translate-y-1/2")}
            >
              <span className="h-1.5 w-10 rounded-full bg-zinc-900 ring-2 ring-white" />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Edit mode lays the tools over the reserved bottom band, so the image keeps its size and place. */
const TOP_BAND = 64;
const BOTTOM_BAND = 72;

/**
 * Today's lightbox look (black, file-name pill on top). The pencil turns on edit mode in place: the tools appear, nothing moves.
 * `editStart` is the composer copy when a thread image already has one.
 */
function ImageViewer({
  attachment,
  editStart,
  saveLabel,
  startInEdit = false,
  onSave,
  onClose,
}: {
  attachment: Attachment;
  editStart: Marks;
  /** An annotated composer image opens ready to edit: you're coming back to change it. */
  startInEdit?: boolean;
  saveLabel: string;
  onSave: (marks: Marks) => void;
  onClose: () => void;
}) {
  const { image } = attachment;
  const tall = isTall(image);
  const [editing, setEditing] = useState(startInEdit);
  const [shapes, setShapes] = useState(attachment.shapes);
  const [frames, setFrames] = useState(attachment.frames);
  const [whole, setWhole] = useState(attachment.whole ?? false);
  /** `base`: the crops when the edge drag started, so merging mid-drag can't renumber the frame being dragged. */
  const [frameDrag, setFrameDrag] = useState<{ base: Band[]; index: number; edge: keyof Band; moved?: boolean } | null>(null);
  /** Undo stack: every add, move, delete, comment edit, frame resize and crop toggle. */
  const [past, setPast] = useState<Required<Marks>[]>([]);
  const [tool, setTool] = useState<Tool>("marker");
  const [draft, setDraft] = useState<Shape | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** `fresh`: a note placed by this press, already on the undo stack. */
  const [drag, setDrag] = useState<{ id: string; from: Point; orig: Shape; moved: boolean; end?: ArrowEnd; fresh?: boolean } | null>(null);
  /** The marker whose comment box is open; set on pointer up, only when the press didn't drag. */
  const [openNoteId, setOpenNoteId] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const crops = cropsFor(image, { shapes, frames, whole });
  // Shown in view mode too, so an annotated image always shows what will be sent.
  const showFrames = tall && !whole && shapes.length > 0;
  const openNote = shapes.find((s): s is Extract<Shape, { kind: "marker" }> => s.id === openNoteId && s.kind === "marker") ?? null;
  const checkpoint = () => setPast((p) => [...p, { shapes, frames: frames ?? [], whole }]);
  const deselect = () => {
    // Opening a note saved a checkpoint; closing it without a change drops that step again.
    const before = past.at(-1)?.shapes.find((x) => x.id === openNoteId);
    if (openNote && before?.kind === "marker" && before.comment === openNote.comment) setPast((p) => p.slice(0, -1));
    setSelectedId(null);
    setOpenNoteId(null);
  };
  const undo = () => {
    const last = past.at(-1);
    if (!last) return;
    setPast((p) => p.slice(0, -1));
    setShapes(last.shapes);
    setFrames(last.frames);
    setWhole(last.whole);
    setSelectedId(null);
    setOpenNoteId(null);
  };

  const toPoint = (e: { clientX: number; clientY: number }): Point => {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svgRef.current!.getScreenCTM()!.inverse());
    return { x: Math.min(image.w, Math.max(0, p.x)), y: Math.min(image.h, Math.max(0, p.y)) };
  };
  const remove = (id: string) => {
    checkpoint();
    setShapes((s) => s.filter((x) => x.id !== id));
    setSelectedId(null);
    setOpenNoteId(null);
  };

  // Re-subscribes every render so the handler sees the current undo stack and selection.
  useEffect(() => {
    if (!editing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLTextAreaElement) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
        return;
      }
      if ((e.key === "Backspace" || e.key === "Delete") && selectedId) {
        e.preventDefault();
        remove(selectedId);
        return;
      }
      const hit = TOOLS.find((t) => t.key.toLowerCase() === e.key.toLowerCase());
      if (hit && !e.metaKey && !e.ctrlKey) setTool(hit.tool);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  // Any tool can grab an existing shape; a click without movement just selects it.
  const onShapePointerDown = (id: string, e: ReactPointerEvent<SVGElement>, end?: ArrowEnd) => {
    const orig = shapes.find((s) => s.id === id);
    if (!orig) return;
    svgRef.current?.setPointerCapture(e.pointerId);
    deselect();
    setSelectedId(id);
    setDrag({ id, from: toPoint(e), orig, moved: false, end });
  };
  const onFrameEdgeDown = (index: number, edge: keyof Band, e: ReactPointerEvent<Element>) => {
    svgRef.current?.setPointerCapture(e.pointerId);
    deselect();
    setFrameDrag({ base: crops, index, edge });
  };
  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    const at = toPoint(e);
    // Clicking away from an open comment closes it rather than dropping another note.
    if (tool === "select" || (tool === "marker" && openNoteId)) return deselect();
    if (tool === "marker") {
      // A new note is grabbed right away, so press-and-drag places it before its comment box opens.
      const marker: Shape = { kind: "marker", id: newId(), at: { x: Math.min(image.w - 18, Math.max(18, at.x)), y: Math.min(image.h - 18, Math.max(18, at.y)) }, comment: "" };
      checkpoint();
      setShapes((s) => [...s, marker]);
      setSelectedId(marker.id);
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({ id: marker.id, from: at, orig: marker, moved: false, fresh: true });
      return;
    }
    deselect();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraft(tool === "arrow" ? { kind: "arrow", id: newId(), from: at, to: at } : { kind: "pen", id: newId(), points: [at] });
  };
  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const box = scrollRef.current?.getBoundingClientRect();
    if (box && (drag || frameDrag || draft)) {
      // ponytail: scrolls only while the pointer moves; a timer would keep scrolling while it rests at the edge.
      if (e.clientY > box.bottom - 48) scrollRef.current!.scrollBy(0, 24);
      else if (e.clientY < box.top + 48) scrollRef.current!.scrollBy(0, -24);
    }
    const at = toPoint(e);
    if (frameDrag) {
      const { base, index, edge } = frameDrag;
      if (!frameDrag.moved) {
        checkpoint();
        setFrameDrag({ ...frameDrag, moved: true });
      }
      setFrames(base.map((f, i) => (i !== index ? f : edge === "y0" ? { ...f, y0: Math.min(at.y, f.y1 - 120) } : { ...f, y1: Math.max(at.y, f.y0 + 120) })));
      return;
    }
    if (drag) {
      const dx = at.x - drag.from.x;
      const dy = at.y - drag.from.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      if (!drag.moved) {
        if (!drag.fresh) checkpoint();
        setDrag({ ...drag, moved: true });
      }
      const d = clampMove(drag.orig, dx, dy, image, drag.end);
      setShapes((s) => s.map((x) => (x.id === drag.id ? moveShape(drag.orig, d.dx, d.dy, drag.end) : x)));
      return;
    }
    if (!draft) return;
    setDraft(draft.kind === "arrow" ? { ...draft, to: at } : draft.kind === "pen" ? { ...draft, points: [...draft.points, at] } : draft);
  };
  const onPointerUp = () => {
    if (drag && !drag.moved && drag.orig.kind === "marker") {
      // A checkpoint before typing, so one undo reverts the whole comment edit.
      if (!drag.fresh) checkpoint();
      setOpenNoteId(drag.id);
    }
    const moved = drag?.moved ? shapes.find((x) => x.id === drag.id) : draft;
    if (moved) {
      const i = crops.findIndex((c) => overlaps(c, extent(moved)));
      // After the frame re-renders, so a crop that just grew is measured at its new size.
      requestAnimationFrame(() => scrollRef.current?.querySelector(`[data-crop="${i}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    }
    setDrag(null);
    setFrameDrag(null);
    if (!draft) return;
    // A click without a drag leaves no stray dot or zero-length arrow.
    const long = draft.kind === "arrow" ? Math.hypot(draft.to.x - draft.from.x, draft.to.y - draft.from.y) > 20 : draft.kind === "pen" && draft.points.length > 2;
    if (long) {
      checkpoint();
      setShapes((s) => [...s, draft]);
    }
    setDraft(null);
  };

  const setComment = (id: string, comment: string) => setShapes((s) => s.map((x) => (x.id === id && x.kind === "marker" ? { ...x, comment } : x)));
  const startEditing = () => {
    setShapes(editStart.shapes);
    setFrames(editStart.frames);
    setWhole(editStart.whole ?? false);
    setPast([]);
    setEditing(true);
  };
  const stopEditing = () => {
    setShapes(attachment.shapes);
    setFrames(attachment.frames);
    setWhole(attachment.whole ?? false);
    setPast([]);
    setEditing(false);
    deselect();
  };
  const name = isAnnotated(attachment) ? annotatedName(image) : image.fileName;
  const overlayButton = "flex size-10 items-center justify-center rounded-full text-white/80 hover:bg-white/10 hover:text-white";

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogPortal>
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed inset-0 z-50 bg-black text-white outline-none"
          // Escape closes an open comment, then leaves edit mode, then closes the viewer.
          onEscapeKeyDown={(e) => {
            if (!editing) return;
            e.preventDefault();
            if (selectedId) deselect();
            else stopEditing();
          }}
        >
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-center p-4">
            <div className="flex max-w-[min(80vw,40rem)] items-baseline gap-2 rounded-full border border-border bg-background/90 px-4 py-2 text-sm text-foreground shadow-sm backdrop-blur-sm">
              <span className="shrink-0 tabular-nums text-muted-foreground">1/1</span>
              <DialogTitle className="truncate text-sm font-normal">{name}</DialogTitle>
              {showFrames ? (
                <span className="shrink-0 text-muted-foreground">
                  · {crops.length} {crops.length === 1 ? "crop" : "crops"}
                </span>
              ) : null}
            </div>
          </div>
          <div className="absolute top-3 right-3 z-10 flex gap-1">
            {editing ? null : (
              <button type="button" aria-label="Annotate" title="Annotate" onClick={startEditing} className={overlayButton}>
                <Pencil className="size-5" strokeWidth={1.75} />
              </button>
            )}
            <button type="button" aria-label="Close" onClick={onClose} className={overlayButton}>
              <X className="size-5" strokeWidth={1.75} />
            </button>
          </div>

          {/* A tall image scrolls at a readable width instead of shrinking to fit the screen. */}
          <div
            ref={scrollRef}
            className={cn("absolute inset-x-0 flex justify-center px-4", tall ? "items-start overflow-y-auto" : "items-center")}
            style={{ top: TOP_BAND, bottom: BOTTOM_BAND }}
          >
            <div
              className={cn("relative", tall && "mb-6", editing && tool !== "select" ? "cursor-crosshair" : "cursor-default")}
              style={{ width: tall ? "min(100%, 48rem)" : `min(100%, calc((100vh - ${TOP_BAND + BOTTOM_BAND + 16}px) * ${image.w / image.h}))` }}
            >
              <AnnotatedImage
                svgRef={svgRef}
                image={image}
                shapes={shapes}
                draft={draft}
                selectedId={editing ? selectedId : null}
                onPointerDown={editing ? onPointerDown : undefined}
                onPointerMove={editing ? onPointerMove : undefined}
                onPointerUp={editing ? onPointerUp : undefined}
                onShapePointerDown={editing ? onShapePointerDown : undefined}
              />
              {showFrames ? <CropFrames image={image} frames={crops} onEdgeDown={editing ? onFrameEdgeDown : undefined} /> : null}
              {editing && openNote ? (
                <NotePopover key={openNote.id} image={image} marker={openNote} onChange={(c) => setComment(openNote.id, c)} onDone={deselect} />
              ) : null}
            </div>
          </div>

          {editing ? (
            <div className="absolute inset-x-0 bottom-0 flex items-center justify-center px-4" style={{ height: BOTTOM_BAND }}>
              <div className="flex items-center gap-1 rounded-full border border-border bg-background/90 p-1 pl-1.5 text-foreground shadow-sm backdrop-blur-sm">
                {TOOLS.map(({ tool: t, label, key, icon: Icon }) => (
                  <button
                    key={t}
                    type="button"
                    aria-pressed={tool === t}
                    title={`${label} (${key})`}
                    onClick={() => setTool(t)}
                    className={cn("flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs", tool === t ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground")}
                  >
                    <Icon className="size-3.5" />
                    {label}
                    <Kbd className="hidden sm:inline-flex">{key}</Kbd>
                  </button>
                ))}
                <div aria-hidden="true" className="mx-1 h-5 w-px bg-border" />
                <Button type="button" variant="ghost" size="icon-sm" className="rounded-full" aria-label="Undo" title="Undo (⌘Z)" disabled={!past.length} onClick={undo}>
                  <Undo2 className="size-4" />
                </Button>
                <Button type="button" variant="ghost" size="icon-sm" className="rounded-full" aria-label="Delete selected" title="Delete (⌫)" disabled={!selectedId} onClick={() => selectedId && remove(selectedId)}>
                  <Trash2 className="size-4" />
                </Button>
                <div aria-hidden="true" className="mx-1 h-5 w-px bg-border" />
                {tall ? (
                  <>
                    <label className="flex items-center gap-2 px-2 text-xs text-muted-foreground">
                      <Switch
                        size="sm"
                        checked={whole}
                        onCheckedChange={(on) => {
                          checkpoint();
                          setWhole(on);
                        }}
                      />
                      Send whole image
                    </label>
                    <div aria-hidden="true" className="mx-1 h-5 w-px bg-border" />
                  </>
                ) : null}
                <Button type="button" variant="ghost" size="sm" className="rounded-full" onClick={stopEditing}>
                  Cancel
                </Button>
                <Button type="button" size="sm" className="rounded-full" disabled={!shapes.length && !editStart.shapes.length} onClick={() => onSave({ shapes, frames, whole })}>
                  {saveLabel}
                </Button>
              </div>
            </div>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
}

/** A thread image as response attachments draw it today: a bordered thumbnail that opens the lightbox. A tall one shows its top. */
function ThreadImage({ attachment, crop, onOpen, className }: { attachment: Attachment; crop?: Band; onOpen: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Preview ${attachment.image.fileName}`}
      className={cn("block max-h-80 cursor-zoom-in overflow-hidden rounded-md border bg-muted", className)}
    >
      <AnnotatedImage image={attachment.image} shapes={attachment.shapes} crop={crop} />
    </button>
  );
}

function NoteList({ notes }: { notes: SentFile["notes"] }) {
  if (!notes.length) return null;
  return (
    <ol className="space-y-1 text-sm">
      {notes.map((m) => (
        <li key={m.n} className="flex gap-2">
          <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white" style={{ background: INK }}>
            {m.n}
          </span>
          <span className={cn(!m.comment && "text-muted-foreground")}>{m.comment || "No comment"}</span>
        </li>
      ))}
    </ol>
  );
}

/** The sent bubble shows the crops the agent saw, each with its notes, so a reader needn't open the picture. */
function SentMessage({ sent, onOpen, onEdit }: { sent: Sent; onOpen: (a: Attachment) => void; onEdit?: () => void }) {
  return (
    <div className="group/sent flex flex-col items-end gap-1">
      <Message from="user">
        <MessageContent className="space-y-3">
          {sent.text ? <MessageResponse>{sent.text}</MessageResponse> : null}
          {sent.attachments.flatMap((a) =>
            filesFor(a).map((f) => (
              <div key={`${a.id}-${f.name}`} className="space-y-2">
                <ThreadImage attachment={a} crop={f.crop} onOpen={() => onOpen(a)} className="w-72" />
                <NoteList notes={f.notes} />
              </div>
            ))
          )}
        </MessageContent>
      </Message>
      {onEdit ? (
        <Button type="button" variant="ghost" size="sm" className="h-7 gap-1.5 text-xs text-muted-foreground" onClick={onEdit}>
          <Pencil className="size-3" /> Edit
        </Button>
      ) : null}
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="max-w-2xl text-sm leading-6 text-muted-foreground">{children}</p>;
}

export default function ImageAnnotationsPlaygroundPage() {
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<Attachment[]>([{ id: "draft", image: DRAFT_IMAGE, shapes: [] }]);
  const [sent, setSent] = useState<Sent[]>([]);
  /** `fromThread`: a thread image, whose annotated copy goes into the composer on save. */
  const [viewing, setViewing] = useState<{ attachment: Attachment; fromThread: boolean } | null>(null);

  const viewThreadImage = (attachment: Attachment) => setViewing({ attachment, fromThread: true });
  /** A thread image that already has a composer copy edits that copy instead of adding a second one. */
  const composerCopy = viewing?.fromThread ? draft.find((a) => a.image.fileName === viewing.attachment.image.fileName) : undefined;
  const save = (marks: Marks) => {
    if (!viewing) return;
    if (viewing.fromThread && !composerCopy) {
      setDraft((d) => [...d, { ...viewing.attachment, ...marks, id: newId() }]);
    } else {
      const id = composerCopy?.id ?? viewing.attachment.id;
      setDraft((d) => d.map((a) => (a.id === id ? { ...a, ...marks } : a)));
    }
    setViewing(null);
  };
  /** Files being rendered and uploaded. Nothing uploads before Send, so the marks stay editable for free until then. */
  const [uploading, setUploading] = useState<string[] | null>(null);
  const submit = () => {
    if ((!text.trim() && !draft.length) || uploading) return;
    const names = draft.filter(isAnnotated).flatMap((a) => filesFor(a).map((f) => f.name));
    const commit = () => {
      setSent((s) => [...s, { text: text.trim(), attachments: draft }]);
      setText("");
      setDraft([]);
      setUploading(null);
    };
    if (!names.length) return commit();
    setUploading(names);
    setTimeout(commit, 1200);
  };
  /** Stands in for editing a queued message and for Stop, then edit: the original and its marks come back as one pill per image. */
  const editLast = () => {
    const last = sent.at(-1);
    if (!last) return;
    setSent((s) => s.slice(0, -1));
    setText(last.text);
    setDraft(last.attachments);
  };
  const composerEmpty = !text.trim() && !draft.length;
  const files = draft.flatMap((a) => filesFor(a).map((f) => ({ a, f })));

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-4xl space-y-6 px-4 py-8 sm:px-8 sm:py-12">
        <header className="space-y-4">
          <AppLink href={routeTarget("/playground")} className="inline-flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
            <ArrowLeft aria-hidden="true" className="size-3.5" /> Playground
          </AppLink>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold">Annotate images for the agent</h1>
            <span className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground">OS-2773</span>
          </div>
          <Note>
            Click one of the agent&apos;s screenshots, or the image pill in the composer, to open today&apos;s lightbox. Its pencil button turns on
            edit mode in the same viewer: the tools appear at the bottom and the image doesn&apos;t move. Click the picture to drop a numbered
            note; its comment box opens above it. <Kbd>A</Kbd> draws an arrow, <Kbd>D</Kbd> draws freehand. Drag any mark to move it, click one
            to select it (a selected arrow shows a handle at each end), <Kbd>⌫</Kbd> deletes it, <Kbd>⌘Z</Kbd> undoes.
          </Note>
          <Note>
            The full-page screenshot is taller than twice its width, so only the parts around your marks are sent. Mark something near the top and
            something near the bottom: two dashed crop frames appear, and everything outside them is dimmed. Drag a frame&apos;s top or bottom edge
            to grow or shrink it, or turn on Send whole image. Note numbers run across the crops.
          </Note>
          <Note>
            Each crop goes out as its own image with a text label in front of it: where it came from and its numbered notes. The message text
            stays as you typed it. Nothing is rendered or uploaded until you press Send: the pill holds the original and the marks, so you can
            reopen and change it as often as you like. Send, then click Edit under your message: it comes back into the composer as one pill per image, with the
            original and every mark still editable. That is how editing a queued message, and Stop then edit, would work.
          </Note>
        </header>

        <section className="overflow-hidden rounded-xl border border-border bg-card/40">
          <div className="max-h-[70vh] space-y-4 overflow-y-auto p-4">
            <Message from="user">
              <MessageContent>Build the Automations settings section and send me screenshots.</MessageContent>
            </Message>
            <div className="space-y-3">
              <MessageResponse>
                Done. The section lists each automation as a row with its trigger, action, and an **Enabled** badge. The section, then the whole
                settings page:
              </MessageResponse>
              <div className="flex flex-wrap items-start gap-3">
                {AGENT_ATTACHMENTS.map((a) => (
                  <ThreadImage key={a.id} attachment={a} onOpen={() => viewThreadImage(a)} className="w-full max-w-sm" />
                ))}
              </div>
            </div>
            {sent.map((s, i) => (
              <SentMessage key={i} sent={s} onOpen={viewThreadImage} onEdit={i === sent.length - 1 && composerEmpty ? editLast : undefined} />
            ))}
          </div>
          <div className="border-t border-border p-4">
            <PromptInput as="div" className="[&>[data-slot=input-group]]:bg-thread-composer-input [&>[data-slot=input-group]]:edge-quiet" onSubmit={submit}>
              {draft.length ? (
                <PromptInputHeader className="items-center gap-2 pt-3 pb-1">
                  {draft.map((a) => {
                    const notes = markers(a.shapes).length;
                    const crops = isAnnotated(a) ? cropsFor(a.image, a).length : 1;
                    const name = isAnnotated(a) ? annotatedName(a.image) : a.image.fileName;
                    const detail = [notes ? `${notes} ${notes === 1 ? "note" : "notes"}` : null, crops > 1 ? `sent as ${crops} crops` : null].filter(Boolean);
                    return (
                      <ThreadAttachmentPill
                        key={a.id}
                        fileName={name}
                        icon={FileImage}
                        clickLabel={`Preview ${name}`}
                        tooltipContent={[name, ...detail].join(" · ")}
                        onClick={() => setViewing({ attachment: a, fromThread: false })}
                        onRemove={() => setDraft((d) => d.filter((x) => x.id !== a.id))}
                      />
                    );
                  })}
                </PromptInputHeader>
              ) : null}
              {uploading ? (
                <p className="px-4 pt-2 text-xs text-muted-foreground" aria-live="polite">
                  Rendering and uploading {uploading.length === 1 ? uploading[0] : `${uploading.length} images`}…
                </p>
              ) : null}
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.shiftKey) return;
                  e.preventDefault();
                  submit();
                }}
                placeholder="Ask for changes…"
                aria-label="Message"
                className="min-h-16 w-full resize-none bg-transparent px-4 py-4 text-sm leading-6 outline-none placeholder:text-muted-foreground"
              />
              <PromptInputFooter>
                <PromptInputTools>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Attach image"
                    title="Attach image (adds the sample screenshot)"
                    disabled={draft.some((a) => a.image.fileName === DRAFT_IMAGE.fileName)}
                    onClick={() => setDraft((d) => [...d, { id: newId(), image: DRAFT_IMAGE, shapes: [] }])}
                  >
                    <Paperclip className="size-4" />
                  </Button>
                </PromptInputTools>
                <PromptInputSubmit type="button" status={uploading ? "submitted" : undefined} disabled={composerEmpty || !!uploading} onClick={submit} />
              </PromptInputFooter>
            </PromptInput>
          </div>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-medium">Sent to the agent as</h2>
          <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3 font-mono text-xs text-muted-foreground">
            <pre className="whitespace-pre-wrap">{text.trim() || "(no text)"}</pre>
            {files.map(({ a, f }) => (
              <div key={`${a.id}-${f.name}`} className="flex gap-3 border-t border-border pt-3">
                <div className="max-h-28 w-40 shrink-0 overflow-hidden rounded border border-border bg-muted">
                  <AnnotatedImage image={a.image} shapes={a.shapes} crop={f.crop} />
                </div>
                <pre className="min-w-0 whitespace-pre-wrap">{label(a, f)}</pre>
              </div>
            ))}
          </div>
        </section>
      </div>

      {viewing ? (
        <ImageViewer
          key={viewing.attachment.id}
          attachment={viewing.attachment}
          editStart={composerCopy ?? viewing.attachment}
          startInEdit={!viewing.fromThread && isAnnotated(viewing.attachment)}
          saveLabel={viewing.fromThread && !composerCopy ? "Add to message" : "Save"}
          onSave={save}
          onClose={() => setViewing(null)}
        />
      ) : null}
    </main>
  );
}
