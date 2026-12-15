/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useMinuteClock } from "./use-minute-clock";

const MINUTE = 60_000;
const START = 1_800_000_000_000 - 1000; // One second before a minute boundary.

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
});

test("ticks on each minute boundary, not a minute after mount (OS-2974)", () => {
  const { result } = renderHook(() => useMinuteClock(true));
  expect(result.current).toBe(START);
  act(() => void vi.advanceTimersByTime(1000));
  expect(result.current).toBe(1_800_000_000_000);
  act(() => void vi.advanceTimersByTime(MINUTE));
  expect(result.current).toBe(1_800_000_000_000 + MINUTE);
});

test("reads the real time when it starts ticking, so a menu opened after an expiry sees it", () => {
  const { result, rerender } = renderHook(({ ticking }) => useMinuteClock(ticking), { initialProps: { ticking: false } });
  act(() => void vi.advanceTimersByTime(30_500));
  rerender({ ticking: true });
  expect(result.current).toBe(START + 30_500);
});
