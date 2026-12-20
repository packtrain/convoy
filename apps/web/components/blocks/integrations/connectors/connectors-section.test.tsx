/** @vitest-environment jsdom */
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConnectorsSection } from "./connectors-section";

const save = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({
  useMutation: () => save,
  useQuery: () => ({ accounts: [], sites: { oauth: [{ id: "south", name: "South" }], apiKey: [] } }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("the submitted grant stays fixed until save finishes", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const pending = Promise.withResolvers<void>();
  save.mockReturnValue(pending.promise);
  render(<ConnectorsSection projectId={"project" as never} />);
  fireEvent.click(screen.getByText("Add connection"));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Team" } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByText("Save connection"));
  expect(save).toHaveBeenCalledOnce();
  for (const role of ["textbox", "radio", "checkbox"]) {
    for (const control of screen.getAllByRole(role)) expect.soft(control.matches(":disabled")).toBe(true);
  }
  await act(async () => pending.resolve());
  expect(screen.queryByRole("textbox")).toBeNull();
});
