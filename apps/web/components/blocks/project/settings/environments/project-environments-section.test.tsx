/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { ProjectEnvironmentsSection } from "./index";

const queries = vi.hoisted(() => ({ role: "member", projectsLoaded: false, environments: [] as unknown[], spaces: [] as unknown[] }));
const connect = vi.hoisted(() => vi.fn(async () => null));
const removeSpace = vi.hoisted(() => vi.fn(async () => null));
const disconnect = vi.hoisted(() => vi.fn(async () => null));
const countRunning = vi.hoisted(() => vi.fn(async () => [] as { projectId: string; running: number }[]));
const listSpacesArgs = vi.hoisted(() => [] as unknown[]);
const readLoad = vi.hoisted(() => vi.fn<(args: unknown) => Promise<unknown>>(async () => ({ running: 2, queued: 0, projects: [], totals: {} })));
const convex = vi.hoisted(() => ({ query: (name: string, args: unknown): Promise<unknown> =>
  name === "getLoad" ? readLoad(args) : (countRunning as (name: string, args: unknown) => Promise<unknown>)(name, args) }));
vi.mock("convex/react", () => ({
  useConvex: () => convex,
  useQuery: (name: string, args: unknown) => {
    if (args === "skip") return undefined;
    if (name === "role") return (args as { organizationId: string }).organizationId === "org1" ? queries.role : null;
    if (name === "projects") return queries.projectsLoaded ? [{ _id: "p2", name: "Other" }, { _id: "p1", name: "Web" }] : undefined;
    if (name === "listSpaces") { listSpacesArgs.push(args); return queries.spaces; }
    return queries.environments;
  },
  useMutation: (name: string) => (name === "removeSpace" ? removeSpace : name === "disconnectProject" ? disconnect : connect),
}));
vi.mock("@/convex/_generated/api", () => ({ api: { organizations: { members: { getMyRole: "role" } }, projects: { core: { listAllForOrganization: "projects" } }, cli: { environmentLoad: { get: "getLoad" }, environments: {
  listForProject: "listForProject", connectProject: "connectProject", listSpaces: "listSpaces", removeSpace: "removeSpace",
  disconnectProject: "disconnectProject", countRunningThreads: "countRunningThreads" } } } }));

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
const organizationId = "org1" as Id<"organizations">;
const projectId = "p1" as Id<"projects">;
const row = { _id: "e1", name: "Build box", isOnline: true, enrolled: true, connected: false, loadLevel: "calm" };
afterEach(() => { cleanup(); queries.role = "member"; queries.projectsLoaded = false; queries.environments = []; queries.spaces = []; listSpacesArgs.length = 0; vi.clearAllMocks(); });

test("lists the environments the organization allows here; Connect connects one, and a connected one says so", async () => {
  queries.environments = [row, { ...row, _id: "e2", name: "CI box", isOnline: false, enrolled: false, connected: true },
    { ...row, _id: "e3", name: "GPU box", connected: true }];
  const view = render(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" organizationId={organizationId} />);
  expect(screen.getByText("Online · Not connected")).toBeTruthy();
  expect(screen.getByText("Waiting for the machine · Members see it once the machine enrolls")).toBeTruthy();
  // The page description says who sees a connected one, so the row doesn't repeat it (UXR round 1).
  expect(screen.getByText("Online")).toBeTruthy();
  expect(screen.getAllByText("Connected")).toHaveLength(2);
  // The project is what gives its admin the load (OS-2672).
  expect(await screen.findByRole("button", { name: "Load of GPU box: 2 running" })).toBeTruthy();
  expect(readLoad.mock.calls.map(([args]) => args)).toEqual([{ environmentId: "e1", projectId: "p1" }, { environmentId: "e3", projectId: "p1" }]);
  expect(screen.queryByRole("button", { name: "Add environment" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Search environments"), { target: { value: "build" } });
  expect(screen.queryByText("GPU box")).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Connect" })); });
  expect(connect).toHaveBeenCalledWith({ environmentId: "e1", projectId: "p1" });
  // Connect is gone from the row then, so focus goes to its menu button (UXR slices 6–9.5 round 1).
  queries.environments = [{ ...row, connected: true }];
  view.rerender(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" organizationId={organizationId} />);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Environment options for Build box" }));
  // A connection that shows up late leaves focus where the user has moved it (CR UX fixes round 1 #4).
  queries.environments = [row];
  view.rerender(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" organizationId={organizationId} />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Connect" })); });
  screen.getByLabelText("Search environments").focus();
  queries.environments = [{ ...row, connected: true }];
  view.rerender(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" organizationId={organizationId} />);
  expect(document.activeElement).toBe(screen.getByLabelText("Search environments"));
});

test("only organization admins can add a machine with this project selected from the empty panel", () => {
  queries.role = "admin";
  const view = render(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" organizationId={organizationId} />);
  expect(screen.getByRole("link", { name: "Organization environments" }).getAttribute("href")).toBe("/o/acme/settings/environments");
  expect(screen.getByRole("region", { name: "No environments" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
  expect(screen.getByRole("status", { name: "Loading projects" })).toBeTruthy();
  queries.projectsLoaded = true;
  view.rerender(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" organizationId={organizationId} />);
  expect(screen.getByRole("checkbox", { name: /^Web/ }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  queries.role = "member";
  view.rerender(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" organizationId={organizationId} />);
  expect(screen.queryByRole("link", { name: "Organization environments" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add environment" })).toBeNull();
});

test("a connected, enrolled environment's Workspaces lists and removes this project's Spaces only, and closes when the environment goes", async () => {
  queries.environments = [{ ...row, connected: true }, { ...row, _id: "e2", name: "CI box", enrolled: false, connected: true }];
  queries.spaces = [{ userId: "u1", userName: "Alice", userEmail: "alice@x.dev", projectId: "p1", projectName: "Web", state: "ready", isOnline: true }];
  const view = render(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" organizationId={organizationId} />);
  // A machine that never enrolled has none.
  expect(screen.getAllByRole("button", { name: "Workspaces" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Workspaces" }));
  expect(screen.getByText("Workspaces on Build box")).toBeTruthy();
  expect(listSpacesArgs.at(-1)).toEqual({ environmentId: "e1", projectId: "p1" });
  // One project here, so the row names no project.
  expect(screen.getByText("alice@x.dev")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove workspace" }));
  expect(screen.getByText("Removing this workspace stops its runs but leaves its files on the machine.")).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Confirm removing alice@x.dev's workspace" })); });
  expect(removeSpace).toHaveBeenCalledWith({ environmentId: "e1", projectId: "p1", userId: "u1" });

  queries.environments = [];
  view.rerender(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" organizationId={organizationId} />);
  expect(screen.queryByText("Workspaces on Build box")).toBeNull();
});

// Closest is the Connect test above; its rows have no confirmation.
test("Disconnect says how many running threads fail, then disconnects this project only (OS-2691)", async () => {
  queries.environments = [row, { ...row, _id: "e2", name: "GPU box", connected: true }];
  countRunning.mockResolvedValue([{ projectId: "p1", running: 1 }]);
  const view = render(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" organizationId={organizationId} />);
  // Not connected: nothing to disconnect.
  expect(screen.queryByRole("button", { name: "Environment options for Build box" })).toBeNull();
  fireEvent.pointerDown(screen.getByRole("button", { name: "Environment options for GPU box" }), { button: 0, ctrlKey: false });
  await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Disconnect" })); });
  expect(countRunning).toHaveBeenCalledWith("countRunningThreads", { environmentId: "e2", projectId: "p1" });
  expect(screen.getByRole("dialog", { name: "Disconnect GPU box" }).textContent).toContain("1 running thread will fail.");
  // Canceled, focus goes back to the row (UXR slices 6–9.5 round 1).
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Environment options for GPU box" })));
  fireEvent.pointerDown(screen.getByRole("button", { name: "Environment options for GPU box" }), { button: 0, ctrlKey: false });
  // A modal menu still closing under a dialog that goes first leaves the page unclickable.
  expect(document.body.style.pointerEvents).toBe("");
  await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Disconnect" })); });
  expect(disconnect).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Disconnect" })); });
  expect(disconnect).toHaveBeenCalledWith({ environmentId: "e2", projectId: "p1" });
  expect(screen.queryByRole("dialog")).toBeNull();

  // A prompt whose connection went is gone for good: a reconnect doesn't bring it back (CR round 1 #6).
  const ask = async () => {
    fireEvent.pointerDown(screen.getByRole("button", { name: "Environment options for GPU box" }), { button: 0, ctrlKey: false });
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Disconnect" })); });
  };
  await ask();
  expect(screen.getByRole("dialog", { name: "Disconnect GPU box" })).toBeTruthy();
  const connected = queries.environments;
  queries.environments = [row, { ...row, _id: "e2", name: "GPU box", connected: false }];
  view.rerender(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" organizationId={organizationId} />);
  queries.environments = connected;
  view.rerender(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" organizationId={organizationId} />);
  expect(screen.queryByRole("dialog")).toBeNull();

  // While the count loads, the row says so and a second request can't start.
  let counted = () => {};
  countRunning.mockImplementationOnce(() => new Promise((resolve) => { counted = () => resolve([]); }));
  await ask();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Environment options for GPU box" }).getAttribute("aria-busy")).toBe("true");
  const calls = countRunning.mock.calls.length;
  await ask();
  expect(countRunning).toHaveBeenCalledTimes(calls);
  // Reconnected meanwhile, a late count opens nothing (CR round 2 #4).
  queries.environments = [row];
  view.rerender(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" organizationId={organizationId} />);
  queries.environments = connected;
  view.rerender(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" organizationId={organizationId} />);
  await act(async () => counted());
  expect(screen.queryByRole("dialog")).toBeNull();

  // Another project's settings, on the same machine, never take over this one's count (CR round 3 #3).
  countRunning.mockImplementationOnce(() => new Promise((resolve) => { counted = () => resolve([{ projectId: "p1", running: 3 }]); }));
  await ask();
  view.rerender(<ProjectEnvironmentsSection projectId={"p2" as Id<"projects">} organizationSlug="acme" organizationId={organizationId} />);
  await act(async () => counted());
  expect(screen.queryByRole("dialog")).toBeNull();
});
