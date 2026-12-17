/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ImageAnnotator } from "./image-annotator";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stubImage() {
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

test("a note's Done closes its comment box and never submits the composer the viewer opened from", async () => {
  stubImage();
  // jsdom has no SVG geometry or pointer capture.
  vi.stubGlobal("DOMPoint", class { constructor(public x: number, public y: number) {} matrixTransform() { return this; } });
  Object.assign(SVGElement.prototype, { getScreenCTM: () => ({ inverse: () => ({}) }) });
  Object.assign(Element.prototype, { setPointerCapture: () => {} });
  const submit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
  const marks = { shapes: [{ kind: "note" as const, id: "n1", at: { x: 100, y: 100 }, comment: "Owner" }] };

  render(
    <form onSubmit={submit}>
      <ImageAnnotator src="blob:shot" fileName="shot.png" marks={marks} saveLabel="Save" onSave={vi.fn()} onClose={vi.fn()} />
    </form>
  );
  await screen.findByRole("button", { name: /Arrow/ });
  const dot = document.querySelector("svg g circle")!;
  fireEvent.pointerDown(dot, { clientX: 100, clientY: 100 });
  fireEvent.pointerUp(dot.closest("svg")!, { clientX: 100, clientY: 100 });
  fireEvent.click(await screen.findByRole("button", { name: "Done" }));

  expect(screen.queryByRole("textbox", { name: "Comment" })).toBeNull();
  expect(submit).not.toHaveBeenCalled();
});

test("the viewer opens with its tools ready; tool keys never reach the page's own shortcuts (N opens a new thread there); the corner X closes it", async () => {
  stubImage();
  const pageShortcut = vi.fn();
  const onClose = vi.fn();
  document.addEventListener("keydown", pageShortcut);

  render(<ImageAnnotator src="blob:shot" fileName="shot.png" marks={{ shapes: [] }} saveLabel="Save" onSave={vi.fn()} onClose={onClose} />);
  const arrow = await screen.findByRole("button", { name: /Arrow/ });
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "a" });
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "n" });

  expect(screen.getByRole("button", { name: /Note/ }).getAttribute("aria-pressed")).toBe("true");
  expect(arrow.getAttribute("aria-pressed")).toBe("false");
  expect(pageShortcut).not.toHaveBeenCalled();
  document.removeEventListener("keydown", pageShortcut);
  expect(screen.queryByRole("button", { name: "Annotate" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  const image = document.querySelector("svg image")!;
  fireEvent.click(image);
  fireEvent.click(arrow);
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(image.closest("svg")!.parentElement!.parentElement!);
  expect(onClose).toHaveBeenCalledOnce();
  onClose.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledOnce();
});

// Its own test: the X test above has no marks and no pointer stubs to edit one.
test("Save stays dimmed until the marks change; closing with unsaved marks asks before discarding them", async () => {
  stubImage();
  vi.stubGlobal("DOMPoint", class { constructor(public x: number, public y: number) {} matrixTransform() { return this; } });
  Object.assign(SVGElement.prototype, { getScreenCTM: () => ({ inverse: () => ({}) }) });
  Object.assign(Element.prototype, { setPointerCapture: () => {} });
  const onClose = vi.fn();
  const marks = { shapes: [{ kind: "note" as const, id: "n1", at: { x: 100, y: 100 }, comment: "Owner" }] };

  render(<ImageAnnotator src="blob:shot" fileName="shot.png" marks={marks} saveLabel="Save" onSave={vi.fn()} onClose={onClose} />);
  const save = await screen.findByRole("button", { name: "Save" });
  expect(save.hasAttribute("disabled")).toBe(true);
  const dot = document.querySelector("svg g circle")!;
  fireEvent.pointerDown(dot, { clientX: 100, clientY: 100 });
  fireEvent.pointerUp(dot.closest("svg")!, { clientX: 100, clientY: 100 });
  fireEvent.change(await screen.findByRole("textbox", { name: "Comment" }), { target: { value: "Owner name" } });
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(save.hasAttribute("disabled")).toBe(false);

  fireEvent.click(save.parentElement!.parentElement!);
  expect(await screen.findByText("Discard changes?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(await screen.findByText("Discard changes?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(screen.queryByText("Discard changes?")).toBeNull();
  expect(onClose).not.toHaveBeenCalled();

  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
  expect(onClose).toHaveBeenCalledOnce();
});

test("an image that fails to load says so instead of spinning", async () => {
  vi.stubGlobal(
    "Image",
    class {
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onerror?.());
      }
    }
  );
  render(<ImageAnnotator src="blob:gone" fileName="shot.png" marks={{ shapes: [] }} saveLabel="Save" onSave={vi.fn()} onClose={vi.fn()} />);

  expect(await screen.findByText("Couldn't load this image.")).toBeTruthy();
});

test("a new arrow far from the other marks scrolls its own new crop into view", async () => {
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 1200;
      naturalHeight = 6000;
      onload: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
  );
  // jsdom has no PointerEvent, so fired pointer events would carry no coordinates.
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal("DOMPoint", class { constructor(public x: number, public y: number) {} matrixTransform() { return this; } });
  Object.assign(SVGElement.prototype, { getScreenCTM: () => ({ inverse: () => ({}) }) });
  Object.assign(Element.prototype, { setPointerCapture: () => {}, scrollBy: () => {} });
  const scrolled: (string | null)[] = [];
  Object.assign(Element.prototype, { scrollIntoView(this: Element) { scrolled.push(this.getAttribute("data-crop")); } });
  const marks = { shapes: [{ kind: "note" as const, id: "n1", at: { x: 100, y: 100 }, comment: "top" }] };

  render(<ImageAnnotator src="blob:tall" fileName="page.png" marks={marks} saveLabel="Save" onSave={vi.fn()} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: /Arrow/ }));
  const svg = document.querySelector('svg[viewBox="0 0 1200 6000"]')!;
  fireEvent.pointerDown(svg, { clientX: 100, clientY: 5000 });
  fireEvent.pointerMove(svg, { clientX: 400, clientY: 5000 });
  fireEvent.pointerUp(svg, { clientX: 400, clientY: 5000 });
  await new Promise((resolve) => requestAnimationFrame(resolve));

  expect(scrolled).toEqual(["1"]);
});
