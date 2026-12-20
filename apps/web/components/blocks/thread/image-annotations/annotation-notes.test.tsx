/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import type { ImageAnnotation } from "@/convex/lib/contracts/validators";
import { AnnotationNotes } from "./annotation-notes";

afterEach(cleanup);

const annotated = (group: string, ...comments: string[]): { contentType: string; annotation: ImageAnnotation } => ({
  contentType: "image/png",
  annotation: {
    group,
    original: { storageId: group as Id<"_storage">, fileName: `${group}.png`, width: 1200, height: 800 },
    crop: { y0: 0, y1: 800 },
    marks: comments.map((comment, i) => ({ kind: "note", n: i + 1, x: 10, y: 10, comment })),
  },
});

test("with several images, each list is headed by its image's file name", () => {
  render(<AnnotationNotes attachments={[{ contentType: "image/png" }, annotated("a", "date"), annotated("b", "selector", "back")]} />);
  expect(screen.getAllByRole("list").map((list) => list.getAttribute("aria-label"))).toEqual(["Notes on a.png", "Notes on b.png"]);
  expect(screen.getByText("b.png")).toBeTruthy();
});

test("a message with one image needs no heading", () => {
  render(<AnnotationNotes attachments={[annotated("a", "date")]} />);
  expect(screen.queryByText("a.png")).toBeNull();
  expect(screen.getByRole("list", { name: "Image notes" })).toBeTruthy();
});
