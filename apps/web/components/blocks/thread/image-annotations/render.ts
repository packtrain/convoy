import type { ImageAnnotation } from "@/convex/lib/contracts/validators";
import {
  ARROW_STROKE,
  DOT_BASELINE,
  DOT_FONT,
  DOT_RADIUS,
  DOT_RING,
  INK,
  PEN_STROKE,
  FILLED_RADIUS,
  RECT_STROKE,
  annotatedName,
  arrowHead,
  arrowHeadPoints,
  cropsFor,
  markScale,
  rectBox,
  shaftEnd,
  toStoredMarks,
  type AnnotationOriginal,
  type Marks,
} from "./model";

export type RenderedCrop = { blob: Blob; fileName: string; annotation: ImageAnnotation };

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    // Storage URLs are cross-origin; without CORS the canvas is tainted and `toBlob` throws.
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Couldn't load the image"));
    image.src = url;
  });
}

function drawMarks(c: CanvasRenderingContext2D, marks: ImageAnnotation["marks"], k: number) {
  c.lineCap = "round";
  c.lineJoin = "round";
  c.strokeStyle = INK;
  c.fillStyle = INK;
  for (const m of marks) {
    if (m.kind === "pen") {
      c.lineWidth = PEN_STROKE * k;
      c.beginPath();
      m.points.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
      c.stroke();
    } else if (m.kind === "rect") {
      const { x, y, width, height } = rectBox(m.from, m.to);
      c.beginPath();
      if (m.filled) {
        c.roundRect(x, y, width, height, FILLED_RADIUS * k);
        c.fill();
      } else {
        c.lineWidth = RECT_STROKE * k;
        c.rect(x, y, width, height);
        c.stroke();
      }
    } else if (m.kind === "arrow") {
      const head = arrowHead(m.from, m.to, k);
      const end = shaftEnd(m.from, m.to, head);
      c.lineWidth = ARROW_STROKE * k;
      c.beginPath();
      c.moveTo(m.from.x, m.from.y);
      c.lineTo(end.x, end.y);
      c.stroke();
      c.beginPath();
      arrowHeadPoints(m.from, m.to, head).forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
      c.closePath();
      c.fill();
    }
  }
  // Notes last, so a line never covers a number.
  for (const m of marks) {
    if (m.kind !== "note") continue;
    c.beginPath();
    c.arc(m.x, m.y, DOT_RADIUS * k, 0, Math.PI * 2);
    c.fillStyle = INK;
    c.fill();
    c.lineWidth = DOT_RING * k;
    c.strokeStyle = "#fff";
    c.stroke();
    c.fillStyle = "#fff";
    c.font = `700 ${DOT_FONT * k}px system-ui, sans-serif`;
    c.textAlign = "center";
    c.textBaseline = "alphabetic";
    c.fillText(String(m.n), m.x, m.y + DOT_BASELINE * k);
  }
}

/** The crops the agent receives, as PNGs with the marks burned in, each with its `annotation`. */
export async function renderAnnotatedCrops(original: AnnotationOriginal, marks: Marks, group: string): Promise<RenderedCrop[]> {
  const image = await loadImage(original.url);
  const size = { width: image.naturalWidth, height: image.naturalHeight };
  const stored = toStoredMarks(marks.shapes);
  const crops = cropsFor(size, marks);
  const k = markScale(size);
  return Promise.all(
    crops.map(async (crop, index) => {
      // Outward, so a mark on a crop edge keeps its last pixel row.
      const y0 = Math.max(0, Math.floor(crop.y0));
      const y1 = Math.min(size.height, Math.ceil(crop.y1));
      const canvas = document.createElement("canvas");
      canvas.width = size.width;
      canvas.height = y1 - y0;
      const c = canvas.getContext("2d");
      if (!c) throw new Error("Canvas is unavailable");
      c.translate(0, -y0);
      c.drawImage(image, 0, 0);
      drawMarks(c, stored, k);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("Couldn't render the image");
      return {
        blob,
        fileName: annotatedName(original.fileName, crops.length > 1 ? index + 1 : undefined),
        annotation: {
          group,
          original: { storageId: original.storageId, fileName: original.fileName, ...size },
          crop: { y0, y1 },
          marks: stored,
          ...(marks.frames?.length ? { frames: marks.frames.map((f) => ({ y0: Math.round(f.y0), y1: Math.round(f.y1) })) } : {}),
          ...(marks.whole ? { whole: true } : {}),
        },
      };
    })
  );
}
