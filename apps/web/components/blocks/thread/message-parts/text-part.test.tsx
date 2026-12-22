/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test } from "vitest";
import { act } from "@testing-library/react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { TextPart } from "./text-part";
import { releaseOffscreenRows, renderEveryOffscreenRow } from "./components/offscreen-rows";

// No TextPart test existed. The print clone copies the DOM right after a synchronous
// render, as here, outside act, which would flush the formatting transition first.
describe("TextPart", () => {
  let root: Root | null = null;
  afterEach(() => {
    releaseOffscreenRows();
    flushSync(() => root?.unmount());
    root = null;
  });

  test("renders formatted on its first render while a print is being prepared (OS-3177)", () => {
    const host = document.createElement("div");
    root = createRoot(host);
    renderEveryOffscreenRow();
    flushSync(() => root?.render(<TextPart part={{ type: "text", text: "Some **bold** words" }} />));

    expect(host.querySelector('[data-streamdown="strong"]')?.textContent).toBe("bold");
  });

  test("spreads initial markdown upgrades across animation frames, newest first (OS-3193)", () => {
    const frames: FrameRequestCallback[] = [];
    const originalRaf = window.requestAnimationFrame;
    const originalCancel = window.cancelAnimationFrame;
    window.requestAnimationFrame = (cb) => {
      frames.push(cb);
      return frames.length;
    };
    window.cancelAnimationFrame = () => {};

    try {
      const host = document.createElement("div");
      root = createRoot(host);
      flushSync(() =>
        root?.render(
          <div>
            <TextPart part={{ type: "text", text: "First **one**" }} />
            <TextPart part={{ type: "text", text: "Second **two**" }} />
            <TextPart part={{ type: "text", text: "Third **three**" }} />
          </div>
        )
      );

      // None formatted synchronously on initial mount.
      expect(host.querySelectorAll('[data-streamdown="strong"]')).toHaveLength(0);
      expect(frames).toHaveLength(1);

      // Frame 1 upgrades the 2 newest (bottom-most) parts.
      act(() => frames.shift()!(16));
      const afterFrame1 = [...host.querySelectorAll('[data-streamdown="strong"]')].map((n) => n.textContent);
      expect(afterFrame1).toEqual(["two", "three"]);
      expect(frames).toHaveLength(1);

      // Frame 2 upgrades the remaining older part.
      act(() => frames.shift()!(32));
      const afterFrame2 = [...host.querySelectorAll('[data-streamdown="strong"]')].map((n) => n.textContent);
      expect(afterFrame2).toEqual(["one", "two", "three"]);
    } finally {
      window.requestAnimationFrame = originalRaf;
      window.cancelAnimationFrame = originalCancel;
    }
  });
});
