/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { ProjectEnvironmentsSection } from "./index";

const queries = vi.hoisted(() => ({ environments: [] as unknown[] }));
const connect = vi.hoisted(() => vi.fn(async () => null));
vi.mock("convex/react", () => ({
  useQuery: (_name: string, args: unknown) => (args === "skip" ? undefined : queries.environments),
  useMutation: () => connect,
}));
vi.mock("@/convex/_generated/api", () => ({ api: { cli: { environments: { listForProject: "listForProject", connectProject: "connectProject" } } } }));

const projectId = "p1" as Id<"projects">;
const row = { _id: "e1", name: "Build box", isOnline: true, enrolled: true, connected: false };
afterEach(() => { cleanup(); queries.environments = []; vi.clearAllMocks(); });

test("lists the environments the organization allows here; Connect connects one, and a connected one says so", async () => {
  queries.environments = [row, { ...row, _id: "e2", name: "CI box", isOnline: false, enrolled: false, connected: true },
    { ...row, _id: "e3", name: "GPU box", connected: true }];
  render(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" canManageOrganizationEnvironments={false} />);
  expect(screen.getByText("Online · Not connected")).toBeTruthy();
  expect(screen.getByText("Waiting for the machine · Members see it once the machine enrolls")).toBeTruthy();
  expect(screen.getByText("Online · Members with thread access see it in the composer")).toBeTruthy();
  expect(screen.getAllByText("Connected")).toHaveLength(2);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Connect" })); });
  expect(connect).toHaveBeenCalledWith({ environmentId: "e1", projectId: "p1" });
});

test("with none allowed, it points an org admin to the organization's environments, and nobody else", () => {
  const view = render(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" canManageOrganizationEnvironments />);
  expect(screen.getByRole("link", { name: "Organization environments" }).getAttribute("href")).toBe("/o/acme/settings/environments");
  view.rerender(<ProjectEnvironmentsSection projectId={projectId} organizationSlug="acme" canManageOrganizationEnvironments={false} />);
  expect(screen.queryByRole("link", { name: "Organization environments" })).toBeNull();
});
