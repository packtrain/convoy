import { describe, expect, test, vi } from "vitest";
import { arrowHead, cropsFor, markScale, pinchView, zoomAt, NO_ZOOM, fromStoredMarks, marksSignature, moveShape, newMarkId, notesInCrop, toStoredMarks, type Point, type Shape } from "./model";

const note = (id: string, y: number, comment = ""): Shape => ({ kind: "note", id, at: { x: 100, y }, comment });
const tall = { width: 1200, height: 6000 };

describe("cropsFor", () => {
  test("an image that isn't tall goes out whole", () => {
    expect(cropsFor({ width: 1200, height: 2000 }, { shapes: [note("a", 100), note("b", 1900)] })).toEqual([{ y0: 0, y1: 2000 }]);
  });

  test("a tall image gets one band per far-apart mark, with context, clamped to the image", () => {
    expect(cropsFor(tall, { shapes: [note("a", 100), note("b", 5900)] })).toEqual([
      { y0: 0, y1: 413 },
      { y0: 5587, y1: 6000 },
    ]);
  });

  test("bands less than 120px apart merge", () => {
    expect(cropsFor(tall, { shapes: [note("a", 1000), note("b", 1700)] })).toEqual([{ y0: 687, y1: 2013 }]);
  });

  test("a resized frame replaces the band of the marks it holds; Send whole image turns cropping off", () => {
    const shapes = [note("a", 1000)];
    expect(cropsFor(tall, { shapes, frames: [{ y0: 900, y1: 1100 }] })).toEqual([{ y0: 900, y1: 1100 }]);
    // A frame shrunk past its mark lets the mark's own band merge back in.
    expect(cropsFor(tall, { shapes, frames: [{ y0: 1005, y1: 1200 }] })).toEqual([{ y0: 687, y1: 1313 }]);
    expect(cropsFor(tall, { shapes, whole: true })).toEqual([{ y0: 0, y1: 6000 }]);
  });

  test("a resized frame keeps a mark's painted ink, not just its centerline: an arrowhead reaches 10px off the line", () => {
    const arrow: Shape = { kind: "arrow", id: "a", from: { x: 100, y: 500 }, to: { x: 600, y: 500 } };
    const [crop] = cropsFor(tall, { shapes: [arrow], frames: [{ y0: 499, y1: 700 }] });
    expect(crop!.y0).toBeLessThanOrEqual(490);
  });

  test("a rectangle's crop holds both its edges and its stroke, whichever corner it was drawn from", () => {
    const rect: Shape = { kind: "rect", id: "r", from: { x: 100, y: 1400 }, to: { x: 600, y: 1000 }, filled: false };
    expect(cropsFor(tall, { shapes: [rect], frames: [{ y0: 1000, y1: 1400 }] })).toEqual([{ y0: 698, y1: 1702 }]);
  });
});

test("an arrowhead is a quarter of a short arrow and stops growing at 20px (at 1200px wide)", () => {
  const from = { x: 0, y: 0 };
  expect(arrowHead(from, { x: 20, y: 0 }, 1)).toBe(10);
  expect(arrowHead(from, { x: 60, y: 0 }, 1)).toBe(15);
  expect(arrowHead(from, { x: 900, y: 0 }, 1)).toBe(20);
  expect(arrowHead(from, { x: 900, y: 0 }, 2)).toBe(40);
});

test("a rectangle's corner handle moves that corner's x and y, which can come from different drawn corners; an arrow's moves its end", () => {
  const rect: Shape = { kind: "rect", id: "r", from: { x: 0, y: 0 }, to: { x: 100, y: 50 }, filled: false };
  expect(moveShape(rect, 10, 5, { x: "from", y: "to" })).toMatchObject({ from: { x: 10, y: 0 }, to: { x: 100, y: 55 } });
  const arrow: Shape = { kind: "arrow", id: "a", from: { x: 0, y: 0 }, to: { x: 100, y: 50 } };
  expect(moveShape(arrow, 10, 5, { x: "to", y: "to" })).toMatchObject({ from: { x: 0, y: 0 }, to: { x: 110, y: 55 } });
});

test("marks grow with a wide image but never shrink below their 1200px size", () => {
  expect(markScale({ width: 2400, height: 800 })).toBe(2);
  expect(markScale({ width: 576, height: 400 })).toBe(1);
});

describe("stored marks", () => {
  test("notes are numbered in order, pen points closer than 4px are dropped, and a round trip keeps the signature", () => {
    const shapes: Shape[] = [
      note("a", 10.4, "  first "),
      { kind: "pen", id: "p", points: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 4, y: 0 }, { x: 10, y: 0 }, { x: 11, y: 0 }] },
      { kind: "rect", id: "r", from: { x: 300.6, y: 40 }, to: { x: 200, y: 90 }, filled: true },
      note("b", 500),
      { kind: "line", id: "l", from: { x: 10, y: 50 }, to: { x: 60, y: 50 } },
    ];
    const stored = toStoredMarks(shapes);
    expect(stored).toEqual([
      { kind: "note", n: 1, x: 100, y: 10, comment: "first" },
      { kind: "pen", points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 10, y: 0 }, { x: 11, y: 0 }] },
      { kind: "rect", from: { x: 301, y: 40 }, to: { x: 200, y: 90 }, filled: true },
      { kind: "note", n: 2, x: 100, y: 500, comment: "" },
      { kind: "pen", points: [{ x: 10, y: 50 }, { x: 60, y: 50 }] },
    ]);
    expect(fromStoredMarks({ marks: stored }).shapes.at(-1)?.kind).toBe("line");
    const marks = { shapes, frames: [{ y0: 0, y1: 300 }] };
    expect(marksSignature(fromStoredMarks({ marks: stored, frames: marks.frames }))).toBe(marksSignature(marks));
    expect(notesInCrop(stored, { y0: 0, y1: 300 })).toEqual([{ n: 1, comment: "first" }]);
  });
});

test("mark ids need no secure context: plain-http installs lack crypto.randomUUID", () => {
  vi.stubGlobal("crypto", {});
  try {
    expect(newMarkId()).not.toBe(newMarkId());
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("pinchView", () => {
  const start = { scale: 1, x: 0, y: 0 };
  const origin = { x: 0, y: 0 };
  const from: [Point, Point] = [{ x: 100, y: 100 }, { x: 200, y: 100 }];

  test("spreading the fingers zooms around their midpoint; moving them together pans", () => {
    expect(pinchView(start, origin, from, [{ x: 50, y: 100 }, { x: 250, y: 100 }])).toEqual({ scale: 2, x: -150, y: -100 });
    expect(pinchView(start, origin, from, [{ x: 150, y: 150 }, { x: 250, y: 150 }])).toEqual({ scale: 1, x: 50, y: 50 });
  });

  test("zoom stays between 1x and 4x", () => {
    expect(pinchView(start, origin, from, [{ x: 0, y: 100 }, { x: 1000, y: 100 }]).scale).toBe(4);
    expect(pinchView(start, origin, from, [{ x: 140, y: 100 }, { x: 160, y: 100 }]).scale).toBe(1);
  });
});

test("zoomAt keeps the point under the cursor in place, stops at the given maximum, and resets at 1×", () => {
  const origin = { x: 100, y: 100 };
  expect(zoomAt(NO_ZOOM, origin, { x: 200, y: 300 }, 2, 8)).toEqual({ scale: 2, x: -100, y: -200 });
  expect(zoomAt(NO_ZOOM, origin, { x: 200, y: 300 }, 20, 8).scale).toBe(8);
  expect(zoomAt({ scale: 2, x: -100, y: -200 }, origin, { x: 200, y: 300 }, 0.4, 8)).toBe(NO_ZOOM);
});
