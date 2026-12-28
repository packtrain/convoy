/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { toast } from "sonner";
import { ImageAnnotationsProvider, useThreadImageAnnotation, type AnnotatableThreadImage } from "./annotation-pills";
import type { ImageAnnotationsApi } from "./use-annotation-pills";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const note = (id: string, y: number) => ({ kind: "note" as const, id, at: { x: 10, y }, comment: id });
const original = { storageId: "shot" as Id<"_storage">, fileName: "shot.png", width: 1200, height: 800 };

vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

function stubImage() {
  // useMediaQuery: a mouse on a wide screen unless a test says otherwise.
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 1200;
      naturalHeight = 800;
      onload: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
  );
}

const api = (pills: ImageAnnotationsApi["pills"] = []) =>
  ({ pills, rendering: null, saveThreadImage: vi.fn(), savePill: vi.fn(), removePill: vi.fn(), sendBlock: () => null }) satisfies ImageAnnotationsApi;

const sentCrop: AnnotatableThreadImage = {
  storageId: "crop",
  fileName: "shot-annotated.png",
  contentType: "image/png",
  url: "https://files.test/crop",
  originalUrl: "https://files.test/shot",
  annotation: { group: "g", original, crop: { y0: 0, y1: 800 }, marks: [{ kind: "note", n: 1, x: 10, y: 10, comment: "sent" }] },
};
const plain = (name: string): AnnotatableThreadImage => ({ storageId: name, fileName: `${name}.png`, contentType: "image/png", url: `https://files.test/${name}` });

function ThreadImages({ images }: { images: AnnotatableThreadImage[] }) {
  const { canAnnotate, open, annotator } = useThreadImageAnnotation();
  return (
    <>
      <button type="button" onClick={() => open(images.filter(canAnnotate), 0)}>
        Open first
      </button>
      {annotator}
    </>
  );
}

test("reopening a sent crop edits the composer pill it already has, newer marks included", async () => {
  stubImage();
  const value = api([{ key: "g", uploadBacked: false, original: { ...original, url: "https://files.test/shot" }, marks: { shapes: [note("a", 10), note("b", 400)] } }]);
  render(
    <ImageAnnotationsProvider value={value}>
      <ThreadImages images={[sentCrop]} />
    </ImageAnnotationsProvider>
  );
  fireEvent.click(screen.getByRole("button", { name: "Open first" }));

  // Both of the pill's notes are drawn, and Save waits for a change to them.
  const save = await screen.findByRole("button", { name: "Save" });
  expect([...document.querySelectorAll("svg g text")].map((t) => t.textContent)).toEqual(["1", "2"]);
  expect(save.hasAttribute("disabled")).toBe(true);
});

test("a thread image opens ready to draw; Add to message says so and stays open; Next moves on once nothing is unsaved", async () => {
  stubImage();
  // jsdom has no SVG geometry or pointer capture.
  vi.stubGlobal("DOMPoint", class { constructor(public x: number, public y: number) {} matrixTransform() { return this; } });
  Object.assign(SVGElement.prototype, { getScreenCTM: () => ({ inverse: () => ({}) }) });
  Object.assign(Element.prototype, { setPointerCapture: () => {} });
  const value = api();
  render(
    <ImageAnnotationsProvider value={value}>
      <ThreadImages images={[plain("one"), plain("two")]} />
    </ImageAnnotationsProvider>
  );
  const page = history.state;
  fireEvent.click(screen.getByRole("button", { name: "Open first" }));
  await screen.findByRole("button", { name: /Arrow/ });
  expect(screen.getByText("1/2")).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("dialog"));

  const svg = document.querySelector('svg[viewBox="0 0 1200 800"]')!;
  fireEvent.pointerDown(svg, { clientX: 100, clientY: 100 });
  fireEvent.pointerUp(svg, { clientX: 100, clientY: 100 });
  expect(screen.getByRole("button", { name: "Next image" }).hasAttribute("disabled")).toBe(true);
  const comment = screen.getByRole("textbox", { name: "Comment" });
  fireEvent.change(comment, { target: { value: "Check this" } });
  fireEvent.keyDown(comment, { key: "ArrowRight" });
  expect(document.activeElement).toBe(comment);

  fireEvent.click(screen.getByRole("button", { name: "Add to message" }));
  expect(value.saveThreadImage).toHaveBeenCalledWith(expect.objectContaining({ storageId: "one" }), expect.anything());
  expect(toast.success).toHaveBeenCalledWith("Added to message");
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  expect(await screen.findByText("2/2")).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("dialog"));
  fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
  expect(await screen.findByText("1/2")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next image" }));

  expect(await screen.findByText("2/2")).toBeTruthy();
  expect(screen.getByText("two.png")).toBeTruthy();
  history.back();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(history.state).toEqual(page);
});
