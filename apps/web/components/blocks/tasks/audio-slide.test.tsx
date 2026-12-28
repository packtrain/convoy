/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AudioSlide } from "./audio-slide";

// attachment-lightbox.test.tsx mocks the lightbox, so slides never render there.
const slide = { type: "audio" as const, src: "https://files.test/pip.mp3" };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("plays when it is the slide in view and pauses when the reader moves on", () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const { rerender } = render(<AudioSlide slide={slide} offset={1} />);
  expect(play).not.toHaveBeenCalled();

  rerender(<AudioSlide slide={slide} offset={0} />);
  expect(play).toHaveBeenCalledTimes(1);

  pause.mockClear();
  rerender(<AudioSlide slide={slide} offset={-1} />);
  expect(pause).toHaveBeenCalledTimes(1);
});

test("says so when the browser can't play the file", () => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(new Error("unsupported"));
  const { container } = render(<AudioSlide slide={slide} offset={0} />);
  fireEvent.error(container.querySelector("audio")!);
  expect(screen.getByText(/can't play this file/i)).toBeTruthy();
});

test("using the controls with the mouse gives focus back to the lightbox, so arrows and Escape keep working; Tab focus stays", () => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  const { container } = render(
    <div className="yarl__container" tabIndex={-1}>
      <AudioSlide slide={slide} offset={0} />
    </div>
  );
  const audio = container.querySelector("audio")!;
  audio.tabIndex = 0;
  const focusVisible = vi.spyOn(audio, "matches").mockReturnValue(true);
  audio.focus();
  fireEvent.seeked(audio);
  expect(document.activeElement).toBe(audio);

  focusVisible.mockReturnValue(false);
  fireEvent.seeked(audio);
  expect(document.activeElement?.className).toBe("yarl__container");
});
