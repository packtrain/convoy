/**
 * @vitest-environment jsdom
 */
import { useRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { QuoteLinesButton, QuoteSelectionButton } from "./quote-selection-button";

// jsdom has no layout.
let selectionRect = new DOMRect(10, 100, 50, 16);
let clientRects: DOMRect[] | null = null;
beforeAll(() => {
  Range.prototype.getBoundingClientRect = () => selectionRect;
  Range.prototype.getClientRects = () => (clientRects ?? [selectionRect]) as unknown as DOMRectList;
});

afterEach(() => {
  selectionRect = new DOMRect(10, 100, 50, 16);
  clientRects = null;
  vi.unstubAllGlobals();
  document.getSelection()?.removeAllRanges();
  cleanup();
});

function Host({ onQuote }: { onQuote: (markdown: string) => void }) {
  const rootRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <div ref={rootRef} data-testid="transcript">
        <p>Inside the transcript</p>
        <div contentEditable suppressContentEditableWarning>
          Editable field
        </div>
        <section data-inline-fork>
          <p>Inside an inline fork</p>
        </section>
      </div>
      <p>Outside</p>
      <QuoteSelectionButton rootRef={rootRef} onQuote={onQuote} />
    </>
  );
}

function select(text: string) {
  const node = screen.getByText(text).firstChild!;
  const range = document.createRange();
  range.setStart(node, 0);
  range.setEnd(node, text.length);
  act(() => {
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
}

const pressModL = () => fireEvent.keyDown(document, { key: "l", code: "KeyL", ctrlKey: true });

describe("QuoteSelectionButton", () => {
  test("Add to chat quotes a transcript selection and clears it", () => {
    const onQuote = vi.fn();
    render(<Host onQuote={onQuote} />);

    select("Inside the transcript");
    fireEvent.click(screen.getByRole("button", { name: /Add to chat/ }));

    expect(onQuote).toHaveBeenCalledWith("Inside the transcript");
    expect(document.getSelection()!.isCollapsed).toBe(true);
    expect(screen.queryByRole("button", { name: /Add to chat/ })).toBeNull();
  });

  test("Mod+L quotes a transcript selection and takes the key", () => {
    const onQuote = vi.fn();
    render(<Host onQuote={onQuote} />);

    select("Inside the transcript");
    const notPrevented = pressModL();

    expect(onQuote).toHaveBeenCalledWith("Inside the transcript");
    expect(notPrevented).toBe(false);
  });

  test.each(["Outside", "Editable field", "Inside an inline fork"])("leaves Mod+L and the button alone for a selection in %j", (text) => {
    const onQuote = vi.fn();
    render(<Host onQuote={onQuote} />);

    select(text);
    const notPrevented = pressModL();

    expect(screen.queryByRole("button", { name: /Add to chat/ })).toBeNull();
    expect(onQuote).not.toHaveBeenCalled();
    expect(notPrevented).toBe(true);
  });

  test("stays inside the viewport at the left edge", () => {
    selectionRect = new DOMRect(-40, 300, 10, 16);
    render(<Host onQuote={vi.fn()} />);
    select("Inside the transcript");
    expect(parseFloat(screen.getByRole("button", { name: /Add to chat/ }).style.left)).toBeGreaterThanOrEqual(8);
  });

  test("goes below a selection at the top of the transcript, not over the header above it", () => {
    selectionRect = new DOMRect(100, 110, 50, 16);
    render(<Host onQuote={vi.fn()} />);
    screen.getByTestId("transcript").getBoundingClientRect = () => new DOMRect(0, 100, 800, 600);
    select("Inside the transcript");
    expect(parseFloat(screen.getByRole("button", { name: /Add to chat/ }).style.top)).toBeGreaterThanOrEqual(126);
  });

  test("on a touch screen goes below the selection handles, clear of the OS copy menu above", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)" }));
    selectionRect = new DOMRect(10, 300, 50, 16);
    render(<Host onQuote={vi.fn()} />);
    select("Inside the transcript");
    expect(parseFloat(screen.getByRole("button", { name: /Add to chat/ }).style.top)).toBeGreaterThanOrEqual(316 + 28);
  });

  test("follows the selection on scroll instead of disappearing", () => {
    render(<Host onQuote={vi.fn()} />);
    select("Inside the transcript");
    selectionRect = new DOMRect(10, 200, 50, 16);
    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    expect(parseFloat(screen.getByRole("button", { name: /Add to chat/ }).style.top)).toBe(200 - 36);
  });

  test("names the shortcut for assistive tech instead of reading the keycap", () => {
    render(<Host onQuote={vi.fn()} />);
    select("Inside the transcript");
    const button = screen.getByRole("button", { name: "Add to chat" });
    expect(button.getAttribute("aria-keyshortcuts")).toBe("Control+L Meta+L");
  });

  test("centres on the visible part of a selection whose text overflows its cell", () => {
    clientRects = [new DOMRect(100, 300, 200, 16), new DOMRect(100, 320, 3500, 16)];
    selectionRect = new DOMRect(100, 300, 3551, 36);
    render(<Host onQuote={vi.fn()} />);
    screen.getByTestId("transcript").getBoundingClientRect = () => new DOMRect(0, 100, 800, 600);
    select("Inside the transcript");
    // Clipped to the transcript (0–800), the selection spans 100–800: centre 450.
    expect(parseFloat(screen.getByRole("button", { name: /Add to chat/ }).style.left)).toBe(450);
  });

  test("stays inside the transcript for a selection taller than it", () => {
    clientRects = [new DOMRect(100, -400, 300, 16), new DOMRect(100, 120, 300, 16), new DOMRect(100, 680, 300, 16), new DOMRect(100, 1500, 300, 16)];
    selectionRect = new DOMRect(100, -400, 300, 1916);
    render(<Host onQuote={vi.fn()} />);
    screen.getByTestId("transcript").getBoundingClientRect = () => new DOMRect(0, 100, 800, 600);
    select("Inside the transcript");
    const top = parseFloat(screen.getByRole("button", { name: /Add to chat/ }).style.top);
    expect(top).toBeGreaterThanOrEqual(108);
    expect(top).toBeLessThanOrEqual(700 - 36);
  });
});

// OS-2966: the row under selected diff lines.
describe("QuoteLinesButton", () => {
  test("Add to chat and Mod+L quote the lines", () => {
    const onQuote = vi.fn();
    render(<QuoteLinesButton onQuote={onQuote} />);
    fireEvent.click(screen.getByRole("button", { name: /Add to chat/ }));
    expect(fireEvent.keyDown(document, { key: "l", code: "KeyL", ctrlKey: true })).toBe(false);
    expect(onQuote).toHaveBeenCalledTimes(2);
  });

  test("a hidden pane leaves Mod+L to the browser", () => {
    const onQuote = vi.fn();
    render(<QuoteLinesButton onQuote={onQuote} />);
    screen.getByRole("button", { name: /Add to chat/ }).checkVisibility = () => false;
    expect(fireEvent.keyDown(document, { key: "l", code: "KeyL", ctrlKey: true })).toBe(true);
    expect(onQuote).not.toHaveBeenCalled();
  });
});
