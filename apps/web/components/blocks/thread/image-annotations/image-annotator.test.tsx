/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ImageAnnotator } from "./image-annotator";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "r" });
  expect(screen.getByRole("button", { name: "Rectangle" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "f" });
  expect(screen.getByRole("button", { name: "Filled rectangle" }).getAttribute("aria-pressed")).toBe("true");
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

test("a filled rectangle is drawn corner to corner and saved; a note added before it still paints on top", async () => {
  stubImage();
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal("DOMPoint", class { constructor(public x: number, public y: number) {} matrixTransform() { return this; } });
  Object.assign(SVGElement.prototype, { getScreenCTM: () => ({ inverse: () => ({}) }) });
  Object.assign(Element.prototype, { setPointerCapture: () => {} });
  const onSave = vi.fn();
  const marks = { shapes: [{ kind: "note" as const, id: "n1", at: { x: 150, y: 150 }, comment: "secret" }] };

  render(<ImageAnnotator src="blob:shot" fileName="shot.png" marks={marks} saveLabel="Save" onSave={onSave} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Filled rectangle" }));
  const svg = document.querySelector("svg")!;
  fireEvent.pointerDown(svg, { clientX: 100, clientY: 100 });
  fireEvent.pointerMove(svg, { clientX: 300, clientY: 200 });
  fireEvent.pointerUp(svg, { clientX: 300, clientY: 200 });

  const painted = [...svg.querySelectorAll("rect, text")].map((el) => el.tagName);
  expect(painted.at(-1)).toBe("text");
  // Selected, it shows a handle on every corner, 30% smaller than the old 11px ones.
  fireEvent.pointerDown(svg.querySelector("g rect")!, { clientX: 200, clientY: 150 });
  fireEvent.pointerUp(svg, { clientX: 200, clientY: 150 });
  const handles = [...svg.querySelectorAll("[data-handle]")];
  expect(handles.map((h) => `${h.getAttribute("cx")},${h.getAttribute("cy")}`).sort()).toEqual(["100,100", "100,200", "300,100", "300,200"]);
  expect(handles[0]!.getAttribute("r")).toBe("7.7");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(onSave.mock.calls[0]![0].shapes.at(-1)).toMatchObject({ kind: "rect", from: { x: 100, y: 100 }, to: { x: 300, y: 200 }, filled: true });
});

test("a long caption sits in the file name's card, clamped to two lines, and More shows the rest", async () => {
  stubImage();
  // jsdom has no layout: the clamped caption reports more content than fits.
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(120);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
  const caption = "Runs list, bottom right: the top three rows' labels are links (pull request, issue, commit) and the fourth is plain text";

  render(<ImageAnnotator src="blob:shot" fileName="shot.png" marks={{ shapes: [] }} saveLabel="Save" onSave={vi.fn()} onClose={vi.fn()} position="1/4" caption={caption} />);

  const shown = await screen.findByText(caption);
  expect(shown.closest("div.rounded-lg")?.textContent).toContain("shot.png");
  expect(shown.className).toContain("line-clamp-2");
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  expect(shown.className).not.toContain("line-clamp-2");
  fireEvent.click(screen.getByRole("button", { name: "Less" }));
  expect(shown.className).toContain("line-clamp-2");
});
