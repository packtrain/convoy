/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";

import { Command } from "@/components/ui/command";
import {
  ModelSelectorDropdown,
  ModelSelectorDropdownAction,
  ModelSelectorDropdownContent,
  ModelSelectorDropdownInput,
  ModelSelectorDropdownItem,
  ModelSelectorDropdownList,
  ModelSelectorDropdownTrigger,
} from "./model-selector-dropdown";

// cmdk measures and scrolls its list; jsdom has neither API.
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = () => {};

const isMobileMock = vi.fn(() => false);
vi.mock("@/hooks/browser/use-mobile", () => ({ useIsMobile: () => isMobileMock(), isDesktopViewport: () => !isMobileMock() }));

afterEach(() => {
  cleanup();
  isMobileMock.mockReturnValue(false);
  // jsdom unmounts without vaul's exit lifecycle, which restores aria-hidden.
  document.querySelectorAll("[data-aria-hidden]").forEach((node) => {
    node.removeAttribute("aria-hidden");
    node.removeAttribute("data-aria-hidden");
  });
});

// Closest test, dropdown-search-input.test.tsx, covers the input itself, not that this menu uses it.
test("the search input is the flat one the status dropdown uses", () => {
  render(<Command><ModelSelectorDropdownInput placeholder="Search working directories..." /></Command>);
  const input = screen.getByPlaceholderText("Search working directories...");
  expect(input.closest('[data-slot="dropdown-search-input-wrapper"]')).not.toBeNull();
});

function Picker({ onPick }: { onPick: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <ModelSelectorDropdown modal={false} open={open} onOpenChange={setOpen}>
      <ModelSelectorDropdownTrigger asChild>
        <button type="button">Pick branch</button>
      </ModelSelectorDropdownTrigger>
      <ModelSelectorDropdownContent sheetTitle="Branch">
        <ModelSelectorDropdownInput placeholder="Search..." />
        <ModelSelectorDropdownList>
          <ModelSelectorDropdownItem value="main" onSelect={() => { onPick("main"); setOpen(false); }}>main</ModelSelectorDropdownItem>
        </ModelSelectorDropdownList>
        <ModelSelectorDropdownAction>New branch</ModelSelectorDropdownAction>
      </ModelSelectorDropdownContent>
    </ModelSelectorDropdown>
  );
}

test("on mobile the menu opens as a bottom drawer without focusing its search", () => {
  isMobileMock.mockReturnValue(true);
  const onPick = vi.fn();
  render(<Picker onPick={onPick} />);

  fireEvent.click(screen.getByRole("button", { name: "Pick branch" }));

  const sheet = document.querySelector('[data-slot="drawer-content"]');
  expect(sheet?.getAttribute("data-vaul-drawer-direction")).toBe("bottom");
  // A focused search would raise the phone keyboard over the list.
  expect(document.activeElement).not.toBe(screen.getByPlaceholderText("Search..."));
  fireEvent.click(screen.getByRole("option", { name: "main" }));
  expect(onPick).toHaveBeenCalledWith("main");
  expect(sheet?.getAttribute("data-state")).toBe("closed");
});

// Closest: the drawer test above, where search stays unfocused.
test("on desktop the menu opens in its search, and Tab and Enter reach the action below the list", () => {
  const onPick = vi.fn();
  render(<Picker onPick={onPick} />);
  fireEvent.keyDown(screen.getByRole("button", { name: "Pick branch" }), { key: "Enter" });

  const search = screen.getByPlaceholderText("Search...");
  expect(document.activeElement).toBe(search);
  // The menu would cancel Tab, and cmdk would take Enter for the highlighted row.
  expect(fireEvent.keyDown(search, { key: "Tab" })).toBe(true);
  expect(fireEvent.keyDown(screen.getByRole("button", { name: "New branch" }), { key: "Enter" })).toBe(true);
  expect(onPick).not.toHaveBeenCalled();
});
