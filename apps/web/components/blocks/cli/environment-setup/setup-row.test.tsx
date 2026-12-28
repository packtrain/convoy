/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Command, CommandInput, CommandList } from "@/components/ui/command";
import { SetupRow } from "./setup-row";
import type { OfferedEnvironment } from "./use-environment-setup";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = vi.fn();

afterEach(cleanup);

const environment = (state: object) => ({ _id: "e1", name: "Box", mode: "shared", scope: "user", isOnline: true, request: null, ...state }) as unknown as OfferedEnvironment;
const renderRow = (state: object, onSelect = vi.fn()) => {
  render(<Command><CommandInput /><CommandList><SetupRow environment={environment(state)} name="Box" detail="93a6b" load="Overloaded · 4 running" onSelect={onSelect} /></CommandList></Command>);
  return { row: screen.getByRole("option"), onSelect };
};

test("a row keeps no check-icon slot, so its action sits at the right edge (OS-2298)", () => {
  const { row } = renderRow({ loadLevel: "overloaded" });
  expect(row.textContent).toMatch(/Box93a6bOverloadedSet up/);
  expect(screen.queryByText(/^shared$/i)).toBeNull();
  // Its load, before anyone sets it up (OS-2672).
  expect(screen.getByText("online, overloaded")).toBeTruthy();
  expect(screen.getByRole("option", { description: "Overloaded · 4 running" })).toBe(row);
  expect(row.querySelector("[data-slot=command-item-check]")).toBeNull();
});

test.each([
  [{ status: "pending" }, true, "Setting up…"],
  [{ status: "pending" }, false, "Waiting"],
  [{ status: "failed", error: "boom" }, true, "Setup failed"],
])("Enter selects a row with request %o (online: %s), which says only %s", (request, isOnline, text) => {
  const { row, onSelect } = renderRow({ isOnline, scope: "team", request: { _id: "r1", profileKey: "os-1", ...request } });
  // Words, not only an icon (UXR slices 6–9.5 round 1).
  expect(screen.getByText(text)).toBeTruthy();
  expect(row.textContent).not.toMatch(/Retry|Cancel|boom|Set up$/);
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(onSelect).toHaveBeenCalledTimes(1);
});
