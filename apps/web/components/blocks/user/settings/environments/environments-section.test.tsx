/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { EnvironmentsSection } from "./index";

const useQueryMock = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({ useQuery: useQueryMock, useMutation: () => vi.fn() }));
vi.mock("@/convex/_generated/api", () => ({
  api: { cli: { environments: { listMine: "listMine", rename: "rename", remove: "remove" } } },
}));

afterEach(() => {
  cleanup();
});

test("presence comes from the stored isOnline, not a client clock (OS-2549)", () => {
  const now = Date.now();
  useQueryMock.mockReturnValue([
    { _id: "e1", name: "Box", hostname: "box", mode: "shared", isOnline: true, lastSeenAt: now - 10 * 60_000, projectCount: 2, createdAt: now },
    { _id: "e2", name: "Old", hostname: "old", mode: "shared", isOnline: false, lastSeenAt: now - 10 * 60_000, projectCount: 0, createdAt: now },
    { _id: "e3", name: "New", hostname: "new", mode: "shared", isOnline: false, projectCount: 0, createdAt: now },
  ]);
  render(<EnvironmentsSection />);
  expect(screen.getByText(/box · Online · 2 projects set up/)).toBeTruthy();
  expect(screen.getByText(/old · Last seen 10 minutes ago/)).toBeTruthy();
  expect(screen.getByText(/new · Never connected/)).toBeTruthy();
});

test("Cancel drops the rename draft, so reopening shows the saved name (OS-2297)", () => {
  useQueryMock.mockReturnValue([{ _id: "e1", name: "Box", hostname: "box", mode: "shared", projectCount: 0, createdAt: 0 }]);
  render(<EnvironmentsSection />);
  const openRename = () => {
    fireEvent.pointerDown(screen.getByRole("button", { name: "Environment options for Box" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
  };
  openRename();
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  openRename();
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Box");
});

test("the empty state offers Add environment, which opens the enroll commands", () => {
  useQueryMock.mockReturnValue([]);
  render(<EnvironmentsSection />);
  expect(screen.queryByText(/environment enroll/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
  expect(screen.getByRole("dialog", { name: "Add environment" })).toBeTruthy();
});
