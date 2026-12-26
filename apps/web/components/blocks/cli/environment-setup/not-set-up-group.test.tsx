/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Command, CommandInput, CommandList } from "@/components/ui/command";
import { NotSetUpGroup } from "./not-set-up-group";
import type { EnvironmentSetup, OfferedEnvironment } from "./use-environment-setup";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = vi.fn();

afterEach(cleanup);

test("a row keeps no check-icon slot, so its action sits at the right edge (OS-2298)", () => {
  const environment = { _id: "e1", name: "Box", mode: "shared", scope: "user", isOnline: true, loadLevel: "overloaded", request: null } as unknown as OfferedEnvironment;
  const setup = { projectName: "Alpha", environments: [environment], discard: vi.fn() } as unknown as EnvironmentSetup;
  const { container } = render(<Command><CommandList><NotSetUpGroup setup={setup} running={(environmentId, environment) => `${environment?.loadLevel} · 4 running on ${environmentId}`} onSetUp={vi.fn()} /></CommandList></Command>);
  expect(container.querySelector("[data-slot=command-item]")?.textContent).toContain("Set up");
  expect(screen.queryByText(/^shared$/i)).toBeNull();
  expect(screen.getByRole("option").getAttribute("data-value")).not.toContain("shared");
  // Its load, before anyone sets it up (OS-2672).
  expect(screen.getByText("online, overloaded")).toBeTruthy();
  expect(screen.getByText("overloaded · 4 running on e1")).toBeTruthy();
  expect(container.querySelector("[data-slot=command-item-check]")).toBeNull();
});

test("Enter selects a team row without showing its error or actions inline", () => {
  const environment = { _id: "e1", name: "Build box", mode: "isolated", scope: "team", isOnline: true,
    request: { _id: "r1", status: "failed", error: "boom", profileKey: "os-1" } } as unknown as OfferedEnvironment;
  const setup = { projectName: "Alpha", environments: [environment], discard: vi.fn() } as unknown as EnvironmentSetup;
  const onSetUp = vi.fn();
  render(<Command><CommandInput /><CommandList><NotSetUpGroup setup={setup} running={() => null} onSetUp={onSetUp} /></CommandList></Command>);
  // Words, not only an icon (UXR slices 6–9.5 round 1).
  expect(screen.getByText("Setup failed")).toBeTruthy();
  expect(screen.queryByText("Retry")).toBeNull();
  expect(screen.queryByText(/boom/)).toBeNull();
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(onSetUp).toHaveBeenCalledWith(environment);
});
