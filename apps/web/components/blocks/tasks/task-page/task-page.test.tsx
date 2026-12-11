/**
 * @vitest-environment jsdom
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { href } from "@/lib/navigation";
import { TaskPage } from "./task-page";

const pushMock = vi.fn();
const replaceMock = vi.fn();
const searchMock = vi.hoisted(() => ({ current: "" }));
const sidebarPropsMock = vi.hoisted(() => vi.fn());
const tasksMock = vi.hoisted(() => ({ current: null as unknown as Record<string, unknown> }));

vi.mock("convex/react", () => ({
  useQuery: (_query: unknown, args: unknown) => (args === "skip" ? undefined : { _id: "project_1", hiddenTaskTableColumns: [] }),
}));
vi.mock("@/lib/auth/hooks", () => ({ useAppConvexAuth: () => ({ isAuthenticated: true }) }));
vi.mock("@/lib/routing/current-org-project-context", () => ({ useCurrentOrgProject: () => ({ organizationId: "org_1" }) }));
vi.mock("@/lib/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/navigation")>()),
  useRouteParams: () => ({ organizationSlug: "acme", projectAlias: "WEB", taskRef: "web-1" }),
  useNavigation: () => ({ push: pushMock, replace: replaceMock, location: { pathname: "/o/acme/WEB/tasks/web-1", search: searchMock.current, hash: "" } }),
}));
vi.mock("@/lib/tasks/hooks/use-tasks", () => ({ useTasks: () => tasksMock.current }));
vi.mock("@/components/blocks/tasks/agent-automation/agent-automation-provider", () => ({
  AgentAutomationProvider: ({ children }: { children: ReactNode }) => <div data-testid="automation">{children}</div>,
}));
vi.mock("@/components/blocks/tasks/task-detail-sidebar", () => ({
  TaskDetailSidebar: (props: Record<string, unknown>) => {
    sidebarPropsMock(props);
    return <div data-testid="task-detail" />;
  },
  TaskDescriptionEditorLoadingSkeleton: () => <div />,
}));

const task = { _id: "task_1", clientId: "client_1", refId: "WEB-1", name: "Ship it", parentId: null, isArchived: false, list: { type: "list", id: "list_1", ref: "NOW", name: "Now", isArchived: false } };
const subtask = { _id: "task_2", clientId: "client_2", refId: "WEB-2", name: "Part", parentId: "task_1", isArchived: false, list: null };

function setTasks(rows: unknown[], overrides: Record<string, unknown> = {}) {
  tasksMock.current = {
    tasks: rows,
    isLoading: false,
    deleteTask: vi.fn().mockResolvedValue(["task_1"]),
    bulkArchive: vi.fn().mockResolvedValue([]),
    bulkDelete: vi.fn().mockResolvedValue([]),
    restoreTask: vi.fn(),
    bulkUnarchive: vi.fn(),
    inputRefs: { current: null },
    focusInput: vi.fn(),
    ...overrides,
  };
}

function sidebarProps() {
  return sidebarPropsMock.mock.lastCall?.[0] as {
    layout: string;
    selectedArtifactId: string | null;
    onOpenSubtask: (clientId: string) => void;
    getTaskHref: (task: { refId: string }) => Parameters<typeof href>[0];
    taskOperations: { deleteTask: (id: string) => void };
  };
}

describe("TaskPage", () => {
  beforeEach(() => {
    searchMock.current = "";
    setTasks([task, subtask]);
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test("renders the task in page layout inside the automation provider, with ?artifact= and subtask links", () => {
    searchMock.current = "?artifact=artifact_1";
    render(<TaskPage />);

    // Delegating from the page must reach the automation flow (docs/specs/agent-automation.md).
    expect(screen.getByTestId("automation").contains(screen.getByTestId("task-detail"))).toBe(true);
    expect(sidebarProps()).toMatchObject({ layout: "page", selectedArtifactId: "artifact_1" });
    act(() => sidebarProps().onOpenSubtask("client_2"));
    expect(href(pushMock.mock.lastCall?.[0])).toBe("/o/acme/WEB/tasks/WEB-2");
    // Cards and the Parent row are real links (Mod-click, copy link address).
    expect(href(sidebarProps().getTaskHref(subtask))).toBe("/o/acme/WEB/tasks/WEB-2");
    expect(document.title).toBe("WEB-1 Ship it · Convoy");
  });

  test("shows Task not found once loaded without the task", () => {
    setTasks([]);
    render(<TaskPage />);

    expect(screen.getByRole("heading", { name: "Task WEB-1 not found" })).toBeTruthy();
  });

  test("deleting the page's own task replaces it with its List and never flashes not found", () => {
    const { rerender } = render(<TaskPage />);

    act(() => sidebarProps().taskOperations.deleteTask("task_1"));
    // The optimistic update drops the row before the List route commits.
    setTasks([subtask]);
    rerender(<TaskPage />);

    expect(href(replaceMock.mock.lastCall?.[0])).toBe("/o/acme/WEB?list=NOW");
    expect(pushMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: /not found/ })).toBeNull();
    expect(screen.getByLabelText("Loading task")).toBeTruthy();
  });
});
