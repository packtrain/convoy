/**
 * @vitest-environment jsdom
 */
// Closest: general-section.test.tsx, which mocks Select and so can't show what Radix does with values and focus.
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Doc } from "@/convex/_generated/dataModel";
import { GeneralSection } from "./general-section";

vi.mock("convex/react", () => ({
  useMutation: () => vi.fn(),
  usePaginatedQuery: () => ({ results: [], status: "LoadingFirstPage", loadMore: vi.fn() }),
}));

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
afterEach(cleanup);

test("shows the saved selects once the project loads", () => {
  const project = { _id: "project_1", name: "Project", alias: "PR", defaultViewMode: "board", defaultListGroupBy: "status", autoArchiveDays: 45 } as unknown as Doc<"projects">;
  const { rerender } = render(<GeneralSection project={undefined} />);
  rerender(<GeneralSection project={project} />);

  expect(screen.getByRole("combobox", { name: "Auto-archive closed tasks after" }).textContent).toBe("Custom");
  expect(screen.getByLabelText("Days before closed tasks are archived")).toHaveProperty("value", "45");
  expect(screen.getByRole("combobox", { name: "Default view" }).textContent).toBe("Board");
  expect(screen.getByRole("combobox", { name: "Default list grouping" }).textContent).toBe("by Status");
});

test("picking Custom moves focus to the days field, which comes after the select", async () => {
  // jsdom has neither; Radix calls both when the menu opens.
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.hasPointerCapture = () => false;
  const project = { _id: "project_1", name: "Project", alias: "PR", autoArchiveDays: 30 } as unknown as Doc<"projects">;
  render(<GeneralSection project={project} />);
  const trigger = screen.getByRole("combobox", { name: "Auto-archive closed tasks after" });
  const pick = async (name: string) => {
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.keyDown(await screen.findByRole("option", { name }), { key: "Enter" });
  };

  await pick("Custom");
  const days = screen.getByLabelText("Days before closed tasks are archived");
  await waitFor(() => expect(document.activeElement).toBe(days));
  expect(trigger.compareDocumentPosition(days) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  await pick("90 days");
  await waitFor(() => expect(document.activeElement).toBe(trigger));

  // Typing on the closed select picks too. Opening and leaving the menu later must not jump to the field.
  fireEvent.keyDown(trigger, { key: "C" });
  expect(screen.getByLabelText("Days before closed tasks are archived")).toHaveProperty("value", "90");
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.keyDown(await screen.findByRole("option", { name: "Custom" }), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("option", { name: "Custom" })).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("the info popover is a named dialog", async () => {
  render(<GeneralSection project={{ _id: "project_1", name: "Project", alias: "PR" } as unknown as Doc<"projects">} />);
  fireEvent.click(screen.getByRole("button", { name: "About auto-archive" }));
  expect(await screen.findByRole("dialog", { name: "About auto-archive" })).toBeTruthy();
});
