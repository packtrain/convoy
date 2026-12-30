/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "@/convex/_generated/api";
import { SidebarProvider } from "@/components/ui/sidebar";
import type { ProjectRole } from "@/lib/authz/roles";
import type { NavProject } from "@/lib/routing/use-current-project";
import { setTaskDragPayload } from "@/lib/tasks/task-drag";
import { withProjectRole } from "@/test-utils/project-role";
import { NavLists } from "./nav-lists";
import { SidebarSplitLayout } from "./sidebar-subpage";

const mocks = vi.hoisted(() => ({ pathname: "/o/acme/WEB", useQuery: vi.fn(), push: vi.fn(), moveToList: vi.fn(async () => ({ list: { name: "Inbox" } })), unpinSystemList: vi.fn(async () => null) }));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => ({ push: mocks.push, replace: vi.fn() }),
  useParams: () => ({}),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("convex/react", () => ({
  useQuery: mocks.useQuery,
  // The task drop hook asks its mutation for an optimistic update.
  useMutation: (mutation: FunctionReference<"mutation">) => {
    if (getFunctionName(mutation) === getFunctionName(api.tasks.lists.unpinSystemList)) return mocks.unpinSystemList;
    return Object.assign(vi.fn(), { withOptimisticUpdate: () => mocks.moveToList });
  },
  useConvex: () => ({ query: async () => [] }),
}));

vi.mock("@/components/blocks/project/task-lists/task-list-form-dialog", () => ({
  TaskListFormDialog: ({ open, onCreated }: { open: boolean; onCreated?: (list: object) => void }) =>
    open ? <button onClick={() => onCreated?.({ _id: "list_New", name: "New", ref: "NEW", defaultViewMode: "board", defaultBoardGroupBy: "label" })}>Save new List</button> : null,
}));

const list = (name: string, fields: object = {}) => ({
  type: "list", _id: `list_${name}`, _creationTime: 1, projectId: "project_web", name, ref: name.toUpperCase(),
  isArchived: false, isDefault: false, isDefaultView: false, isPinned: true, createdBy: "user_1", updatedBy: "user_1", createdAt: 1, updatedAt: 1, ...fields,
});
const backlog = { type: "system", key: "backlog", ref: "BACKLOG", name: "Backlog", isDefault: false, isDefaultView: false, isPinned: true };
const inbox = list("Inbox", { isDefault: true, isDefaultView: true });

const onAddTask = vi.fn();

function renderNavLists({ role = "project-admin", lists, project = {}, addTask = onAddTask }: {
  role?: ProjectRole;
  lists?: unknown[];
  project?: Record<string, unknown> | null;
  addTask?: typeof onAddTask | null;
}) {
  mocks.useQuery.mockImplementation(withProjectRole(role, (query) =>
    getFunctionName(query as FunctionReference<"query">) === getFunctionName(api.tasks.lists.listPinnedForOrganization) && lists
      ? [{ projectId: "project_ops", lists: [list("Elsewhere")] }, { projectId: "project_web", lists }]
      : undefined
  ));
  const navProject = project && ({
    _id: "project_web", organizationId: "org_1", alias: "WEB", name: "Website", isArchived: false, myRole: role, defaultListId: "list_Inbox", ...project,
  } as unknown as NavProject);
  return render(
    <SidebarProvider>
      <NavLists project={navProject} organizationSlug="acme" onAddTask={addTask ?? undefined} />
    </SidebarProvider>
  );
}

function openPage(url: string) {
  mocks.pathname = url.split("?")[0];
  window.history.replaceState(null, "", url);
}

const links = () => screen.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]);

beforeEach(() => openPage("/o/acme/WEB/threads"));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("NavLists", () => {
  test("shows only this project's pinned Lists, the default view list first", () => {
    renderNavLists({ lists: [backlog, list("Sprint"), inbox] });
    expect(links()).toEqual([
      ["Inbox", "/o/acme/WEB?list=INBOX"],
      ["Backlog", "/o/acme/WEB?list=BACKLOG"],
      ["Sprint", "/o/acme/WEB?list=SPRINT"],
    ]);
    cleanup();

    // Backlog can be it; the default task list then has no special place.
    renderNavLists({ lists: [list("Inbox", { isDefault: true }), { ...backlog, isDefaultView: true }] });
    expect(links().map(([name]) => name)).toEqual(["Backlog", "Inbox"]);
  });

  test("a List opens in its own default view, and inherits the project's without one", () => {
    renderNavLists({
      lists: [list("Board", { defaultViewMode: "board", defaultBoardGroupBy: "label" }), list("Plain")],
      project: { defaultViewMode: "list", defaultListGroupBy: "owner" },
    });
    expect(links().slice(1)).toEqual([
      ["Board", "/o/acme/WEB/kanban?list=BOARD&groupBy=label"],
      ["Plain", "/o/acme/WEB?list=PLAIN&listGroupBy=owner"],
    ]);
  });

  test("an unpinned default List leads under its own name and color, in its own view", () => {
    const project = { defaultViewMode: "list", defaultListView: { defaultViewMode: "board", defaultBoardGroupBy: "label" } };
    renderNavLists({ lists: [backlog], project: { ...project, defaultViewList: { type: "list", ref: "SPRINT", name: "Sprint", color: "#ff0000" } } });
    expect(links()).toEqual([
      ["Sprint", "/o/acme/WEB/kanban?groupBy=label"],
      ["Backlog", "/o/acme/WEB?list=BACKLOG"],
    ]);
    expect(screen.getByRole("link", { name: "Sprint" }).querySelector("svg")?.style.color).toBe("rgb(255, 0, 0)");
    cleanup();

    // A project without a default List has no name to show.
    renderNavLists({ lists: [], project: { ...project, defaultListId: undefined } });
    expect(links()).toEqual([["Tasks", "/o/acme/WEB/kanban?groupBy=label"]]);
  });

  test.each([
    ["the default List without a list param", "/o/acme/WEB", "Inbox"],
    ["the List in the param, on the board too", "/o/acme/WEB/kanban?list=SPRINT", "Sprint"],
    ["Backlog", "/o/acme/WEB?list=BACKLOG", "Backlog"],
    ["nothing on another page", "/o/acme/WEB/threads?list=SPRINT", undefined],
    ["nothing in another project", "/o/acme/OPS?list=SPRINT", undefined],
  ])("highlights %s", (_case, url, current) => {
    openPage(url);
    renderNavLists({ lists: [inbox, list("Sprint"), backlog] });
    expect(screen.queryByRole("link", { current: "page" })?.textContent).toBe(current);
  });

  test("each row's + adds a task to that List", () => {
    renderNavLists({ lists: [inbox, list("Sprint")] });
    fireEvent.click(screen.getByRole("button", { name: "Add task to Sprint" }));
    expect(onAddTask).toHaveBeenCalledExactlyOnceWith({ projectAlias: "WEB", listRef: "SPRINT" });
  });

  test("a pinned List and Backlog have a ... menu, and Backlog unpins from it", async () => {
    renderNavLists({ lists: [inbox, backlog], addTask: null });
    expect(screen.getByRole("button", { name: "Actions for Inbox" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Unpin Backlog from sidebar" })).toBeNull();
    // The mobile menu passes no onAddTask: its page has its own create button.
    expect(screen.queryByRole("button", { name: /^Add task/ })).toBeNull();

    const openBacklogMenu = async () => {
      fireEvent.keyDown(screen.getByRole("button", { name: "Actions for Backlog" }), { key: "Enter" });
      return (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
    };
    expect(await openBacklogMenu()).toEqual(["Set as task default", "Set as view default", "Unpin from sidebar"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Unpin from sidebar" }));
    expect(mocks.unpinSystemList).toHaveBeenCalledWith({ projectId: "project_web", key: "backlog" });
    cleanup();

    // A member manages Lists but can't pin.
    renderNavLists({ role: "member", lists: [inbox, backlog] });
    expect(await openBacklogMenu()).toEqual(["Set as task default", "Set as view default"]);
  });

  test("the header's + creates a List and opens it in the view it was given", () => {
    renderNavLists({ lists: [inbox] });
    fireEvent.click(screen.getByRole("button", { name: "Create list" }));
    fireEvent.click(screen.getByRole("button", { name: "Save new List" }));
    expect(mocks.push).toHaveBeenCalledWith("/o/acme/WEB/kanban?list=NEW&groupBy=label", expect.anything());
  });

  // A move into the List a task is already in would still clear its section and parent.
  test.each([
    ["the default List by its ref", "/o/acme/WEB?list=INBOX", 0],
    ["the default List without a param", "/o/acme/WEB", 0],
    ["another List", "/o/acme/WEB?list=SPRINT", 1],
  ])("with %s on screen, a task dropped on the unpinned default List moves it unless it is already there", async (_case, url, moves) => {
    openPage(url);
    renderNavLists({ lists: [], project: { defaultViewList: { type: "list", ref: "INBOX", name: "Inbox" } } });
    const row = screen.getByRole("link", { name: "Inbox" });
    expect(row.getAttribute("aria-current")).toBe(moves ? null : "page");
    const store = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => store.set(type, value),
      getData: (type: string) => store.get(type) ?? "",
      get types() {
        return [...store.keys()];
      },
    } as unknown as DataTransfer;
    setTaskDragPayload(dataTransfer, { projectId: "project_web", taskIds: ["task_1"] } as Parameters<typeof setTaskDragPayload>[1]);
    await act(async () => {
      fireEvent.drop(row.parentElement as HTMLElement, { dataTransfer });
    });
    expect(mocks.moveToList).toHaveBeenCalledTimes(moves);
  });

  test("the temporary icon rail names its rows on focus while the sidebar itself is expanded", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    renderNavLists({ lists: [inbox] });
    cleanup();
    const project = { _id: "project_web", organizationId: "org_1", alias: "WEB", myRole: "member" } as unknown as NavProject;
    render(
      <SidebarProvider>
        <SidebarSplitLayout rail={<NavLists project={project} organizationSlug="acme" />} subpage={null} />
      </SidebarProvider>
    );
    fireEvent.focus(screen.getByRole("link", { name: "Inbox" }));
    expect((await screen.findByRole("tooltip")).textContent).toBe("Inbox");
    vi.unstubAllGlobals();
  });

  test("a viewer's rows are plain links", () => {
    renderNavLists({ role: "viewer", lists: [inbox, backlog] });
    expect(links()).toHaveLength(2);
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  test("shows placeholder rows while Lists load, and nothing without a project", () => {
    renderNavLists({});
    expect(screen.queryByText("Lists")).toBeNull();
    expect(screen.getAllByTestId("nav-item-skeleton")).toHaveLength(2);
    cleanup();
    renderNavLists({ project: null });
    expect(screen.queryByText("Lists")).toBeNull();
  });
});
