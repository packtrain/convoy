/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "@/convex/_generated/api";
import { SidebarProvider } from "@/components/ui/sidebar";
import { ProjectRole } from "@/lib/authz/roles";
import type { NavProject } from "@/lib/routing/use-current-project";
import { RESOURCE_DRAG_MIME, setResourceDragPayload } from "@/lib/tasks/resource-drag";
import { toast } from "@/lib/toast";
import { NavFooter } from "./nav-footer";
import { NavMain } from "./nav-main";

const mocks = vi.hoisted(() => ({ pathname: "/o/acme/WEB", pins: undefined as unknown, unpin: vi.fn(async () => null) }));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useParams: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("convex/react", () => ({
  useQuery: (query: FunctionReference<"query">) =>
    getFunctionName(query) === getFunctionName(api.artifacts.artifacts.listPinnedArtifactsForOrganization) ? mocks.pins : undefined,
  useMutation: (mutation: FunctionReference<"mutation">) =>
    getFunctionName(mutation) === getFunctionName(api.artifacts.artifacts.unpinArtifact) ? mocks.unpin : vi.fn(),
  useConvex: () => ({ query: async () => [] }),
}));

const onAddTask = vi.fn();

function renderNavMain(project: Record<string, unknown> | null | undefined, expanded = true) {
  cleanup();
  const navProject = project && ({ _id: "project_web", organizationId: "org_1", alias: "WEB", name: "Website", isArchived: false, ...project } as unknown as NavProject);
  return render(
    <SidebarProvider defaultOpen={expanded}>
      <NavMain project={navProject} organizationSlug="acme" onAddTask={onAddTask} />
    </SidebarProvider>
  );
}

function openPage(pathname: string) {
  mocks.pathname = pathname;
  window.history.replaceState(null, "", pathname);
}

const links = () => screen.queryAllByRole("link").map((link) => [link.getAttribute("aria-label") ?? link.textContent, link.getAttribute("href")]);

beforeEach(() => {
  openPage("/o/acme/WEB");
  mocks.pins = [];
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("NavMain", () => {
  test("Invite members opens the project's Members settings, for people who can add them", () => {
    openPage("/o/acme/WEB/settings/members");
    renderNavMain({ myRole: ProjectRole.PROJECT_ADMIN });
    expect(links().slice(-3)).toEqual([
      ["Settings", "/o/acme/WEB/settings/general"],
      ["Automations", "/o/acme/WEB/settings/automations"],
      ["Invite members", "/o/acme/WEB/settings/members"],
    ]);
    const row = screen.getByRole("link", { name: "Settings" }).closest("li");
    for (const name of ["Automations", "Invite members"]) {
      const shortcut = screen.getByRole("link", { name });
      expect(shortcut.closest("li")).toBe(row);
      expect(shortcut.textContent).toBe("");
    }
    // It is a shortcut into Settings, so Settings keeps the highlight.
    expect(screen.getByRole("link", { current: "page" }).textContent).toBe("Settings");

    renderNavMain({ myRole: ProjectRole.PROJECT_ADMIN }, false);
    expect(links().map(([label]) => label)).toEqual(["Watch Tower", "Threads", "Artifacts", "Settings"]);

    renderNavMain({ myRole: "member" });
    expect(links().slice(-2).map(([label]) => label)).toEqual(["Settings", "Automations"]);
  });

  test("lists the project's pages, with Developer pages only where they are set up", () => {
    renderNavMain({ myRole: "member", hasActiveRepository: true, showIssues: true });
    expect(links()).toEqual([
      ["Watch Tower", "/o/acme/WEB/watch-tower"],
      ["Threads", "/o/acme/WEB/threads"],
      ["Artifacts", "/o/acme/WEB/artifacts"],
      ["Settings", "/o/acme/WEB/settings/general"],
      ["Automations", "/o/acme/WEB/settings/automations"],
      ["Pull Requests", "/o/acme/WEB/pull-requests"],
      ["Issues", "/o/acme/WEB/issues"],
    ]);

    renderNavMain({ myRole: "member" });
    expect(screen.queryByText("Developer")).toBeNull();
    expect(screen.queryByText("Project")).toBeNull();
  });

  test("a viewer gets the pages they can read, and no Add task", () => {
    renderNavMain({ myRole: "viewer", hasActiveRepository: true });
    expect(links().map(([label]) => label)).toEqual(["Artifacts", "Settings", "Pull Requests"]);
    expect(screen.queryByRole("button", { name: "Add task" })).toBeNull();
  });

  // An archived project keeps it (docs/specs/project-archive.md).
  test.each([false, true])("Add task targets this project (archived: %s)", (isArchived) => {
    renderNavMain({ myRole: "member", isArchived });
    fireEvent.click(screen.getByRole("button", { name: "Add task" }));
    expect(onAddTask).toHaveBeenCalledExactlyOnceWith({ projectAlias: "WEB" });
  });

  test("shows placeholder rows while the project loads, and nothing without one", () => {
    renderNavMain(undefined);
    expect(screen.getAllByTestId("nav-item-skeleton")).toHaveLength(5);
    renderNavMain(null);
    expect(screen.queryAllByTestId("nav-item-skeleton")).toHaveLength(0);
    expect(links()).toEqual([]);
  });

  test("only the open page of this project is current", () => {
    openPage("/o/acme/WEB/threads/thread_1");
    renderNavMain({ myRole: "member" });
    expect(screen.getByRole("link", { current: "page" }).textContent).toBe("Threads");

    openPage("/o/acme/OPS/threads");
    renderNavMain({ myRole: "member" });
    expect(screen.queryByRole("link", { current: "page" })).toBeNull();
  });

  // docs/specs/project-artifacts.md#moving
  test.each([["member", true], ["viewer", false]] as const)("a task artifact dropped on Artifacts by a %s asks to move it: %s", (myRole, asks) => {
    renderNavMain({ myRole });
    const store = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => store.set(type, value),
      getData: (type: string) => store.get(type) ?? "",
      get types() {
        return [...store.keys()];
      },
    } as unknown as DataTransfer;
    setResourceDragPayload(dataTransfer, { kind: "artifact", projectId: "project_web" as NavProject["_id"], resourceId: "artifact_1", taskId: "task_1", taskRef: "WEB-1", name: "Plan" });
    const item = screen.getByRole("link", { name: "Artifacts" }).parentElement as HTMLElement;
    fireEvent.dragOver(item, { dataTransfer });
    fireEvent.drop(item, { dataTransfer });

    expect(Boolean(screen.queryByText('Move "Plan" to the workspace?'))).toBe(asks);
  });

  // docs/specs/project-artifacts.md#pins
  test("pinned artifacts sit under Artifacts, unpin and drag for members only, and are current on their page", async () => {
    openPage("/o/acme/WEB/artifacts/artifact_1");

    // While pins load, Artifacts isn't highlighted first only to hand it to the pinned row.
    mocks.pins = undefined;
    renderNavMain({ myRole: "member" });
    expect(screen.queryByRole("link", { current: "page" })).toBeNull();

    mocks.pins = [
      { projectId: "project_web", artifacts: [{ _id: "artifact_1", name: "Runbook", contentType: "markdown" }] },
      { projectId: "project_ops", artifacts: [{ _id: "artifact_2", name: "Other project", contentType: "markdown" }] },
    ];
    renderNavMain({ myRole: "viewer" });
    expect(screen.getByRole("link", { name: "Runbook" }).getAttribute("draggable")).toBeNull();
    expect(screen.queryByRole("button", { name: "Unpin Runbook from sidebar" })).toBeNull();

    renderNavMain({ myRole: "member" });
    expect(links().slice(2, 4)).toEqual([["Artifacts", "/o/acme/WEB/artifacts"], ["Runbook", "/o/acme/WEB/artifacts/artifact_1"]]);
    const runbook = screen.getByRole("link", { name: "Runbook" });
    expect(screen.getByRole("link", { current: "page" })).toBe(runbook);
    // The drag says it's pinned, so the move dialog can say it leaves the sidebar.
    const written = new Map<string, string>();
    fireEvent.dragStart(runbook, { dataTransfer: { setData: (type: string, value: string) => written.set(type, value), effectAllowed: "" } });
    expect(JSON.parse(written.get(RESOURCE_DRAG_MIME) ?? "{}").isPinned).toBe(true);

    const success = vi.spyOn(toast, "success");
    fireEvent.click(screen.getByRole("button", { name: "Unpin Runbook from sidebar" }));
    expect(mocks.unpin).toHaveBeenCalledWith({ artifactId: "artifact_1" });
    // The pin is team-wide, so a one-click unpin says so.
    await waitFor(() => expect(success).toHaveBeenCalledWith("Unpinned from the sidebar for everyone in the workspace"));
  });
});

describe("NavFooter", () => {
  const renderNavFooter = (myRole: string) => {
    cleanup();
    const project = { _id: "project_web", organizationId: "org_1", alias: "WEB", name: "Website", isArchived: false, myRole } as unknown as NavProject;
    render(
      <SidebarProvider>
        <NavFooter project={project} organizationSlug="acme" notificationsActive={false} onToggleNotifications={vi.fn()} />
      </SidebarProvider>
    );
  };

  test("the mobile menu leaves Automations and invites to Settings, which is highlighted for both", () => {
    openPage("/o/acme/WEB/settings/automations");
    renderNavFooter(ProjectRole.PROJECT_ADMIN);
    expect(links()).toEqual([["Settings", "/o/acme/WEB/settings/general"]]);
    expect(screen.getByRole("link", { current: "page" }).textContent).toBe("Settings");
  });
});
