/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "./sonner";

function swipe(el: HTMLElement, dx: number) {
  el.setPointerCapture = () => {};
  fireEvent.pointerDown(el, { clientX: 200, clientY: 10, pointerId: 1 });
  fireEvent.pointerMove(el, { clientX: 200 + dx / 2, clientY: 10, pointerId: 1 });
  fireEvent.pointerMove(el, { clientX: 200 + dx, clientY: 10, pointerId: 1 });
  // A slow drag: Sonner dismisses any fast flick, so only distance should count here.
  vi.setSystemTime(Date.now() + 2000);
  fireEvent.pointerUp(el, { clientX: 200 + dx, clientY: 10, pointerId: 1 });
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Toaster", () => {
  it.each([
    ["left", -120],
    ["right", 120],
  ])("dismisses a toast swiped %s", async (direction, dx) => {
    render(<Toaster position="bottom-right" />);
    act(() => {
      toast(`Swipe me ${direction}`);
    });
    const title = await screen.findByText(`Swipe me ${direction}`);
    const toastEl = title.closest<HTMLElement>("[data-sonner-toast]")!;
    vi.useFakeTimers({ toFake: ["Date"] });
    swipe(toastEl, dx);
    vi.useRealTimers();
    expect(toastEl.dataset.swipeOut).toBe("true");
    expect(toastEl.dataset.swipeDirection).toBe(direction);
  });
});
