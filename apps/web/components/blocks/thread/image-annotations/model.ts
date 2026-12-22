import type { Id } from "@/convex/_generated/dataModel";
import type { ImageAnnotation, ImageAnnotationBand, ImageAnnotationMark } from "@/convex/lib/contracts/validators";

/** Spec: docs/specs/cli-thread-image-annotations.md. Sizes below are image pixels at a 1200px-wide image. */
export const INK = "#e11d48";
const BASE_WIDTH = 1200;
export const DOT_RADIUS = 11;
export const DOT_RING = 2;
export const DOT_FONT = 12;
/** How far below the dot's center the number's baseline sits. */
export const DOT_BASELINE = 4;
export const ARROW_STROKE = 4;
export const PEN_STROKE = 4;
export const RECT_STROKE = 4;
export const FILLED_RADIUS = 6;
/** Arrowhead length: a quarter of the arrow, kept between these two. */
const ARROW_HEAD_MIN = 10;
const ARROW_HEAD = 20;
const MERGE_GAP = 120;
export const MIN_FRAME = 120;
/** The client drops freehand points closer than this, to stay under the server's point cap. */
const PEN_MIN_STEP = 4;

export type Point = { x: number; y: number };
export type Shape =
  | { kind: "note"; id: string; at: Point; comment: string }
  | { kind: "line"; id: string; from: Point; to: Point }
  | { kind: "arrow"; id: string; from: Point; to: Point }
  | { kind: "rect"; id: string; from: Point; to: Point; filled: boolean }
  | { kind: "pen"; id: string; points: Point[] };
type End = "from" | "to";
/** A drag handle: which drawn point gives its x and which its y. An arrow end is `{ x: end, y: end }`; a rectangle mixes them for its other two corners. */
export type Handle = { x: End; y: End };
export const HANDLE_RADIUS = 7.7;
export const HANDLE_STROKE = 2.8;
export type Band = ImageAnnotationBand;
/** `frames`: crop frames the user resized. `whole`: the Send whole image switch. */
export type Marks = { shapes: Shape[]; frames?: Band[]; whole?: boolean };
export type ImageSize = { width: number; height: number };
/** The image the marks are drawn on. `url` loads it; `storageId` is what the server keeps. */
export type AnnotationOriginal = ImageSize & { storageId: Id<"_storage">; fileName: string; url: string };

/** Not crypto.randomUUID: plain-http origins (previews, LAN installs) lack it. */
export const newMarkId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
export const notes = (shapes: Shape[]) => shapes.filter((s): s is Extract<Shape, { kind: "note" }> => s.kind === "note");
/** Mark sizes grow with the image, so a retina screenshot gets proportionally bigger dots; a small image keeps the 1200px sizes. */
export const markScale = ({ width }: ImageSize) => Math.max(1, width / BASE_WIDTH);
export const annotatedName = (fileName: string, part?: number) => fileName.replace(/(\.\w+)?$/, `-annotated${part ? `-${part}` : ""}.png`);

/** Taller than twice its width: only these are cut into crops. */
export const isTall = ({ width, height }: ImageSize) => height > width * 2;
/** Context kept above and below a mark. ponytail: both thresholds are guesses, tune them on real agent screenshots. */
const context = ({ width }: ImageSize) => Math.max(300, width / 4);

/** A shape's defining points: a rectangle's two drawn corners, like an arrow's ends. */
const pointsOf = (s: Shape) => (s.kind === "note" ? [s.at] : s.kind === "pen" ? s.points : [s.from, s.to]);

/** A rectangle's box from its two corners, whichever way it was drawn. */
export const rectBox = (from: Point, to: Point) => ({ x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y) });

/** A mark's painted vertical bounds: the dot with its ring, an arrow's head (half its length each side), a stroke's half width. */
export function extent(s: Shape, size: ImageSize): Band {
  const k = markScale(size);
  const ys = pointsOf(s).map((p) => p.y);
  const pad = { note: DOT_RADIUS + DOT_RING, arrow: ARROW_HEAD / 2, line: PEN_STROKE / 2, rect: RECT_STROKE / 2, pen: PEN_STROKE / 2 }[s.kind] * k;
  return { y0: Math.min(...ys) - pad, y1: Math.max(...ys) + pad };
}
export const overlaps = (a: Band, b: Band) => a.y0 < b.y1 && b.y0 < a.y1;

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

/** What goes to the agent: the whole image, or for a tall one full-width bands around the marks. A mark always stays whole in one band. */
export function cropsFor(size: ImageSize, { shapes, frames = [], whole }: Marks): Band[] {
  if (!isTall(size) || whole || !shapes.length) return [{ y0: 0, y1: size.height }];
  const marks = shapes.map((s) => extent(s, size));
  const kept = frames.filter((f) => marks.some((m) => overlaps(f, m)));
  const pad = context(size);
  const loose = marks
    .filter((m) => !kept.some((f) => f.y0 <= m.y0 && m.y1 <= f.y1))
    .map((m) => ({ y0: Math.max(0, m.y0 - pad), y1: Math.min(size.height, m.y1 + pad) }));
  return merge([...kept, ...loose]);
}

/** Numbered notes inside one crop. Numbers run across the crops of one image. */
export function notesInCrop(marks: ImageAnnotationMark[], crop: Band) {
  return marks.flatMap((m) => (m.kind === "note" && crop.y0 <= m.y && m.y <= crop.y1 ? [{ n: m.n, comment: m.comment }] : []));
}

const round = (p: Point) => ({ x: Math.round(p.x), y: Math.round(p.y) });

/** Editor shapes to the stored form: numbered notes, thinned freehand points, whole pixels. */
export function toStoredMarks(shapes: Shape[]): ImageAnnotationMark[] {
  let n = 0;
  return shapes.map((s) => {
    if (s.kind === "note") return { kind: "note", n: ++n, ...round(s.at), comment: s.comment.trim() };
    if (s.kind === "line") return { kind: "pen", points: [round(s.from), round(s.to)] };
    if (s.kind === "arrow") return { kind: "arrow", from: round(s.from), to: round(s.to) };
    if (s.kind === "rect") return { kind: "rect", from: round(s.from), to: round(s.to), filled: s.filled };
    const points: Point[] = [];
    s.points.forEach((p, i) => {
      const last = points.at(-1);
      if (!last || i === s.points.length - 1 || Math.hypot(p.x - last.x, p.y - last.y) >= PEN_MIN_STEP) points.push(round(p));
    });
    return { kind: "pen", points };
  });
}

export function fromStoredMarks(annotation: Pick<ImageAnnotation, "marks" | "frames" | "whole">): Marks {
  const shapes = annotation.marks.map((m): Shape => {
    if (m.kind === "note") return { kind: "note", id: newMarkId(), at: { x: m.x, y: m.y }, comment: m.comment };
    if (m.kind === "arrow" || m.kind === "rect") return { ...m, id: newMarkId() };
    if (m.points.length === 2) return { kind: "line", id: newMarkId(), from: m.points[0]!, to: m.points[1]! };
    return { kind: "pen", id: newMarkId(), points: m.points };
  });
  return { shapes, frames: annotation.frames, whole: annotation.whole };
}

/** Equal for marks that render the same crops: a restored pill sent unchanged reuses its crops. */
export const marksSignature = ({ shapes, frames, whole }: Marks) => JSON.stringify([toStoredMarks(shapes), frames ?? [], whole ?? false]);

export function snapLineEnd(anchor: Point, end: Point): Point {
  return Math.abs(end.x - anchor.x) >= Math.abs(end.y - anchor.y) ? { x: end.x, y: anchor.y } : { x: anchor.x, y: end.y };
}

/** Moves the whole shape or a single endpoint or corner. */
export function moveShape(s: Shape, dx: number, dy: number, handle?: Handle): Shape {
  const m = (p: Point) => ({ x: p.x + dx, y: p.y + dy });
  if (s.kind === "note") return { ...s, at: m(s.at) };
  if (s.kind === "pen") return { ...s, points: s.points.map(m) };
  if (!handle) return { ...s, from: m(s.from), to: m(s.to) };
  const next = { ...s, from: { ...s.from }, to: { ...s.to } };
  next[handle.x].x += dx;
  next[handle.y].y += dy;
  return next;
}

/** Limits a move so the shape stays inside the image; a mark dragged off the edge would be lost. */
export function clampMove(s: Shape, dx: number, dy: number, size: ImageSize, handle?: Handle) {
  const pts = handle && s.kind !== "note" && s.kind !== "pen" ? [{ x: s[handle.x].x, y: s[handle.y].y }] : pointsOf(s);
  const r = (s.kind === "note" ? DOT_RADIUS + DOT_RING : 4) * markScale(size);
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const clamp = (d: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, d));
  return { dx: clamp(dx, r - Math.min(...xs), size.width - r - Math.max(...xs)), dy: clamp(dy, r - Math.min(...ys), size.height - r - Math.max(...ys)) };
}

/** Where the shaft stops, so the head's tip lands exactly on `to`. */
export function shaftEnd(from: Point, to: Point, head: number): Point {
  const len = Math.hypot(to.x - from.x, to.y - from.y);
  if (len <= head) return from;
  return { x: to.x - ((to.x - from.x) / len) * head, y: to.y - ((to.y - from.y) / len) * head };
}

/** The head grows with a short arrow and stops at `ARROW_HEAD`. */
export const arrowHead = (from: Point, to: Point, k: number) =>
  Math.min(ARROW_HEAD, Math.max(ARROW_HEAD_MIN, Math.hypot(to.x - from.x, to.y - from.y) / 4)) * k;

/** The arrowhead triangle, `head` long and wide, tip on `to`. */
export function arrowHeadPoints(from: Point, to: Point, head: number): Point[] {
  const base = shaftEnd(from, to, head);
  const len = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  const nx = (-(to.y - from.y) / len) * (head / 2);
  const ny = ((to.x - from.x) / len) * (head / 2);
  return [{ x: base.x + nx, y: base.y + ny }, to, { x: base.x - nx, y: base.y - ny }];
}

/** Zoom: a CSS `translate(x, y) scale(scale)` on the image, origin top-left. */
export type View = { scale: number; x: number; y: number };
export const NO_ZOOM: View = { scale: 1, x: 0, y: 0 };
export const MAX_ZOOM = 4;

/** The view after a pinch from `from` to `to`, keeping the content under the fingers' midpoint under it. `origin`: the image's unzoomed top-left on screen. */
export function pinchView(view: View, origin: Point, from: [Point, Point], to: [Point, Point], max = MAX_ZOOM): View {
  const mid = ([a, b]: [Point, Point]) => ({ x: (a.x + b.x) / 2 - origin.x, y: (a.y + b.y) / 2 - origin.y });
  const gap = ([a, b]: [Point, Point]) => Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const m0 = mid(from);
  const m1 = mid(to);
  const scale = Math.min(max, Math.max(1, (view.scale * gap(to)) / gap(from)));
  const k = scale / view.scale;
  return { scale, x: m1.x - (m0.x - view.x) * k, y: m1.y - (m0.y - view.y) * k };
}

/** The view after zooming by `factor` around `at`, which stays put; back at 1× it is `NO_ZOOM`. */
export function zoomAt(view: View, origin: Point, at: Point, factor: number, max: number): View {
  const scale = Math.min(max, Math.max(1, view.scale * factor));
  if (scale === 1) return NO_ZOOM;
  const k = scale / view.scale;
  const p = { x: at.x - origin.x, y: at.y - origin.y };
  return { scale, x: p.x - (p.x - view.x) * k, y: p.y - (p.y - view.y) * k };
}
