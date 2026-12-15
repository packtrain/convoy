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
import { Textarea } from "@/components/ui/textarea";
import { AppLink, routeTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";

const W = 1200;
const H = 750;
/** Fixed ink: the flattened copy looks the same in light and dark threads. */
const INK = "#e11d48";

type Point = { x: number; y: number };
type Shape =
  | { kind: "marker"; id: string; at: Point; comment: string }
  | { kind: "arrow"; id: string; from: Point; to: Point }
  | { kind: "pen"; id: string; points: Point[] };
type ArrowEnd = "from" | "to";
type Tool = "select" | "marker" | "arrow" | "pen";
type Img = { fileName: string; src: string };
type Attachment = { id: string; image: Img; shapes: Shape[] };
type Sent = { text: string; attachments: Attachment[] };

/** A fake app screenshot, so the mockup needs no binary fixture. */
function screenshot(title: string, rows: string[]): string {
  const nav = ["Inbox", "My tasks", "Threads", "Settings"]
    .map((label, i) => `<rect x="20" y="${110 + i * 44}" width="220" height="34" rx="6" fill="${i === 3 ? "#e4e4e7" : "none"}"/><text x="36" y="${133 + i * 44}" font-size="15" fill="#3f3f46">${label}</text>`)
    .join("");
  const list = rows
    .map((row, i) => {
      const y = 150 + i * 76;
      return `<rect x="300" y="${y}" width="860" height="60" rx="8" fill="#fff" stroke="#e4e4e7"/><circle cx="332" cy="${y + 30}" r="8" fill="#6366f1"/><text x="356" y="${y + 36}" font-size="17" fill="#18181b">${row}</text><rect x="1040" y="${y + 18}" width="96" height="24" rx="12" fill="#f4f4f5"/><text x="1088" y="${y + 35}" font-size="12" fill="#71717a" text-anchor="middle">Enabled</text>`;
    })
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="system-ui, sans-serif"><rect width="${W}" height="${H}" fill="#fafafa"/><rect width="260" height="${H}" fill="#f4f4f5"/><rect x="20" y="28" width="32" height="32" rx="8" fill="#18181b"/><text x="64" y="50" font-size="17" font-weight="600" fill="#18181b">Opensana</text>${nav}<text x="300" y="92" font-size="28" font-weight="600" fill="#18181b">${title}</text><rect x="1020" y="64" width="140" height="40" rx="8" fill="#18181b"/><text x="1090" y="90" font-size="15" fill="#fff" text-anchor="middle">New automation</text>${list}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const AGENT_IMAGE: Img = {
  fileName: "automations-settings.png",
  src: screenshot("Automations", ["When a PR opens → Generate a PR guide", "When a check fails → Start a fix thread", "Every weekday 9:00 → Triage new issues", "When a task moves to Done → Post to Slack"]),
};
const AGENT_ATTACHMENT: Attachment = { id: "agent", image: AGENT_IMAGE, shapes: [] };
const DRAFT_IMAGE: Img = {
  fileName: "Screenshot 2026-12-15 at 10.12.png",
  src: screenshot("Recurring tasks", ["Weekly dependency bump", "Monthly invoice review", "Daily standup notes"]),
};

const markers = (shapes: Shape[]) => shapes.filter((s): s is Extract<Shape, { kind: "marker" }> => s.kind === "marker");
const newId = () => Math.random().toString(36).slice(2);

/** What the agent gets: the flattened copy as a file, plus the numbered notes appended to the prompt. */
function serialize(text: string, attachments: Attachment[]) {
  const blocks = attachments.map((a) => {
    const notes = markers(a.shapes).map((m, i) => `${i + 1}. ${m.comment.trim() || "(no comment)"}`);
    const head = `Annotated ${a.image.fileName} (attached as ${annotatedName(a.image)}).`;
    return notes.length ? `${head} Numbers match the markers on the image:\n${notes.join("\n")}` : head;
  });
  return [text.trim(), ...blocks].filter(Boolean).join("\n\n");
}

const annotatedName = (image: Img) => image.fileName.replace(/(\.\w+)?$/, "-annotated.png");
const isAnnotated = (a: Attachment) => a.shapes.length > 0;

/** One SVG for image and ink, so a thumbnail is the same picture the agent receives, just smaller. */
function AnnotatedImage({
  image,
  shapes,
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
  let n = 0;
  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${W} ${H}`}
      className={cn("block h-auto w-full touch-none select-none", className)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      <defs>
        <marker id={head} viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" fill={INK} />
        </marker>
      </defs>
      <image href={image.src} width={W} height={H} />
      {[...shapes, ...(draft ? [draft] : [])].map((s) => {
        const selected = s.id === selectedId;
        const grab = onShapePointerDown && s !== draft ? (e: ReactPointerEvent<SVGGElement>) => (e.stopPropagation(), onShapePointerDown(s.id, e)) : undefined;
        if (s.kind === "marker") n += 1;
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

/** The comment box sits above its number (below it near the top edge), like a thread comment input without attachments or mentions. */
function NotePopover({ marker, onChange, onDone }: { marker: Extract<Shape, { kind: "marker" }>; onChange: (comment: string) => void; onDone: () => void }) {
  const below = marker.at.y < H * 0.2;
  return (
    <form
      onSubmit={(e) => (e.preventDefault(), onDone())}
      onPointerDown={(e) => e.stopPropagation()}
      style={{ left: `${(marker.at.x / W) * 100}%`, top: `${(marker.at.y / H) * 100}%` }}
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
  onSave,
  onClose,
}: {
  attachment: Attachment;
  editStart: Shape[];
  saveLabel: string;
  onSave: (shapes: Shape[]) => void;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [shapes, setShapes] = useState(attachment.shapes);
  const [tool, setTool] = useState<Tool>("marker");
  const [draft, setDraft] = useState<Shape | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; from: Point; orig: Shape; moved: boolean; end?: ArrowEnd } | null>(null);
  /** The marker whose comment box is open; set on pointer up, only when the press didn't drag. */
  const [openNoteId, setOpenNoteId] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const openNote = shapes.find((s): s is Extract<Shape, { kind: "marker" }> => s.id === openNoteId && s.kind === "marker") ?? null;
  const deselect = () => {
    setSelectedId(null);
    setOpenNoteId(null);
  };

  const toPoint = (e: { clientX: number; clientY: number }): Point => {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svgRef.current!.getScreenCTM()!.inverse());
    return { x: Math.min(W, Math.max(0, p.x)), y: Math.min(H, Math.max(0, p.y)) };
  };
  const remove = (id: string) => {
    setShapes((s) => s.filter((x) => x.id !== id));
    deselect();
  };

  useEffect(() => {
    if (!editing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLTextAreaElement) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        setShapes((s) => s.slice(0, -1));
        return;
      }
      if ((e.key === "Backspace" || e.key === "Delete") && selectedId) {
        e.preventDefault();
        setShapes((s) => s.filter((x) => x.id !== selectedId));
        setSelectedId(null);
        setOpenNoteId(null);
        return;
      }
      const hit = TOOLS.find((t) => t.key.toLowerCase() === e.key.toLowerCase());
      if (hit && !e.metaKey && !e.ctrlKey) setTool(hit.tool);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing, selectedId]);

  // Any tool can grab an existing shape; a click without movement just selects it.
  const onShapePointerDown = (id: string, e: ReactPointerEvent<SVGElement>, end?: ArrowEnd) => {
    const orig = shapes.find((s) => s.id === id);
    if (!orig) return;
    svgRef.current?.setPointerCapture(e.pointerId);
    setSelectedId(id);
    setOpenNoteId(null);
    setDrag({ id, from: toPoint(e), orig, moved: false, end });
  };
  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    const at = toPoint(e);
    // Clicking away from an open comment closes it rather than dropping another note.
    if (tool === "select" || (tool === "marker" && openNoteId)) return deselect();
    if (tool === "marker") {
      // A new note is grabbed right away, so press-and-drag places it before its comment box opens.
      const marker: Shape = { kind: "marker", id: newId(), at, comment: "" };
      setShapes((s) => [...s, marker]);
      setSelectedId(marker.id);
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({ id: marker.id, from: at, orig: marker, moved: false });
      return;
    }
    deselect();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraft(tool === "arrow" ? { kind: "arrow", id: newId(), from: at, to: at } : { kind: "pen", id: newId(), points: [at] });
  };
  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const at = toPoint(e);
    if (drag) {
      const dx = at.x - drag.from.x;
      const dy = at.y - drag.from.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      if (!drag.moved) setDrag({ ...drag, moved: true });
      setShapes((s) => s.map((x) => (x.id === drag.id ? moveShape(drag.orig, dx, dy, drag.end) : x)));
      return;
    }
    if (!draft) return;
    setDraft(draft.kind === "arrow" ? { ...draft, to: at } : draft.kind === "pen" ? { ...draft, points: [...draft.points, at] } : draft);
  };
  const onPointerUp = () => {
    if (drag && !drag.moved && drag.orig.kind === "marker") setOpenNoteId(drag.id);
    setDrag(null);
    if (!draft) return;
    // A click without a drag leaves no stray dot or zero-length arrow.
    const long = draft.kind === "arrow" ? Math.hypot(draft.to.x - draft.from.x, draft.to.y - draft.from.y) > 20 : draft.kind === "pen" && draft.points.length > 2;
    if (long) setShapes((s) => [...s, draft]);
    setDraft(null);
  };

  const setComment = (id: string, comment: string) => setShapes((s) => s.map((x) => (x.id === id && x.kind === "marker" ? { ...x, comment } : x)));
  const startEditing = () => {
    setShapes(editStart);
    setEditing(true);
  };
  const stopEditing = () => {
    setShapes(attachment.shapes);
    setEditing(false);
    deselect();
  };
  const name = isAnnotated(attachment) ? annotatedName(attachment.image) : attachment.image.fileName;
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

          <div className="absolute inset-x-0 flex items-center justify-center px-4" style={{ top: TOP_BAND, bottom: BOTTOM_BAND }}>
            <div
              className={cn("relative", !editing ? "cursor-default" : tool === "select" ? "cursor-default" : tool === "marker" ? "cursor-copy" : "cursor-crosshair")}
              style={{ width: `min(100%, calc((100vh - ${TOP_BAND + BOTTOM_BAND + 16}px) * ${W / H}))` }}
            >
              <AnnotatedImage
                svgRef={svgRef}
                image={attachment.image}
                shapes={shapes}
                draft={draft}
                selectedId={editing ? selectedId : null}
                onPointerDown={editing ? onPointerDown : undefined}
                onPointerMove={editing ? onPointerMove : undefined}
                onPointerUp={editing ? onPointerUp : undefined}
                onShapePointerDown={editing ? onShapePointerDown : undefined}
              />
              {editing && openNote ? (
                <NotePopover key={openNote.id} marker={openNote} onChange={(c) => setComment(openNote.id, c)} onDone={deselect} />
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
                {/* ponytail: undo only removes the last shape added; moves and comment edits aren't on the stack. */}
                <Button type="button" variant="ghost" size="icon-sm" className="rounded-full" aria-label="Undo" title="Undo (⌘Z)" disabled={!shapes.length} onClick={() => setShapes((s) => s.slice(0, -1))}>
                  <Undo2 className="size-4" />
                </Button>
                <Button type="button" variant="ghost" size="icon-sm" className="rounded-full" aria-label="Delete selected" title="Delete (⌫)" disabled={!selectedId} onClick={() => selectedId && remove(selectedId)}>
                  <Trash2 className="size-4" />
                </Button>
                <div aria-hidden="true" className="mx-1 h-5 w-px bg-border" />
                <Button type="button" variant="ghost" size="sm" className="rounded-full" onClick={stopEditing}>
                  Cancel
                </Button>
                <Button type="button" size="sm" className="rounded-full" disabled={!shapes.length && !editStart.length} onClick={() => onSave(shapes)}>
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

/** A thread image as response attachments draw it today: a bordered thumbnail that opens the lightbox. */
function ThreadImage({ attachment, onOpen, className }: { attachment: Attachment; onOpen: () => void; className?: string }) {
  return (
    <button type="button" onClick={onOpen} aria-label={`Preview ${attachment.image.fileName}`} className={cn("block cursor-zoom-in overflow-hidden rounded-md border bg-muted", className)}>
      <AnnotatedImage image={attachment.image} shapes={attachment.shapes} />
    </button>
  );
}

/** The sent bubble shows each annotated image with its notes under it, so a reader needn't open the picture. */
function SentMessage({ sent, onOpen }: { sent: Sent; onOpen: (a: Attachment) => void }) {
  return (
    <Message from="user">
      <MessageContent className="space-y-3">
        {sent.text ? <MessageResponse>{sent.text}</MessageResponse> : null}
        {sent.attachments.map((a) => (
          <div key={a.id} className="space-y-2">
            <ThreadImage attachment={a} onOpen={() => onOpen(a)} className="w-72" />
            {markers(a.shapes).length ? (
              <ol className="space-y-1 text-sm">
                {markers(a.shapes).map((m, i) => (
                  <li key={m.id} className="flex gap-2">
                    <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white" style={{ background: INK }}>
                      {i + 1}
                    </span>
                    <span className={cn(!m.comment.trim() && "text-muted-foreground")}>{m.comment.trim() || "No comment"}</span>
                  </li>
                ))}
              </ol>
            ) : null}
          </div>
        ))}
      </MessageContent>
    </Message>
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
  const composerCopy = viewing?.fromThread ? draft.find((a) => a.image === viewing.attachment.image) : undefined;
  const save = (shapes: Shape[]) => {
    if (!viewing) return;
    if (viewing.fromThread && !composerCopy) {
      setDraft((d) => [...d, { ...viewing.attachment, id: newId(), shapes }]);
    } else {
      const id = composerCopy?.id ?? viewing.attachment.id;
      setDraft((d) => d.map((a) => (a.id === id ? { ...a, shapes } : a)));
    }
    setViewing(null);
  };
  const submit = () => {
    if (!text.trim() && !draft.length) return;
    setSent((s) => [...s, { text: text.trim(), attachments: draft }]);
    setText("");
    setDraft([]);
  };
  const preview = serialize(text, draft);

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
            Click the agent&apos;s screenshot, or the image pill in the composer, to open today&apos;s lightbox. Its pencil button turns on edit
            mode in the same viewer: the tools appear at the bottom and the image doesn&apos;t move. Click the picture to drop a
            numbered note; its comment box opens above it. <Kbd>A</Kbd> draws an arrow, <Kbd>D</Kbd> draws freehand. Drag any mark to move
            it with any tool, click one to select it (a selected arrow shows a handle at each end to drag), <Kbd>⌫</Kbd> deletes it, <Kbd>⌘Z</Kbd> undoes.
          </Note>
          <Note>
            Annotating a thread image adds the annotated copy to the composer as an attachment pill; annotating a composer image updates that pill. The agent gets a flattened copy (the original with the ink burned in)
            and the notes as a numbered list in the prompt, so it doesn&apos;t have to read the comments off the pixels. No text-label tool: a
            numbered note says the same thing and reaches the agent as text.
          </Note>
        </header>

        <section className="overflow-hidden rounded-xl border border-border bg-card/40">
          <div className="max-h-[60vh] space-y-4 overflow-y-auto p-4">
            <Message from="user">
              <MessageContent>Build the Automations settings section and send me a screenshot.</MessageContent>
            </Message>
            <div className="space-y-3">
              <MessageResponse>Done. The section lists each automation as a row with its trigger, action, and an **Enabled** badge. Screenshot:</MessageResponse>
              <ThreadImage attachment={AGENT_ATTACHMENT} onOpen={() => viewThreadImage(AGENT_ATTACHMENT)} className="w-full max-w-md" />
            </div>
            {sent.map((s, i) => (
              <SentMessage key={i} sent={s} onOpen={viewThreadImage} />
            ))}
          </div>
          <div className="border-t border-border p-4">
            <PromptInput as="div" className="[&>[data-slot=input-group]]:bg-thread-composer-input [&>[data-slot=input-group]]:edge-quiet" onSubmit={submit}>
              {draft.length ? (
                <PromptInputHeader className="items-center gap-2 pt-3 pb-1">
                  {draft.map((a) => {
                    const notes = markers(a.shapes).length;
                    const name = isAnnotated(a) ? annotatedName(a.image) : a.image.fileName;
                    return (
                      <ThreadAttachmentPill
                        key={a.id}
                        fileName={name}
                        icon={FileImage}
                        clickLabel={`Preview ${name}`}
                        tooltipContent={notes ? `${name} · ${notes} ${notes === 1 ? "note" : "notes"}` : name}
                        onClick={() => setViewing({ attachment: a, fromThread: false })}
                        onRemove={() => setDraft((d) => d.filter((x) => x.id !== a.id))}
                      />
                    );
                  })}
                </PromptInputHeader>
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
                    disabled={draft.some((a) => a.image === DRAFT_IMAGE)}
                    onClick={() => setDraft((d) => [...d, { id: newId(), image: DRAFT_IMAGE, shapes: [] }])}
                  >
                    <Paperclip className="size-4" />
                  </Button>
                </PromptInputTools>
                <PromptInputSubmit type="button" disabled={!text.trim() && !draft.length} onClick={submit} />
              </PromptInputFooter>
            </PromptInput>
          </div>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-medium">Sent to the agent as</h2>
          <pre className="min-h-16 overflow-x-auto whitespace-pre-wrap rounded-lg border border-border bg-muted/30 p-3 font-mono text-xs text-muted-foreground">
            <code>{preview || "(empty)"}</code>
          </pre>
          {draft.length ? (
            <p className="text-xs text-muted-foreground">
              Files: {draft.map((a) => (isAnnotated(a) ? annotatedName(a.image) : a.image.fileName)).join(", ")}
            </p>
          ) : null}
        </section>
      </div>

      {viewing ? (
        <ImageViewer
          key={viewing.attachment.id}
          attachment={viewing.attachment}
          editStart={(composerCopy ?? viewing.attachment).shapes}
          saveLabel={viewing.fromThread && !composerCopy ? "Add to message" : "Save"}
          onSave={save}
          onClose={() => setViewing(null)}
        />
      ) : null}
    </main>
  );
}
