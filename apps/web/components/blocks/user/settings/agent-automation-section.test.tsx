// @vitest-environment jsdom
// New file: no test renders AgentAutomationSection yet (user-settings-dialog.test.tsx stubs its sections).
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { AgentAutomationSection } from "./agent-automation-section";

const mocks = vi.hoisted(() => ({
  continueAfterUsageLimit: false,
  continueAfterApiError: false,
  isLoading: false,
  setContinueAfterUsageLimit: vi.fn(),
  setContinueAfterApiError: vi.fn(),
}));
vi.mock("convex/react", () => ({ useQuery: () => [], useMutation: () => vi.fn() }));
vi.mock("@/lib/preferences/use-user-preferences", () => ({ useUserPreferences: () => mocks }));

test("the usage-limit continuation switch is off by default and saves the change (OS-2662)", () => {
  render(<AgentAutomationSection />);
  const toggle = screen.getByRole("switch", { name: "Continue after a usage limit" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(toggle.getAttribute("aria-describedby")).toBeTruthy();
  expect(document.getElementById(toggle.getAttribute("aria-describedby")!)?.textContent).toBe(
    'After a run stops at your plan\'s usage limit, send "Continue where you stopped." Up to 3 times per thread per day.'
  );

  fireEvent.click(toggle);
  expect(mocks.setContinueAfterUsageLimit).toHaveBeenCalledWith(true);
});

test("the API-error continuation switch is off by default and saves the change (OS-2798)", () => {
  render(<AgentAutomationSection />);
  const toggle = screen.getByRole("switch", { name: "Continue after an API error" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(document.getElementById(toggle.getAttribute("aria-describedby")!)?.textContent).toBe(
    'After a run fails on a provider error such as an outage or overload, send "Continue where you stopped." after 5, 10, then 15 minutes, up to 6 times.'
  );

  fireEvent.click(toggle);
  expect(mocks.setContinueAfterApiError).toHaveBeenCalledWith(true);
});
