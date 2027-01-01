/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "./context-menu";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// A submenu row's keycaps sit right before its chevron, with no gap between them.
test("sub trigger chevron hugs a trailing keycap group", () => {
  render(
    <ContextMenu>
      <ContextMenuTrigger>area</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuSub>
          <ContextMenuSubTrigger>Priority</ContextMenuSubTrigger>
        </ContextMenuSub>
      </ContextMenuContent>
    </ContextMenu>
  );
  fireEvent.contextMenu(screen.getByText("area"));
  const trigger = screen.getByText("Priority").closest("[data-slot=context-menu-sub-trigger]")!;
  expect(trigger.querySelector("svg")!.getAttribute("class")).toContain("[[data-slot=kbd-group]+&]:ml-0");
});

// The sub trigger test above has no portaled layer inside its trigger, so it can't cover this.
test.each([true, false])("ignores right-clicks and long-presses in a popover inside the trigger (asChild: %s)", (asChild) => {
  vi.useFakeTimers();
  const row = (
    <>
      row
      <Popover open>
        <PopoverTrigger>open</PopoverTrigger>
        <PopoverContent>composer</PopoverContent>
      </Popover>
    </>
  );
  render(
    <ContextMenu>
      <ContextMenuTrigger asChild={asChild} data-testid="row">{asChild ? <div>{row}</div> : row}</ContextMenuTrigger>
      <ContextMenuContent>row menu</ContextMenuContent>
    </ContextMenu>
  );
  const composer = screen.getByText("composer");

  // true: nothing called preventDefault, so the browser's own menu still opens.
  const nativeMenuAllowed = fireEvent.contextMenu(composer);
  expect(screen.queryByText("row menu")).toBeNull();
  expect(nativeMenuAllowed).toBe(true);

  fireEvent.pointerDown(composer, { pointerType: "touch" });
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.queryByText("row menu")).toBeNull();

  fireEvent.contextMenu(screen.getByTestId("row"));
  expect(screen.getByText("row menu")).toBeTruthy();
});
