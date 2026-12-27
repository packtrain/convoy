/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MiddleTruncate } from "./middle-truncate";

/** Lays every span out at `width`, with 10px per character. */
let width = 0;
let resize: () => void = () => {};

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: (entries: unknown[]) => void) {
      resize = () => callback([{ contentRect: { width } }]);
    }
    observe() { resize(); }
    disconnect() {}
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ measureText: (text: string) => ({ width: text.length * 10 }) } as unknown as RenderingContext);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const LONG = "feat/os-2289-evidence-tab-with-agent-attached";

function visible(text: string, tailLength: number | undefined, at: number) {
  width = at;
  const { container } = render(<MiddleTruncate text={text} tailLength={tailLength} />);
  const cut = container.querySelector("[data-slot=middle-truncate-cut]")?.textContent;
  // The full name stays for screen readers and gives the element its natural width.
  expect(screen.getByText(text)).toBeDefined();
  cleanup();
  return cut ?? text;
}

describe("MiddleTruncate", () => {
  test("a name that fits is one run of text, so the space before its tail survives", () => {
    expect(visible("Spare box", 3, 90)).toBe("Spare box");
  });

  test("keeps the tail of a long text, right after the ellipsis", () => {
    expect(visible(LONG, undefined, 250)).toBe("feat/os-2…-agent-attached");
    expect(visible("Pavlos-MacBook-Pro", 3, 119)).toBe("Pavlos-…Pro");
    expect(visible("Spare box", 3, 80)).toBe("Spar…box");
    expect(visible("My spare box", 4, 100)).toBe("My spa…box");
  });

  test("cuts the tail too once the head is gone, so a narrow chip never overflows", () => {
    width = 40;
    const { container } = render(<MiddleTruncate text={LONG} />);
    const cut = container.querySelector("[data-slot=middle-truncate-cut]")!;
    expect(cut.textContent).toBe("…-agent-attached");
    expect(cut.className).toContain("truncate");
    // More room brings the name back.
    width = 450;
    act(() => resize());
    expect(container.textContent).toBe(LONG);
  });

  test("renders short text as one truncating span", () => {
    const { container } = render(<MiddleTruncate text="feat/current" />);
    const root = container.firstElementChild!;

    expect(root.textContent).toBe("feat/current");
    expect(root.children).toHaveLength(0);
    expect(root.className).toContain("truncate");
  });
});
