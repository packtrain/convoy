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
import { NavUser } from "./nav-user";

const mocks = vi.hoisted(() => ({ signOut: vi.fn(), push: vi.fn(), useQuery: vi.fn() }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/o/acme/WEB/threads",
  useRouter: () => ({ push: mocks.push, replace: vi.fn() }),
  useParams: () => ({ projectAlias: "WEB" }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: ReactNode; href: string }) => <a href={href} {...props}>{children}</a>,
}));
vi.mock("convex/react", () => ({ useQuery: mocks.useQuery, useMutation: () => vi.fn() }));
vi.mock("@/lib/auth/hooks", () => ({
  useAppSignOut: () => mocks.signOut,
  useAppUser: () => ({ isLoaded: true, user: { fullName: "Robin Hale", email: "robin@example.com", imageUrl: "" } }),
}));
vi.mock("@/components/blocks/user/settings", () => ({
  UserSettingsDialog: ({ open, onOpenChange, section }: { open: boolean; onOpenChange: (open: boolean) => void; section: string }) =>
    open ? <div>User settings: {section}<button onClick={() => onOpenChange(false)}>Close settings</button></div> : null,
}));
vi.mock("@/components/blocks/organization/organization-dialog", () => ({
  OrganizationDialog: ({ dialog }: { dialog: { isOpen: boolean } }) => (dialog.isOpen ? <div>New organization dialog</div> : null),
}));
vi.mock("@/components/blocks/project/project-dialog", () => ({
  ProjectDialog: ({ dialog, onSuccess }: { dialog: { isOpen: boolean }; onSuccess: (alias: string) => void }) =>
    dialog.isOpen ? <button onClick={() => onSuccess("NEW")}>Create project</button> : null,
}));

const project = (alias: string, name: string, organizationId = "org_1") =>
  ({ _id: `project_${alias}`, organizationId, alias, name, myRole: "member", isArchived: false }) as unknown as NavProject;
const web = project("WEB", "Website");
const ops = project("OPS", "Operations");

const projectQueries = () =>
  mocks.useQuery.mock.calls
    .filter(([query]) => getFunctionName(query) === getFunctionName(api.projects.core.listByOrganization))
    .map(([, args]) => args.organizationId);

function renderNavUser(props: Partial<Parameters<typeof NavUser>[0]> = {}) {
  return render(
    <SidebarProvider>
      <NavUser organizationId={"org_1" as Id<"organizations">} organizationSlug="acme" project={web} projects={[web, ops]} {...props} />
    </SidebarProvider>
  );
}

const trigger = () => screen.getByRole("button", { name: /Robin Hale/ });
const item = (name: string) => screen.findByRole("menuitem", { name });

function openMenu() {
  fireEvent.pointerDown(trigger(), { button: 0, ctrlKey: false });
}
async function openSubmenu(name: string) {
  openMenu();
  fireEvent.click(await item(name));
}

beforeEach(() => {
  window.history.replaceState(null, "", "/o/acme/WEB/threads");
  mocks.useQuery.mockImplementation((query: FunctionReference<"query">, args: { organizationId?: string } | "skip") => {
    if (args === "skip") return undefined;
    switch (getFunctionName(query)) {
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

describe("NavUser", () => {
  test("names the user and the current project, or the organization without one", () => {
    const { unmount } = renderNavUser();
    expect(trigger().textContent).toContain("Website");
    unmount();
    renderNavUser({ project: null, projects: [] });
    expect(trigger().textContent).toContain("Acme");
  });

  test("a project opens the same page there, and the current one is checked", async () => {
    renderNavUser();
    openMenu();
    expect((await item("Operations")).getAttribute("href")).toBe("/o/acme/OPS/threads");
    expect(screen.getByRole("menuitem", { current: true }).textContent).toContain("Website");
    expect(screen.getByRole("menuitem", { name: "Organization settings" }).getAttribute("href")).toBe("/o/acme/settings/general");
    // Account rows sit under the profile; only Log out stays at the bottom.
    const rows = screen.getAllByRole("menuitem").map((row) => row.getAttribute("aria-label") ?? row.textContent);
    expect(rows.slice(0, 4)).toEqual(["General profile settings", "Profile settings", "Help & resources", "Organization settings"]);
    expect(rows.at(-1)).toBe("Log out");
  });

  test("another organization's projects are read only once its submenu opens, without archived ones", async () => {
    renderNavUser();
    openMenu();
    const beta = await item("Beta");
    // The current organization has no submenu: its projects are listed above.
    expect(screen.queryByRole("menuitem", { name: "Acme" })).toBeNull();
    expect(projectQueries()).not.toContain("org_2");

    fireEvent.click(beta);
    expect((await item("Lab")).getAttribute("href")).toBe("/o/beta/LAB/threads");
    expect(screen.queryByRole("menuitem", { name: "Old" })).toBeNull();
  });

  test("New project opens the created project", async () => {
    renderNavUser();
    openMenu();
    fireEvent.click(await item("New project"));
    fireEvent.click(await screen.findByRole("button", { name: "Create project" }));
    expect(mocks.push).toHaveBeenCalledWith("/o/acme/NEW", expect.anything());
  });

  test("New organization opens its dialog, and Log out signs out", async () => {
    renderNavUser();
    openMenu();
    fireEvent.click(await item("New organization"));
    expect(await screen.findByText("New organization dialog")).toBeDefined();
    openMenu();
    fireEvent.click(await item("Log out"));
    expect(mocks.signOut).toHaveBeenCalledOnce();
  });

  test("Profile settings opens the picked section, and the gear opens General", async () => {
    renderNavUser();
    await openSubmenu("Profile settings");
    fireEvent.click(await item("CLI profiles"));
    expect(await screen.findByText("User settings: profiles")).toBeDefined();
    openMenu();
    fireEvent.click(await item("General profile settings"));
    expect(await screen.findByText("User settings: general")).toBeDefined();
  });

  test("Help & resources returns focus to the profile button after the shortcuts close", async () => {
    renderNavUser();
    await openSubmenu("Help & resources");
    fireEvent.click(await item("Keyboard shortcuts"));
    const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger()));
  });

  test.each([["with a project", web, true], ["without one", null, false]] as const)("Help offers Getting started %s", async (_case, current, shown) => {
    if (!current) {
      mocks.useQuery.mockImplementation((query: FunctionReference<"query">) =>
        getFunctionName(query) === getFunctionName(api.projects.core.listByOrganization) ? [] : undefined
      );
    }
    renderNavUser({ project: current, projects: current ? [current] : [] });
    await openSubmenu("Help & resources");
    await item("Documentation");
    expect(Boolean(screen.queryByRole("menuitem", { name: "Getting started" }))).toBe(shown);
  });
});

describe("NavUser on a phone", () => {
  const desktopWidth = window.innerWidth;
  beforeEach(() => {
    window.innerWidth = 390;
    window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  });
  afterEach(() => {
    window.innerWidth = desktopWidth;
    Reflect.deleteProperty(window, "matchMedia");
  });

  const drawer = () => screen.findByRole("dialog", { name: "Profile menu" });
  /** jsdom runs no animations, so end the drawer's closing one by hand. */
  const endClosing = (sheet: HTMLElement) => {
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    fireEvent(sheet, Object.assign(new Event("animationend"), { animationName: getComputedStyle(sheet).animationName }));
    vi.unstubAllGlobals();
  };

  test("opens as a drawer, with another organization's projects as its next page", async () => {
    renderNavUser();
    fireEvent.click(trigger());
    const menu = within(await drawer());
    expect(screen.queryByRole("menu")).toBeNull();
    expect(menu.getByRole("link", { name: "Operations" }).getAttribute("href")).toBe("/o/acme/OPS/threads");
    expect(menu.getByRole("link", { current: true }).textContent).toContain("Website");
    expect(projectQueries()).not.toContain("org_2");

    fireEvent.click(menu.getByRole("button", { name: "Beta" }));
    expect(menu.getByRole("link", { name: "Lab" }).getAttribute("href")).toBe("/o/beta/LAB/threads");
    expect(menu.queryByRole("link", { name: "Operations" })).toBeNull();
    expect(menu.queryByText("robin@example.com")).toBeNull();

    fireEvent.click(menu.getByRole("button", { name: "Back" }));
    expect(menu.getByRole("link", { name: "Operations" })).toBeDefined();
  });

  test("a picked dialog replaces the drawer and returns focus to the profile button", async () => {
    renderNavUser();
    fireEvent.click(trigger());
    const menu = within(await drawer());
    fireEvent.click(menu.getByRole("button", { name: "Help & resources" }));
    expect(menu.getByRole("link", { name: "Documentation" }).getAttribute("target")).toBe("_blank");
    const sheet = await drawer();
    fireEvent.click(menu.getByRole("button", { name: "Keyboard shortcuts" }));
    endClosing(sheet);
    const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(screen.queryByRole("dialog", { name: "Profile menu" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger()));
  });

  // The test above picks a dialog that leaves the app menu open; settings close it (OS-3338).
  test("a picked settings section opens at once, and closing it closes the app menu", async () => {
    const closeMenu = vi.fn();
    renderNavUser({ onSettingsClose: closeMenu });
    fireEvent.click(trigger());
    const sheet = await drawer();
    fireEvent.click(within(sheet).getByRole("button", { name: "Profile settings" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Environments" }));
    endClosing(sheet);
    expect(await screen.findByText("User settings: environments")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(closeMenu).toHaveBeenCalledOnce();
  });
});
