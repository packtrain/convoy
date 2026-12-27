"use client";

import { useLightboxBack } from "@/hooks/uploads/use-lightbox-back";

import { useEffect, useLayoutEffect, useRef, useState, type ComponentType, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Download, MapPin, Minus, MousePointer2, PenLine, Square, Trash2, Undo2, X, ZoomIn, ZoomOut } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { toast } from "sonner";
import { Spinner } from "@/components/custom/spinner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useMediaQuery } from "@/hooks/browser/use-media-query";
import { downloadFile } from "@/lib/tasks/files";
import { cn } from "@/lib/utils";
import { AnnotatedImage, CropFrames, NotePopover } from "./annotated-image";
import {
  DOT_RADIUS,
  DOT_RING,
  MIN_FRAME,
  MAX_ZOOM,
  NO_ZOOM,
  annotatedName,
  clampMove,
  cropsFor,
  isTall,
  markScale,
  marksSignature,
  moveShape,
  newMarkId,
  pinchView,
  snapLineEnd,
  zoomAt,
  type Handle,
  type Band,
  type ImageSize,
  type Marks,
  type Point,
  type Shape,
  type View,
} from "./model";

type Tool = "select" | "note" | "arrow" | "line" | "rect" | "filled" | "pen";
const FilledSquare = (props: { className?: string }) => <Square fill="currentColor" {...props} />;
const TOOLS: { tool: Tool; label: string; key: string; icon: ComponentType<{ className?: string }> }[] = [
  { tool: "select", label: "Select", key: "V", icon: MousePointer2 },
  { tool: "note", label: "Note", key: "N", icon: MapPin },
  { tool: "arrow", label: "Arrow", key: "A", icon: ArrowUpRight },
  { tool: "line", label: "Line", key: "L", icon: Minus },
  { tool: "rect", label: "Rectangle", key: "R", icon: Square },
  { tool: "filled", label: "Filled rectangle", key: "F", icon: FilledSquare },
  { tool: "pen", label: "Draw", key: "D", icon: PenLine },
];
/** The annotator portals out of a composer pill, but React events still bubble to the composer's form and handlers. */
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
const stopBubbling = { onSubmit: stop, onPointerDown: stop, onMouseDown: stop, onFocus: stop, onBlur: stop };
const backdropClick = (close: () => void) => (event: React.MouseEvent) => {
  event.stopPropagation();
  if (event.target === event.currentTarget) close();
};
/** The toolbar's band above the image and the file name's below it. */
const TOP_BAND = 64;
const BOTTOM_BAND = 64;
/** Room for the file name's card with two caption lines; More grows the card over the image. */
const CAPTION_BOTTOM_BAND = 112;
/** On a narrow screen the tools sit under the file name's card. */
const TOOLS_BAND = 60;
/** A one-finger move this far sideways, and mostly sideways, is a swipe to the next image. */
const SWIPE = 60;
/** One click of the zoom buttons, or one + or - key. */
const ZOOM_STEP = 1.5;

/** Touch fingers on the stage: a pinch, or one finger that pans, scrolls or swipes unless it draws or drags a mark. */
type Gesture = { kind: "pinch"; view: View; now: View; origin: Point; from: [Point, Point] } | { kind: "pan"; start: Point; last: Point; grabbed: boolean };

/** A thread image's place among the message's images: "2/3", its caption, and arrows to its neighbors. */
type Nav = { position?: string; caption?: string; onPrev?: () => void; onNext?: () => void };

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
 * The annotation viewer: the lightbox's look, with the drawing tools ready.
 * Spec: docs/specs/cli-thread-image-annotations.md#viewer-and-edit-mode.
 */
export function ImageAnnotator({
  src,
  fileName,
  marks: initial,
  saveLabel,
  onSave,
  onClose,
  ...nav
}: Nav & {
  src: string;
  fileName: string;
  marks: Marks;
  saveLabel: string;
  onSave: (marks: Marks, size: ImageSize) => void;
  onClose: () => void;
}) {
  const size = useImageSize(src);
  useLightboxBack(!size || size === "error", onClose);
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogPortal>
        {size && size !== "error" ? (
          <AnnotatorContent src={src} fileName={fileName} size={size} initial={initial} saveLabel={saveLabel} onSave={onSave} onClose={onClose} {...nav} />
        ) : (
          <DialogPrimitive.Content aria-describedby={undefined} onKeyDown={(e) => e.stopPropagation()} {...stopBubbling} onClick={backdropClick(onClose)} className="fixed inset-0 z-50 flex items-center justify-center bg-black outline-none">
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
  saveLabel,
  onSave,
  onClose,
  position,
  caption,
  onPrev,
  onNext,
}: Nav & {
  src: string;
  fileName: string;
  size: ImageSize;
  initial: Marks;
  saveLabel: string;
  onSave: (marks: Marks, size: ImageSize) => void;
  onClose: () => void;
}) {
  const tall = isTall(size);
  const k = markScale(size);
  const [shapes, setShapes] = useState(initial.shapes);
  const [frames, setFrames] = useState(initial.frames);
  const [whole, setWhole] = useState(initial.whole ?? false);
  /** The marks as last saved; moving to another image waits until nothing differs. */
  const [savedSignature, setSavedSignature] = useState(() => marksSignature(initial));
  /** `base`: the crops when the edge drag started, so merging mid-drag can't renumber the frame being dragged. */
  const [frameDrag, setFrameDrag] = useState<{ base: Band[]; index: number; edge: keyof Band; moved?: boolean } | null>(null);
  /** Undo stack: every add, move, delete, comment edit, frame resize and crop switch. */
  const [past, setPast] = useState<Required<Marks>[]>([]);
  const touch = useMediaQuery("(pointer: coarse)");
  // On touch, viewing comes first: a drawing tool would turn every pinch and swipe into marks.
  const [tool, setTool] = useState<Tool>(touch ? "select" : "note");
  const narrow = useMediaQuery("(max-width: 639px)");
  const [view, setView] = useState<View>(NO_ZOOM);
  const fingers = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture | null>(null);
  /** A mouse drag that moves a zoomed image: with Select, or with Space held. */
  const mousePan = useRef<Point | null>(null);
  const [space, setSpace] = useState(false);
  const zoomRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Shape | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** `fresh`: a note placed by this press, already on the undo stack. */
  const [drag, setDrag] = useState<{ id: string; from: Point; orig: Shape; moved: boolean; handle?: Handle; fresh?: boolean } | null>(null);
  /** The note whose comment box is open; set on pointer up, only when the press didn't drag. */
  const [openNoteId, setOpenNoteId] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const bottomBand = (caption ? CAPTION_BOTTOM_BAND : BOTTOM_BAND) + (narrow ? TOOLS_BAND : 0);
  const crops = cropsFor(size, { shapes, frames, whole });
  const unsaved = marksSignature({ shapes, frames, whole }) !== savedSignature;
  const [confirmClose, setConfirmClose] = useState(false);
  const requestClose = () => (unsaved ? setConfirmClose(true) : onClose());
  useLightboxBack(true, () => confirmClose ? setConfirmClose(false) : requestClose(), unsaved);
  const onBackdropClick = backdropClick(requestClose);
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
    if (confirmClose || e.target instanceof HTMLTextAreaElement) return;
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
    if (e.key === " ") {
      // Not on a focused button either, which Space would click.
      e.preventDefault();
      return setSpace(true);
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "+" || e.key === "=") return zoomBy(ZOOM_STEP);
    if (e.key === "-") return zoomBy(1 / ZOOM_STEP);
    if (e.key === "0") return setView(NO_ZOOM);
    if (!unsaved && e.key === "ArrowLeft" && onPrev) return onPrev();
    if (!unsaved && e.key === "ArrowRight" && onNext) return onNext();
    const hit = TOOLS.find((t) => t.key.toLowerCase() === e.key.toLowerCase());
    if (hit) setTool(hit.tool);
  };

  // Any tool can grab an existing shape; a click without movement just selects it.
  const onShapePointerDown = (id: string, e: ReactPointerEvent<SVGElement>, handle?: Handle) => {
    const orig = shapes.find((s) => s.id === id);
    if (!orig) return;
    svgRef.current?.setPointerCapture(e.pointerId);
    deselect();
    setSelectedId(id);
    setDrag({ id, from: toPoint(e), orig, moved: false, handle });
  };
  const onFrameEdgeDown = (index: number, edge: keyof Band, e: ReactPointerEvent<Element>) => {
    svgRef.current?.setPointerCapture(e.pointerId);
    deselect();
    setFrameDrag({ base: crops, index, edge });
  };
  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    const at = toPoint(e);
    if (tool === "select" && view.scale > 1 && e.pointerType !== "touch") {
      e.currentTarget.setPointerCapture(e.pointerId);
      mousePan.current = { x: e.clientX, y: e.clientY };
    }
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
    const id = newMarkId();
    setDraft(tool === "pen" ? { kind: "pen", id, points: [at] } : tool === "arrow" || tool === "line" ? { kind: tool, id, from: at, to: at } : { kind: "rect", id, from: at, to: at, filled: tool === "filled" });
  };
  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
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
      const d = clampMove(drag.orig, dx, dy, size, drag.handle);
      const moved = moveShape(drag.orig, d.dx, d.dy, drag.handle);
      if (moved.kind === "line" && drag.handle && e.shiftKey) {
        const end = drag.handle.x;
        moved[end] = snapLineEnd(moved[end === "from" ? "to" : "from"], moved[end]);
      }
      setShapes((s) => s.map((x) => (x.id === drag.id ? moved : x)));
      return;
    }
    if (!draft) return;
    if (draft.kind === "pen") setDraft({ ...draft, points: [...draft.points, at] });
    else if (draft.kind !== "note") setDraft({ ...draft, to: draft.kind === "line" && e.shiftKey ? snapLineEnd(draft.from, at) : at });
  };
  const onPointerUp = () => {
    if (drag && !drag.moved && drag.orig.kind === "note") {
      // A checkpoint before typing, so one undo reverts the whole comment edit.
      if (!drag.fresh) checkpoint();
      setOpenNoteId(drag.id);
    }
    // A click without a drag leaves no stray dot or zero-length arrow.
    const long = !draft || draft.kind === "note" ? false : draft.kind === "pen" ? draft.points.length > 2 : Math.hypot(draft.to.x - draft.from.x, draft.to.y - draft.from.y) > 20 * k;
    const next = draft && long ? [...shapes, draft] : shapes;
    setDrag(null);
    setFrameDrag(null);
    if (!draft) return;
    if (long) {
      checkpoint();
      setShapes(next);
    }
    setDraft(null);
  };

  /** At least 4×, and enough to show a tall image at its natural size. */
  const maxZoom = () => Math.max(MAX_ZOOM, size.width / (zoomRef.current?.offsetWidth || size.width));
  /** Zooms by `factor` around `at`, the image's center by default. */
  const zoomBy = (factor: number, at?: Point) => {
    const box = stageRef.current!.getBoundingClientRect();
    const image = zoomRef.current!;
    const origin = { x: box.left + image.offsetLeft, y: box.top + image.offsetTop };
    const center = { x: origin.x + image.offsetWidth / 2, y: origin.y + image.offsetHeight / 2 };
    setView((v) => zoomAt(v, origin, at ?? center, factor, maxZoom()));
  };
  // ⌘ or Ctrl with the wheel (a trackpad pinch) zooms at the cursor; the plain wheel pans a zoomed image, sideways with Shift. Not passive, so the page doesn't zoom.
  useEffect(() => {
    const stage = stageRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) return zoomBy(Math.exp(-Math.max(-50, Math.min(50, e.deltaY)) / 100), { x: e.clientX, y: e.clientY });
      const [dx, dy] = e.shiftKey && !e.deltaX ? [e.deltaY, 0] : [e.deltaX, e.deltaY];
      setView((v) => (v.scale > 1 ? { ...v, x: v.x - dx, y: v.y - dy } : v));
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  });

  // Touch only, in the capture phase, so a second finger never reaches the drawing handlers. Spec: #touch-screens-os-3124.
  const pair = (): [Point, Point] => {
    const [a, b] = fingers.current.values();
    return [a!, b!];
  };
  const onTouchDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "touch") {
      if (!space) return;
      // Space held: the drag only pans, whatever the tool.
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      mousePan.current = { x: e.clientX, y: e.clientY };
      return;
    }
    const at = { x: e.clientX, y: e.clientY };
    fingers.current.set(e.pointerId, at);
    const g = gesture.current;
    if (fingers.current.size === 1) {
      gesture.current = { kind: "pan", start: at, last: at, grabbed: false };
      return;
    }
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    if (g?.kind !== "pinch") {
      // The first finger's note, stroke or drag is taken back: it was the start of a pinch.
      if (drag?.fresh || drag?.moved || frameDrag?.moved) undo();
      setDraft(null);
      setDrag(null);
      setFrameDrag(null);
    }
    const now = g?.kind === "pinch" ? g.now : view;
    const box = zoomRef.current!.getBoundingClientRect();
    gesture.current = { kind: "pinch", view: now, now, origin: { x: box.left - now.x, y: box.top - now.y }, from: pair() };
  };
  const onTouchMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const from = mousePan.current;
    if (from && e.pointerType !== "touch") {
      e.stopPropagation();
      mousePan.current = { x: e.clientX, y: e.clientY };
      setView((v) => (v.scale > 1 ? { ...v, x: v.x + e.clientX - from.x, y: v.y + e.clientY - from.y } : v));
      return;
    }
    if (e.pointerType !== "touch" || !fingers.current.has(e.pointerId)) return;
    const at = { x: e.clientX, y: e.clientY };
    fingers.current.set(e.pointerId, at);
    const g = gesture.current;
    if (g?.kind === "pinch") {
      e.stopPropagation();
      if (fingers.current.size < 2) return;
      g.now = pinchView(g.view, g.origin, g.from, pair(), maxZoom());
      setView(g.now);
      return;
    }
    if (g?.kind !== "pan") return;
    if (drag || frameDrag || draft) g.grabbed = true;
    if (!g.grabbed) {
      const dx = at.x - g.last.x;
      const dy = at.y - g.last.y;
      if (view.scale > 1) setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
    }
    g.last = at;
  };
  const onTouchUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "touch") mousePan.current = null;
    if (e.pointerType !== "touch" || !fingers.current.delete(e.pointerId)) return;
    const g = gesture.current;
    if (g?.kind === "pinch") {
      e.stopPropagation();
      if (fingers.current.size >= 2) gesture.current = { ...g, view: g.now, from: pair() };
      if (fingers.current.size) return;
      gesture.current = null;
      if (g.now.scale < 1.1) setView(NO_ZOOM);
      return;
    }
    gesture.current = null;
    if (g?.kind !== "pan" || g.grabbed || view.scale > 1 || unsaved) return;
    const dx = e.clientX - g.start.x;
    if (Math.abs(dx) > SWIPE && Math.abs(dx) > 2 * Math.abs(e.clientY - g.start.y)) (dx < 0 ? onNext : onPrev)?.();
  };

  const setComment = (id: string, comment: string) => setShapes((s) => s.map((x) => (x.id === id && x.kind === "note" ? { ...x, comment } : x)));
  const name = shapes.length ? annotatedName(fileName) : fileName;
  const save = () => {
    dialogRef.current?.focus({ preventScroll: true });
    setSavedSignature(marksSignature({ shapes, frames, whole }));
    onSave({ shapes, frames, whole }, size);
  };
  const navButton = "pointer-coarse:hidden absolute top-1/2 cursor-pointer disabled:cursor-default z-10 flex size-10 -translate-y-1/2 items-center justify-center rounded-md text-white/80 hover:bg-white/10 hover:text-white disabled:opacity-30 disabled:hover:bg-transparent";
  const navTitle = unsaved ? `${saveLabel} first, or undo your marks` : undefined;

  // A narrow screen moves the tools to the bottom at touch size, and Save next to the X. Spec: #touch-screens-os-3124.
  const toolbar = "flex max-w-full items-center gap-1 overflow-x-auto rounded-lg border border-border bg-background/90 p-1 text-foreground shadow-sm backdrop-blur-sm";
  const toolSize = narrow ? "h-11 w-auto flex-1" : "size-8";
  const separator = <div aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-border" />;
  const tools = (
    <>
      {TOOLS.map(({ tool: t, label, key, icon: Icon }) => (
        <button
          key={t}
          type="button"
          aria-label={label}
          aria-pressed={tool === t}
          title={`${label} — ${key}`}
          onClick={() => setTool(t)}
          className={cn("relative flex cursor-pointer items-center justify-center rounded-md", toolSize, tool === t ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50 hover:text-foreground")}
        >
          <Icon className="size-4" />
          <span aria-hidden="true" className="pointer-coarse:hidden absolute right-0.5 bottom-0.5 text-[9px] leading-none text-muted-foreground">
            {key}
          </span>
        </button>
      ))}
      {separator}
      <Button type="button" variant="ghost" size="icon" className={cn(toolSize, "text-muted-foreground")} aria-label="Undo" title="Undo (⌘Z)" disabled={!past.length} onClick={undo}>
        <Undo2 className="size-4" />
      </Button>
      <Button type="button" variant="ghost" size="icon" className={cn(toolSize, "text-muted-foreground")} aria-label="Delete selected" title="Delete (⌫)" disabled={!selectedId} onClick={() => selectedId && remove(selectedId)}>
        <Trash2 className="size-4" />
      </Button>
    </>
  );
  const zoomButton = cn(toolSize, "text-muted-foreground");
  const zoomControls = (
    <>
      <Button type="button" variant="ghost" size="icon" className={zoomButton} aria-label="Zoom out" title="Zoom out (−)" disabled={view.scale <= 1} onClick={() => zoomBy(1 / ZOOM_STEP)}>
        <ZoomOut className="size-4" />
      </Button>
      <button type="button" aria-label="Fit to screen" title="Fit to screen (0)" onClick={() => setView(NO_ZOOM)} className="h-8 w-12 shrink-0 cursor-pointer rounded-md text-xs tabular-nums text-muted-foreground hover:bg-muted/50 hover:text-foreground">
        {Math.round(view.scale * 100)}%
      </button>
      <Button type="button" variant="ghost" size="icon" className={zoomButton} aria-label="Zoom in" title="Zoom in (+)" onClick={() => zoomBy(ZOOM_STEP)}>
        <ZoomIn className="size-4" />
      </Button>
    </>
  );
  const wholeSwitch = tall ? (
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
  ) : null;
  const saveButton = (
    <Button type="button" size="sm" className="h-8 shrink-0 px-3" disabled={!unsaved} onClick={save}>
      {saveLabel}
    </Button>
  );
  const cornerButton = "z-10 flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-md text-white/80 hover:bg-white/10 hover:text-white";
  const download = async () => {
    if (!(await downloadFile(src, fileName))) toast.error(`Download failed: ${fileName}`);
  };
  const closeButton = (
    <div className={cn("z-10 flex shrink-0 items-center gap-1", !narrow && "absolute top-3 right-3")}>
      <button type="button" aria-label="Download" title="Download" onClick={() => void download()} className={cornerButton}>
        <Download className="size-5" strokeWidth={1.75} />
      </button>
      <button type="button" aria-label="Close" title="Close (Esc)" onClick={requestClose} className={cornerButton}>
        <X className="size-5" strokeWidth={1.75} />
      </button>
    </div>
  );

  return (
    <DialogPrimitive.Content
      ref={dialogRef}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        dialogRef.current?.focus({ preventScroll: true });
      }}
      aria-describedby={undefined}
      className="fixed inset-0 z-50 bg-black text-white outline-none"
      onKeyDown={onKeyDown}
      onKeyUp={(e) => {
        if (e.key !== " " || e.target instanceof HTMLTextAreaElement) return;
        e.preventDefault();
        setSpace(false);
      }}
      {...stopBubbling}
      onClick={onBackdropClick}
      // Escape closes an open comment or drops the selection, then closes the viewer (asking first if marks are unsaved).
      onEscapeKeyDown={(e) => {
        if (!selectedId && !openNoteId && !unsaved) return;
        e.preventDefault();
        if (selectedId || openNoteId) deselect();
        else setConfirmClose(true);
      }}
    >
      <div
        ref={stageRef}
        onClick={onBackdropClick}
        onPointerDownCapture={onTouchDown}
        onPointerMoveCapture={onTouchMove}
        onPointerUpCapture={onTouchUp}
        onPointerCancelCapture={onTouchUp}
        className="absolute inset-x-0 flex touch-none items-center justify-center px-4"
        style={{ top: TOP_BAND, bottom: bottomBand }}
      >
        <div
          ref={zoomRef}
          className={cn("relative origin-top-left", space || (tool === "select" && view.scale > 1) ? "cursor-grab" : tool !== "select" ? "cursor-crosshair" : "cursor-default")}
          style={{
            width: `min(100%, ${size.width}px, calc((100vh - ${TOP_BAND + bottomBand + 16}px) * ${size.width / size.height}))`,
            transform: view === NO_ZOOM ? undefined : `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          }}
        >
          <AnnotatedImage
            svgRef={svgRef}
            src={src}
            size={size}
            shapes={shapes}
            draft={draft}
            selectedId={selectedId}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onShapePointerDown={onShapePointerDown}
          />
          {showFrames ? <CropFrames size={size} frames={crops} onEdgeDown={onFrameEdgeDown} /> : null}
          {openNote ? <NotePopover key={openNote.id} size={size} zoom={view.scale} note={openNote} onChange={(c) => setComment(openNote.id, c)} onDone={deselect} /> : null}
        </div>
      </div>

      <div onClick={onBackdropClick} className={cn("absolute inset-x-0 top-0 z-10 flex items-center", narrow ? "justify-between gap-2 px-3" : "justify-center px-16")} style={{ height: TOP_BAND }}>
        {narrow ? (
          <>
            {closeButton}
            {wholeSwitch ? <div className={toolbar}>{wholeSwitch}</div> : null}
            {saveButton}
          </>
        ) : (
          <div className={toolbar}>
            {tools}
            {separator}
            {zoomControls}
            {separator}
            {wholeSwitch ? (
              <>
                {wholeSwitch}
                {separator}
              </>
            ) : null}
            {saveButton}
          </div>
        )}
      </div>
      <div onClick={onBackdropClick} className="absolute inset-x-0 bottom-0 z-10 flex flex-col items-center justify-end gap-2 px-4 pb-3" style={{ height: bottomBand }}>
        <div className="flex min-w-0 max-w-[min(90vw,48rem)] flex-col gap-1 rounded-lg border border-border bg-background/90 px-4 py-2 text-sm text-foreground shadow-sm backdrop-blur-sm">
          <div className="flex min-w-0 items-baseline gap-2">
            {position ? <span className="shrink-0 tabular-nums text-muted-foreground">{position}</span> : null}
            <DialogTitle className="truncate text-sm font-normal">{name}</DialogTitle>
            {showFrames ? (
              <span className="shrink-0 text-muted-foreground">
                · {crops.length} {crops.length === 1 ? "crop" : "crops"}
              </span>
            ) : null}
          </div>
          {caption ? <Caption text={caption} /> : null}
        </div>
        {narrow ? <div className={cn(toolbar, "w-full")}>{tools}</div> : null}
      </div>
      {narrow ? null : closeButton}
      {onPrev ? (
        <button type="button" aria-label="Previous image" title={navTitle} disabled={unsaved} onClick={onPrev} className={cn(navButton, "left-3")}>
          <ChevronLeft className="size-6" strokeWidth={1.75} />
        </button>
      ) : null}
      {onNext ? (
        <button type="button" aria-label="Next image" title={navTitle} disabled={unsaved} onClick={onNext} className={cn(navButton, "right-3")}>
          <ChevronRight className="size-6" strokeWidth={1.75} />
        </button>
      ) : null}
      <AlertDialog open={confirmClose} onOpenChange={setConfirmClose}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard changes?</AlertDialogTitle>
            <AlertDialogDescription>Your marks on this image will be lost.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={onClose}>
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </DialogPrimitive.Content>
  );
}

/** The caption, clamped to two lines, with More/Less when it runs longer. */
function Caption({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const check = () => setOverflows(el.scrollHeight > el.clientHeight);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, open]);

  return (
    <div className="flex min-w-0 items-end gap-2">
      <p ref={ref} className={cn("min-w-0 flex-1 whitespace-pre-line text-muted-foreground", open ? "max-h-[50vh] overflow-y-auto" : "line-clamp-2")}>
        {text}
      </p>
      {overflows ? (
        <button type="button" className="shrink-0 cursor-pointer text-foreground hover:underline" onClick={() => setOpen(!open)}>
          {open ? "Less" : "More"}
        </button>
      ) : null}
    </div>
  );
}
