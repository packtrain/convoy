/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { MobileNavBar } from "./mobile-nav-bar";
import { MobileNavBarProvider } from "./mobile-nav-context";

const routeMock = vi.hoisted(() => ({ pathname: "/o/acme/WEB", search: "" }));
const projectsMock = vi.hoisted(() => ({ value: undefined as unknown }));

vi.mock("convex/react", () => ({
  useQuery: () => projectsMock.value,
}));

vi.mock("@/lib/navigation", async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import("@/lib/navigation");
  return {
    ...actual,
    AppLink: ({ children, href, ...props }: { children: React.ReactNode; href: string }) => (
      <a href={href} {...props}>{children}</a>
    ),
    useRouteParams: () => ({ projectAlias: "WEB" }),
    useNavigation: () => ({
      location: { pathname: routeMock.pathname, search: routeMock.search, hash: "" },
      push: vi.fn(),
      replace: vi.fn(),
    }),
  };
});

vi.mock("./mobile-menu-panel", () => ({ MobileMenuPanel: () => <div>Menu panel</div> }));
vi.mock("./mobile-search-panel", () => ({ MobileSearchPanel: () => null }));
vi.mock("./mobile-create-task-panel", () => ({ MobileCreateTaskPanel: () => null }));

const navBar = () => (
  <MobileNavBarProvider>
    <MobileNavBar organizationId={"org_1" as Id<"organizations">} organizationSlug="acme" />
  </MobileNavBarProvider>
);
const renderNavBar = () => render(navBar());

const project = (myRole: string) => [{ _id: "project_web", alias: "WEB", myRole }];

describe("MobileNavBar + slot", () => {
  afterEach(() => {
    cleanup();
    routeMock.pathname = "/o/acme/WEB";
  });

  test.each([
    ["the workspaces load", "/o/acme/WEB", undefined, null],
    ["a member is on task views", "/o/acme/WEB", project("member"), "Create task"],
    ["a viewer is on task views", "/o/acme/WEB", project("viewer"), null],
    ["a member is in threads", "/o/acme/WEB/threads", project("member"), "New thread"],
    ["a viewer is in threads", "/o/acme/WEB/threads", project("viewer"), null],
    ["the menu's first project is view-only", "/o/acme/WEB", [{ _id: "p2", alias: "OPS", myRole: "viewer" }], null],
    ["the menu's first project is creatable", "/o/acme/WEB", [{ _id: "p2", alias: "OPS", myRole: "member" }], "Create task"],
  ])("when %s", (_case, pathname, projects, label) => {
    routeMock.pathname = pathname;
    projectsMock.value = projects;

    renderNavBar();

    const plus = screen.queryByRole("button", { name: /^(Create task|New thread)$/ });
    expect(plus?.getAttribute("aria-label") ?? null).toBe(label);
  });
});

describe("MobileNavBar Threads tab", () => {
  afterEach(() => {
    cleanup();
  });

  test.each([
    ["the workspaces load", undefined, false],
    ["a member's project resolves", project("member"), true],
    ["a viewer's project resolves", project("viewer"), false],
    ["the menu's first project is view-only", [{ _id: "p2", alias: "OPS", myRole: "viewer" }], false],
    ["the menu's first project allows threads", [{ _id: "p2", alias: "OPS", myRole: "member" }], true],
  ])("when %s", (_case, projects, shown) => {
    projectsMock.value = projects;

    renderNavBar();

    expect(Boolean(screen.queryByRole("link", { name: "Threads" }))).toBe(shown);
  });
});

// Creating a List or a project from the menu navigates without a link click.
test("the menu closes when the page changes behind it, a query-only change included", () => {
  projectsMock.value = project("member");
  const { rerender } = renderNavBar();
  fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
  rerender(navBar());
  expect(screen.getByText("Menu panel")).toBeDefined();

  routeMock.search = "?list=NEW";
  rerender(navBar());
  routeMock.search = "";
  expect(screen.queryByText("Menu panel")).toBeNull();
  cleanup();
});
