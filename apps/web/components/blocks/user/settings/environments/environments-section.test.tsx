/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { EnvironmentsSection } from "./index";

const useQueryMock = vi.hoisted(() => vi.fn());
const mutationMock = vi.hoisted(() => vi.fn(async () => null));
const readLoad = vi.hoisted(() => vi.fn<(query: string, args: unknown) => Promise<unknown>>(async () => ({ level: "busy", running: 3, queued: 1, projects: [] })));
const convex = vi.hoisted(() => ({ query: readLoad }));
vi.mock("convex/react", () => ({ useConvex: () => convex, useQuery: useQueryMock, useMutation: () => mutationMock }));
vi.mock("@/convex/_generated/api", () => ({
  api: { cli: { environmentLoad: { get: "getLoad" }, environments: { listMine: "listMine", rename: "rename", remove: "remove", setWorktreeCleanup: "setWorktreeCleanup" }, setupRequests: { listProjects: "listProjects" } } },
}));

const onOpenProfiles = vi.fn();

afterEach(() => {
  cleanup();
});

test("presence comes from the stored isOnline, not a client clock (OS-2549); an online row has its load, read once and again on open (OS-2672)", async () => {
  const now = Date.now();
  useQueryMock.mockReturnValue([
    { _id: "e1", name: "Box", hostname: "box", mode: "shared", isOnline: true, loadLevel: "busy", lastSeenAt: now - 10 * 60_000, projectCount: 2, failedCount: 0, createdAt: now },
    { _id: "e2", name: "Old", hostname: "old", mode: "shared", isOnline: false, lastSeenAt: now - 10 * 60_000, projectCount: 0, failedCount: 0, createdAt: now },
    { _id: "e3", name: "New", hostname: "new", mode: "shared", isOnline: false, projectCount: 0, failedCount: 0, createdAt: now },
  ]);
  render(<EnvironmentsSection onOpenProfiles={onOpenProfiles} />);
  expect(screen.getByText(/box · Online · 2 workspaces set up/)).toBeTruthy();
  expect(screen.getByText(/old · Last seen 10 minutes ago/)).toBeTruthy();
  expect(screen.getByText(/new · Never connected/)).toBeTruthy();
  expect(screen.getByText("online, busy")).toBeTruthy();
  expect(await screen.findByText("Busy · 3 running")).toBeTruthy();
  expect(readLoad.mock.calls).toEqual([["getLoad", { environmentId: "e1", projectId: undefined }]]);
  fireEvent.click(screen.getByRole("button", { name: "Load of Box: Busy, 3 running" }));
  await waitFor(() => expect(readLoad).toHaveBeenCalledTimes(2));
  expect(screen.getByText("3 running, 1 queued")).toBeTruthy();
});

test("the row skips a hostname equal to the name, counts failed setups, and has no mode badge (OS-2298, OS-3341)", async () => {
  const machine = { _id: "e1", name: "mbp.local", hostname: "mbp.local", mode: "shared", isOnline: true, projectCount: 1, failedCount: 2, createdAt: 0 };
  useQueryMock.mockReturnValue([machine]);
  const view = render(<EnvironmentsSection onOpenProfiles={onOpenProfiles} />);
  expect(screen.getByText("Online · 1 workspace set up ·").textContent).toBe("Online · 1 workspace set up · 2 failed");
  // No level and no numbers: not the same as calm (UXR slices 6–9.5 round 1).
  expect(await screen.findByText("Not measured · 3 running")).toBeTruthy();
  // The first sample changes the level, not the count read earlier (CR UX fixes round 1 #2).
  useQueryMock.mockReturnValue([{ ...machine, loadLevel: "calm" }]);
  view.rerender(<EnvironmentsSection onOpenProfiles={onOpenProfiles} />);
  expect(screen.getByText("3 running")).toBeTruthy();
  expect(screen.getByText("2 failed").className).toContain("text-destructive");
  expect(screen.queryByText("shared")).toBeNull();
  // A project's own connection is renamed and deleted there, not here.
  fireEvent.click(screen.getByRole("button", { name: "CLI profiles" }));
  expect(onOpenProfiles).toHaveBeenCalledTimes(1);
});

test("Cancel drops the rename draft, so reopening shows the saved name (OS-2297)", () => {
  useQueryMock.mockReturnValue([{ _id: "e1", name: "Box", hostname: "box", mode: "shared", projectCount: 0, createdAt: 0 }]);
  render(<EnvironmentsSection onOpenProfiles={onOpenProfiles} />);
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

test("Worktree cleanup starts from the saved setting, off on a personal machine, and saves 1 to 30 idle days", async () => {
  useQueryMock.mockReturnValue([{
    _id: "e1", name: "Box", hostname: "box", mode: "shared", projectCount: 0, createdAt: 0, worktreeCleanup: { enabled: false, idleDays: 7 },
    oversizedWorktrees: { count: 1, bytes: 6 * 1024 * 1024 },
  }]);
  // The Switch measures itself.
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  render(<EnvironmentsSection onOpenProfiles={onOpenProfiles} />);
  expect(screen.getByText(/1 worktree wasn't cleaned up/)).toBeTruthy();
  const open = () => {
    fireEvent.pointerDown(screen.getByRole("button", { name: "Environment options for Box" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Worktree cleanup" }));
  };
  open();
  const enabled = screen.getByRole("switch", { name: "Clean up worktrees" });
  expect(enabled.getAttribute("aria-checked")).toBe("false");
  // Said before anyone turns it on: these files are gone once the worktree is.
  expect(screen.getByText(/Ignored files like \.env are lost/)).toBeTruthy();
  expect((screen.getByLabelText("Idle days before removal") as HTMLInputElement).disabled).toBe(true);
  // Off stops every rule, not only the idle one, and says so (UXR round 1).
  expect(screen.getByText(/Keep all worktree folders/)).toBeTruthy();
  fireEvent.click(enabled);
  expect(screen.getByText(/24 hours after all threads are done/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Idle days before removal"), { target: { value: "31" } });
  expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  // The field says why Save is off.
  const hint = screen.getByText("Enter a whole number from 1 to 30.");
  expect(screen.getByLabelText("Idle days before removal").getAttribute("aria-describedby")).toBe(hint.id);
  // Turning it off again needs no valid days: the saved value is kept.
  fireEvent.click(enabled);
  expect(screen.getByLabelText("Idle days before removal").getAttribute("aria-invalid")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(mutationMock).toHaveBeenCalledWith({ environmentId: "e1", enabled: false, idleDays: 7 }));

  await vi.waitFor(() => expect(screen.queryByRole("switch")).toBeNull());
  open();
  fireEvent.click(screen.getByRole("switch", { name: "Clean up worktrees" }));
  fireEvent.change(screen.getByLabelText("Idle days before removal"), { target: { value: "3" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(mutationMock).toHaveBeenCalledWith({ environmentId: "e1", enabled: true, idleDays: 3 }));
  vi.unstubAllGlobals();
});

test("the empty state offers Add environment, which opens the enroll commands", () => {
  useQueryMock.mockReturnValue([]);
  render(<EnvironmentsSection onOpenProfiles={onOpenProfiles} />);
  expect(screen.queryByText(/environment enroll/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
  expect(screen.getByRole("dialog", { name: "Add environment" })).toBeTruthy();
});

test("the expanded row lists only projects with a state, problems first (OS-2298)", () => {
  useQueryMock.mockImplementation((query: string) => query === "listMine"
    ? [{ _id: "e1", name: "Box", hostname: "box", mode: "shared", isOnline: false, projectCount: 1, failedCount: 1, createdAt: 0 }]
    : [
      { projectId: "p1", name: "Alpha", alias: "A", organizationName: "Acme", state: "ready", folder: "/home/me/convoy/a" },
      { projectId: "p2", name: "Beta", alias: "B", organizationName: "Acme", state: "failed", folder: "~/convoy/b", error: "boom" },
      { projectId: "p3", name: "Gamma", alias: "G", organizationName: "Acme", state: "pending", folder: "~/convoy/g" },
      { projectId: "p4", name: "Delta", alias: "D", organizationName: "Acme", state: "none" },
    ]);
  render(<EnvironmentsSection onOpenProfiles={onOpenProfiles} />);
  expect(useQueryMock).not.toHaveBeenCalledWith("listProjects", expect.anything());

  fireEvent.click(screen.getByRole("button", { name: "Show workspaces for Box" }));
  expect(screen.getByText("/home/me/convoy/a").getAttribute("title")).toBe("/home/me/convoy/a");
  expect(screen.getByText("boom")).toBeTruthy();
  // The spec's wording, as in the dropdown (UX round 1).
  expect(screen.getByText("Waiting for Box")).toBeTruthy();
  // An ordinary machine says nothing about its mode: people expect agents there to reach their files.
  expect(screen.queryByText(/^Agents/)).toBeNull();
  // No constant availability, or list of projects not set up.
  expect(screen.queryByText(/All my workspaces/)).toBeNull();
  expect(screen.queryByText(/Delta/)).toBeNull();
  const items = [...document.querySelectorAll("li")].map((item) => item.firstChild?.textContent);
  expect(items).toEqual(["BetaAcme", "GammaAcme", "AlphaAcme"]);
});

test("the expanded row says so when no project is set up yet (OS-2298)", () => {
  useQueryMock.mockImplementation((query: string) => query === "listMine"
    ? [{ _id: "environment-mmk4e", name: "Box", hostname: "box", mode: "isolated", isOnline: true, projectCount: 0, failedCount: 0, createdAt: Date.UTC(2026, 10, 20, 12) }]
    : [{ projectId: "p4", name: "Delta", alias: "D", organizationName: "Acme", state: "none" }]);
  render(<EnvironmentsSection onOpenProfiles={onOpenProfiles} />);
  expect(screen.getByText("mmk4e")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show workspaces for Box" }));
  expect(screen.getByText("environment-mmk4e")).toBeTruthy();
  expect(screen.getByText("Agents can't open files from your other workspaces.")).toBeTruthy();
  expect(screen.getByText(/Registered .*2026/)).toBeTruthy();
  expect(screen.getByText("No workspaces set up yet. Pick Box in a workspace's working-directory menu to set one up.")).toBeTruthy();
});

test("Delete offers the machine's unenroll command, with --env filled in for a managed environment (OS-2298)", () => {
  useQueryMock.mockReturnValue([
    { _id: "e1", name: "Box", hostname: "box", mode: "shared", projectCount: 0, createdAt: 0 },
    { _id: "e2", name: "Dev", hostname: "mbp.local/dev-box", mode: "isolated", projectCount: 0, createdAt: 0 },
  ]);
  render(<EnvironmentsSection onOpenProfiles={onOpenProfiles} />);
  const unenrollCommands = (name: string) => {
    fireEvent.pointerDown(screen.getByRole("button", { name: `Environment options for ${name}` }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    const commands = [...screen.getByRole("alertdialog").querySelectorAll("code")].map((code) => code.textContent);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    return commands;
  };
  expect(unenrollCommands("Box")).toEqual([expect.stringMatching(/^npx @useconvoy\/cli environment unenroll --url \S+ --id e1$/)]);
  expect(unenrollCommands("Dev")).toEqual([expect.stringMatching(/environment unenroll --url \S+ --env dev-box --id e2$/)]);

  // The typed confirmation takes focus, and Enter confirms once it matches (UXR round 1).
  mutationMock.mockClear();
  fireEvent.pointerDown(screen.getByRole("button", { name: "Environment options for Box" }), { button: 0, ctrlKey: false });
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  const field = screen.getByLabelText("Type delete to confirm");
  expect(document.activeElement).toBe(field);
  fireEvent.submit(field.closest("form")!);
  expect(mutationMock).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: "delete" } });
  fireEvent.submit(field.closest("form")!);
  expect(mutationMock).toHaveBeenCalledWith({ environmentId: "e1" });
});
