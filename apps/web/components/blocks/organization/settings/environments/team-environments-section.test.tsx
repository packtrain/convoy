/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { TeamEnvironmentsSection } from "./index";

const queries = vi.hoisted(() => ({ role: "admin" as string | null, environments: [] as unknown[], spaces: [] as unknown[], hasSecret: true as boolean | undefined }));
const removeSpace = vi.hoisted(() => vi.fn(async () => null));
const createToken = vi.hoisted(() => vi.fn(async () => ({ token: "chal.ver", expiresAt: 0 })));
const createTeam = vi.hoisted(() => vi.fn());
const setProjects = vi.hoisted(() => vi.fn(async () => null));
const countRunning = vi.hoisted(() => vi.fn(async () => [] as { projectId: string; running: number }[]));
const toastSuccess = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: vi.fn() } }));
const projects = vi.hoisted(() => ({ list: [{ _id: "p1", name: "Web", alias: "WEB", isArchived: false }] as { _id: string; name: string; alias?: string; isArchived: boolean }[] }));
const convex = vi.hoisted(() => ({ query: (name: string, args: unknown): Promise<unknown> =>
  name === "getLoad" ? Promise.resolve({ running: 2, queued: 0, projects: [], totals: {} }) : (countRunning as (name: string, args: unknown) => Promise<unknown>)(name, args) }));
vi.mock("convex/react", () => ({
  useConvex: () => convex,
  useQuery: (name: string, args: unknown) => args === "skip" ? undefined : name === "getMyRole" ? queries.role : name === "listTeam" ? queries.environments
    : name === "listAllForOrganization" ? projects.list : name === "listSpaces" ? queries.spaces : name === "hasThreadContextSecret" ? queries.hasSecret : [],
  useMutation: (name: string) => name === "createEnrollmentToken" ? createToken : name === "createTeam" ? createTeam : name === "removeSpace" ? removeSpace : name === "setProjects" ? setProjects : vi.fn(),
}));
vi.mock("@/convex/_generated/api", () => ({
  api: {
    organizations: { members: { getMyRole: "getMyRole" } },
    projects: { core: { listAllForOrganization: "listAllForOrganization" } },
    cli: { environmentLoad: { get: "getLoad" }, environments: { listTeam: "listTeam", hasThreadContextSecret: "hasThreadContextSecret", createTeam: "createTeam", createEnrollmentToken: "createEnrollmentToken", rename: "rename", remove: "remove",
      listSpaces: "listSpaces", removeSpace: "removeSpace", setProjects: "setProjects", countRunningThreads: "countRunningThreads" } },
  },
}));

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = () => {};
Element.prototype.hasPointerCapture = () => false;
const extraProjects = Array.from({ length: 5 }, (_, i) => ({ _id: `extra${i}`, name: `Extra ${i}`, alias: `E${i}`, isArchived: false }));
const organizationId = "org1" as Id<"organizations">;
const row = { _id: "e1", name: "Build box", isOnline: false, enrolled: false, connected: false, allProjects: false, projects: [{ _id: "p1", name: "Web", alias: "WEB", connected: false }], createdByName: "Ana", createdAt: 0 };
afterEach(() => { cleanup(); queries.role = "admin"; queries.environments = []; queries.spaces = []; queries.hasSecret = true; projects.list = [{ _id: "p1", name: "Web", alias: "WEB", isArchived: false }]; vi.clearAllMocks(); });
const openMenu = (name: string) => fireEvent.pointerDown(screen.getByRole("button", { name: `Environment options for ${name}` }), { button: 0, ctrlKey: false });

test("a member who is not an admin sees the notice and no list", () => {
  queries.role = "member";
  queries.environments = [row];
  queries.hasSecret = false;
  render(<TeamEnvironmentsSection organizationId={organizationId} />);
  expect(screen.queryByText(/THREAD_CONTEXT_SECRET/)).toBeNull();
  expect(screen.getByText("Only organization owners and admins can manage environments.")).toBeTruthy();
  expect(screen.queryByText("Build box")).toBeNull();
});

test("a row waiting for its machine shows the project and creator, and New command shows a fresh enroll command", async () => {
  queries.environments = [row, { ...row, _id: "e2", name: "Old box", hostname: "old", enrolled: true, connected: true, isOnline: true, loadLevel: "calm" }];
  render(<TeamEnvironmentsSection organizationId={organizationId} />);
  expect(screen.getByText("Waiting for the machine · Added by Ana")).toBeTruthy();
  // State first, so a narrow row cuts the hostname, not the state (UXR round 1).
  expect(screen.getByText("Online · old · Added by Ana")).toBeTruthy();
  // Only the online row has a load to read (OS-2672).
  expect(await screen.findAllByRole("button", { name: /^Load of/ })).toHaveLength(1);
  expect(await screen.findByRole("button", { name: "Load of Old box: 2 running" })).toBeTruthy();
  expect(screen.getAllByText("0 of 1 project connected")).toHaveLength(2);
  const search = screen.getByLabelText("Search environments");
  fireEvent.change(search, { target: { value: " OLD " } });
  expect(screen.queryByText("Build box")).toBeNull();
  expect(screen.getByText("Old box")).toBeTruthy();
  fireEvent.change(search, { target: { value: "missing" } });
  expect(screen.getByText("No matching environments")).toBeTruthy();
  fireEvent.change(search, { target: { value: "" } });

  fireEvent.pointerDown(screen.getByRole("button", { name: "Environment options for Old box" }), { button: 0, ctrlKey: false });
  expect(screen.queryByRole("menuitem", { name: "New command" })).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });

  fireEvent.pointerDown(screen.getByRole("button", { name: "Environment options for Build box" }), { button: 0, ctrlKey: false });
  fireEvent.click(screen.getByRole("menuitem", { name: "New command" }));
  await waitFor(() => expect(screen.getByText(/environment enroll --url .* --token chal\.ver/)).toBeTruthy());
  expect(createToken).toHaveBeenCalledWith({ environmentId: "e1" });
});

// Closest is the member test above, which cannot hold this: a member never sees the warning.
test("an admin sees what the backend is missing, with or without environments, until it is set (OS-3376)", () => {
  queries.hasSecret = false;
  const { rerender } = render(<TeamEnvironmentsSection organizationId={organizationId} />);
  expect(screen.getByRole("region", { name: "No environments" })).toBeTruthy();
  expect(screen.getByText("THREAD_CONTEXT_SECRET")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Setup guide" }).getAttribute("href")).toBe("https://docs.convoy.build/docs/cli/team-environments#server-settings");

  queries.environments = [row];
  rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
  expect(screen.getByText("Build box")).toBeTruthy();
  expect(screen.getByText("THREAD_CONTEXT_SECRET")).toBeTruthy();

  // Neither while loading nor once it is set.
  for (const hasSecret of [undefined, true]) {
    queries.hasSecret = hasSecret;
    rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
    expect(screen.queryByText("THREAD_CONTEXT_SECRET")).toBeNull();
  }
});

test("Add environment lists the risks before the machine is enrolled", () => {
  render(<TeamEnvironmentsSection organizationId={organizationId} />);
  expect(screen.getByRole("region", { name: "No environments" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
  expect(screen.getByRole("dialog", { name: "Add environment" })).toBeTruthy();
  expect(screen.getByText("Root on the machine can read every workspace on its disk.")).toBeTruthy();
});

test("Deregister offers unenroll, naming the environment, only once a machine has connected (CR round 1 #5, round 2 #2)", () => {
  queries.environments = [{ ...row, enrolled: true }, { ...row, _id: "e2", name: "Old box", enrolled: true, connected: true }];
  render(<TeamEnvironmentsSection organizationId={organizationId} />);
  openMenu("Build box");
  fireEvent.click(screen.getByRole("menuitem", { name: "Deregister" }));
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  expect(screen.queryByText(/environment unenroll/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  openMenu("Old box");
  fireEvent.click(screen.getByRole("menuitem", { name: "Deregister" }));
  expect(screen.getByText(/environment unenroll --url .* --id e2$/)).toBeTruthy();
});

test("an open Deregister follows the live row: it drops the command when the row goes back to waiting, and closes when the row goes (CR round 2 #2)", () => {
  queries.environments = [{ ...row, enrolled: true, connected: true, isOnline: true }];
  const { rerender } = render(<TeamEnvironmentsSection organizationId={organizationId} />);
  openMenu("Build box");
  fireEvent.click(screen.getByRole("menuitem", { name: "Deregister" }));
  expect(screen.getByText(/environment unenroll/)).toBeTruthy();

  queries.environments = [{ ...row, enrolled: false, connected: false }];
  rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
  expect(screen.queryByText(/environment unenroll/)).toBeNull();

  queries.environments = [];
  rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("the Add form explains that an active project is needed when there is none (CR round 2 #11)", async () => {
  projects.list = [{ _id: "p1", name: "Old", isArchived: true }];
  createTeam.mockResolvedValue({ environmentId: "e9", enrollment: { token: "new.token", expiresAt: 0 } });
  render(<TeamEnvironmentsSection organizationId={organizationId} />);
  fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
  const hint = "This organization has no active project. Create one, or unarchive one, first.";
  expect(screen.getByText(hint)).toBeTruthy();
  // All projects needs none yet: the hint goes and Add works (CR OS-2690 round 1 #8).
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Box" } });
  fireEvent.click(screen.getByRole("switch", { name: "All projects, including ones added later" }));
  expect(screen.queryByText(hint)).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: "Add environment" }).find((button) => button.getAttribute("type") !== "button")!);
  await waitFor(() => expect(createTeam).toHaveBeenCalledWith({ organizationId, name: "Box", projects: "all" }));
});

test("the only project's switch turns off, and Add then waits for a pick (CR OS-2690 round 1 #2)", () => {
  render(<TeamEnvironmentsSection organizationId={organizationId} />);
  fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Box" } });
  expect(screen.queryByText("WEB")).toBeNull();
  const web = screen.getByRole("switch", { name: "Web" });
  expect(web.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(web);
  expect(web.getAttribute("aria-checked")).toBe("false");
  const submit = screen.getAllByRole("button", { name: "Add environment" }).find((button) => button.getAttribute("type") !== "button") as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
});

// 101 switches re-render on each click: slow under a full suite's load.
test("the picker counts the selection and refuses more than 100, leaving All projects (CR OS-2690 round 2 #5)", { timeout: 20_000 }, () => {
  projects.list = Array.from({ length: 101 }, (_, index) => ({ _id: `p${index}`, name: `P${index}`, alias: `P${index}`, isArchived: false }));
  render(<TeamEnvironmentsSection organizationId={organizationId} />);
  fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Box" } });
  const submit = () => screen.getAllByRole("button", { name: "Add environment" }).find((button) => button.getAttribute("type") !== "button") as HTMLButtonElement;
  // Queried once: the first switch is All projects.
  const switches = screen.getAllByRole("switch").slice(1);
  for (const control of switches.slice(0, 100)) fireEvent.click(control);
  expect(screen.getByText("100 of 101 enabled")).toBeTruthy();
  expect(submit().disabled).toBe(false);
  fireEvent.click(switches[100]);
  expect(screen.getByText("101 of 101 enabled")).toBeTruthy();
  expect(screen.getByText("Pick at most 100 projects, or allow all projects.")).toBeTruthy();
  expect(submit().disabled).toBe(true);
  fireEvent.click(screen.getByRole("switch", { name: "All projects, including ones added later" }));
  expect(submit().disabled).toBe(false);
});

test("two projects with one name are told apart by alias in the picker (CR OS-2690 round 1 #3)", () => {
  projects.list = [{ _id: "p1", name: "Web", alias: "WEB", isArchived: false }, { _id: "p2", name: "Web", alias: "WEB2", isArchived: false }];
  projects.list.push(...extraProjects);
  const { rerender } = render(<TeamEnvironmentsSection organizationId={organizationId} />);
  fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
  expect(screen.queryByLabelText("Search projects")).toBeNull();
  projects.list.push({ _id: "docs", name: "Documentation", alias: "MANUAL", isArchived: false });
  rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
  expect(screen.getByText("WEB")).toBeTruthy();
  expect(screen.queryByText("MANUAL")).toBeNull();
  expect(screen.getByRole("switch", { name: "Web WEB" })).toBeTruthy();
  fireEvent.click(screen.getByRole("switch", { name: "Web WEB2" }));
  const search = screen.getByLabelText("Search projects");
  fireEvent.change(search, { target: { value: " web2 " } });
  expect(screen.queryByRole("switch", { name: "Web WEB" })).toBeNull();
  expect(screen.getByRole("switch", { name: "Web WEB2" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.change(search, { target: { value: "manual" } });
  expect(screen.getByText("Documentation")).toBeTruthy();
  fireEvent.change(search, { target: { value: "missing" } });
  expect(screen.getByText("No matching projects")).toBeTruthy();
  fireEvent.click(screen.getByText("1 of 8 enabled"));
  expect(screen.getByRole("switch", { name: /All projects/ }).getAttribute("aria-checked")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(screen.getByRole("switch", { name: "Web WEB2" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.change(search, { target: { value: "manual" } });
  projects.list.pop();
  rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
  expect(screen.queryByLabelText("Search projects")).toBeNull();
  expect(screen.getAllByRole("switch")).toHaveLength(8);
});

test("a create that finishes after Cancel never shows its command in the next Add (CR round 1 #6)", async () => {
  let resolve!: (value: unknown) => void;
  createTeam.mockImplementation(() => new Promise((done) => { resolve = done; }));
  render(<TeamEnvironmentsSection organizationId={organizationId} />);
  fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Box" } });
  fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
  await waitFor(() => expect(createTeam).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await act(async () => resolve({ environmentId: "e9", enrollment: { token: "old.token", expiresAt: 0 } }));

  fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
  expect(screen.queryByText(/old\.token/)).toBeNull();
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("");
});

test("New command ignores a second click while the first is pending (CR round 1 #13)", async () => {
  let resolve!: (value: { token: string; expiresAt: number }) => void;
  createToken.mockImplementation(() => new Promise((done) => { resolve = done; }));
  queries.environments = [row];
  render(<TeamEnvironmentsSection organizationId={organizationId} />);
  const click = () => {
    openMenu("Build box");
    fireEvent.click(screen.getByRole("menuitem", { name: "New command" }));
  };
  click();
  click();
  await act(async () => resolve({ token: "chal.ver", expiresAt: 0 }));
  expect(createToken).toHaveBeenCalledTimes(1);
});

test("a row that enrolled but never connected still offers New command (CR round 1 #3)", () => {
  queries.environments = [{ ...row, enrolled: true }];
  render(<TeamEnvironmentsSection organizationId={organizationId} />);
  openMenu("Build box");
  expect(screen.getByRole("menuitem", { name: "New command" })).toBeTruthy();
});

test("a Deregister closed because its row went leaves no typed confirmation for the next row (CR round 3 #3)", () => {
  queries.environments = [row, { ...row, _id: "e2", name: "Other box" }];
  const { rerender } = render(<TeamEnvironmentsSection organizationId={organizationId} />);
  openMenu("Build box");
  fireEvent.click(screen.getByRole("menuitem", { name: "Deregister" }));
  fireEvent.change(screen.getByLabelText("Type deregister to confirm"), { target: { value: "deregister" } });

  queries.environments = [{ ...row, _id: "e2", name: "Other box" }];
  rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
  openMenu("Other box");
  fireEvent.click(screen.getByRole("menuitem", { name: "Deregister" }));
  expect((screen.getByLabelText("Type deregister to confirm") as HTMLInputElement).value).toBe("");
  expect((screen.getByRole("button", { name: "Deregister environment" }) as HTMLButtonElement).disabled).toBe(true);
});

test("a picked project archived meanwhile clears the choice instead of falling back to the other one (CR round 3 #4)", () => {
  projects.list = [{ _id: "p1", name: "Web", alias: "WEB", isArchived: false }, { _id: "p2", name: "API", alias: "API", isArchived: false }];
  const { rerender } = render(<TeamEnvironmentsSection organizationId={organizationId} />);
  fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Box" } });
  fireEvent.click(screen.getByRole("switch", { name: "Web" }));

  projects.list = [{ _id: "p1", name: "Web", alias: "WEB", isArchived: true }, { _id: "p2", name: "API", alias: "API", isArchived: false }];
  rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
  const submit = screen.getAllByRole("button", { name: "Add environment" }).find((button) => button.getAttribute("type") !== "button") as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
});

test("Add allows several projects, or all of them (OS-2690)", async () => {
  projects.list = [{ _id: "p1", name: "Web", alias: "WEB", isArchived: false }, { _id: "p2", name: "API", alias: "API", isArchived: false }];
  createTeam.mockResolvedValue({ environmentId: "e9", enrollment: { token: "new.token", expiresAt: 0 } });
  render(<TeamEnvironmentsSection organizationId={organizationId} />);
  fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Box" } });
  const submit = () => screen.getAllByRole("button", { name: "Add environment" }).find((button) => button.getAttribute("type") !== "button") as HTMLButtonElement;
  expect(submit().disabled).toBe(true);
  fireEvent.click(screen.getByRole("switch", { name: "Web" }));
  fireEvent.click(screen.getByRole("switch", { name: "API" }));
  fireEvent.click(screen.getByRole("switch", { name: "Web" }));
  fireEvent.click(screen.getByRole("switch", { name: "Web" }));
  fireEvent.click(submit());
  await waitFor(() => expect(createTeam).toHaveBeenLastCalledWith({ organizationId, name: "Box", projects: ["p1", "p2"] }));
  fireEvent.click(screen.getByRole("button", { name: "Done" }));

  fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Box" } });
  fireEvent.click(screen.getByRole("switch", { name: "All projects, including ones added later" }));
  expect((screen.getByRole("switch", { name: "Web" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(submit());
  await waitFor(() => expect(createTeam).toHaveBeenLastCalledWith({ organizationId, name: "Box", projects: "all" }));
});

test("rows summarize connections and keep key details on demand (OS-2690)", () => {
  queries.environments = [
    { ...row, enrolled: true, connected: true, projects: [{ _id: "p1", name: "Web", alias: "WEB", connected: true }, { _id: "p2", name: "API", alias: "API", connected: false }], teamKeyRuntimes: ["claude-code", "codex"] },
    { ...row, _id: "e2", name: "All box", allProjects: true, projects: [{ _id: "p1", name: "Web", alias: "WEB", connected: true }], teamKeyRuntimes: [] },
    { ...row, _id: "e3", name: "New box", allProjects: true, projects: [] },
  ];
  render(<TeamEnvironmentsSection organizationId={organizationId} />);
  expect(screen.getByText("1 of 2 projects connected")).toBeTruthy();
  expect(screen.queryByText(/Web \(WEB\)/)).toBeNull();
  expect(screen.getByRole("button", { name: "Team default keys for Build box" })).toBeTruthy();
  expect(screen.getByText("All projects · 1 connected")).toBeTruthy();
  expect(screen.getByText("No team key")).toBeTruthy();
  expect(screen.queryByText(/convoy keys use/)).toBeNull();
  fireEvent.click(screen.getByText("No team key"));
  expect(screen.getByText(/convoy keys use/)).toBeTruthy();
  expect(screen.getByText("All projects · 0 connected")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /^Team default keys for/ })).toHaveLength(2);
});

// Closest is the Workspaces test below; its Spaces are all in one project, so no alias is needed to tell them apart.
test("one member's Spaces in two same-name projects are told apart by alias, and Remove sends the right project (CR OS-2690 round 2 #2)", async () => {
  queries.environments = [{ ...row, enrolled: true, connected: true, isOnline: true }];
  queries.spaces = [
    { userId: "u1", userName: "Alice", userEmail: "alice@x.dev", projectId: "p1", projectName: "Web", projectAlias: "WEB", state: "ready", isOnline: true },
    { userId: "u1", userName: "Alice", userEmail: "alice@x.dev", projectId: "p2", projectName: "Web", projectAlias: "WEB2", state: "ready", isOnline: true },
    { userId: "u1", userName: "Alice", userEmail: "alice@x.dev", projectId: "p3xxxxdel111", projectName: "Deleted project", state: "ready", isOnline: false },
    { userId: "u1", userName: "Alice", userEmail: "alice@x.dev", projectId: "p4xxxxdel222", projectName: "Deleted project", state: "ready", isOnline: false },
  ];
  render(<TeamEnvironmentsSection organizationId={organizationId} />);
  openMenu("Build box");
  fireEvent.click(screen.getByRole("menuitem", { name: "Workspaces" }));
  expect(await screen.findByText("alice@x.dev · Web (WEB2)")).toBeTruthy();
  // Gone projects have no alias: the end of the id tells them apart (CR round 3 #3).
  expect(screen.getByRole("group", { name: "alice@x.dev's workspace in Deleted project (del111)" })).toBeTruthy();
  expect(screen.getByRole("group", { name: "alice@x.dev's workspace in Deleted project (del222)" })).toBeTruthy();
  fireEvent.click(within(screen.getByRole("group", { name: "alice@x.dev's workspace in Web (WEB2)" })).getByRole("button", { name: "Remove workspace" }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Confirm removing alice@x.dev's workspace in Web (WEB2)" })); });
  expect(removeSpace).toHaveBeenCalledWith({ environmentId: "e1", projectId: "p2", userId: "u1" });
});

test("Workspaces lists each member's Space with its setup state, tells same-named members apart, and Remove asks once", async () => {
  const online = { ...row, _id: "e2", name: "Old box", enrolled: true, connected: true, isOnline: true };
  queries.environments = [row, online];
  const error = "Launcher refused: ".concat("x".repeat(300));
  queries.spaces = [
    { userId: "u1", userName: "Alice", userEmail: "alice@x.dev", projectId: "p1", projectName: "Web", projectAlias: "WEB", state: "ready", isOnline: true, oversizedWorktrees: { count: 1, bytes: 6291456 } },
    { userId: "u3", userName: "Alice", userEmail: "alice@y.dev", projectId: "p1", projectName: "Web", projectAlias: "WEB", state: "pending", isOnline: false },
    { userId: "u2", userEmail: "bob@x.dev", projectId: "p1", projectName: "Web", projectAlias: "WEB", state: "failed", error, isOnline: false },
    { userId: "xxu4abcd", projectId: "p1", projectName: "Web", projectAlias: "WEB", state: "ready", isOnline: false },
    // Stored empty fields count as missing (CR round 3 #3).
    { userId: "xxu5abcd", userName: "Carol", userEmail: "", projectId: "p1", projectName: "Web", projectAlias: "WEB", state: "ready", isOnline: false },
    { userId: "xxu6abcd", userName: " ", userEmail: "dan@x.dev", projectId: "p1", projectName: "Web", projectAlias: "WEB", state: "ready", isOnline: false },
    // The project's own Space for its automations reads as such, never as a nameless member (UXR round 1).
    { userId: "svc1abcd", userName: "Project", userEmail: "", isProjectAccount: true, projectId: "p1", projectName: "Web", projectAlias: "WEB", state: "ready", isOnline: false },
  ];
  const view = render(<TeamEnvironmentsSection organizationId={organizationId} />);
  // A machine that never enrolled has no workspaces.
  openMenu("Build box");
  expect(screen.queryByRole("menuitem", { name: "Workspaces" })).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });

  openMenu("Old box");
  fireEvent.click(screen.getByRole("menuitem", { name: "Workspaces" }));
  expect(await screen.findByText("Workspaces on Old box")).toBeTruthy();
  expect(screen.queryByText(/never see files or threads/)).toBeNull();
  expect(screen.queryByText(/6 MB/)).toBeNull();
  fireEvent.click(screen.getByText("1 skipped"));
  expect(screen.getByText(/6 MB/)).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.getByText("alice@x.dev · Web (WEB)")).toBeTruthy();
  expect(screen.getByText("Online")).toBeTruthy();
  expect(screen.getByText("Setting up")).toBeTruthy();
  expect(screen.getByText("Setup failed")).toBeTruthy();
  const removeButton = (label: string) => within(screen.getByRole("group", { name: label })).getByRole<HTMLButtonElement>("button", { name: "Remove workspace" });
  // A missing account keeps a stable, distinct label.
  expect(removeButton("Former member u4abcd's workspace in Web (WEB)")).toBeTruthy();
  expect(removeButton("Carol (u5abcd)'s workspace in Web (WEB)")).toBeTruthy();
  expect(screen.getByText("Carol (u5abcd)")).toBeTruthy();
  expect(removeButton("dan@x.dev's workspace in Web (WEB)")).toBeTruthy();
  expect(screen.getByText("dan@x.dev")).toBeTruthy();
  expect(screen.queryByText(error)).toBeNull();
  fireEvent.click(screen.getByText("Setup failed"));
  expect(screen.getByText(error)).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });

  expect(screen.getByText("Project automations")).toBeTruthy();
  expect(screen.queryByText(/Project \(/)).toBeNull();
  const automationRemove = removeButton("the project's automation workspace in Web (WEB)");
  expect(automationRemove.querySelector("svg")).toBeTruthy();
  fireEvent.click(automationRemove);
  expect(automationRemove.isConnected).toBe(true);
  expect(automationRemove.disabled).toBe(true);
  expect(screen.getByRole("button", { name: "Confirm removing the project's automation workspace in Web (WEB)" }).querySelector("svg")).toBeTruthy();
  expect(screen.getByText(/skips automations until you set it up again/)).toBeTruthy();
  // Cancel gives focus back to the row's Remove (UXR round 1).
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(automationRemove.disabled).toBe(false);
  expect(document.activeElement).toBe(automationRemove);

  // Escape backs out of the confirmation, not the whole dialog (UXR round 2).
  fireEvent.click(removeButton("alice@y.dev's workspace in Web (WEB)"));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.getByText("Workspaces on Old box")).toBeTruthy();
  expect(document.activeElement).toBe(removeButton("alice@y.dev's workspace in Web (WEB)"));

  // Focus goes back once: reopening it, then confirming the other Alice instead, focuses her Cancel, not the earlier Remove (CR UX fixes #2).
  fireEvent.click(removeButton("alice@y.dev's workspace in Web (WEB)"));
  fireEvent.click(removeButton("alice@x.dev's workspace in Web (WEB)"));
  expect(document.activeElement?.nextElementSibling).toBe(screen.getByRole("button", { name: "Confirm removing alice@x.dev's workspace in Web (WEB)" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  fireEvent.click(removeButton("alice@y.dev's workspace in Web (WEB)"));
  expect(removeSpace).not.toHaveBeenCalled();
  expect(document.activeElement?.textContent).toBe("Cancel");
  expect(screen.getByText("Removing this workspace cancels setup and leaves any files on the machine.")).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Confirm removing alice@y.dev's workspace in Web (WEB)" })); });
  expect(removeSpace).toHaveBeenCalledWith({ environmentId: "e2", projectId: "p1", userId: "u3" });
  expect(toastSuccess).toHaveBeenCalledWith("Alice's workspace removed");

  // The removed row's confirmation goes with it: her next setup starts unconfirmed, and one Escape closes the dialog (CR UX fixes #1).
  const listed = queries.spaces;
  queries.spaces = listed.filter((space) => (space as { userId: string }).userId !== "u3");
  view.rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
  queries.spaces = listed;
  view.rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
  expect(removeButton("alice@y.dev's workspace in Web (WEB)")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Confirm removing alice@y.dev's workspace in Web (WEB)" })).toBeNull();

  // Closing it gives focus back to the environment's menu button it came from (UXR round 2).
  fireEvent.keyDown(screen.getByRole("button", { name: "Done" }), { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Environment options for Old box" })));
  openMenu("Old box");
  fireEvent.click(screen.getByRole("menuitem", { name: "Workspaces" }));
  expect(await screen.findByText("Workspaces on Old box")).toBeTruthy();

  // Offline, a pending setup waits for the machine; deleted, the dialog closes.
  queries.environments = [row, { ...online, isOnline: false }];
  view.rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
  expect(screen.getByText("Waiting for the machine")).toBeTruthy();
  queries.environments = [row];
  view.rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
  expect(screen.queryByText("Workspaces on Old box")).toBeNull();
});

// Closest is "Add allows several projects": it starts empty and has no connection to lose.
test("Edit projects saves at once when no connection is lost, and otherwise asks first, with the running threads it fails (OS-2691)", async () => {
  projects.list = [{ _id: "p1", name: "Web", alias: "WEB", isArchived: false }, { _id: "p2", name: "API", alias: "API", isArchived: false },
    { _id: "p3", name: "Old", alias: "OLD", isArchived: true }, { _id: "p4", name: "Gone", alias: "GONE", isArchived: true },
    ...extraProjects];
  queries.environments = [{ ...row, enrolled: true, connected: true, projects: [{ _id: "p1", name: "Web", alias: "WEB", connected: true }, { _id: "p3", name: "Old", alias: "OLD", connected: false }] }];
  countRunning.mockResolvedValue([{ projectId: "p1", running: 2 }, { projectId: "p2", running: 5 }]);
  const view = render(<TeamEnvironmentsSection organizationId={organizationId} />);
  const open = () => { openMenu("Build box"); fireEvent.click(screen.getByRole("menuitem", { name: "Edit projects" })); };
  // The name still holds the spinner's for a moment after a busy spell.
  const save = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Save/ })); });
  openMenu("Build box");
  // A modal menu still closing under a dialog that goes first leaves the page unclickable (UXR slices 6–9.5 round 1).
  expect(document.body.style.pointerEvents).toBe("");
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit projects" }));
  const search = screen.getByLabelText("Search projects");
  expect(document.activeElement).toBe(search);
  fireEvent.change(search, { target: { value: "web" } });
  search.focus();
  fireEvent.keyDown(search, { key: "ArrowDown" });
  expect(document.activeElement).toBe(screen.getByRole("switch", { name: "Web · Connected" }));
  fireEvent.change(search, { target: { value: "api" } });
  expect(screen.getByText("2 of 8 enabled")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  const saveButton = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
  expect(saveButton.disabled).toBe(true);
  const api = screen.getByRole("switch", { name: "API" });
  fireEvent.click(api);
  expect(saveButton.disabled).toBe(false);
  fireEvent.click(api);
  expect(saveButton.disabled).toBe(true);
  // An archived project already allowed stays pickable; another one isn't offered.
  expect(screen.getByRole("switch", { name: "Old · Archived" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByRole("switch", { name: /Gone/ })).toBeNull();
  fireEvent.click(screen.getByRole("switch", { name: "API" }));
  await save();
  expect(countRunning).not.toHaveBeenCalled();
  expect(setProjects).toHaveBeenLastCalledWith({ environmentId: "e1", projects: ["p1", "p2", "p3"], disconnect: [] });
  expect(screen.queryByRole("dialog")).toBeNull();
  // The menu item is gone, so focus goes back to the row's menu button.
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Environment options for Build box" })));

  open();
  const web = screen.getByRole("switch", { name: "Web · Connected" });
  fireEvent.click(web);
  const warning = screen.getByText("Disconnects on save");
  expect(warning.getAttribute("role")).toBe("status");
  expect(web.getAttribute("aria-describedby")).toBe(warning.id);
  expect(screen.queryByText("Connected")).toBeNull();
  const all = screen.getByRole("switch", { name: /All projects/ });
  fireEvent.click(all);
  expect(screen.queryByText("Disconnects on save")).toBeNull();
  expect(screen.getByText("8 of 8 enabled")).toBeTruthy();
  fireEvent.click(all);
  expect(screen.getByText("Disconnects on save")).toBeTruthy();
  // The pick can't change while its count loads (CR round 1 #3).
  let counted: (counts: { projectId: string; running: number }[]) => void = () => {};
  countRunning.mockImplementationOnce(() => new Promise((resolve) => { counted = resolve; }));
  await save();
  expect(screen.getByRole<HTMLFieldSetElement>("group", { name: "Projects" }).disabled).toBe(true);
  await act(async () => counted([{ projectId: "p1", running: 2 }, { projectId: "p2", running: 5 }]));
  expect(setProjects).toHaveBeenCalledTimes(1);
  const confirmation = screen.getByRole("dialog", { name: "Disconnect 1 project" });
  expect(confirmation.textContent).toContain("2 running threads will fail.");
  expect(within(confirmation).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Web (WEB)"]);
  // Canceled, focus goes back to Save, which asked (UXR slices 6–9.5 round 1).
  fireEvent.click(within(confirmation).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Save/ })));
  await save();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Disconnect" })); });
  expect(setProjects).toHaveBeenLastCalledWith({ environmentId: "e1", projects: ["p3"], disconnect: ["p1"] });

  // A prompt, or a count on its way, goes with the connection it was about: reconnected, it asks again (CR round 2 #4).
  const connected = queries.environments;
  const reconnect = () => {
    queries.environments = [{ ...row, enrolled: true, connected: true, projects: [{ _id: "p1", name: "Web", alias: "WEB", connected: false }, { _id: "p3", name: "Old", alias: "OLD", connected: false }] }];
    view.rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
    queries.environments = connected;
    view.rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
  };
  const prompt = () => screen.queryByRole("dialog", { name: "Disconnect 1 project" });
  open();
  fireEvent.click(screen.getByRole("switch", { name: "Web · Connected" }));
  await save();
  expect(prompt()).not.toBeNull();
  reconnect();
  expect(prompt()).toBeNull();
  countRunning.mockImplementationOnce(() => new Promise((resolve) => { counted = resolve; }));
  await save();
  reconnect();
  await act(async () => counted([]));
  expect(prompt()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  // A save that ends after its dialog was dismissed leaves another environment's open (CR round 2 #5).
  queries.environments = [...connected, { ...row, _id: "e2", name: "GPU box" }];
  view.rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
  let saved = () => {};
  setProjects.mockImplementationOnce(() => new Promise((resolve) => { saved = () => resolve(null); }));
  open();
  fireEvent.click(screen.getByRole("switch", { name: "API" }));
  await save();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  openMenu("GPU box");
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit projects" }));
  await act(async () => saved());
  expect(screen.getByRole("dialog", { name: "Edit projects on GPU box" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  // Nor does it close a new draft for the same environment (CR round 3 #4).
  setProjects.mockImplementationOnce(() => new Promise((resolve) => { saved = () => resolve(null); }));
  open();
  fireEvent.click(screen.getByRole("switch", { name: "API" }));
  await save();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  open();
  fireEvent.click(screen.getByRole("switch", { name: "API" }));
  await act(async () => saved());
  expect(screen.getByRole("switch", { name: "API" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  // Nothing ticked can't be saved: stored empty, it would allow every project.
  open();
  fireEvent.click(screen.getByRole("switch", { name: "Web · Connected" }));
  fireEvent.click(screen.getByRole("switch", { name: "Old · Archived" }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
});

test("switching from all projects to a selection starts with the connected ones ticked (OS-2691)", async () => {
  projects.list = [{ _id: "p1", name: "Web", alias: "WEB", isArchived: false }, { _id: "p2", name: "API", alias: "API", isArchived: false }];
  queries.environments = [{ ...row, allProjects: true, projects: [{ _id: "p2", name: "API", alias: "API", connected: true }] }];
  render(<TeamEnvironmentsSection organizationId={organizationId} />);
  openMenu("Build box");
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit projects" }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
  expect((screen.getByRole("switch", { name: "API · Connected" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("switch", { name: "All projects, including ones added later" }));
  expect(screen.getByRole("switch", { name: "API · Connected" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("switch", { name: "Web" }).getAttribute("aria-checked")).toBe("false");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
  expect(setProjects).toHaveBeenCalledWith({ environmentId: "e1", projects: ["p2"], disconnect: [] });
});
