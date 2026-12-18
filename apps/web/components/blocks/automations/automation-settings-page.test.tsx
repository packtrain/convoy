/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TRIGGER_CATALOG } from "@/convex/lib/contracts/automations";
import { AutomationSettingsPage } from "./automation-settings-page";

// New file: no test renders the Automation page. Which fields Save sends decides who the Acting user becomes.
const live = vi.hoisted(() => ({ automation: null as unknown, paths: [{ id: "path_1", kind: "repo" }] as { id: string; kind?: string; parentPathId?: string }[] }));
const updateMock = vi.hoisted(() => vi.fn());
const setPausedMock = vi.hoisted(() => vi.fn());
const runs = vi.hoisted(() => ({ results: [] as unknown[] }));
const reads = vi.hoisted(() => ({ failOptions: false, failRepositories: false, taskOptions: "ok" as "ok" | "pending" | "failed" }));
const convexClient = vi.hoisted(() => ({
  query: async (ref: string) => {
    if (ref === "repositories") {
      if (reads.failRepositories) throw new Error("Too many bytes read");
      return [{ id: "repo_1", name: "acme/web" }];
    }
    if (ref === "taskConditionOptions" && reads.taskOptions === "pending") return new Promise(() => {});
    if (ref === "taskConditionOptions" && reads.taskOptions === "failed") throw new Error("Too many bytes read");
    if (ref === "taskConditionOptions") return { lists: [{ key: "list:now", ref: "NOW", name: "Now" }], labels: [{ id: "label_1", name: "UI", color: "#00f" }] };
    if (reads.failOptions) throw new Error("Too many bytes read");
    return { targetBranches: ["main", "release"], labels: ["bug"], authors: ["octocat"] };
  },
}));
const toastMock = vi.hoisted(() => vi.fn());
const mobile = vi.hoisted(() => ({ on: false }));
vi.mock("@/hooks/browser/use-mobile", () => ({ useIsMobile: () => mobile.on, isDesktopViewport: () => !mobile.on }));
vi.mock("@/lib/errors", () => ({ showConvexErrorToast: toastMock }));
vi.mock("convex/react", () => ({
  useConvex: () => convexClient,
  usePaginatedQuery: () => ({ results: runs.results, status: "Exhausted", loadMore: vi.fn() }),
  useQuery: (ref: string, args: unknown) =>
    args === "skip"
      ? undefined
      : ({ project: { _id: "project_1" }, automation: live.automation, agents: [], hasRepository: true, checkouts: [{ repository: "acme/web", checkout: "web" }] } as Record<string, unknown>)[ref],
  useMutation: (ref: string) => (ref === "update" ? updateMock : ref === "setPaused" ? setPausedMock : vi.fn()),
}));
vi.mock("@/convex/_generated/api", () => ({
  api: {
    projects: { core: { getByAlias: "project" } },
    users: { core: { current: "viewer" } },
    agents: { projectAgents: { listByProject: "agents" } },
    automations: {
      core: {
        get: "automation",
        hasConnectedRepository: "hasRepository",
        checkouts: "checkouts",
        create: "create",
        update: "update",
        remove: "remove",
        setPaused: "setPaused",
        conditionOptions: "conditionOptions",
        taskConditionOptions: "taskConditionOptions",
        repositories: "repositories",
        runs: "runs",
      },
    },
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

// jsdom closes a vaul drawer without its exit lifecycle, which restores aria-hidden.
const restoreAriaHidden = () =>
  document.querySelectorAll("[data-aria-hidden]").forEach((node) => {
    node.removeAttribute("aria-hidden");
    node.removeAttribute("data-aria-hidden");
  });

describe("AutomationSettingsPage", () => {
  beforeAll(() => {
    // Radix Select uses pointer capture and scrollIntoView, which jsdom lacks.
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.scrollIntoView ??= () => {};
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
    setPausedMock.mockReset();
    toastMock.mockReset();
    mobile.on = false;
    restoreAriaHidden();
    runs.results = [];
    reads.failOptions = false;
    reads.failRepositories = false;
    reads.taskOptions = "ok";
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

  // The picker test above uses an edited prompt; this one needs a stored row with the default prompt.
  test("picking another Trigger swaps in its default prompt while the prompt is unedited, and keeps an edited one", () => {
    live.automation = { ...stored, actions: [{ ...stored.actions[0], composer: { ...composer, prompt: { displayContent: TRIGGER_CATALOG["pull_request.opened"].prompt } } }] };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    const pick = (label: string) => {
      fireEvent.click(screen.getByLabelText("Trigger"));
      fireEvent.click(screen.getByRole("button", { name: new RegExp(label) }));
    };
    pick("Pull request merged");
    expect(screen.getByText("When a pull request is merged, start a thread.")).toBeTruthy();
    // The swap alone is no Action edit: the server swaps against the stored row, so another tab's newer Action stays.
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(updateMock).toHaveBeenCalledWith({ automationId: "auto_1", trigger: { kind: "pull_request.merged", conditions: [] } });
    cleanup();
    updateMock.mockReset();

    live.automation = stored;
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    pick("Pull request closed");
    expect(screen.getByText("When a pull request is closed without merging, start a thread.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(updateMock).toHaveBeenCalledWith({ automationId: "auto_1", trigger: { kind: "pull_request.closed", conditions: [] } });
  });

  test("lists where each repository's pull requests run", () => {
    live.automation = stored;
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.getByText("acme/web").closest("li")?.textContent).toContain("web");
  });

  // Closest: "conditions picked from the options…", whose pull request fields take typed names; a task's are picked only.
  test("a task Trigger picks statuses and Lists, reads the statuses in its description, and lists no checkouts", async () => {
    live.automation = { ...stored, trigger: { kind: "task.status_changed", conditions: [] } };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.getByText("Every task sets it off.")).toBeTruthy();
    expect(screen.queryByText("Runs in")).toBeNull();
    const addCondition = async (field: string) => {
      fireEvent.pointerDown(screen.getByRole("button", { name: "Add condition" }), { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole("menuitem", { name: field }));
    };
    await addCondition("New status");
    await waitFor(() => expect(document.activeElement?.textContent).toContain("Add condition"));
    fireEvent.click(screen.getByLabelText("New status values"));
    const search = await screen.findByPlaceholderText("Search new status...");
    fireEvent.change(search, { target: { value: "Doing" } });
    // Convoy's own values are picked, never typed.
    expect(screen.queryByRole("button", { name: /Use .Doing./ })).toBeNull();
    fireEvent.change(search, { target: { value: "review" } });
    fireEvent.click(await screen.findByRole("button", { name: "In Review" }));
    fireEvent.keyDown(search, { key: "Escape" });
    await addCondition("List");
    fireEvent.click(screen.getByLabelText("List values"));
    fireEvent.click(await screen.findByRole("button", { name: "Now" }));
    await waitFor(() => expect(screen.getByText(/When a task's status changes to In Review and 1 more condition passes, start a thread/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(updateMock).toHaveBeenCalledWith({
      automationId: "auto_1",
      trigger: {
        kind: "task.status_changed",
        conditions: [
          { field: "new_status", operator: "any_of", values: ["In Review"] },
          { field: "list", operator: "any_of", values: ["list:now"] },
        ],
      },
    });
  });

  test("a stored List condition reads Loading while the Lists load, Unknown after a failed read, and Archived or deleted when the read worked", async () => {
    const withList = (values: string[]) => ({ ...stored, trigger: { kind: "task.created", conditions: [{ field: "list", operator: "any_of", values }] } });
    const shows = async (state: typeof reads.taskOptions, text: string) => {
      reads.taskOptions = state;
      live.automation = withList(["list:gone"]);
      render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
      await waitFor(() => expect(screen.getByLabelText("List values").textContent).toBe(text));
      cleanup();
    };
    await shows("pending", "Loading…");
    await shows("failed", "Unknown List");
    await shows("ok", "Archived or deleted List");
  });

  test("conditions picked from the options, or typed, save as the Trigger; a condition with no value keeps Save off", async () => {
    live.automation = stored;
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    const addCondition = async (field: string) => {
      fireEvent.pointerDown(screen.getByRole("button", { name: "Add condition" }), { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole("menuitem", { name: field }));
    };
    expect(screen.getByText("No conditions")).toBeTruthy();
    await addCondition("Target branch");
    expect(screen.queryByText("No conditions")).toBeNull();
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(screen.getByText(/Pick a value for each condition/)).toBeTruthy();

    await addCondition("Title");
    fireEvent.change(screen.getByLabelText("Title contains"), { target: { value: "login" } });
    // The menu hands focus back to its button after it closes; a popover opened before that would see focus leave it.
    await waitFor(() => expect(document.activeElement?.textContent).toContain("Add condition"));
    fireEvent.click(screen.getByLabelText("Target branch values"));
    // A name no stored pull request uses yet is typed; Enter takes it.
    const search = await screen.findByPlaceholderText("Search target branch...");
    fireEvent.change(search, { target: { value: "hotfix" } });
    expect(screen.getByRole("button", { name: /Use .hotfix./ })).toBeTruthy();
    fireEvent.keyDown(search, { key: "Enter" });
    fireEvent.click(await screen.findByRole("button", { name: "release" }));
    // The page's description follows the form.
    await waitFor(() => expect(screen.getByText(/When a pull request opens into hotfix or release and 1 more condition passes, start a thread/)).toBeTruthy());

    fireEvent.click(save);
    expect(updateMock).toHaveBeenCalledWith({
      automationId: "auto_1",
      trigger: {
        kind: "pull_request.opened",
        conditions: [
          { field: "target_branch", operator: "any_of", values: ["hotfix", "release"] },
          { field: "title", operator: "contains", values: ["login"] },
        ],
      },
    });
  });

  test("a run limit pause shows the warning with Resume, and the runs list links only the viewer's threads", () => {
    live.automation = { ...stored, paused: true, pauseReason: "run_limit", runWindow: { startedAt: 0, count: 2 } };
    runs.results = [
      { _id: "run_2", at: Date.now(), about: { kind: "pull_request", id: "pr_2" }, aboutLabel: "acme/web#5 PR 5", outcome: "skipped", reason: "run_limit" },
      { _id: "run_1", at: Date.now(), about: { kind: "pull_request", id: "pr_1" }, aboutLabel: "acme/web#4 PR 4", outcome: "ran", threadId: "thread_1" },
      { _id: "run_0", at: Date.now(), about: { kind: "pull_request", id: "pr_0" }, aboutLabel: "acme/web#3 PR 3", outcome: "ran" },
    ];
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.getByRole("alert").textContent).toContain("Paused after 2 runs in an hour");
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(setPausedMock).toHaveBeenCalledWith({ automationId: "auto_1", paused: false });
    expect(screen.getByText("acme/web#5 PR 5").closest("li")?.textContent).toContain("Runs per hour reached");
    expect(screen.getAllByRole("link", { name: "Open thread" }).map((link) => link.getAttribute("href"))).toEqual(["/o/acme/WEB/threads/thread_1"]);
  });

  test("a repository condition reads its name, and the description follows; a failed option read leaves typed values working", async () => {
    reads.failOptions = true;
    live.automation = {
      ...stored,
      trigger: {
        kind: "pull_request.opened",
        conditions: [
          { field: "target_branch", operator: "any_of", values: ["main"] },
          { field: "repository", operator: "any_of", values: ["repo_1", "repo_gone"] },
        ],
      },
    };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    // Repository first, whichever was added first.
    await waitFor(() => expect(screen.getByText("When a pull request opens in acme/web or a disconnected repository into main, start a thread.")).toBeTruthy());
    expect(screen.getByLabelText("Repository values").textContent).toBe("acme/web, Disconnected repository");
    await waitFor(() => expect(toastMock).toHaveBeenCalledWith(expect.any(Error), "Could not load the condition values"));
    fireEvent.click(screen.getByLabelText("Target branch values"));
    fireEvent.change(await screen.findByPlaceholderText("Search target branch..."), { target: { value: "release" } });
    expect(screen.getByRole("button", { name: /Use .release./ })).toBeTruthy();
  });

  test("a failed repository read calls no stored repository disconnected", async () => {
    reads.failRepositories = true;
    live.automation = { ...stored, trigger: { kind: "pull_request.opened", conditions: [{ field: "repository", operator: "any_of", values: ["repo_1"] }] } };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    await waitFor(() => expect(screen.getByLabelText("Repository values").textContent).toBe("Unknown repository"));
    expect(screen.getByText("When a pull request opens and 1 more condition passes, start a thread.")).toBeTruthy();
    expect(toastMock).toHaveBeenCalledWith(expect.any(Error), "Could not load the connected repositories");
  });

  test("a stored branch and a suggestion that differ only in case are one pick", async () => {
    live.automation = { ...stored, trigger: { kind: "pull_request.opened", conditions: [{ field: "target_branch", operator: "any_of", values: ["Main"] }] } };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.click(screen.getByLabelText("Target branch values"));
    await screen.findByRole("button", { name: "release" });
    expect(screen.getAllByRole("button", { name: /^main$/i }).map((button) => [button.textContent, button.getAttribute("data-checked")])).toEqual([["Main", "true"]]);
  });

  test("a branch switched to Starts with keeps its first pick as the text, and the description says so", async () => {
    // Closest: the case test above, which stays on Is.
    live.automation = { ...stored, trigger: { kind: "pull_request.opened", conditions: [{ field: "target_branch", operator: "any_of", values: ["release/", "main"] }] } };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    const operator = screen.getByRole("combobox", { name: "Target branch operator" });
    expect(operator.textContent).toBe("Is");
    fireEvent.keyDown(operator, { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Starts with" }));
    expect((screen.getByLabelText("Target branch starts with") as HTMLInputElement).value).toBe("release/");
    expect(screen.getByText("When a pull request opens into a branch starting with release/, start a thread.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(updateMock).toHaveBeenCalledWith({
      automationId: "auto_1",
      trigger: { kind: "pull_request.opened", conditions: [{ field: "target_branch", operator: "starts_with", values: ["release/"] }] },
    });
  });

  describe("on mobile", () => {
    // Closest: the conditions and Starts with tests above, which drive the desktop menus.
    const drawer = () => document.querySelector('[data-slot="drawer-content"]');
    const withBranch = { ...stored, trigger: { kind: "pull_request.opened", conditions: [{ field: "target_branch", operator: "any_of", values: ["main"] }] } };

    test.each([
      ["Trigger", () => screen.getByLabelText("Trigger")],
      ["Add condition", () => screen.getByRole("button", { name: "Add condition" })],
      ["the operator", () => screen.getByRole("combobox", { name: "Target branch operator" })],
      ["the values", () => screen.getByLabelText("Target branch values")],
      ["Action", () => screen.getByLabelText("Action")],
      ["Run as", () => screen.getByLabelText("Run as")],
    ])("%s opens a bottom drawer, not a dropdown", (_, opener) => {
      mobile.on = true;
      live.automation = withBranch;
      render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
      fireEvent.click(opener());
      expect(drawer()?.getAttribute("data-vaul-drawer-direction")).toBe("bottom");
      expect(document.querySelector('[role="listbox"], [role="menu"], [data-slot="popover-content"]')).toBeNull();
    });

    test("a condition added and an operator picked in the drawers save", async () => {
      mobile.on = true;
      live.automation = withBranch;
      render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
      fireEvent.click(screen.getByRole("combobox", { name: "Target branch operator" }));
      fireEvent.click(screen.getByRole("radio", { name: "Starts with" }));
      await waitFor(() => expect(drawer()?.getAttribute("data-state")).not.toBe("open"));
      restoreAriaHidden();
      expect((screen.getByLabelText("Target branch starts with") as HTMLInputElement).value).toBe("main");
      fireEvent.click(screen.getByRole("button", { name: "Add condition" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Title" }));
      await waitFor(() => expect(drawer()?.getAttribute("data-state")).not.toBe("open"));
      restoreAriaHidden();
      fireEvent.change(screen.getByLabelText("Title contains"), { target: { value: "login" } });
      // The closing drawer still hides its siblings in jsdom.
      fireEvent.click(screen.getByRole("button", { name: "Save", hidden: true }));
      expect(updateMock).toHaveBeenCalledWith({
        automationId: "auto_1",
        trigger: {
          kind: "pull_request.opened",
          conditions: [
            { field: "target_branch", operator: "starts_with", values: ["main"] },
            { field: "title", operator: "contains", values: ["login"] },
          ],
        },
      });
    });
  });
});
