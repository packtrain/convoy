/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AutomationSettingsPage } from "./automation-settings-page";

// New file: no test renders the Automation page. Which fields Save sends decides who the Acting user becomes.
const live = vi.hoisted(() => ({ automation: null as unknown, paths: [{ id: "path_1", kind: "repo" }] as { id: string; kind?: string; parentPathId?: string }[] }));
const updateMock = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({
  useQuery: (ref: string, args: unknown) =>
    args === "skip"
      ? undefined
      : ({ project: { _id: "project_1" }, automation: live.automation, agents: [], hasRepository: true, checkouts: [{ repository: "acme/web", checkout: "web" }] } as Record<string, unknown>)[ref],
  useMutation: (ref: string) => (ref === "update" ? updateMock : vi.fn()),
}));
vi.mock("@/convex/_generated/api", () => ({
  api: {
    projects: { core: { getByAlias: "project" } },
    users: { core: { current: "viewer" } },
    agents: { projectAgents: { listByProject: "agents" } },
    automations: { core: { get: "automation", hasConnectedRepository: "hasRepository", checkouts: "checkouts", create: "create", update: "update", remove: "remove" } },
  },
}));
vi.mock("@/lib/routing/current-org-project-context", () => ({ useCurrentOrgProject: () => ({ organizationId: "org_1", organizationSlug: "acme", projectAlias: "WEB" }) }));
vi.mock("@/lib/authz/use-project-permissions", () => ({ useProjectPermissions: () => ({ canUseThreads: true }) }));
vi.mock("@/lib/threads/hooks/use-cli-profiles", () => ({
  useCliProfiles: () => ({ profiles: [{ _id: "profile_1", paths: live.paths }], isLoading: false }),
}));
vi.mock("@/lib/navigation", async (importOriginal) => ({ ...(await importOriginal<object>()), useNavigation: () => ({ push: vi.fn() }) }));
vi.mock("@/components/blocks/thread/stored-thread-composer", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  StoredThreadComposer: () => null,
}));

const composer = { prompt: { displayContent: "Review it." }, profileId: "profile_1", pathId: "path_1", workspace: "worktree", cliType: "claude-code" };
const stored = {
  _id: "auto_1",
  projectId: "project_1",
  name: "Review PRs",
  paused: false,
  runAs: "member",
  trigger: { kind: "pull_request.opened", conditions: [] },
  actions: [{ kind: "start_thread", composer, background: true }],
  actingUser: { _id: "user_1", name: "Alice" },
  canManage: true,
  createdAt: 0,
};

describe("AutomationSettingsPage", () => {
  beforeAll(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
  });
  afterEach(() => {
    cleanup();
    updateMock.mockReset();
  });

  test("a rename sends only the name, though another tab flipped Background thread meanwhile", () => {
    live.automation = stored;
    const { rerender } = render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Review all PRs" } });
    live.automation = { ...stored, actions: [{ ...stored.actions[0], background: false }] };
    rerender(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(updateMock).toHaveBeenCalledWith({ automationId: "auto_1", name: "Review all PRs" });
  });

  test("switching Background thread sends the Action, and not a name another tab changed", () => {
    live.automation = stored;
    const { rerender } = render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.click(screen.getByLabelText("Background thread"));
    live.automation = { ...stored, name: "Renamed elsewhere" };
    rerender(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(updateMock).toHaveBeenCalledWith({ automationId: "auto_1", actions: [{ kind: "start_thread", composer, background: false }] });
  });

  test("a stored worktree path that became a multi-repo folder changes nothing until the user edits the thread", () => {
    live.automation = stored;
    live.paths = [{ id: "path_1" }, { id: "child", kind: "repo", parentPathId: "path_1" }];
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Review all PRs" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(updateMock).toHaveBeenCalledWith({ automationId: "auto_1", name: "Review all PRs" });

    // An edit to the thread itself cannot quietly save it as Work locally.
    cleanup();
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.click(screen.getByLabelText("Background thread"));
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/can no longer hold a worktree/)).toBeTruthy();
    live.paths = [{ id: "path_1", kind: "repo" }];
  });

  test("Background thread links to Watch Tower and the Background threads view, and Run as names the Acting user", () => {
    live.automation = stored;
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.getByRole("link", { name: "Watch Tower" }).getAttribute("href")).toBe("/o/acme/WEB/watch-tower");
    expect(screen.getByRole("link", { name: "Background threads" }).getAttribute("href")).toBe("/o/acme/WEB/threads?sidebar=background");
    expect(screen.getByLabelText("Run as").textContent).toContain("Alice");
  });

  test("the Trigger picker groups and searches Triggers, and a planned one is listed but cannot be picked", () => {
    live.automation = stored;
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.click(screen.getByLabelText("Trigger"));
    expect(screen.getByText("Pull requests")).toBeTruthy();
    expect(screen.getByText("GitHub Issues")).toBeTruthy();
    const planned = screen.getByRole("button", { name: /Issue opened/ }) as HTMLButtonElement;
    expect(planned.disabled).toBe(true);
    expect(planned.textContent).toContain("Soon");

    fireEvent.change(screen.getByPlaceholderText("Search triggers..."), { target: { value: "merged" } });
    expect(screen.queryByRole("button", { name: /Issue opened/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Pull request merged/ })).toBeTruthy();
  });

  test("lists where each repository's pull requests run", () => {
    live.automation = stored;
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.getByText("acme/web").closest("li")?.textContent).toContain("web");
  });
});
