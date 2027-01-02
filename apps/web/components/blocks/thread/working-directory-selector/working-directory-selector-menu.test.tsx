/**
 * @vitest-environment jsdom
 */
// Closest is working-directory-selector.test.tsx, which mocks the dropdown; keys, focus and the highlight need the real one.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import type { ManagedSend } from "@/components/blocks/cli/environment-setup";
import { WorkingDirectorySelector } from ".";

vi.mock("convex/react", () => ({ useMutation: () => vi.fn(), useQuery: () => undefined, useConvex: () => ({ query: async () => [] }) }));

const repo = (label: string) => ({ id: label, path: `/acme/${label}`, label, kind: "repo" as const, parentPathId: "acme" });
const profiles = [
  { _id: "off" as Id<"cliProfiles">, name: "air", isOnline: false, paths: [{ id: "notes", path: "/notes", label: "notes" }] },
  { _id: "box" as Id<"cliProfiles">, name: "box", isOnline: true, paths: [{ id: "acme", path: "/acme", label: "acme" }, repo("api"), repo("web")] },
];

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open() {
  const onChange = vi.fn();
  render(<WorkingDirectorySelector profiles={profiles} profileId="box" pathId="api" onChange={onChange} />);
  const trigger = screen.getByRole("button", { name: "acme / api on box" });
  act(() => trigger.focus());
  fireEvent.keyDown(trigger, { key: "Enter" });
  const input = screen.getByRole("combobox");
  return { trigger, input, onChange, key: (name: string) => fireEvent.keyDown(document.activeElement!, { key: name }) };
}
const highlighted = () => screen.getAllByRole("option").find((row) => row.getAttribute("aria-selected") === "true")?.textContent;

test("opens on the selected row, moves with the arrows, picks with Enter and gives focus back", async () => {
  const { trigger, input, onChange, key } = open();
  expect(document.activeElement).toBe(input);
  expect(highlighted()).toMatch(/api.*selected/);
  key("ArrowDown");
  expect(highlighted()).toContain("web");
  key("Enter");
  expect(onChange).toHaveBeenCalledWith("box", "web");
  expect(screen.queryByRole("option")).toBeNull();
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("Escape closes without a pick; Enter on Offline opens it, brings its rows into view and stays in the menu", async () => {
  const { onChange, key } = open();
  key("End");
  expect(highlighted()).toBe("Offline (1) collapsed");
  key("Enter");
  expect(screen.getByRole("option", { name: /notes/ })).toBeDefined();
  // A full menu would show the new rows below its edge.
  await vi.waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "start" }));
  key("Escape");
  expect(screen.queryByRole("option")).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

test("the row for all repositories explains itself on the arrow keys, and Tab is left to the browser", () => {
  const { input, key } = open();
  expect(document.querySelector("[data-slot=tooltip-content]")).toBeNull();
  key("ArrowDown");
  key("ArrowDown");
  expect(highlighted()).toContain("All 2 repositories");
  expect(document.querySelector("[data-slot=tooltip-content]")?.textContent).toContain("Pick one repository for Git views and worktrees.");
  // The menu would otherwise cancel it, and the (?) and Manage machines would be out of reach.
  expect(fireEvent.keyDown(input, { key: "Tab" })).toBe(true);
  expect(fireEvent.keyDown(screen.getByRole("button", { name: "Manage machines" }), { key: "Enter" })).toBe(true);
});

// New case: every test above has a folder selected and opens the menu from its trigger.
test("sending without a repository on a team machine opens the menu on its repositories, offline ones too (OS-3393)", () => {
  const ref: ManagedSend["ref"] = { current: null };
  const team = { ...profiles[1], isOnline: false, environment: { name: "Build box", mode: "isolated" as const, scope: "team" as const } };
  const selector = (pathId: string) => (
    <WorkingDirectorySelector profiles={[team, { ...profiles[0], isOnline: true }]} profileId="box" pathId={pathId} onChange={vi.fn()} managedSend={{ ref, send: undefined, scope: "" }} />
  );
  const view = render(selector("web"));
  act(() => { expect(ref.current?.hold()).toBe(false); });
  expect(screen.queryByRole("option")).toBeNull();

  view.rerender(selector(""));
  expect(screen.getByRole("button", { name: "Choose a repository on Build box" }).textContent).toContain("Choose a repository");
  // Nothing is held: the composer's own check keeps the message and says what is missing.
  act(() => { expect(ref.current?.hold()).toBe(false); });
  expect(screen.getByRole("option", { name: /api/ })).toBeDefined();
});

// The all-repositories tooltip test uses the keyboard and a profile without load data.
test("the busy dot explains machine load only after a sustained hover", async () => {
  const busy = { ...profiles[1], environment: { name: "Box", mode: "shared" as const, isOnline: true, loadLevel: "busy" as const } };
  render(<WorkingDirectorySelector profiles={[busy]} profileId="box" pathId="api" onChange={vi.fn()} />);
  const dot = screen.getByText("online, busy").previousElementSibling!;
  vi.useFakeTimers();
  try {
    fireEvent.pointerMove(dot);
    act(() => vi.advanceTimersByTime(500));
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerLeave(dot);
    act(() => vi.advanceTimersByTime(600));
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerMove(dot);
    await act(async () => vi.advanceTimersByTime(600));
    expect(screen.getByRole("tooltip").textContent).toContain("Online. This machine is busy.");
  } finally {
    vi.useRealTimers();
  }
});
