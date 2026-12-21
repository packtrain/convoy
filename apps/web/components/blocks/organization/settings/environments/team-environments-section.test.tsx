/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { TeamEnvironmentsSection } from "./index";

const queries = vi.hoisted(() => ({ role: "admin" as string | null, environments: [] as unknown[], spaces: [] as unknown[] }));
const removeSpace = vi.hoisted(() => vi.fn(async () => null));
const createToken = vi.hoisted(() => vi.fn(async () => ({ token: "chal.ver", expiresAt: 0 })));
const createTeam = vi.hoisted(() => vi.fn());
const toastSuccess = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: vi.fn() } }));
const projects = vi.hoisted(() => ({ list: [{ _id: "p1", name: "Web", isArchived: false }] }));
vi.mock("convex/react", () => ({
  useQuery: (name: string, args: unknown) => args === "skip" ? undefined : name === "getMyRole" ? queries.role : name === "listTeam" ? queries.environments
    : name === "listAllForOrganization" ? projects.list : name === "listSpaces" ? queries.spaces : [],
  useMutation: (name: string) => name === "createEnrollmentToken" ? createToken : name === "createTeam" ? createTeam : name === "removeSpace" ? removeSpace : vi.fn(),
}));
vi.mock("@/convex/_generated/api", () => ({
  api: {
    organizations: { members: { getMyRole: "getMyRole" } },
    projects: { core: { listAllForOrganization: "listAllForOrganization" } },
    cli: { environments: { listTeam: "listTeam", createTeam: "createTeam", createEnrollmentToken: "createEnrollmentToken", rename: "rename", remove: "remove",
      listSpaces: "listSpaces", removeSpace: "removeSpace" } },
  },
}));

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = () => {};
Element.prototype.hasPointerCapture = () => false;
const organizationId = "org1" as Id<"organizations">;
const row = { _id: "e1", name: "Build box", isOnline: false, enrolled: false, connected: false, projects: [{ _id: "p1", name: "Web" }], createdByName: "Ana", createdAt: 0 };
afterEach(() => { cleanup(); queries.role = "admin"; queries.environments = []; queries.spaces = []; projects.list = [{ _id: "p1", name: "Web", isArchived: false }]; vi.clearAllMocks(); });
const openMenu = (name: string) => fireEvent.pointerDown(screen.getByRole("button", { name: `Environment options for ${name}` }), { button: 0, ctrlKey: false });

test("a member who is not an admin sees the notice and no list", () => {
  queries.role = "member";
  queries.environments = [row];
  render(<TeamEnvironmentsSection organizationId={organizationId} />);
  expect(screen.getByText("Only organization owners and admins can manage environments.")).toBeTruthy();
  expect(screen.queryByText("Build box")).toBeNull();
});

test("a row waiting for its machine shows the project and creator, and New command shows a fresh enroll command", async () => {
  queries.environments = [row, { ...row, _id: "e2", name: "Old box", hostname: "old", enrolled: true, connected: true, isOnline: true }];
  render(<TeamEnvironmentsSection organizationId={organizationId} />);
  expect(screen.getByText("Waiting for the machine · Web · Added by Ana")).toBeTruthy();
  // State first, so a narrow row cuts the hostname, not the state (UXR round 1).
  expect(screen.getByText("Online · old · Web · Added by Ana")).toBeTruthy();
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

test("the Add form explains that an active project is needed when there is none (CR round 2 #11)", () => {
  projects.list = [{ _id: "p1", name: "Old", isArchived: true }];
  render(<TeamEnvironmentsSection organizationId={organizationId} />);
  fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
  expect(screen.getByText("This organization has no active project. Create one, or unarchive one, first.")).toBeTruthy();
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
  projects.list = [{ _id: "p1", name: "Web", isArchived: false }, { _id: "p2", name: "API", isArchived: false }];
  const { rerender } = render(<TeamEnvironmentsSection organizationId={organizationId} />);
  fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Box" } });
  fireEvent.click(screen.getByRole("combobox"));
  fireEvent.click(screen.getByRole("option", { name: "Web" }));

  projects.list = [{ _id: "p1", name: "Web", isArchived: true }, { _id: "p2", name: "API", isArchived: false }];
  rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
  const submit = screen.getAllByRole("button", { name: "Add environment" }).find((button) => button.getAttribute("type") !== "button") as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
});

test("Workspaces lists each member's Space with its setup state, tells same-named members apart, and Remove asks once", async () => {
  const online = { ...row, _id: "e2", name: "Old box", enrolled: true, connected: true, isOnline: true };
  queries.environments = [row, online];
  const error = "Launcher refused: ".concat("x".repeat(300));
  queries.spaces = [
    { userId: "u1", userName: "Alice", userEmail: "alice@x.dev", projectId: "p1", projectName: "Web", state: "ready", isOnline: true, oversizedWorktrees: { count: 1, bytes: 6291456 } },
    { userId: "u3", userName: "Alice", userEmail: "alice@y.dev", projectId: "p1", projectName: "Web", state: "pending", isOnline: false },
    { userId: "u2", userEmail: "bob@x.dev", projectId: "p1", projectName: "Web", state: "failed", error, isOnline: false },
    { userId: "xxu4abcd", projectId: "p1", projectName: "Web", state: "ready", isOnline: false },
    // Stored empty fields count as missing (CR round 3 #3).
    { userId: "xxu5abcd", userName: "Carol", userEmail: "", projectId: "p1", projectName: "Web", state: "ready", isOnline: false },
    { userId: "xxu6abcd", userName: " ", userEmail: "dan@x.dev", projectId: "p1", projectName: "Web", state: "ready", isOnline: false },
    // The project's own Space for its automations reads as such, never as a nameless member (UXR round 1).
    { userId: "svc1abcd", userName: "Project", userEmail: "", isProjectAccount: true, projectId: "p1", projectName: "Web", state: "ready", isOnline: false },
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
  expect(screen.getByText("alice@x.dev · Web")).toBeTruthy();
  expect(screen.getByText("Online")).toBeTruthy();
  expect(screen.getByText("Setting up")).toBeTruthy();
  expect(screen.getByText("Setup failed")).toBeTruthy();
  const removeButton = (label: string) => within(screen.getByRole("group", { name: label })).getByRole<HTMLButtonElement>("button", { name: "Remove workspace" });
  // A missing account keeps a stable, distinct label.
  expect(removeButton("Former member u4abcd's workspace in Web")).toBeTruthy();
  expect(removeButton("Carol (u5abcd)'s workspace in Web")).toBeTruthy();
  expect(screen.getByText("Carol (u5abcd)")).toBeTruthy();
  expect(removeButton("dan@x.dev's workspace in Web")).toBeTruthy();
  expect(screen.getByText("dan@x.dev")).toBeTruthy();
  expect(screen.queryByText(error)).toBeNull();
  fireEvent.click(screen.getByText("Setup failed"));
  expect(screen.getByText(error)).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });

  expect(screen.getByText("Project automations")).toBeTruthy();
  expect(screen.queryByText(/Project \(/)).toBeNull();
  const automationRemove = removeButton("the project's automation workspace in Web");
  expect(automationRemove.querySelector("svg")).toBeTruthy();
  fireEvent.click(automationRemove);
  expect(automationRemove.isConnected).toBe(true);
  expect(automationRemove.disabled).toBe(true);
  expect(screen.getByRole("button", { name: "Confirm removing the project's automation workspace in Web" }).querySelector("svg")).toBeTruthy();
  expect(screen.getByText(/skips automations until you set it up again/)).toBeTruthy();
  // Cancel gives focus back to the row's Remove (UXR round 1).
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(automationRemove.disabled).toBe(false);
  expect(document.activeElement).toBe(automationRemove);

  // Escape backs out of the confirmation, not the whole dialog (UXR round 2).
  fireEvent.click(removeButton("alice@y.dev's workspace in Web"));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.getByText("Workspaces on Old box")).toBeTruthy();
  expect(document.activeElement).toBe(removeButton("alice@y.dev's workspace in Web"));

  // Focus goes back once: reopening it, then confirming the other Alice instead, focuses her Cancel, not the earlier Remove (CR UX fixes #2).
  fireEvent.click(removeButton("alice@y.dev's workspace in Web"));
  fireEvent.click(removeButton("alice@x.dev's workspace in Web"));
  expect(document.activeElement?.nextElementSibling).toBe(screen.getByRole("button", { name: "Confirm removing alice@x.dev's workspace in Web" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  fireEvent.click(removeButton("alice@y.dev's workspace in Web"));
  expect(removeSpace).not.toHaveBeenCalled();
  expect(document.activeElement?.textContent).toBe("Cancel");
  expect(screen.getByText("Removing this workspace cancels setup and leaves any files on the machine.")).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Confirm removing alice@y.dev's workspace in Web" })); });
  expect(removeSpace).toHaveBeenCalledWith({ environmentId: "e2", projectId: "p1", userId: "u3" });
  expect(toastSuccess).toHaveBeenCalledWith("Alice's workspace removed");

  // The removed row's confirmation goes with it: her next setup starts unconfirmed, and one Escape closes the dialog (CR UX fixes #1).
  const listed = queries.spaces;
  queries.spaces = listed.filter((space) => (space as { userId: string }).userId !== "u3");
  view.rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
  queries.spaces = listed;
  view.rerender(<TeamEnvironmentsSection organizationId={organizationId} />);
  expect(removeButton("alice@y.dev's workspace in Web")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Confirm removing alice@y.dev's workspace in Web" })).toBeNull();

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
