/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { SetupList } from "./setup-list";
import type { EnvironmentSetup, OfferedEnvironment } from "./use-environment-setup";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
afterEach(cleanup);

// New file: not-set-up-group.test.tsx covers the dropdown, not the no-profiles list.
const error = "This project is already registered on this machine as alpha-local. Keep using that profile.";
const environment = { _id: "e1", name: "Box", mode: "isolated", scope: "user", isOnline: true, request: { _id: "r1", status: "failed", error, profileKey: "alpha" } } as unknown as OfferedEnvironment;

test("a failed row says one short line and keeps the full error behind its alert icon", async () => {
  const setup = { environments: [environment], discard: vi.fn(), startSetup: vi.fn() } as unknown as EnvironmentSetup;
  render(<SetupList setup={setup} />);
  const row = screen.getByRole("listitem");
  expect(row.textContent).toContain("Setup failed");
  expect(row.textContent).not.toContain(error);
  expect(row.textContent).not.toContain("isolated");

  const icon = screen.getByRole("button", { name: "Why setup failed on Box" });
  await act(async () => icon.focus());
  expect((await screen.findByRole("tooltip")).textContent).toBe(error);

  // Touch has no hover or focus ring: a tap opens it too (OS-2675 UX round 1).
  await act(async () => icon.blur());
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.click(icon);
  expect((await screen.findByRole("tooltip")).textContent).toBe(error);

  // Discard still hands focus to Retry, not to the icon.
  fireEvent.click(screen.getByRole("button", { name: "Discard setup on Box" }));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Retry setup on Box" }));
});
