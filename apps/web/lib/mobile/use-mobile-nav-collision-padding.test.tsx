/**
 * @vitest-environment jsdom
 */
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Combobox, ComboboxContent, ComboboxInput } from "@/components/ui/combobox";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MOBILE_NAV_BAR_SLOT } from "./constants";
import { useMobileNavCollisionPadding } from "./use-mobile-nav-collision-padding";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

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

test("drops the bar's space while the phone's keyboard covers the bar, and takes it back after", () => {
  const viewport = Object.assign(new EventTarget(), { offsetTop: 0, height: window.innerHeight });
  vi.stubGlobal("visualViewport", viewport);
  addBar();
  const { result } = renderHook(() => useMobileNavCollisionPadding(8));
  const resize = (height: number) => act(() => { viewport.height = height; viewport.dispatchEvent(new Event("resize")); });
  expect(result.current).toMatchObject({ bottom: 78 });
  resize(window.innerHeight - 336);
  expect(result.current).toBe(8);
  resize(window.innerHeight);
  expect(result.current).toMatchObject({ bottom: 78 });
});

describe("the shared popups", () => {
  // jsdom has no layout: a full-size viewport and an anchor at 0,0 leave the padding as the only thing that takes space.
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    Element.prototype.scrollIntoView = () => {};
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(window.innerHeight);
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(390);
  });
  afterEach(() => vi.restoreAllMocks());

  // The number is what the library takes at the top.
  const popups: [string, number, (open: boolean) => ReactNode][] = [
    ["popover", 0, (open) => <Popover open={open}><PopoverTrigger>Open</PopoverTrigger><PopoverContent sideOffset={0}>Panel</PopoverContent></Popover>],
    ["hover card", 0, (open) => <HoverCard open={open}><HoverCardTrigger>Open</HoverCardTrigger><HoverCardContent sideOffset={0}>Panel</HoverCardContent></HoverCard>],
    ["combobox", 6, (open) => <Combobox open={open} items={[]}><ComboboxInput /><ComboboxContent sideOffset={0}>Panel</ComboboxContent></Combobox>],
    ["select", 10, (open) => <Select open={open} value="a"><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="a">Panel</SelectItem></SelectContent></Select>],
  ];
  /** The height a popup may take, from the variable its positioner sets. */
  const availableHeight = () => {
    const styles = [...document.querySelectorAll("[style*='available-height']")].map((element) => element.getAttribute("style"));
    return styles.flatMap((style) => /--(?:radix-popper-)?available-height: ?([\d.]+)px/.exec(style ?? "")?.[1] ?? []).map(Number)[0];
  };

  test.each(popups)("a %s ends above a bar that appeared after the page mounted", async (_name, top, popup) => {
    const { rerender } = render(popup(false));
    addBar();
    rerender(popup(true));
    await screen.findAllByText("Panel");
    await vi.waitFor(() => expect(availableHeight()).toBe(window.innerHeight - 78 - top));
  });

  test("a select without a bar keeps opening over its trigger", async () => {
    render(popups[3][2](true));
    await screen.findAllByText("Panel");
    expect(document.querySelector("[data-radix-popper-content-wrapper]")).toBeNull();
  });
});
