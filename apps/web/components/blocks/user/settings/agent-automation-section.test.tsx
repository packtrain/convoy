// @vitest-environment jsdom
// New file: no test renders AgentAutomationSection yet (user-settings-dialog.test.tsx stubs its sections).
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { AgentAutomationSection } from "./agent-automation-section";

const mocks = vi.hoisted(() => ({ continueAfterUsageLimit: false, isLoading: false, setContinueAfterUsageLimit: vi.fn() }));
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
