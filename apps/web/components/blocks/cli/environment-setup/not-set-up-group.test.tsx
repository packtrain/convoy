/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Command, CommandInput, CommandList } from "@/components/ui/command";
import { NotSetUpGroup } from "./not-set-up-group";
import type { EnvironmentSetup, OfferedEnvironment } from "./use-environment-setup";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = vi.fn();

afterEach(cleanup);

test("a row keeps no check-icon slot, so its action sits at the right edge (OS-2298)", () => {
  const environment = { _id: "e1", name: "Box", mode: "shared", scope: "user", isOnline: true, request: null } as unknown as OfferedEnvironment;
  const setup = { projectName: "Alpha", environments: [{ ...environment, _id: "machine93a6b" }, { ...environment, _id: "machine79b4e" }], discard: vi.fn() } as unknown as EnvironmentSetup;
  const { container } = render(<Command><CommandList><NotSetUpGroup setup={setup} onSetUp={vi.fn()} /></CommandList></Command>);
  expect(container.querySelector("[data-slot=command-item]")?.textContent).toContain("Set up");
  expect(container.querySelector("[data-slot=command-item-check]")).toBeNull();
  expect(screen.getByText("93a6b")).toBeDefined();
  expect(screen.getByText("79b4e")).toBeDefined();
});

test("a failed team row opens its error, Retry and Discard in a popover", () => {
  const environment = { _id: "e1", name: "Build box", mode: "isolated", scope: "team", isOnline: true,
    request: { _id: "r1", status: "failed", error: "boom", profileKey: "os-1" } } as unknown as OfferedEnvironment;
  const discard = vi.fn();
  const onSetUp = vi.fn();
  const setup = { projectName: "Alpha", environments: [environment], discard } as unknown as EnvironmentSetup;
  render(<Command><CommandList><NotSetUpGroup setup={setup} onSetUp={onSetUp} /></CommandList></Command>);
  expect(screen.queryByText("Retry")).toBeNull();
  expect(screen.queryByText(/boom/)).toBeNull();
  fireEvent.click(screen.getByRole("option"));
  expect(screen.getByText("boom")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(onSetUp).toHaveBeenCalledWith(environment);
  fireEvent.click(screen.getByRole("option"));
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  expect(discard).toHaveBeenCalledWith(environment);
  expect(onSetUp).toHaveBeenCalledTimes(1);
});

test("a preparing team row opens its progress and Cancel without cancelling setup", () => {
  const environment = { _id: "e1", name: "Build box", mode: "isolated", scope: "team", isOnline: true,
    request: { _id: "r1", status: "pending", profileKey: "os-1" } } as unknown as OfferedEnvironment;
  const setup = { projectName: "Alpha", environments: [environment], discard: vi.fn() } as unknown as EnvironmentSetup;
  render(<Command><CommandList><NotSetUpGroup setup={setup} onSetUp={vi.fn()} /></CommandList></Command>);
  expect(screen.queryByText("Cancel")).toBeNull();
  fireEvent.click(screen.getByRole("option"));
  expect(setup.discard).not.toHaveBeenCalled();
  expect(screen.getByText("Preparing your workspace…")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(setup.discard).toHaveBeenCalledWith(environment);
});

test("a failed team row reads Setup failed once and Escape returns to search", async () => {
  const environment = { _id: "e1", name: "Build box", mode: "isolated", scope: "team", isOnline: true,
    request: { _id: "r1", status: "failed", profileKey: "os-1" } } as unknown as OfferedEnvironment;
  const setup = { projectName: "Alpha", environments: [environment], discard: vi.fn() } as unknown as EnvironmentSetup;
  const onSetUp = vi.fn();
  const view = render(<Command><CommandInput /><CommandList><NotSetUpGroup setup={setup} onSetUp={onSetUp} /></CommandList></Command>);
  const search = screen.getByRole("combobox");
  search.focus();
  fireEvent.keyDown(search, { key: "Enter" });
  expect(screen.getByText("Setup failed")).toBeDefined();
  expect(screen.queryByText(/Setup failed: Setup failed/)).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(document.activeElement === search).toBe(true));
  const fresh = { ...environment, request: null };
  view.rerender(<Command><CommandList><NotSetUpGroup setup={{ ...setup, environments: [fresh] }} onSetUp={onSetUp} /></CommandList></Command>);
  expect(screen.queryByText("Use")).toBeNull();
  fireEvent.click(screen.getByRole("option"));
  fireEvent.click(screen.getByRole("button", { name: "Use" }));
  expect(onSetUp).toHaveBeenCalledWith(fresh);
});
