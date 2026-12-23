/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { ProjectEnvironmentsSection } from "./index";

const queries = vi.hoisted(() => ({ role: "member", projectsLoaded: false, environments: [] as unknown[], spaces: [] as unknown[] }));
const connect = vi.hoisted(() => vi.fn(async () => null));
const removeSpace = vi.hoisted(() => vi.fn(async () => null));
const listSpacesArgs = vi.hoisted(() => [] as unknown[]);
vi.mock("convex/react", () => ({
  useQuery: (name: string, args: unknown) => {
    if (args === "skip") return undefined;
    if (name === "role") return (args as { organizationId: string }).organizationId === "org1" ? queries.role : null;
    if (name === "projects") return queries.projectsLoaded ? [{ _id: "p2", name: "Other" }, { _id: "p1", name: "Web" }] : undefined;
    if (name === "listSpaces") { listSpacesArgs.push(args); return queries.spaces; }
    return queries.environments;
  },
  useMutation: (name: string) => (name === "removeSpace" ? removeSpace : connect),
}));
vi.mock("@/convex/_generated/api", () => ({ api: { organizations: { members: { getMyRole: "role" } }, projects: { core: { listAllForOrganization: "projects" } }, cli: { environments: {
  listForProject: "listForProject", connectProject: "connectProject", listSpaces: "listSpaces", removeSpace: "removeSpace" } } } }));

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
const organizationId = "org1" as Id<"organizations">;
const projectId = "p1" as Id<"projects">;
const row = { _id: "e1", name: "Build box", isOnline: true, enrolled: true, connected: false };
afterEach(() => { cleanup(); queries.role = "member"; queries.projectsLoaded = false; queries.environments = []; queries.spaces = []; listSpacesArgs.length = 0; vi.clearAllMocks(); });

test("lists the environments the organization allows here; Connect connects one, and a connected one says so", async () => {
  queries.environments = [row, { ...row, _id: "e2", name: "CI box", isOnline: false, enrolled: false, connected: true },
    { ...row, _id: "e3", name: "GPU box", connected: true }];
  render(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" organizationId={organizationId} />);
  expect(screen.getByText("Online · Not connected")).toBeTruthy();
  expect(screen.getByText("Waiting for the machine · Members see it once the machine enrolls")).toBeTruthy();
  // The page description says who sees a connected one, so the row doesn't repeat it (UXR round 1).
  expect(screen.getByText("Online")).toBeTruthy();
  expect(screen.getAllByText("Connected")).toHaveLength(2);
  expect(screen.queryByRole("button", { name: "Add environment" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Search environments"), { target: { value: "build" } });
  expect(screen.queryByText("GPU box")).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Connect" })); });
  expect(connect).toHaveBeenCalledWith({ environmentId: "e1", projectId: "p1" });
});

test("only organization admins can add a machine with this project selected from the empty panel", () => {
  queries.role = "admin";
  const view = render(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" organizationId={organizationId} />);
  expect(screen.getByRole("link", { name: "Organization environments" }).getAttribute("href")).toBe("/o/acme/settings/environments");
  expect(screen.getByRole("region", { name: "No environments" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
  expect(screen.getByText("Loading projects…")).toBeTruthy();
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
