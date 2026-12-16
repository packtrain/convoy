import { describe, expect, test, vi } from "vitest";
import { cropsFor, fromStoredMarks, marksSignature, newMarkId, notesInCrop, toStoredMarks, type Shape } from "./model";

const note = (id: string, y: number, comment = ""): Shape => ({ kind: "note", id, at: { x: 100, y }, comment });
const tall = { width: 1200, height: 6000 };

describe("cropsFor", () => {
  test("an image that isn't tall goes out whole", () => {
    expect(cropsFor({ width: 1200, height: 2000 }, { shapes: [note("a", 100), note("b", 1900)] })).toEqual([{ y0: 0, y1: 2000 }]);
  });

  test("a tall image gets one band per far-apart mark, with context, clamped to the image", () => {
    expect(cropsFor(tall, { shapes: [note("a", 100), note("b", 5900)] })).toEqual([
      { y0: 0, y1: 418 },
      { y0: 5582, y1: 6000 },
    ]);
  });

  test("bands less than 120px apart merge", () => {
    expect(cropsFor(tall, { shapes: [note("a", 1000), note("b", 1700)] })).toEqual([{ y0: 682, y1: 2018 }]);
  });

  test("a resized frame replaces the band of the marks it holds; Send whole image turns cropping off", () => {
    const shapes = [note("a", 1000)];
    expect(cropsFor(tall, { shapes, frames: [{ y0: 900, y1: 1100 }] })).toEqual([{ y0: 900, y1: 1100 }]);
    // A frame shrunk past its mark lets the mark's own band merge back in.
    expect(cropsFor(tall, { shapes, frames: [{ y0: 1005, y1: 1200 }] })).toEqual([{ y0: 682, y1: 1318 }]);
    expect(cropsFor(tall, { shapes, whole: true })).toEqual([{ y0: 0, y1: 6000 }]);
  });

  test("a resized frame keeps a mark's painted ink, not just its centerline: an arrowhead reaches 14px off the line", () => {
    const arrow: Shape = { kind: "arrow", id: "a", from: { x: 100, y: 500 }, to: { x: 600, y: 500 } };
    const [crop] = cropsFor(tall, { shapes: [arrow], frames: [{ y0: 499, y1: 700 }] });
    expect(crop!.y0).toBeLessThanOrEqual(486);
  });
});

describe("stored marks", () => {
  test("notes are numbered in order, pen points closer than 4px are dropped, and a round trip keeps the signature", () => {
    const shapes: Shape[] = [
      note("a", 10.4, "  first "),
      { kind: "pen", id: "p", points: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 4, y: 0 }, { x: 10, y: 0 }, { x: 11, y: 0 }] },
      note("b", 500),
    ];
    const stored = toStoredMarks(shapes);
    expect(stored).toEqual([
      { kind: "note", n: 1, x: 100, y: 10, comment: "first" },
      { kind: "pen", points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 10, y: 0 }, { x: 11, y: 0 }] },
      { kind: "note", n: 2, x: 100, y: 500, comment: "" },
    ]);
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
