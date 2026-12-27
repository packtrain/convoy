/**
 * @vitest-environment jsdom
 */
// Closest is working-directory-selector.test.tsx, which mocks the dropdown; keys, focus and the highlight need the real one.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { WorkingDirectorySelector } from ".";

vi.mock("convex/react", () => ({ useMutation: () => vi.fn(), useQuery: () => undefined, useConvex: () => ({ query: async () => [] }) }));

const repo = (label: string) => ({ id: label, path: `/acme/${label}`, label, kind: "repo" as const, parentPathId: "acme" });
const profiles = [
  { _id: "off" as Id<"cliProfiles">, name: "air", isOnline: false, paths: [{ id: "notes", path: "/notes", label: "notes" }] },
  { _id: "box" as Id<"cliProfiles">, name: "box", isOnline: true, paths: [{ id: "acme", path: "/acme", label: "acme" }, repo("api"), repo("web")] },
];

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open() {
  const onChange = vi.fn();
  render(<WorkingDirectorySelector profiles={profiles} profileId="box" pathId="api" onChange={onChange} />);
  const trigger = screen.getByRole("button", { name: "acme / api on box" });
  act(() => trigger.focus());
  fireEvent.keyDown(trigger, { key: "Enter" });
  const input = screen.getByRole("combobox");
  return { trigger, input, onChange, key: (name: string) => fireEvent.keyDown(document.activeElement!, { key: name }) };
}
const highlighted = () => screen.getAllByRole("option").find((row) => row.getAttribute("aria-selected") === "true")?.textContent;

test("opens on the selected row, moves with the arrows, picks with Enter and gives focus back", async () => {
  const { trigger, input, onChange, key } = open();
  expect(document.activeElement).toBe(input);
  expect(highlighted()).toMatch(/api.*selected/);
  key("ArrowDown");
  expect(highlighted()).toContain("web");
  key("Enter");
  expect(onChange).toHaveBeenCalledWith("box", "web");
  expect(screen.queryByRole("option")).toBeNull();
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("Escape closes without a pick; Enter on Offline opens it, brings its rows into view and stays in the menu", async () => {
  const { onChange, key } = open();
  key("End");
  expect(highlighted()).toBe("Offline (1) collapsed");
  key("Enter");
  expect(screen.getByRole("option", { name: /notes/ })).toBeDefined();
  // A full menu would show the new rows below its edge.
  await vi.waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "start" }));
  key("Escape");
  expect(screen.queryByRole("option")).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

test("the row for all repositories explains itself on the arrow keys, and Tab is left to the browser", () => {
  const { input, key } = open();
  expect(document.querySelector("[data-slot=tooltip-content]")).toBeNull();
  key("ArrowDown");
  key("ArrowDown");
  expect(highlighted()).toContain("All 2 repositories");
  expect(document.querySelector("[data-slot=tooltip-content]")?.textContent).toContain("Pick one repository for Git views and worktrees.");
  // The menu would otherwise cancel it, and the (?) and Manage machines would be out of reach.
  expect(fireEvent.keyDown(input, { key: "Tab" })).toBe(true);
  expect(fireEvent.keyDown(screen.getByRole("button", { name: "Manage machines" }), { key: "Enter" })).toBe(true);
});
