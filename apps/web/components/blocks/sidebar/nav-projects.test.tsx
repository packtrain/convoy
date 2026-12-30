/**
 * @vitest-environment jsdom
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { SidebarProvider } from "@/components/ui/sidebar";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { NavProject } from "@/lib/routing/use-current-project";
import { NavProjects } from "./nav-projects";

const mocks = vi.hoisted(() => ({ push: vi.fn(), useQuery: vi.fn(), togglePin: vi.fn(() => Promise.resolve(null)) }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/o/acme/WEB/threads",
  useRouter: () => ({ push: mocks.push, replace: vi.fn() }),
  useParams: () => ({ projectAlias: "WEB" }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: ReactNode; href: string }) => <a href={href} {...props}>{children}</a>,
}));
vi.mock("convex/react", () => ({ useQuery: mocks.useQuery, useMutation: () => ({ withOptimisticUpdate: () => mocks.togglePin }) }));
vi.mock("@/components/blocks/organization/organization-dialog", () => ({
  OrganizationDialog: ({ dialog }: { dialog: { isOpen: boolean } }) => (dialog.isOpen ? <div>New organization dialog</div> : null),
}));
vi.mock("@/components/blocks/project/project-dialog", () => ({
  ProjectDialog: ({ dialog, onSuccess }: { dialog: { isOpen: boolean }; onSuccess: (alias: string) => void }) =>
    dialog.isOpen ? <button onClick={() => onSuccess("NEW")}>Create workspace</button> : null,
}));

const project = (alias: string, name: string, organizationId = "org_1") =>
  ({ _id: `project_${alias}`, organizationId, alias, name, myRole: "member", isArchived: false }) as unknown as NavProject;
const web = project("WEB", "Website");
const ops = project("OPS", "Operations");

const projectQueries = () =>
  mocks.useQuery.mock.calls
    .filter(([query]) => getFunctionName(query) === getFunctionName(api.projects.core.listByOrganization))
    .map(([, args]) => args.organizationId);

function renderNavProjects(props: Partial<Parameters<typeof NavProjects>[0]> = {}) {
  return render(
    <SidebarProvider>
      <NavProjects organizationId={"org_1" as Id<"organizations">} organizationSlug="acme" project={web} projects={[web, ops]} {...props} />
    </SidebarProvider>
  );
}

const trigger = () => screen.getByRole("button", { name: /^Switch workspace/ });
const item = (name: string) => screen.findByRole("menuitem", { name });

function openMenu() {
  fireEvent.pointerDown(trigger(), { button: 0, ctrlKey: false });
}
beforeEach(() => {
  window.history.replaceState(null, "", "/o/acme/WEB/threads");
  mocks.useQuery.mockImplementation((query: FunctionReference<"query">, args: { organizationId?: string } | "skip") => {
    if (args === "skip") return undefined;
    switch (getFunctionName(query)) {
      case getFunctionName(api.users.preferences.get):
        return { pinnedProjectIds: [] };
      case getFunctionName(api.organizations.core.listForUser):
        return [
          { _id: "org_1", name: "Acme", slug: "acme", role: "member" },
          { _id: "org_2", name: "Beta", slug: "beta", role: "member" },
        ];
      case getFunctionName(api.projects.core.listByOrganization):
        return args.organizationId === "org_2" ? [project("LAB", "Lab", "org_2"), { ...project("OLD", "Old", "org_2"), isArchived: true }] : [web, ops];
      default:
        return undefined;
    }
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("NavProjects", () => {
  test("names the current project, or the organization without one", () => {
    const { unmount } = renderNavProjects();
    expect(trigger().textContent).toBe("WEWebsite");
    unmount();
    renderNavProjects({ project: null, projects: [] });
    expect(trigger().textContent).toBe("AAcme");
  });

  test("a project opens the same page there, and the current one is checked", async () => {
    renderNavProjects();
    openMenu();
    expect((await item("Operations")).getAttribute("href")).toBe("/o/acme/OPS/threads");
    expect(screen.getByRole("menuitem", { current: true }).textContent).toContain("Website");
    expect(screen.getByRole("menuitem", { name: "Organization settings" }).getAttribute("href")).toBe("/o/acme/settings/general");
  });

  test("another organization's projects are read only once its submenu opens, without archived ones", async () => {
    renderNavProjects();
    openMenu();
    const beta = await item("Beta");
    // The current organization has no submenu: its projects are listed above.
    expect(screen.queryByRole("menuitem", { name: "Acme" })).toBeNull();
    expect(projectQueries()).not.toContain("org_2");

    fireEvent.click(beta);
    expect((await item("Lab")).getAttribute("href")).toBe("/o/beta/LAB/threads");
    expect(screen.queryByRole("menuitem", { name: "Old" })).toBeNull();

    // Pinning from the submenu keeps it open and leaves the page alone.
    fireEvent.click(await item("Pin Lab"));
    expect(mocks.togglePin).toHaveBeenCalledWith({ projectId: "project_LAB" });
    expect(await item("Lab")).toBeDefined();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  test("New project opens the created project", async () => {
    renderNavProjects();
    openMenu();
    fireEvent.click(await item("New workspace"));
    fireEvent.click(await screen.findByRole("button", { name: "Create workspace" }));
    expect(mocks.push).toHaveBeenCalledWith("/o/acme/NEW", expect.anything());
  });

  test("New organization opens its dialog, and closing the menu returns focus", async () => {
    renderNavProjects();
    openMenu();
    fireEvent.click(await item("New organization"));
    expect(await screen.findByText("New organization dialog")).toBeDefined();
    expect(document.activeElement).toBe(trigger());
  });
});

describe("NavProjects on a phone", () => {
  const desktopWidth = window.innerWidth;
  beforeEach(() => {
    window.innerWidth = 390;
    window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  });
  afterEach(() => {
    window.innerWidth = desktopWidth;
    Reflect.deleteProperty(window, "matchMedia");
  });

  const drawer = () => screen.findByRole("dialog", { name: "Switch workspace" });

  test("opens as a drawer, with another organization's projects as its next page", async () => {
    renderNavProjects();
    fireEvent.click(trigger());
    const menu = within(await drawer());
    expect(screen.queryByRole("menu")).toBeNull();
    expect(menu.getByRole("link", { name: "Operations" }).getAttribute("href")).toBe("/o/acme/OPS/threads");
    expect(menu.getByRole("link", { current: true }).textContent).toContain("Website");
    expect(projectQueries()).not.toContain("org_2");

    fireEvent.click(menu.getByRole("button", { name: "Beta" }));
    expect(menu.getByRole("link", { name: "Lab" }).getAttribute("href")).toBe("/o/beta/LAB/threads");
    expect(menu.queryByRole("link", { name: "Operations" })).toBeNull();
    fireEvent.click(menu.getByRole("button", { name: "Pin Lab" }));
    expect(mocks.togglePin).toHaveBeenCalledWith({ projectId: "project_LAB" });

    fireEvent.click(menu.getByRole("button", { name: "Back" }));
    expect(menu.getByRole("link", { name: "Operations" })).toBeDefined();
  });
});
