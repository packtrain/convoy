/**
 * @vitest-environment jsdom
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Command, CommandList } from "@/components/ui/command";
import { NotSetUpGroup } from "./not-set-up-group";
import type { EnvironmentSetup, OfferedEnvironment } from "./use-environment-setup";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = vi.fn();

afterEach(cleanup);

test("a row keeps no check-icon slot, so its action sits at the right edge (OS-2298)", () => {
  const environment = { _id: "e1", name: "Box", mode: "shared", isOnline: true, request: null } as unknown as OfferedEnvironment;
  const setup = { projectName: "Alpha", environments: [environment], discard: vi.fn() } as unknown as EnvironmentSetup;
  const { container } = render(<Command><CommandList><NotSetUpGroup setup={setup} onSetUp={vi.fn()} /></CommandList></Command>);
  expect(container.querySelector("[data-slot=command-item]")?.textContent).toContain("Set up");
  expect(container.querySelector("[data-slot=command-item-check]")).toBeNull();
});
