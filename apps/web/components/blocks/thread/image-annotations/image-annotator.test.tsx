/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { downloadFile } from "@/lib/tasks/files";
import { ImageAnnotator } from "./image-annotator";

vi.mock("@/lib/tasks/files", () => ({ downloadFile: vi.fn(async () => true) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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
      <ImageAnnotator src="blob:shot" fileName="shot.png" marks={marks} onSave={vi.fn()} onClose={vi.fn()} />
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
  const onSave = vi.fn();
  document.addEventListener("keydown", pageShortcut);

  render(<ImageAnnotator src="blob:shot" fileName="shot.png" marks={{ shapes: [] }} onSave={onSave} onClose={onClose} />);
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
  onClose.mockClear();
  history.back();
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  // Only looking adds nothing to the message.
  expect(onSave).not.toHaveBeenCalled();
});

// Its own test: the X test above has no marks and no pointer stubs to edit one.
test.each([
  ["the X", () => fireEvent.click(screen.getByRole("button", { name: "Close" }))],
  ["the backdrop", () => fireEvent.click(screen.getByRole("button", { name: "Undo" }).parentElement!.parentElement!)],
  ["browser Back", () => history.back()],
  ["Escape", () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })],
])("closing with %s saves changed marks and asks nothing", async (_how, close) => {
  stubImage();
  vi.stubGlobal("DOMPoint", class { constructor(public x: number, public y: number) {} matrixTransform() { return this; } });
  Object.assign(SVGElement.prototype, { getScreenCTM: () => ({ inverse: () => ({}) }) });
  Object.assign(Element.prototype, { setPointerCapture: () => {} });
  const onClose = vi.fn();
  const onSave = vi.fn();
  const marks = { shapes: [{ kind: "note" as const, id: "n1", at: { x: 100, y: 100 }, comment: "Owner" }] };

  render(<ImageAnnotator src="blob:shot" fileName="shot.png" marks={marks} onSave={onSave} onClose={onClose} />);
  await screen.findByRole("button", { name: "Undo" });
  const dot = document.querySelector("svg g circle")!;
  fireEvent.pointerDown(dot, { clientX: 100, clientY: 100 });
  fireEvent.pointerUp(dot.closest("svg")!, { clientX: 100, clientY: 100 });
  fireEvent.change(await screen.findByRole("textbox", { name: "Comment" }), { target: { value: "Owner name" } });
  fireEvent.click(screen.getByRole("button", { name: "Done" }));

  close();
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(onSave).toHaveBeenCalledOnce();
  expect(onSave.mock.calls[0]![0].shapes).toEqual([expect.objectContaining({ comment: "Owner name" })]);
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
  render(<ImageAnnotator src="blob:gone" fileName="shot.png" marks={{ shapes: [] }} onSave={vi.fn()} onClose={vi.fn()} />);

  expect(await screen.findByText("Couldn't load this image.")).toBeTruthy();
});

// Was "a new arrow far from the other marks scrolls its own new crop into view": a tall image no longer scrolls.
test("a tall image fits the screen like any other; the wheel, the zoom buttons and + - 0 zoom it, and wheel, drag or Space-drag pan it", async () => {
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
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal("DOMPoint", class { constructor(public x: number, public y: number) {} matrixTransform() { return this; } });
  Object.assign(SVGElement.prototype, { getScreenCTM: () => ({ inverse: () => ({}) }) });
  Object.assign(Element.prototype, { setPointerCapture: () => {} });

  render(<ImageAnnotator src="blob:tall" fileName="page.png" marks={{ shapes: [] }} onSave={vi.fn()} onClose={vi.fn()} />);
  await screen.findByRole("button", { name: /Arrow/ });
  const zoomed = document.querySelector('svg[viewBox="0 0 1200 6000"]')!.parentElement!;
  expect(zoomed.parentElement!.className).not.toContain("overflow-y-auto");

  fireEvent.wheel(zoomed, { deltaY: 40 });
  expect(zoomed.style.transform).toBe("");
  fireEvent.wheel(zoomed, { deltaY: -100, ctrlKey: true });
  expect(zoomed.style.transform).toContain("scale(");
  const before = zoomed.style.transform;
  fireEvent.wheel(zoomed, { deltaY: 40 });
  expect(zoomed.style.transform).not.toBe(before);
  // A mouse wheel has no sideways axis: Shift turns it into one.
  fireEvent.wheel(zoomed, { deltaY: 30, shiftKey: true });
  expect(zoomed.style.transform).toMatch(/^translate\(-30px, -40px\)/);

  // jsdom has no layout, so the image's center sits at 0,0 and zooming there leaves it in place.
  const dialog = screen.getByRole("dialog");
  fireEvent.keyDown(dialog, { key: "0" });
  expect(zoomed.style.transform).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(zoomed.style.transform).toBe("translate(0px, 0px) scale(1.5)");
  expect(screen.getByRole("button", { name: "Fit to screen" }).textContent).toBe("150%");
  fireEvent.keyDown(dialog, { key: "=" });
  expect(zoomed.style.transform).toBe("translate(0px, 0px) scale(2.25)");
  fireEvent.keyDown(dialog, { key: "-" });
  fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
  expect(zoomed.style.transform).toBe("");
  expect(screen.getByRole("button", { name: "Zoom out" }).hasAttribute("disabled")).toBe(true);
  fireEvent.keyDown(dialog, { key: "+" });

  // With Select, dragging a zoomed image moves it.
  const svg = zoomed.querySelector("svg")!;
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  fireEvent.pointerDown(svg, { clientX: 100, clientY: 100 });
  fireEvent.pointerMove(svg, { clientX: 130, clientY: 80 });
  fireEvent.pointerUp(svg, { clientX: 130, clientY: 80 });
  expect(zoomed.style.transform).toBe("translate(30px, -20px) scale(1.5)");

  // With a drawing tool, Space held turns the drag into a pan and draws nothing.
  fireEvent.click(screen.getByRole("button", { name: "Rectangle" }));
  fireEvent.keyDown(dialog, { key: " " });
  fireEvent.pointerDown(svg, { clientX: 100, clientY: 100 });
  fireEvent.pointerMove(svg, { clientX: 90, clientY: 150 });
  fireEvent.pointerUp(svg, { clientX: 90, clientY: 150 });
  fireEvent.keyUp(dialog, { key: " " });
  expect(zoomed.style.transform).toBe("translate(20px, 30px) scale(1.5)");
  expect(svg.querySelectorAll("g rect")).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Undo" }).hasAttribute("disabled")).toBe(true);
});

// Closest: "the viewer opens with its tools ready", which has no file module to mock a download through.
test("Download saves the image the viewer shows, under its file name, without the marks", async () => {
  stubImage();
  const marks = { shapes: [{ kind: "note" as const, id: "n1", at: { x: 100, y: 100 }, comment: "Owner" }] };

  render(<ImageAnnotator src="blob:shot" fileName="shot.png" marks={marks} onSave={vi.fn()} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Download" }));

  expect(downloadFile).toHaveBeenCalledWith("blob:shot", "shot.png");
});

function stubDrawing() {
  stubImage();
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal("DOMPoint", class { constructor(public x: number, public y: number) {} matrixTransform() { return this; } });
  Object.assign(SVGElement.prototype, { getScreenCTM: () => ({ inverse: () => ({}) }) });
  Object.assign(Element.prototype, { setPointerCapture: () => {} });
}

// The filled rectangle test checks corners. Lines need both drag directions and a free diagonal.
test("L draws a line at any angle and Shift snaps it to the dominant axis", async () => {
  stubDrawing();
  const onSave = vi.fn();
  render(<ImageAnnotator src="blob:shot" fileName="shot.png" marks={{ shapes: [] }} onSave={onSave} onClose={vi.fn()} />);
  const line = await screen.findByRole("button", { name: "Line" });
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "l" });
  expect(line.getAttribute("aria-pressed")).toBe("true");
  const svg = document.querySelector("svg")!;
  const draw = (clientX: number, clientY: number, shiftKey: boolean) => {
    fireEvent.pointerDown(svg, { clientX: 200, clientY: 200, shiftKey });
    fireEvent.pointerMove(svg, { clientX, clientY, shiftKey });
    fireEvent.pointerUp(svg, { clientX, clientY, shiftKey });
  };
  draw(300, 250, false);
  draw(80, 230, true);
  draw(230, 60, true);
  expect(svg.querySelector("polygon")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  const from = { x: 200, y: 200 };
  expect(onSave.mock.calls[0]![0].shapes).toMatchObject([
    { kind: "line", from, to: { x: 300, y: 250 } },
    { kind: "line", from, to: { x: 80, y: 200 } },
    { kind: "line", from, to: { x: 200, y: 60 } },
  ]);
});

// Closest: "a note's Done closes its comment box", which starts from a saved note with text and a composer form.
test.each([{ metaKey: false }, { metaKey: true }])("Backspace in an empty comment removes the note (%o); with text, or held down, it only edits; undo brings the note back", async (mod) => {
  stubDrawing();
  render(<ImageAnnotator src="blob:shot" fileName="shot.png" marks={{ shapes: [] }} onSave={vi.fn()} onClose={vi.fn()} />);
  await screen.findByRole("button", { name: "Undo" });
  const svg = document.querySelector("svg")!;
  const dots = () => svg.querySelectorAll("g text").length;
  fireEvent.pointerDown(svg, { clientX: 100, clientY: 100 });
  fireEvent.pointerUp(svg, { clientX: 100, clientY: 100 });
  const comment = screen.getByRole("textbox", { name: "Comment" });

  fireEvent.change(comment, { target: { value: "Owner" } });
  fireEvent.keyDown(comment, { key: "Backspace", ...mod });
  expect(dots()).toBe(1);
  fireEvent.change(comment, { target: { value: "" } });
  fireEvent.keyDown(comment, { key: "Backspace", repeat: true, ...mod });
  expect(dots()).toBe(1);

  fireEvent.keyDown(comment, { key: "Backspace", ...mod });
  expect(dots()).toBe(0);
  expect(screen.queryByRole("textbox", { name: "Comment" })).toBeNull();
  // Focus is back on the viewer, so the undo key works at once.
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("dialog")));
  fireEvent.keyDown(document.activeElement!, { key: "z", metaKey: true });
  expect(dots()).toBe(1);

  // Reopening it and removing it again is one undo step, not two.
  fireEvent.pointerDown(svg.querySelector("g circle")!, { clientX: 100, clientY: 100 });
  fireEvent.pointerUp(svg, { clientX: 100, clientY: 100 });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Comment" }), { key: "Backspace", ...mod });
  expect(dots()).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(dots()).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(dots()).toBe(0);
});

// Closest: the Backspace test above, which has one note; this rule depends on which of several notes is open.
test("Esc in an empty comment removes only the highest-numbered note; an earlier one, or one with text, just closes", async () => {
  stubDrawing();
  const onClose = vi.fn();
  const shapes = [
    { kind: "note" as const, id: "n1", at: { x: 100, y: 100 }, comment: "First" },
    { kind: "note" as const, id: "n2", at: { x: 300, y: 300 }, comment: "Second" },
    { kind: "arrow" as const, id: "a1", from: { x: 500, y: 500 }, to: { x: 600, y: 600 } },
  ];
  render(<ImageAnnotator src="blob:shot" fileName="shot.png" marks={{ shapes }} onSave={vi.fn()} onClose={onClose} />);
  await screen.findByRole("button", { name: "Undo" });
  const svg = document.querySelector("svg")!;
  const numbers = () => [...svg.querySelectorAll("g text")].map((el) => el.textContent);
  const escapeWith = (n: string, text: string) => {
    const dot = [...svg.querySelectorAll("g text")].find((el) => el.textContent === n)!.closest("g")!.querySelector("circle")!;
    fireEvent.pointerDown(dot, { clientX: 100, clientY: 100 });
    fireEvent.pointerUp(svg, { clientX: 100, clientY: 100 });
    const comment = screen.getByRole("textbox", { name: "Comment" });
    fireEvent.change(comment, { target: { value: text } });
    fireEvent.keyDown(comment, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Comment" })).toBeNull();
  };

  escapeWith("1", "");
  expect(numbers()).toEqual(["1", "2"]);
  escapeWith("2", "Edited");
  expect(numbers()).toEqual(["1", "2"]);
  escapeWith("2", " ");
  expect(numbers()).toEqual(["1"]);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(numbers()).toEqual(["1", "2"]);
  expect(onClose).not.toHaveBeenCalled();
});

test("a filled rectangle is drawn corner to corner and saved; a note added before it still paints on top", async () => {
  stubDrawing();
  const onSave = vi.fn();
  const marks = { shapes: [{ kind: "note" as const, id: "n1", at: { x: 150, y: 150 }, comment: "secret" }] };

  render(<ImageAnnotator src="blob:shot" fileName="shot.png" marks={marks} onSave={onSave} onClose={vi.fn()} />);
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
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(onSave.mock.calls[0]![0].shapes.at(-1)).toMatchObject({ kind: "rect", from: { x: 100, y: 100 }, to: { x: 300, y: 200 }, filled: true });
});

test("a long caption sits in the file name's card, clamped to two lines, and More shows the rest", async () => {
  stubImage();
  // jsdom has no layout: the clamped caption reports more content than fits.
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(120);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
  const caption = "Runs list, bottom right: the top three rows' labels are links (pull request, issue, commit) and the fourth is plain text";

  render(<ImageAnnotator src="blob:shot" fileName="shot.png" marks={{ shapes: [] }} onSave={vi.fn()} onClose={vi.fn()} position="1/4" caption={caption} />);

  const shown = await screen.findByText(caption);
  expect(shown.closest("div.rounded-lg")?.textContent).toContain("shot.png");
  expect(shown.className).toContain("line-clamp-2");
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  expect(shown.className).not.toContain("line-clamp-2");
  fireEvent.click(screen.getByRole("button", { name: "Less" }));
  expect(shown.className).toContain("line-clamp-2");
});

/** A phone: coarse pointer, narrow screen, and the SVG geometry jsdom lacks. */
function stubTouchScreen() {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} }));
  // jsdom has no PointerEvent: a MouseEvent that keeps the pointer's id and type.
  vi.stubGlobal(
    "PointerEvent",
    class extends MouseEvent {
      pointerId: number;
      pointerType: string;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
        this.pointerType = init.pointerType ?? "mouse";
      }
    }
  );
  vi.stubGlobal("DOMPoint", class { constructor(public x: number, public y: number) {} matrixTransform() { return this; } });
  Object.assign(SVGElement.prototype, { getScreenCTM: () => ({ inverse: () => ({}) }) });
  Object.assign(Element.prototype, { setPointerCapture: () => {} });
}
const touch = (pointerId: number, clientX: number, clientY: number) => ({ pointerType: "touch", pointerId, clientX, clientY });

// Closest: "the viewer opens with its tools ready", which runs with a mouse and expects Note.
test("on a touch screen the viewer opens in Select; a pinch zooms, and its second finger takes back the note the first dropped", async () => {
  stubImage();
  stubTouchScreen();

  render(<ImageAnnotator src="blob:shot" fileName="shot.png" marks={{ shapes: [] }} onSave={vi.fn()} onClose={vi.fn()} />);
  expect((await screen.findByRole("button", { name: "Select" })).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Note" }));
  const svg = document.querySelector("svg")!;
  fireEvent.pointerDown(svg, touch(1, 100, 100));
  fireEvent.pointerDown(svg, touch(2, 200, 100));
  fireEvent.pointerMove(svg, touch(1, 50, 100));
  fireEvent.pointerMove(svg, touch(2, 250, 100));
  fireEvent.pointerUp(svg, touch(1, 50, 100));
  fireEvent.pointerUp(svg, touch(2, 250, 100));

  expect(document.querySelectorAll("svg g circle")).toHaveLength(0);
  expect(screen.queryByRole("textbox", { name: "Comment" })).toBeNull();
  expect(screen.getByRole("button", { name: "Undo" }).hasAttribute("disabled")).toBe(true);
  expect(svg.parentElement!.style.transform).toContain("scale(2)");
});

// Closest: annotation-pills' "Previous and Next add its marks", which clicks the arrows with a mouse.
test("on a touch screen a sideways swipe in Select moves to the next or previous image, saving unsaved marks first", async () => {
  stubImage();
  stubTouchScreen();
  const onNext = vi.fn();
  const onPrev = vi.fn();
  const onSave = vi.fn();
  const swipe = (fromX: number, toX: number) => {
    const svg = document.querySelector("svg")!;
    fireEvent.pointerDown(svg, touch(1, fromX, 200));
    fireEvent.pointerMove(svg, touch(1, (fromX + toX) / 2, 205));
    fireEvent.pointerMove(svg, touch(1, toX, 210));
    fireEvent.pointerUp(svg, touch(1, toX, 210));
  };

  render(<ImageAnnotator src="blob:shot" fileName="shot.png" marks={{ shapes: [] }} onSave={onSave} onClose={vi.fn()} position="2/3" onNext={onNext} onPrev={onPrev} />);
  await screen.findByRole("button", { name: "Select" });
  swipe(300, 100);
  expect(onNext).toHaveBeenCalledOnce();
  swipe(100, 300);
  expect(onPrev).toHaveBeenCalledOnce();
  expect(onSave).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Note" }));
  const svg = document.querySelector("svg")!;
  fireEvent.pointerDown(svg, touch(1, 100, 100));
  fireEvent.pointerUp(svg, touch(1, 100, 100));
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  swipe(300, 100);
  expect(onSave).toHaveBeenCalledOnce();
  expect(onNext).toHaveBeenCalledTimes(2);
});
