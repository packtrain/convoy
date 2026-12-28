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
const web = { _id: "project_WEB", organizationId: "org_1", alias: "WEB", name: "Website", myRole: "member", isArchived: false };

function renderNavUser(props: Partial<Parameters<typeof NavUser>[0]> = {}) {
  return render(
    <SidebarProvider>
      <NavUser organizationId={"org_1" as Id<"organizations">} organizationSlug="acme" {...props} />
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
  mocks.useQuery.mockImplementation((query: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    switch (getFunctionName(query)) {
      case getFunctionName(api.organizations.core.listForUser):
        return [{ _id: "org_1", name: "Acme", slug: "acme", role: "member" }];
      case getFunctionName(api.projects.core.listByOrganization):
        return [web];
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
  test("names the user and the organization, and lists settings, help and Log out", async () => {
    renderNavUser();
    expect(trigger().textContent).toContain("Acme");
    openMenu();
    await item("General");
    expect(screen.getAllByRole("menuitem").map((row) => row.textContent)).toEqual([
      "General", "Appearance", "Notifications",
      "Agent preferences", "CLI profiles", "Environments",
      "Connected accounts", "API keys", "Developer",
      "Help & resources", "Log out",
    ]);
    expect(within(screen.getByRole("group", { name: "Agent setup" })).getAllByRole("menuitem")).toHaveLength(3);
    fireEvent.click(await item("Log out"));
    expect(mocks.signOut).toHaveBeenCalledOnce();
  });

  test("a settings row opens its section", async () => {
    renderNavUser();
    openMenu();
    fireEvent.click(await item("CLI profiles"));
    expect(await screen.findByText("User settings: profiles")).toBeDefined();
  });

  test("Help & resources returns focus to the profile button after the shortcuts close", async () => {
    renderNavUser();
    await openSubmenu("Help & resources");
    fireEvent.click(await item("Keyboard shortcuts"));
    const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger()));
  });

  test.each([["with a project", true], ["without one", false]])("Help offers Getting started %s", async (_case, shown) => {
    if (!shown) {
      mocks.useQuery.mockImplementation((query: FunctionReference<"query">) =>
        getFunctionName(query) === getFunctionName(api.projects.core.listByOrganization) ? [] : undefined
      );
    }
    renderNavUser();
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
    fireEvent.click(within(sheet).getByRole("button", { name: "Environments" }));
    endClosing(sheet);
    expect(await screen.findByText("User settings: environments")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(closeMenu).toHaveBeenCalledOnce();
  });
});
