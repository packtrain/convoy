/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test } from "vitest";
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
});
