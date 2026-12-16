"use client";

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowUpRight, MapPin, MousePointer2, PenLine, Pencil, Trash2, Undo2, X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { Spinner } from "@/components/custom/spinner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { AnnotatedImage, CropFrames, NotePopover } from "./annotated-image";
import {
  DOT_RADIUS,
  DOT_RING,
  MIN_FRAME,
  annotatedName,
  clampMove,
  cropsFor,
  extent,
  isTall,
  markScale,
  moveShape,
  newMarkId,
  overlaps,
  type ArrowEnd,
  type Band,
  type ImageSize,
  type Marks,
  type Point,
  type Shape,
} from "./model";

type Tool = "select" | "note" | "arrow" | "pen";
const TOOLS: { tool: Tool; label: string; key: string; icon: typeof MapPin }[] = [
  { tool: "select", label: "Select", key: "V", icon: MousePointer2 },
  { tool: "note", label: "Note", key: "N", icon: MapPin },
  { tool: "arrow", label: "Arrow", key: "A", icon: ArrowUpRight },
  { tool: "pen", label: "Draw", key: "D", icon: PenLine },
];
/** The annotator portals out of a composer pill, but React events still bubble to the composer's form and handlers. */
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
const stopBubbling = { onClick: stop, onSubmit: stop, onPointerDown: stop, onMouseDown: stop, onFocus: stop, onBlur: stop };
/** Bands reserved in both modes, so turning on edit mode moves nothing. */
const TOP_BAND = 64;
const BOTTOM_BAND = 72;

/** The image's natural size, "error" when it can't load, null while loading. */
function useImageSize(src: string): ImageSize | "error" | null {
  const [loaded, setLoaded] = useState<{ src: string; size: ImageSize | "error" } | null>(null);
  useEffect(() => {
    const image = new Image();
    image.onload = () => setLoaded({ src, size: { width: image.naturalWidth, height: image.naturalHeight } });
    image.onerror = () => setLoaded({ src, size: "error" });
    image.src = src;
  }, [src]);
  return loaded?.src === src ? loaded.size : null;
}

/**
 * The annotation viewer: the lightbox's look, with a pencil that turns on edit mode in place.
 * Spec: docs/specs/cli-thread-image-annotations.md#viewer-and-edit-mode.
 */
export function ImageAnnotator({
  src,
  fileName,
  marks: initial,
  startInEdit = false,
  saveLabel,
  onSave,
  onClose,
}: {
  src: string;
  fileName: string;
  marks: Marks;
  startInEdit?: boolean;
  saveLabel: string;
  onSave: (marks: Marks, size: ImageSize) => void;
  onClose: () => void;
}) {
  const size = useImageSize(src);
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogPortal>
        {size && size !== "error" ? (
          <AnnotatorContent src={src} fileName={fileName} size={size} initial={initial} startInEdit={startInEdit} saveLabel={saveLabel} onSave={onSave} onClose={onClose} />
        ) : (
          <DialogPrimitive.Content aria-describedby={undefined} onKeyDown={(e) => e.stopPropagation()} {...stopBubbling} className="fixed inset-0 z-50 flex items-center justify-center bg-black outline-none">
            <DialogTitle className="sr-only">{fileName}</DialogTitle>
            {size === "error" ? (
              <div className="flex flex-col items-center gap-3 text-sm text-white/80">
                <p>Couldn&apos;t load this image.</p>
                <Button type="button" variant="secondary" size="sm" onClick={onClose}>
                  Close
                </Button>
              </div>
            ) : (
              <Spinner className="size-6 text-white/70" />
            )}
          </DialogPrimitive.Content>
        )}
      </DialogPortal>
    </Dialog>
  );
}

function AnnotatorContent({
  src,
  fileName,
  size,
  initial,
  startInEdit,
  saveLabel,
  onSave,
  onClose,
}: {
  src: string;
  fileName: string;
  size: ImageSize;
  initial: Marks;
  startInEdit: boolean;
  saveLabel: string;
  onSave: (marks: Marks, size: ImageSize) => void;
  onClose: () => void;
}) {
  const tall = isTall(size);
  const k = markScale(size);
  const [editing, setEditing] = useState(startInEdit);
  const [shapes, setShapes] = useState(initial.shapes);
  const [frames, setFrames] = useState(initial.frames);
  const [whole, setWhole] = useState(initial.whole ?? false);
  /** `base`: the crops when the edge drag started, so merging mid-drag can't renumber the frame being dragged. */
  const [frameDrag, setFrameDrag] = useState<{ base: Band[]; index: number; edge: keyof Band; moved?: boolean } | null>(null);
  /** Undo stack: every add, move, delete, comment edit, frame resize and crop switch. */
  const [past, setPast] = useState<Required<Marks>[]>([]);
  const [tool, setTool] = useState<Tool>("note");
  const [draft, setDraft] = useState<Shape | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** `fresh`: a note placed by this press, already on the undo stack. */
  const [drag, setDrag] = useState<{ id: string; from: Point; orig: Shape; moved: boolean; end?: ArrowEnd; fresh?: boolean } | null>(null);
  /** The note whose comment box is open; set on pointer up, only when the press didn't drag. */
  const [openNoteId, setOpenNoteId] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const crops = cropsFor(size, { shapes, frames, whole });
  // Shown in view mode too, so an annotated image always shows what will be sent.
  const showFrames = tall && !whole && shapes.length > 0;
  const openNote = shapes.find((s): s is Extract<Shape, { kind: "note" }> => s.id === openNoteId && s.kind === "note") ?? null;

  const checkpoint = () => setPast((p) => [...p, { shapes, frames: frames ?? [], whole }]);
  const deselect = () => {
    // Opening a note saved a checkpoint; closing it without a change drops that step again.
    const before = past.at(-1)?.shapes.find((x) => x.id === openNoteId);
    if (openNote && before?.kind === "note" && before.comment === openNote.comment) setPast((p) => p.slice(0, -1));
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
  const remove = (id: string) => {
    checkpoint();
    setShapes((s) => s.filter((x) => x.id !== id));
    setSelectedId(null);
    setOpenNoteId(null);
  };
  const toPoint = (e: { clientX: number; clientY: number }): Point => {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svgRef.current!.getScreenCTM()!.inverse());
    return { x: Math.min(size.width, Math.max(0, p.x)), y: Math.min(size.height, Math.max(0, p.y)) };
  };

  // On the dialog, not the window: stopping the event here keeps the page's own shortcuts (N, D…) out.
  const onKeyDown = (e: ReactKeyboardEvent) => {
    e.stopPropagation();
    if (!editing || e.target instanceof HTMLTextAreaElement) return;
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
    if (hit && !e.metaKey && !e.ctrlKey && !e.altKey) setTool(hit.tool);
  };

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
    if (tool === "select" || (tool === "note" && openNoteId)) return deselect();
    if (tool === "note") {
      // Grabbed right away, so press-and-drag places it before its comment box opens.
      const r = (DOT_RADIUS + DOT_RING) * k;
      const note: Shape = { kind: "note", id: newMarkId(), at: { x: Math.min(size.width - r, Math.max(r, at.x)), y: Math.min(size.height - r, Math.max(r, at.y)) }, comment: "" };
      checkpoint();
      setShapes((s) => [...s, note]);
      setSelectedId(note.id);
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({ id: note.id, from: at, orig: note, moved: false, fresh: true });
      return;
    }
    deselect();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraft(tool === "arrow" ? { kind: "arrow", id: newMarkId(), from: at, to: at } : { kind: "pen", id: newMarkId(), points: [at] });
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
      setFrames(base.map((f, i) => (i !== index ? f : edge === "y0" ? { ...f, y0: Math.min(at.y, f.y1 - MIN_FRAME) } : { ...f, y1: Math.max(at.y, f.y0 + MIN_FRAME) })));
      return;
    }
    if (drag) {
      const dx = at.x - drag.from.x;
      const dy = at.y - drag.from.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4 * k) return;
      if (!drag.moved) {
        if (!drag.fresh) checkpoint();
        setDrag({ ...drag, moved: true });
      }
      const d = clampMove(drag.orig, dx, dy, size, drag.end);
      setShapes((s) => s.map((x) => (x.id === drag.id ? moveShape(drag.orig, d.dx, d.dy, drag.end) : x)));
      return;
    }
    if (!draft) return;
    setDraft(draft.kind === "arrow" ? { ...draft, to: at } : draft.kind === "pen" ? { ...draft, points: [...draft.points, at] } : draft);
  };
  const onPointerUp = () => {
    if (drag && !drag.moved && drag.orig.kind === "note") {
      // A checkpoint before typing, so one undo reverts the whole comment edit.
      if (!drag.fresh) checkpoint();
      setOpenNoteId(drag.id);
    }
    // A click without a drag leaves no stray dot or zero-length arrow.
    const long = draft ? (draft.kind === "arrow" ? Math.hypot(draft.to.x - draft.from.x, draft.to.y - draft.from.y) > 20 * k : draft.kind === "pen" && draft.points.length > 2) : false;
    const next = draft && long ? [...shapes, draft] : shapes;
    const moved = drag?.moved ? shapes.find((x) => x.id === drag.id) : long ? draft : null;
    if (moved) {
      // The crops with this mark in, so a new band far from the others is found too.
      const i = cropsFor(size, { shapes: next, frames, whole }).findIndex((c) => overlaps(c, extent(moved, size)));
      // After the frame re-renders, so a crop that just grew is measured at its new size.
      requestAnimationFrame(() => scrollRef.current?.querySelector(`[data-crop="${i}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    }
    setDrag(null);
    setFrameDrag(null);
    if (!draft) return;
    if (long) {
      checkpoint();
      setShapes(next);
    }
    setDraft(null);
  };

  const setComment = (id: string, comment: string) => setShapes((s) => s.map((x) => (x.id === id && x.kind === "note" ? { ...x, comment } : x)));
  const stopEditing = () => {
    setShapes(initial.shapes);
    setFrames(initial.frames);
    setWhole(initial.whole ?? false);
    setPast([]);
    setEditing(false);
    deselect();
  };
  const name = shapes.length ? annotatedName(fileName) : fileName;
  const overlayButton = "flex size-10 items-center justify-center rounded-full text-white/80 hover:bg-white/10 hover:text-white";

  return (
    <DialogPrimitive.Content
      aria-describedby={undefined}
      className="fixed inset-0 z-50 bg-black text-white outline-none"
      onKeyDown={onKeyDown}
      {...stopBubbling}
      // Escape closes an open comment, then leaves edit mode, then closes the viewer.
      onEscapeKeyDown={(e) => {
        if (!editing) return;
        e.preventDefault();
        if (selectedId || openNoteId) deselect();
        else stopEditing();
      }}
    >
      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-center p-4">
        <div className="flex max-w-[min(80vw,40rem)] items-baseline gap-2 rounded-full border border-border bg-background/90 px-4 py-2 text-sm text-foreground shadow-sm backdrop-blur-sm">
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
          <button type="button" aria-label="Annotate" title="Annotate" onClick={() => setEditing(true)} className={overlayButton}>
            <Pencil className="size-5" strokeWidth={1.75} />
          </button>
        )}
        <button type="button" aria-label="Close" onClick={onClose} className={overlayButton}>
          <X className="size-5" strokeWidth={1.75} />
        </button>
      </div>

      {/* A tall image scrolls at a readable width instead of shrinking to fit the screen. */}
      <div ref={scrollRef} className={cn("absolute inset-x-0 flex justify-center px-4", tall ? "items-start overflow-y-auto" : "items-center")} style={{ top: TOP_BAND, bottom: BOTTOM_BAND }}>
        <div
          className={cn("relative", tall && "mb-6", editing && tool !== "select" ? "cursor-crosshair" : "cursor-default")}
          style={{ width: tall ? "min(100%, 48rem)" : `min(100%, ${size.width}px, calc((100vh - ${TOP_BAND + BOTTOM_BAND + 16}px) * ${size.width / size.height}))` }}
        >
          <AnnotatedImage
            svgRef={svgRef}
            drawing={editing && tool !== "select"}
            src={src}
            size={size}
            shapes={shapes}
            draft={draft}
            selectedId={editing ? selectedId : null}
            onPointerDown={editing ? onPointerDown : undefined}
            onPointerMove={editing ? onPointerMove : undefined}
            onPointerUp={editing ? onPointerUp : undefined}
            onShapePointerDown={editing ? onShapePointerDown : undefined}
          />
          {showFrames ? <CropFrames size={size} frames={crops} onEdgeDown={editing ? onFrameEdgeDown : undefined} /> : null}
          {editing && openNote ? <NotePopover key={openNote.id} size={size} note={openNote} onChange={(c) => setComment(openNote.id, c)} onDone={deselect} /> : null}
        </div>
      </div>

      {editing ? (
        <div className="absolute inset-x-0 bottom-0 flex items-center justify-center px-4" style={{ height: BOTTOM_BAND }}>
          <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-full border border-border bg-background/90 p-1 pl-1.5 text-foreground shadow-sm backdrop-blur-sm">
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
                <label className="flex shrink-0 items-center gap-2 px-2 text-xs text-muted-foreground">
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
            <Button type="button" size="sm" className="rounded-full" disabled={!shapes.length && !initial.shapes.length} onClick={() => onSave({ shapes, frames, whole }, size)}>
              {saveLabel}
            </Button>
          </div>
        </div>
      ) : null}
    </DialogPrimitive.Content>
  );
}
