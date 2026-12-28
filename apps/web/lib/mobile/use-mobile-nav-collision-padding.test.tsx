/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { MOBILE_NAV_BAR_SLOT } from "./constants";
import { useMobileNavCollisionPadding } from "./use-mobile-nav-collision-padding";

afterEach(() => document.body.replaceChildren());

/** A bar whose top edge is 70px above the bottom of the screen, or one hidden by CSS. */
function addBar({ hidden = false } = {}) {
  const bar = document.body.appendChild(document.createElement("div"));
  bar.dataset.slot = MOBILE_NAV_BAR_SLOT;
  const rect = new DOMRect(0, window.innerHeight - 70, 390, 70);
  vi.spyOn(bar, "getClientRects").mockReturnValue((hidden ? [] : [rect]) as unknown as DOMRectList);
}

const paddingFor = (padding?: Parameters<typeof useMobileNavCollisionPadding>[0]) => renderHook(() => useMobileNavCollisionPadding(padding)).result.current;

test("keeps the menu's own padding when there is no bar, or CSS hides it", () => {
  expect(paddingFor()).toBeUndefined();
  expect(paddingFor(8)).toBe(8);
  addBar({ hidden: true });
  expect(paddingFor(8)).toBe(8);
});

test("stays 8px above a bar that is on screen, and keeps the other sides", () => {
  addBar();
  expect(paddingFor()).toEqual({ bottom: 78 });
  expect(paddingFor(12)).toEqual({ top: 12, right: 12, bottom: 78, left: 12 });
  expect(paddingFor({ top: 4, bottom: 100 })).toEqual({ top: 4, bottom: 100 });
});
