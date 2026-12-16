/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Command, CommandList } from "@/components/ui/command";
import { NotSetUpGroup } from "./not-set-up-group";
import type { EnvironmentSetup, OfferedEnvironment } from "./use-environment-setup";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = vi.fn();

afterEach(cleanup);

test("a row keeps no check-icon slot, so its action sits at the right edge (OS-2298)", () => {
  const environment = { _id: "e1", name: "Box", mode: "shared", scope: "user", isOnline: true, request: null } as unknown as OfferedEnvironment;
  const setup = { projectName: "Alpha", environments: [environment], discard: vi.fn() } as unknown as EnvironmentSetup;
  const { container } = render(<Command><CommandList><NotSetUpGroup setup={setup} onSetUp={vi.fn()} /></CommandList></Command>);
  expect(container.querySelector("[data-slot=command-item]")?.textContent).toContain("Set up");
  expect(container.querySelector("[data-slot=command-item-check]")).toBeNull();
});

test("a failed team row shows Retry and Discard, since a team environment has no popup (CR round 1 #8)", () => {
  const environment = { _id: "e1", name: "Build box", mode: "isolated", scope: "team", isOnline: true,
    request: { _id: "r1", status: "failed", error: "boom", profileKey: "os-1" } } as unknown as OfferedEnvironment;
  const discard = vi.fn();
  const onSetUp = vi.fn();
  const setup = { projectName: "Alpha", environments: [environment], discard } as unknown as EnvironmentSetup;
  render(<Command><CommandList><NotSetUpGroup setup={setup} onSetUp={onSetUp} /></CommandList></Command>);
  expect(screen.getByText("Retry")).toBeDefined();
  expect(screen.getByText("boom")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Discard setup on Build box" }));
  expect(discard).toHaveBeenCalledWith(environment);
  expect(onSetUp).not.toHaveBeenCalled();
});
