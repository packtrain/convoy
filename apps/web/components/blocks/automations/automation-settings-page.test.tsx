/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { startTransition, useState } from "react";
import type { Editor } from "@tiptap/core";
import { TRIGGER_CATALOG } from "@/convex/lib/contracts/automations";
import { DEV_SETTINGS } from "@/lib/dev-mode/constants";
import { automationProblem } from "./automation-catalog";
import { AutomationSettingsPage } from "./automation-settings-page";

// New file: no test renders the Automation page. Which fields Save sends decides who the Acting user becomes.
const live = vi.hoisted(() => ({ canUseThreads: true, canEditProject: true, workspace: null as unknown, automation: null as unknown, paths: [{ id: "path_1", kind: "repo" }] as { id: string; kind?: string; parentPathId?: string }[] }));
const updateMock = vi.hoisted(() => vi.fn());
const createMock = vi.hoisted(() => vi.fn());
const setPausedMock = vi.hoisted(() => vi.fn());
const confirmMock = vi.hoisted(() => vi.fn());
const integrations = vi.hoisted(() => ({ list: null as unknown, settings: { accounts: [] as unknown[] }, tools: vi.fn() }));
const events = vi.hoisted(() => ({ list: vi.fn(async (): Promise<unknown> => []), choices: vi.fn(), names: vi.fn(async (): Promise<string[]> => []), usage: null as unknown }));
const runs = vi.hoisted(() => ({ results: [] as unknown[], status: "Exhausted" }));
const reads = vi.hoisted(() => ({ failOptions: false, failRepositories: false, taskOptions: "ok" as "ok" | "pending" | "failed" }));
const convexClient = vi.hoisted(() => ({
  query: async (ref: string) => {
    if (ref === "repositories") {
      if (reads.failRepositories) throw new Error("Too many bytes read");
      return [{ id: "repo_1", name: "acme/web" }];
    }
    if (ref === "taskConditionOptions" && reads.taskOptions === "pending") return new Promise(() => {});
    if (ref === "taskConditionOptions" && reads.taskOptions === "failed") throw new Error("Too many bytes read");
    if (ref === "taskConditionOptions") return { lists: [{ key: "list:now", ref: "NOW", name: "Now", color: "rgb(1, 2, 3)" }, { key: "system:backlog", ref: "BACKLOG", name: "Backlog" }], labels: [{ id: "label_1", name: "UI", color: "#00f" }] };
    if (ref === "issueConditionOptions") return { targetBranches: [], labels: ["bug", "convoy"], authors: ["octocat"] };
    if (reads.failOptions) throw new Error("Too many bytes read");
    return { targetBranches: ["main", "release"], labels: ["bug"], authors: ["octocat"] };
  },
}));
const toastMock = vi.hoisted(() => vi.fn());
const mobile = vi.hoisted(() => ({ on: false }));
vi.mock("@/hooks/browser/use-mobile", () => ({ useIsMobile: () => mobile.on, isDesktopViewport: () => !mobile.on }));
vi.mock("@/lib/errors", () => ({ showConvexErrorToast: toastMock, getMutationErrorMessage: (_: unknown, fallback: string) => fallback }));
vi.mock("convex/react", () => ({
  useConvex: () => convexClient,
  usePaginatedQuery: () => ({ results: runs.results, status: runs.status, loadMore: vi.fn() }),
  useQuery: (ref: string, args: unknown) =>
    args === "skip"
      ? undefined
      : ({ project: { _id: "project_1" }, automation: live.automation, agents: [], hasRepository: true, guidePrompt: "Project rules.", projectWorkspace: live.workspace, toolList: integrations.list, connections: integrations.settings, eventUsage: events.usage, checkouts: [{ repository: "acme/web", checkout: "web" }], viewer: { _id: "user_2", name: "Bob" } } as Record<string, unknown>)[ref],
  useMutation: (ref: string) => (ref === "update" ? updateMock : ref === "create" ? createMock : ref === "setPaused" ? setPausedMock : ref === "confirmTools" ? confirmMock : vi.fn()),
  useAction: (ref: string) => (ref === "events" ? events.list : ref === "eventChoices" ? events.choices : ref === "fieldNames" ? events.names : integrations.tools),
}));
vi.mock("@/convex/_generated/api", () => ({
  api: {
    projects: { core: { getByAlias: "project" } },
    users: { core: { current: "viewer" } },
    integrations: {
      github: { guides: { getPrompt: "guidePrompt" } },
      automationTools: { get: "toolList" },
      connectors: { settings: "connections" },
      tools: { list: "tools" },
      events: { list: "events", choices: "eventChoices", fieldNames: "fieldNames", usage: "eventUsage" },
    },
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
        confirmTools: "confirmTools",
        conditionOptions: "conditionOptions",
        issueConditionOptions: "issueConditionOptions",
        taskConditionOptions: "taskConditionOptions",
        repositories: "repositories",
        runs: "runs",
        projectWorkspace: "projectWorkspace",
        retryProjectWorkspace: "retryProjectWorkspace",
      },
    },
  },
}));
vi.mock("@/lib/routing/current-org-project-context", () => ({ useCurrentOrgProject: () => ({ organizationId: "org_1", organizationSlug: "acme", projectAlias: "WEB" }) }));
vi.mock("@/lib/authz/use-project-permissions", () => ({ useProjectPermissions: () => ({ canUseThreads: live.canUseThreads, canEditProject: live.canEditProject }) }));
vi.mock("@/lib/threads/hooks/use-cli-profiles", () => ({
  useCliProfiles: () => ({ profiles: [{ _id: "profile_1", paths: live.paths }], isLoading: false }),
}));
// The real navigation, so a tab is in the address.
const pushMock = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: pushMock, replace: vi.fn() }), usePathname: () => "/o/acme/WEB/settings/automations/auto_1" }));
vi.mock("@/components/blocks/thread/stored-thread-composer", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  StoredThreadComposer: function StoredThreadComposer({ value, onChange, promptReplacement, seedKey, variables }: { variables?: object | null; value: { text: string }; onChange: (next: object) => void; promptReplacement?: React.ReactNode; seedKey: string }) {
    // The real editor reads its content again only when the key changes.
    const [mounted, setMounted] = useState({ seedKey, text: value.text });
    if (mounted.seedKey !== seedKey) setMounted({ seedKey, text: value.text });
    return (
    <div>
      {promptReplacement ?? <div data-testid="composer-prompt">{value.text}</div>}
      <div data-testid="composer-mounted">{mounted.text}</div>
      {variables ? <div data-testid="composer-variables" /> : null}
      <button type="button" onClick={() => onChange({ ...value, text: "Edited prompt" })}>
        Edit the prompt
      </button>
      <button type="button" onClick={() => onChange({ ...value, profileId: "profile_1", pathId: "folder_1" })}>
        Pick the folder
      </button>
    </div>
    );
  },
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

const PAGE = "/o/acme/WEB/settings/automations/auto_1";
const address = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;
// Radix picks a tab on the press, not on the click.
const pickTab = (name: string) => fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });

/** Save names the problem and sends nothing (errors wait for a Save attempt). */
async function expectRefused(problem: string) {
  const sent = updateMock.mock.calls.length;
  // A Save still in flight keeps the button off.
  await waitFor(() => expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(screen.getByText(problem)).toBeTruthy();
  expect(updateMock).toHaveBeenCalledTimes(sent);
}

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
    window.history.replaceState(null, "", PAGE);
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
    createMock.mockReset();
    setPausedMock.mockReset();
    toastMock.mockReset();
    mobile.on = false;
    restoreAriaHidden();
    window.history.replaceState(null, "", PAGE);
    runs.results = [];
    runs.status = "Exhausted";
    reads.failOptions = false;
    reads.failRepositories = false;
    reads.taskOptions = "ok";
    live.canUseThreads = true;
    live.canEditProject = true;
    live.workspace = null;
  });

  test("a rename sends only the name, though another tab flipped Background thread meanwhile", () => {
    live.automation = stored;
    const { rerender } = render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Review all PRs" } });
    // The other tab is still this page, so nothing asks and the edit waits.
    const field = screen.getByLabelText("Name") as HTMLInputElement;
    pickTab("Runs");
    fireEvent.click(screen.getByRole("tab", { name: "Runs" }));
    expect(screen.queryByText("Unsaved changes")).toBeNull();
    expect(address()).toBe(`${PAGE}?tab=runs`);
    for (const name of ["Save", "Delete"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByRole("link", { name: "Cancel" })).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Automations" }));
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    pickTab("Edit");
    expect(address()).toBe(PAGE);
    // The same field: a form that came back would have lost what its parts hold themselves, such as an open editor.
    expect([screen.getByLabelText("Name"), field.value]).toEqual([field, "Review all PRs"]);
    // Leaving with an unsaved edit asks first, as the Workflows and Agents editors do (UXR OS-2801 #3).
    fireEvent.click(screen.getByRole("link", { name: "Automations" }));
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    live.automation = { ...stored, actions: [{ ...stored.actions[0], background: false }] };
    rerender(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(updateMock).toHaveBeenCalledWith({ automationId: "auto_1", name: "Review all PRs" });
  });

  // Closest: the rename test above, which edits a saved row; none renders New, whose fields all start empty.
  // The blank New test needs an empty name. Templates open populated, unsaved rules.
  test.each([
    ["pr-guide", "Write a PR Guide", "When a pull request opens, generate a PR Guide."],
    ["issue-task", "Issue to task", "When an issue opens, create a task."],
    ["debug-checks", "Debug failures", "When checks fail on a branch, start a thread."],
    ["plan-tasks", "Plan new tasks", "When a task is created, start a thread."],
  ])("%s opens an editable draft", (template, name, rule) => {
    live.automation = null;
    render(<AutomationSettingsPage mode="create" template={template} />);
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(name);
    expect(screen.getByText(rule)).toBeTruthy();
    if (template === "plan-tasks") expect(screen.getByTestId("composer-prompt").textContent).toContain("plan");
    expect(createMock).not.toHaveBeenCalled();
  });

  // Closest: the rename above, whose page is gone at once after the save.
  test("after a save that worked, nothing more can be saved while the next page loads", async () => {
    live.automation = stored;
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    let arrive = () => {};
    pushMock.mockImplementationOnce(() => startTransition(() => new Promise<void>((resolve) => void (arrive = resolve))));
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
    fireEvent.click(screen.getByLabelText("Background thread"));
    fireEvent.click(save);
    await waitFor(() => expect(pushMock).toHaveBeenCalled());
    await act(async () => {});
    // It would say what the page showed before this save, and Convoy would refuse it.
    expect([save.disabled, save.closest("[inert]") !== null]).toEqual([true, true]);
    fireEvent.click(save);
    expect(updateMock).toHaveBeenCalledTimes(1);
    await act(async () => arrive());
    expect(save.disabled).toBe(false);
  });

  test("a new automation shows no errors until Create, which names what is missing and sends nothing", async () => {
    live.automation = null;
    render(<AutomationSettingsPage mode="create" />);
    expect(screen.queryByText("Pick your CLI profile and path in the composer")).toBeNull();
    expect(screen.queryByText("Name the automation")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create automation" }));
    expect(screen.getByText("Name the automation")).toBeTruthy();
    expect(screen.getByLabelText("Name").getAttribute("aria-invalid")).toBe("true");
    // Focus moves to the first field with a problem, so a keyboard user lands on it (UXR OS-2801 round 2).
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Name")));
    expect(screen.getByText("Pick your CLI profile and path in the composer")).toBeTruthy();
    expect(createMock).not.toHaveBeenCalled();
    // Fixing a field clears its error at once.
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Review PRs" } });
    expect(screen.queryByText("Name the automation")).toBeNull();
  });

  // Closest: the New test above; this viewer may rename but not edit the rule (CR OS-2801 #1).
  test("a member who may only rename sees the Name error and focus on Save, then saves the rename", async () => {
    live.canUseThreads = false;
    live.automation = stored;
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: " " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByText("Name the automation")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Name")));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Review all PRs" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(updateMock).toHaveBeenCalledWith({ automationId: "auto_1", name: "Review all PRs" });
  });

  // Closest: the Background thread links test below, which renders another member's row without checking the line (CR OS-2801 #2).
  test("the composer names another member's CLI profile only when the Acting user is someone else", () => {
    live.automation = stored;
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.getByText(/Runs on Alice's CLI profile/)).toBeTruthy();
    cleanup();
    // Nor when the banner says that profile is gone.
    live.automation = { ...stored, lastRun: { at: 0, outcome: "skipped", reason: "unavailable", missing: "cli_profile" } };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.getByRole("alert").textContent).toContain("Alice's CLI profile is gone");
    expect(screen.queryByText(/Runs on Alice's CLI profile/)).toBeNull();
    cleanup();
    // The viewer's own row says nothing of the kind, even when its profile is gone.
    live.automation = { ...stored, actingUser: { _id: "user_2", name: "Bob" }, lastRun: { at: 0, outcome: "skipped", reason: "unavailable", missing: "cli_profile" } };
    live.paths = [];
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.queryByText(/Runs on .*CLI profile/)).toBeNull();
    live.paths = [{ id: "path_1", kind: "repo" }];
  });

  test("switching Background thread sends the Action, and not a name another tab changed", () => {
    live.automation = stored;
    const { rerender } = render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.click(screen.getByLabelText("Background thread"));
    live.automation = { ...stored, name: "Renamed elsewhere" };
    rerender(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(updateMock).toHaveBeenCalledWith({ automationId: "auto_1", actions: [{ kind: "start_thread", composer, background: false }] });
    fireEvent.click(screen.getByText("Bash precheck"));
    fireEvent.change(screen.getByLabelText("Bash script"), { target: { value: "exit 1" } });
    fireEvent.click(screen.getByLabelText(/Allow this script/));
    fireEvent.change(screen.getByLabelText("Timeout (seconds)"), { target: { value: "601" } });
    expect(screen.getByLabelText(/Allow this script/).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/whole number from 1 to 600/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Timeout (seconds)"), { target: { value: "600" } });
    fireEvent.click(screen.getByLabelText(/Allow this script/));
    fireEvent.change(screen.getByLabelText("Bash script"), { target: { value: "exit 0" } });
    expect(screen.getByLabelText(/Allow this script/).getAttribute("aria-checked")).toBe("false");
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
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByText(/can no longer hold a worktree/)).toBeTruthy();
    // Only the rename above was sent.
    expect(updateMock).toHaveBeenCalledTimes(1);
    live.paths = [{ id: "path_1", kind: "repo" }];
  });

  test("Background thread links to Watch Tower and the Background threads view, and Run as names the Acting user", () => {
    live.automation = stored;
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.getByRole("link", { name: "Watch Tower" }).getAttribute("href")).toBe("/o/acme/WEB/watch-tower");
    expect(screen.getByRole("link", { name: "Background threads" }).getAttribute("href")).toBe("/o/acme/WEB/threads?sidebar=background");
    expect(screen.getByLabelText("Run as").textContent).toContain("Alice");
    // The mobile thread list opens the view too (OS-3110).
    cleanup();
    mobile.on = true;
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.getByRole("link", { name: "Watch Tower" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Background threads" }).getAttribute("href")).toBe("/o/acme/WEB/threads?sidebar=background");
  });

  test("the Trigger picker groups and searches Triggers", () => {
    live.automation = stored;
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.click(screen.getByLabelText("Trigger"));
    expect(screen.getByText("Pull requests")).toBeTruthy();
    expect(screen.getByText("GitHub Issues")).toBeTruthy();
    expect(screen.getByText("Checks")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Checks failed on a branch/ }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: /Issue opened/ }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.change(screen.getByPlaceholderText("Search triggers..."), { target: { value: "merged" } });
    expect(screen.queryByRole("button", { name: /Issue opened/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Pull request merged/ })).toBeTruthy();
    // A pick clears the search, so the picker opens on every Trigger again (UXR OS-2801 #19).
    fireEvent.click(screen.getByRole("button", { name: /Pull request merged/ }));
    fireEvent.click(screen.getByLabelText("Trigger"));
    expect((screen.getByPlaceholderText("Search triggers...") as HTMLInputElement).value).toBe("");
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

  // Closest: "picking another Trigger swaps in its default prompt…", which keeps Start a thread; here the Action changes.
  test("an issue Trigger offers Create a task and the outside authors switch; Create a task with the checkbox saves both Actions; a task Trigger falls back to Start a thread", async () => {
    live.automation = { ...stored, trigger: { kind: "issue.labeled", conditions: [] } };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    // A form saved with Save uses checkboxes, not switches (docs/guidelines/frontend-development.md#checkboxes-and-switches).
    fireEvent.click(screen.getByRole("checkbox", { name: "Also run for issues from people outside the repository" }));
    const action = screen.getByRole("combobox", { name: "Action" });
    fireEvent.keyDown(action, { key: "Enter" });
    // A Guide needs a pull request, so it is not offered.
    expect(screen.queryByRole("option", { name: /Generate a PR Guide/ })).toBeNull();
    fireEvent.click(await screen.findByRole("option", { name: "Create a task" }));
    // No thread until the checkbox asks for one. The missing List shows on Save, not before (UXR OS-2801 #4).
    expect(screen.queryByLabelText("Background thread")).toBeNull();
    expect(screen.queryByText("Pick a List for the new task")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByText("Pick a List for the new task")).toBeTruthy();
    expect((await screen.findByRole("button", { name: /^List:/ })).getAttribute("aria-invalid")).toBe("true");
    expect(updateMock).not.toHaveBeenCalled();
    // The List picker reads "Pick a List" and searches, like the other pickers on the page (UXR OS-2801 #6, #7).
    const list = await screen.findByRole("button", { name: /^List:/ });
    expect(list.textContent).toBe("Pick a List");
    fireEvent.click(list);
    const search = await screen.findByPlaceholderText("Search Lists...");
    // Lists look as they do in the Lists menu: a circle in the List's color, dashed for Backlog.
    const icon = (name: string) => screen.getByRole("button", { name }).querySelector("svg");
    expect(icon("Now")?.classList.contains("lucide-circle")).toBe(true);
    expect(icon("Now")?.style.color).toBe("rgb(1, 2, 3)");
    expect(icon("Backlog")?.classList.contains("lucide-circle-dashed")).toBe(true);
    fireEvent.change(search, { target: { value: "no" } });
    // Enter takes the only match, as Linear's pickers do.
    fireEvent.keyDown(search, { key: "Enter" });
    // The closed button announces the picked List, not only "List" (CR OS-2801 #6).
    expect(icon("List: Now")?.style.color).toBe("rgb(1, 2, 3)");
    fireEvent.click(screen.getByLabelText("Start a thread on the new task"));
    expect(screen.getByRole("checkbox", { name: "Background thread" })).toBeTruthy();
    expect(screen.getByText("When a label is added to an issue, create a task and start a thread on it.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(updateMock).toHaveBeenCalledWith({
      automationId: "auto_1",
      trigger: { kind: "issue.labeled", conditions: [], outsideAuthors: true },
      actions: [{ kind: "create_task", listKey: "list:now", title: null, description: null }, { kind: "start_thread", composer, background: true }],
    });

    // A task has nothing to create a task from: the Action falls back, and the switch is gone.
    fireEvent.click(screen.getByLabelText("Trigger"));
    fireEvent.click(screen.getByRole("button", { name: /Task created/ }));
    expect(screen.queryByLabelText("Also run for issues from people outside the repository")).toBeNull();
    expect(screen.getByRole("combobox", { name: "Action" }).textContent).toContain("Start a thread");
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Action" }), { key: "Enter" });
    expect(screen.queryByRole("option", { name: "Create a task" })).toBeNull();
  });

  // Closest: the test above, which never changes the texts; here they are typed, with fields of the event in them.
  test("a created task's title and description start as what Convoy writes, save only when changed, and name a field the event lacks", async () => {
    live.automation = { ...stored, trigger: { kind: "issue.opened", conditions: [] }, actions: [{ kind: "create_task", listKey: "list:now" }] };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    const field = (name: string) => screen.getByRole("textbox", { name });
    const type = (name: string, text: string) => {
      const { editor } = field(name) as HTMLElement & { editor: Editor };
      act(() => { editor.commands.setContent({ type: "doc", content: [{ type: "paragraph", ...(text ? { content: [{ type: "text", text }] } : {}) }] }, { emitUpdate: true }); });
    };
    await waitFor(() => expect(field("Title").textContent).toBe("{Title}"));
    expect(field("Description").textContent).toBe("{Link}{Description}");
    const save = () => screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
    expect(save().disabled).toBe(true);

    type("Title", "{{event.number}}: {{event.title}}");
    await waitFor(() => expect(field("Title").textContent).toBe("{Number}: {Title}"));
    type("Description", "");
    fireEvent.click(save());
    const sent = () => updateMock.mock.lastCall?.[0].actions;
    await waitFor(() => expect(sent()).toEqual([{ kind: "create_task", listKey: "list:now", title: "{{event.number}}: {{event.title}}", description: "" }]));

    // An emptied title is no choice: the task keeps the one Convoy writes.
    type("Title", "");
    type("Description", "On {{event.branch}}");
    expect(screen.getByText("“Issue opened” has no Branch, so it stays empty in the task.")).toBeTruthy();
    await waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(save());
    await waitFor(() => expect(sent()).toEqual([{ kind: "create_task", listKey: "list:now", title: null, description: "On {{event.branch}}" }]));
    type("Description", "{{event.link}}\n\n{{event.description}}");
    await waitFor(() => expect(save().disabled).toBe(true));
  });

  // Closest: the test above, which starts from a thread; a stored task-only rule has none to seed from.
  test("a task-only rule's new thread starts from its own Trigger's prompt, and an edit shows the viewer under Run as", async () => {
    live.automation = { ...stored, trigger: { kind: "issue.opened", conditions: [] }, actions: [{ kind: "create_task", listKey: "list:now" }] };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.getByLabelText("Run as").textContent).toContain("Alice");
    fireEvent.click(screen.getByLabelText("Start a thread on the new task"));
    expect(screen.getByTestId("composer-prompt").textContent).toBe(TRIGGER_CATALOG["issue.opened"].prompt);
    // Saving the rule makes the viewer the member it runs as.
    expect(screen.getByLabelText("Run as").textContent).toContain("Bob");
    fireEvent.click(screen.getByLabelText("Start a thread on the new task"));
    expect(screen.getByLabelText("Run as").textContent).toContain("Alice");
  });

  // Closest: "a stored worktree path that became a multi-repo folder…", whose thread was saved; this one is new.
  test("a first thread added to a task-only rule on a folder saves as local work, with no rescan warning", () => {
    live.paths = [{ id: "path_1", kind: "repo" }, { id: "folder_1" }, { id: "child", kind: "repo", parentPathId: "folder_1" }];
    live.automation = { ...stored, trigger: { kind: "issue.opened", conditions: [] }, actions: [{ kind: "create_task", listKey: "list:now" }] };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.click(screen.getByLabelText("Start a thread on the new task"));
    fireEvent.click(screen.getByRole("button", { name: "Pick the folder" }));
    expect(screen.queryByText(/can no longer hold a worktree/)).toBeNull();
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false);
    live.paths = [{ id: "path_1", kind: "repo" }];
  });

  // Closest: "a task Trigger picks statuses and Lists…", which opens a value picker; here one value is left out.
  test("Label added offers the issues' labels but not Convoy's own back-link label", async () => {
    live.automation = { ...stored, trigger: { kind: "issue.labeled", conditions: [] } };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Add condition" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Label added" }));
    fireEvent.click(screen.getByLabelText("Label added values"));
    expect(await screen.findByRole("button", { name: "bug" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "convoy" })).toBeNull();
  });

  // Closest: "an issue Trigger offers Create a task…", which picks another Action; a Guide keeps the composer without its prompt.
  test("Generate a PR Guide keeps the composer's selectors, links to the Guide prompt in place of the prompt, and saves no prompt", async () => {
    live.automation = stored;
    const { unmount } = render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.getByTestId("composer-variables")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Action" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Generate a PR Guide" }));
    // A Guide prompt is never filled in, so it offers no fields.
    expect(screen.queryByTestId("composer-variables")).toBeNull();
    expect(screen.getByRole("link", { name: "Change it in Pull requests settings" }).getAttribute("href")).toBe("/o/acme/WEB/settings/pull-requests");
    expect(screen.queryByTestId("composer-prompt")).toBeNull();
    // A Guide run is always a background thread.
    expect(screen.queryByLabelText("Background thread")).toBeNull();
    expect(screen.getByText("When a pull request opens, generate a PR Guide.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(updateMock).toHaveBeenCalledWith({ automationId: "auto_1", actions: [{ kind: "generate_pr_guide", composer: { ...composer, prompt: { displayContent: "" } } }] });
    // Its agent checks out the pull request, so a path that cannot hold a worktree is refused, not saved as local work.
    live.paths = [{ id: "path_1", kind: "repo" }, { id: "folder_1" }, { id: "child", kind: "repo", parentPathId: "folder_1" }];
    fireEvent.click(screen.getByRole("button", { name: "Pick the folder" }));
    await expectRefused("A Guide runs in a new worktree. Pick a repository path in the composer");
    live.paths = [{ id: "path_1", kind: "repo" }];
    unmount();

    // An unsaved prompt edit survives a trip through the Guide and back.
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.click(screen.getByRole("button", { name: "Edit the prompt" }));
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Action" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Generate a PR Guide" }));
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Action" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Start a thread" }));
    expect(screen.getByTestId("composer-mounted").textContent).toBe("Edited prompt");
    cleanup();

    // A stored Guide whose path a rescan turned into a folder: a Trigger edit, which saves the Action again, is refused; a rename is not.
    live.automation = { ...stored, actions: [{ kind: "generate_pr_guide", composer: { ...composer, prompt: { displayContent: "" } } }] };
    live.paths = [{ id: "path_1" }, { id: "child", kind: "repo", parentPathId: "path_1" }];
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Guide all PRs" } });
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByLabelText("Trigger"));
    fireEvent.click(screen.getByRole("button", { name: /Pull request merged/ }));
    await expectRefused("A Guide runs in a new worktree. Pick a repository path in the composer");
    live.paths = [{ id: "path_1", kind: "repo" }];
    cleanup();

    // A stored Guide switched to Start a thread keeps its selectors and gets the Trigger's prompt.
    live.automation = { ...stored, actions: [{ kind: "generate_pr_guide", composer: { ...composer, prompt: { displayContent: "" } } }] };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Action" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Start a thread" }));
    expect(screen.getByTestId("composer-prompt").textContent).toBe(TRIGGER_CATALOG["pull_request.opened"].prompt);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(updateMock).toHaveBeenLastCalledWith({
      automationId: "auto_1",
      actions: [{ kind: "start_thread", composer: { ...composer, prompt: { displayContent: TRIGGER_CATALOG["pull_request.opened"].prompt } }, background: true }],
    });
  });

  // Closest: "Generate a PR Guide keeps the composer's selectors…"; Run as Project swaps the composer for a runtime, so it can't extend it.
  test("Run as Project is a project admin's, for Guides only: it saves the runtime alone and shows where the project's workspace stands", async () => {
    live.automation = { ...stored, actions: [{ kind: "generate_pr_guide", composer: { ...composer, prompt: { displayContent: "" } } }] };
    live.workspace = { environmentName: "Build box", state: "failed", error: "clone failed" };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Run as" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Workspace" }));
    expect(screen.queryByRole("button", { name: "Pick the folder" })).toBeNull();
    expect(screen.getByText("Runs in the automation space on Build box. Setup failed: clone failed")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(updateMock).toHaveBeenCalledWith({ automationId: "auto_1", actions: [{ kind: "generate_pr_guide", composer: { cliType: "claude-code" } }], runAs: "project" });
    cleanup();

    // A stored project run keeps the model and effort the CLI set when only its Guide prompt changes (CR #10); a removed Space offers Retry (CR #11).
    live.workspace = null;
    live.automation = { ...stored, runAs: "project", actions: [{ kind: "generate_pr_guide", composer: { cliType: "codex", cliModel: "gpt-6.3-astra", cliEffort: "high" } }] };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    // Away to another runtime and back keeps the stored model and effort (CR round 2 #10).
    for (const runtime of ["Claude Code", "Codex"]) {
      fireEvent.keyDown(screen.getByRole("combobox", { name: "Runtime" }), { key: "Enter" });
      fireEvent.click(await screen.findByRole("option", { name: runtime }));
    }
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Guide prompt" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Custom" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(updateMock).toHaveBeenLastCalledWith({
      automationId: "auto_1",
      actions: [{ kind: "generate_pr_guide", composer: { cliType: "codex", cliModel: "gpt-6.3-astra", cliEffort: "high" }, guidePrompt: "Project rules." }],
    });
    cleanup();

    // Start a thread can't run as Project, and a member who isn't an admin can't pick it.
    live.automation = stored;
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Run as" }), { key: "Enter" });
    expect((await screen.findByRole("option", { name: "Workspace, for Generate a PR Guide" })).getAttribute("aria-disabled")).toBe("true");
    cleanup();
    live.canEditProject = false;
    live.automation = { ...stored, actions: [{ kind: "generate_pr_guide", composer: { ...composer, prompt: { displayContent: "" } } }] };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Run as" }), { key: "Enter" });
    expect((await screen.findByRole("option", { name: "Workspace, for workspace admins" })).getAttribute("aria-disabled")).toBe("true");
    cleanup();
    // A member reads a saved project run's failed setup with no Retry, which only an admin may press (CR round 2 #12).
    live.workspace = { environmentName: "Build box", state: "failed" };
    live.automation = { ...stored, runAs: "project", actions: [{ kind: "generate_pr_guide", composer: { cliType: "codex" } }] };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.getByText("Runs in the automation space on Build box. Setup failed.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    cleanup();
    // A grant skip after a switch to Me was an event from before it, not a lost grant (CR round 2 #11).
    live.automation = { ...stored, lastRun: { at: 0, outcome: "skipped", reason: "unavailable", missing: "grant" } };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.getByRole("alert").textContent).toContain("An event from before the switch to Me was dropped");
    expect(screen.getByRole("alert").textContent).not.toContain("Pause and resume");
  });

  // Closest: "Generate a PR Guide keeps the composer's selectors…", which keeps the project's prompt; Custom stores its own.
  test("a Guide's Custom prompt starts from the project's Guide prompt, saves on the Action, and switches back to the project's", async () => {
    const guide = { kind: "generate_pr_guide", composer: { ...composer, prompt: { displayContent: "" } } };
    live.automation = { ...stored, actions: [guide] };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.getByRole("combobox", { name: "Guide prompt" }).textContent).toContain("The workspace's Guide prompt");
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Guide prompt" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Custom" }));
    const field = screen.getByRole("textbox", { name: "Custom Guide prompt" }) as HTMLTextAreaElement;
    expect(field.value).toBe("Project rules.");
    expect(screen.getByText(/Convoy still adds the pull request, its settled review threads, and how to submit the Guide/)).toBeTruthy();
    fireEvent.change(field, { target: { value: "  " } });
    await expectRefused("Write a Guide prompt, or use the workspace's");
    fireEvent.change(field, { target: { value: "Only check the tests." } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(updateMock).toHaveBeenLastCalledWith({ automationId: "auto_1", actions: [{ ...guide, guidePrompt: "Only check the tests." }] });
    cleanup();

    // A stored custom prompt opens as Custom; the project's again saves the Action without it.
    live.automation = { ...stored, actions: [{ ...guide, guidePrompt: "Mine." }] };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect((screen.getByRole("textbox", { name: "Custom Guide prompt" }) as HTMLTextAreaElement).value).toBe("Mine.");
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Guide prompt" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "The workspace's Guide prompt" }));
    expect(screen.queryByRole("textbox", { name: "Custom Guide prompt" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(updateMock).toHaveBeenLastCalledWith({ automationId: "auto_1", actions: [guide] });
    cleanup();

    // The mobile drawer reports a tap on the checked row too, which keeps the draft.
    mobile.on = true;
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.change(screen.getByRole("textbox", { name: "Custom Guide prompt" }), { target: { value: "Keep my changes." } });
    fireEvent.click(screen.getByRole("combobox", { name: "Guide prompt" }));
    fireEvent.click(screen.getByRole("radio", { name: "Custom" }));
    await waitFor(() => expect(document.querySelector('[data-slot="drawer-content"]')?.getAttribute("data-state")).not.toBe("open"));
    restoreAriaHidden();
    expect((screen.getByRole("textbox", { name: "Custom Guide prompt" }) as HTMLTextAreaElement).value).toBe("Keep my changes.");
  });

  test("a failed List read names no List deleted and says the Lists did not load", async () => {
    reads.taskOptions = "failed";
    live.automation = { ...stored, trigger: { kind: "issue.opened", conditions: [] }, actions: [{ kind: "create_task", listKey: "list:now" }] };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    await waitFor(() => expect(screen.getByRole("button", { name: /^List:/ }).textContent).toBe("Unknown List"));
    expect(screen.getByText("Could not load the Lists and labels. Reload the page to try again.")).toBeTruthy();
    cleanup();
    live.automation = { ...stored, trigger: { kind: "issue.opened", conditions: [] } };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Action" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Create a task" }));
    await waitFor(() => expect(screen.getByText("Could not load the Lists and labels. Reload the page to try again.")).toBeTruthy());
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
    const now = await screen.findByRole("button", { name: "Now" });
    expect(now.querySelector("svg.lucide-circle")).toBeTruthy();
    fireEvent.click(now);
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
    // Conditions match Lists ignoring case, as the runner does, so a stored "LIST:NOW" is the Now List (CR OS-2801 #3).
    live.automation = withList(["LIST:NOW"]);
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    await waitFor(() => expect(screen.getByLabelText("List values").textContent).toBe("Now"));
  });

  test("conditions picked from the options, or typed, save as the Trigger; a condition with no value stops Save and reads as no words", async () => {
    live.automation = stored;
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    const addCondition = async (field: string) => {
      fireEvent.pointerDown(screen.getByRole("button", { name: "Add condition" }), { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole("menuitem", { name: field }));
    };
    expect(screen.getByText("No conditions")).toBeTruthy();
    await addCondition("Target branch");
    expect(screen.queryByText("No conditions")).toBeNull();
    // A condition with no value yet adds no words (UXR OS-2801 #2), and its error waits for Save.
    expect(screen.getByText("When a pull request opens, start a thread.")).toBeTruthy();
    expect(screen.queryByText(/Pick a value for each condition/)).toBeNull();
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    fireEvent.click(save);
    expect(screen.getByText(/Pick a value for each condition/)).toBeTruthy();
    expect(updateMock).not.toHaveBeenCalled();
    // Focus goes to the error a frame later, which would close a menu opened before it.
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/Pick a value for each condition/));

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
    // A pick is announced, not only drawn as a checkmark (UXR OS-2801 Sol #6).
    expect(screen.getByRole("button", { name: "release" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "main" }).getAttribute("aria-pressed")).toBe("false");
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

  describe("Integrations", () => {
    const linear = { connectionId: "conn_1", connection: "Acme", provider: "linear", service: "Linear" };
    const create = { ...linear, operation: "LINEAR_CREATE_LINEAR_ISSUE", name: "Create issue", destructive: false };
    const remove = { ...linear, operation: "LINEAR_DELETE_LINEAR_ISSUE", name: "Delete issue", destructive: true };
    const sent = ({ connectionId, operation, name, destructive }: typeof create) => ({ connectionId, operation, name, destructive });
    const on = { connectionId: "conn_1", name: "Acme", provider: "linear", service: "Linear", health: "connected", access: { version: "v" }, operations: [create.operation, remove.operation, "LINEAR_LIST_LINEAR_ISSUES"], writes: [create.operation, remove.operation] };
    const offered = [
      // Two that are off for the project, first in the gateway's list.
      { operation: "LINEAR_CREATE_LINEAR_LABEL", name: "Create label", description: "Adds a label.", effect: "write", problem: null },
      { operation: "LINEAR_GET_LINEAR_USER", name: "Get user", description: "", effect: "read", problem: null },
      { operation: create.operation, name: create.name, description: "", effect: "write", problem: null },
      { operation: remove.operation, name: remove.name, description: "", effect: "destructive", problem: null },
      { operation: "LINEAR_LIST_LINEAR_ISSUES", name: "List issues", description: "", effect: "read", problem: null },
    ].map((tool) => ({ ...tool, offered: true, always: false }));
    beforeEach(() => window.localStorage.setItem(DEV_SETTINGS.connectionsPreview.storageKey, "1"));
    afterEach(() => {
      integrations.list = null;
      events.list.mockClear();
    });
    const show = (list: object = { review: "3.a", paused: null, tools: [create] }, more: object[] = []) => {
      live.automation = { ...stored, trigger: { kind: "issue.opened", conditions: [] } };
      integrations.list = list;
      integrations.settings = { accounts: [on, { ...on, connectionId: "conn_2", name: "Reads only", writes: [] }, { ...on, connectionId: "conn_3", name: "Blocked", health: "blocked" }, ...more] };
      integrations.tools.mockResolvedValue({ version: "v", latest: "v", review: "r", locked: 0, tools: offered });
      return render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    };

    /** Opens a tool's dropdown and picks from it, as on the project's Agent tools tab. */
    const set = async (tool: string, setting: string) => {
      fireEvent.keyDown(screen.getByRole("combobox", { name: tool }), { key: "Enter" });
      expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Ask first", "Always allow"]);
      fireEvent.click(screen.getByRole("option", { name: setting }));
      await waitFor(() => expect(screen.getByRole("combobox", { name: tool }).textContent).toBe(setting));
    };

    const setting = (name: string, over: object = {}) => ({ name, label: name, description: "", required: true, kind: "text", options: [], default: null, listed: false, ...over });
    const happens = (slug: string, name: string, settings: object[] = [], fields: object[] = []) => ({ slug, name, description: "", version: "7", timer: true, settings, fields });
    const field = (path: string, label: string, kind: string, over: object = {}) => ({ path, label, kind, options: [], listed: false, ...over });
    /** Nothing here is about one service: "Zorb" exists only in this list. */
    const connections = [
      { connectionId: "conn_l", name: "Acme Linear", provider: "linear", service: "Linear", outsiders: false, events: [happens("ISSUE", "Issue created", [setting("team_id", { label: "Team", listed: true })])] },
      {
        connectionId: "conn_z", name: "Caves", provider: "zorb", service: "Zorb", outsiders: true,
        events: [
          happens("FOUND", "Orb found", [setting("cave", { label: "Cave ID", description: "From its link." }), setting("depth", { label: "Depth", required: false, kind: "integer", default: "3" }), setting("lit", { label: "Lit", required: false, kind: "boolean" }), setting("color", { label: "Color", required: false, kind: "choice", options: ["red", "blue"] })]),
          ...["moved", "lost", "painted", "sold"].map((what) => happens(what, `Orb ${what}`)),
          happens("flooded", "Cave flooded"),
        ],
      },
      { connectionId: "conn_b", name: "Broken", provider: "broken", service: "Broken", outsiders: true, events: null },
    ];
    const row = (name: string | RegExp) => screen.getByRole("button", { name });

    // OS-3474. Closest: the conditions of an event, which block saving. A name in the prompt doesn't.
    test("a field that the event doesn't have is named under the prompt, once the catalog is read", async () => {
      const prompt = (text: string) => [{ kind: "start_thread", background: false, composer: { ...composer, prompt: { displayContent: text } } }];
      live.automation = { ...stored, trigger: { kind: "task.created", conditions: [] }, actions: prompt("{{event.branch}} {{event.title}} {{name}}") };
      const { unmount } = render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
      const warning = () => screen.queryByText(/has no/)?.textContent;
      expect(warning()).toBe("“Task created” has no Branch, so the agent reads it as empty.");
      unmount();

      let answer = (_: unknown) => {};
      events.list.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      const source = { connectionId: "conn_z", provider: "zorb", service: "Zorb", event: "FOUND", name: "Orb found", version: "7", settings: [] };
      live.automation = { ...stored, trigger: { kind: "connection.event", conditions: [], source }, actions: prompt("{{event.title}} {{event.author}} {{event.data.size}} {{event.data.weight}}") };
      render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
      expect(warning()).toBeUndefined();
      answer([{ ...connections[1], events: [happens("FOUND", "Orb found", [], [field("title", "Title", "text"), field("size", "Size", "text")])] }]);
      await waitFor(() => expect(warning()).toBe("“Orb found” in Zorb has no Author or Weight, so the agent reads them as empty."));
      fireEvent.click(screen.getByRole("button", { name: "Edit the prompt" }));
      expect(warning()).toBeUndefined();
    });

    // Closest: "the Trigger picker groups and searches Triggers", which has one level and no settings.
    test("an event of a connection is found inside it or by search, set up from what its catalog says, and saved", { timeout: 15_000 }, async () => {
      events.list.mockResolvedValue(connections);
      events.choices.mockReset().mockResolvedValue([{ id: "t1", name: "Engineering" }, { id: "t2", name: "Design" }]);
      show({ review: "3", paused: null, tools: [] });
      const trigger = () => screen.getByLabelText("Trigger");
      fireEvent.click(trigger());
      fireEvent.click(await screen.findByRole("button", { name: "Caves" }));
      expect(screen.getByPlaceholderText("Search events...")).toBeTruthy();
      fireEvent.change(screen.getByPlaceholderText("Search events..."), { target: { value: "zzz" } });
      expect(screen.getByText("No events found.")).toBeTruthy();
      // Escape goes back first, then closes.
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      const search = screen.getByPlaceholderText<HTMLInputElement>("Search triggers...");
      expect(search.value).toBe("");
      // The arrow keys reach the connections too.
      fireEvent.keyDown(search, { key: "ArrowUp" });
      expect(document.activeElement?.textContent).toBe("Broken");
      fireEvent.click(row("Broken"));
      fireEvent.click(row(/Couldn’t load the events.*Try again/));
      expect(events.list).toHaveBeenCalledTimes(2);
      await waitFor(() => fireEvent.click(row("Back from Broken")));

      // A search finds Convoy's own and every connection's, and says whose each is.
      fireEvent.change(screen.getByPlaceholderText("Search triggers..."), { target: { value: "created" } });
      expect(screen.getAllByRole("button").map((button) => button.textContent).filter((text) => /created/.test(text ?? ""))).toEqual(["Task created", "Issue created"]);
      expect(screen.getByText("Acme Linear")).toBeTruthy();
      fireEvent.change(screen.getByPlaceholderText("Search triggers..."), { target: { value: "orb" } });
      expect(screen.queryByRole("button", { name: "Orb sold" })).toBeNull();
      // Inside it the search goes on, without the connection's name.
      for (const [typed, kept] of [["orb", "orb"], ["caves", ""], ["Caves orb", "orb"]]) {
        fireEvent.change(screen.getByPlaceholderText("Search triggers..."), { target: { value: typed } });
        fireEvent.click(row("More in Caves"));
        expect([typed, screen.getByPlaceholderText<HTMLInputElement>("Search events...").value]).toEqual([typed, kept]);
        expect([typed, row("Orb sold") !== null, screen.queryByRole("button", { name: "Cave flooded" }) !== null]).toEqual([typed, true, kept === ""]);
        if (typed !== "Caves orb") fireEvent.click(row("Back from Caves"));
      }
      fireEvent.click(row("Orb found"));

      expect(trigger().textContent).toBe("Orb foundCaves");
      expect(screen.getByText("When Zorb reports “Orb found”, start a thread.")).toBeTruthy();
      expect(screen.getByText("This automation reads what people outside your team write in Zorb, which can steer it.")).toBeTruthy();
      expect(screen.queryByText("Runs in")).toBeNull();
      // Its service says nothing about its data.
      expect(screen.getByText("This event has no fields to filter on. Every event sets it off.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Add condition" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(screen.getByText("Cave ID is required")).toBeTruthy();
      expect(updateMock).not.toHaveBeenCalled();
      expect(row("About Cave ID")).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Cave ID"), { target: { value: "c_1" } });
      expect(screen.queryByText("Cave ID is required")).toBeNull();
      // What isn't needed is folded away, with what applies without it.
      expect(screen.queryByLabelText("Depth")).toBeNull();
      fireEvent.click(row("More settings"));
      expect(screen.getByLabelText<HTMLInputElement>("Depth").placeholder).toBe("3");
      fireEvent.keyDown(screen.getByLabelText("Lit"), { key: "Enter" });
      expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Not set", "Yes", "No"]);
      fireEvent.click(screen.getByRole("option", { name: "Yes" }));
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
      expect(updateMock.mock.calls[0][0]).toMatchObject({ trigger: { kind: "connection.event", conditions: [], source: { connectionId: "conn_z", event: "FOUND", settings: [{ name: "cave", value: "c_1" }, { name: "lit", value: "true" }] } } });

      // A setting that the service lists is picked by name.
      fireEvent.click(trigger());
      fireEvent.click(row("Acme Linear"));
      fireEvent.click(row("Issue created"));
      expect(screen.queryByText(/which can steer it/)).toBeNull();
      // The service is asked once someone looks.
      expect(screen.getByLabelText("Team").textContent).toBe("Choose…");
      expect(events.choices).not.toHaveBeenCalled();
      fireEvent.click(screen.getByLabelText("Team"));
      fireEvent.click(await screen.findByRole("button", { name: "Design" }));
      expect(events.choices.mock.calls).toEqual([[{ projectId: "project_1", connectionId: "conn_l", event: "ISSUE", setting: "team_id", settings: {} }]]);
      expect(screen.getByLabelText("Team").textContent).toBe("Design");
      await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(false));
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(2));
      expect(updateMock.mock.calls[1][0].trigger.source).toMatchObject({ connectionId: "conn_l", event: "ISSUE", settings: [{ name: "team_id", value: "t2", shown: "Design" }] });
    });

    // Closest: the test above, whose team doesn't depend on another setting.
    test("a list of a board is picked after its board, and goes when the board changes", async () => {
      const list = (tool: string, inputs: object[] = []) => ({ listTool: { tool, inputs } });
      const moved = happens("MOVED", "Card moved", [setting("board_id", { label: "Board", ...list("BOARDS") }), setting("list_id", { label: "List", required: false, ...list("LISTS", [{ name: "idBoard", setting: "board_id" }]) }), setting("card_id", { label: "Card", required: false }), setting("note", { label: "Note", required: false })]);
      events.list.mockResolvedValue([{ connectionId: "conn_t", name: "Acme Trello", provider: "trello", service: "Trello", outsiders: false, events: [moved] }]);
      const answers: Record<string, { id: string; name: string }[]> = { b1: [{ id: "l1", name: "Doing" }], b2: [{ id: "l2", name: "Ready" }] };
      events.choices.mockReset().mockImplementation(async ({ setting: name, settings }) => (name === "board_id" ? [{ id: "b1", name: "Roadmap" }, { id: "b2", name: "Website" }] : answers[settings.board_id]));
      const source = { connectionId: "conn_t", provider: "trello", service: "Trello", event: "MOVED", name: "Card moved", version: "7", settings: [{ name: "note", label: "Note", value: "hi" }] };
      live.automation = { ...stored, trigger: { kind: "connection.event", conditions: [], source } };
      render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
      const pick = async (field: string, name: string) => {
        fireEvent.click(screen.getByLabelText(field));
        fireEvent.click(await screen.findByRole("button", { name }));
        await waitFor(() => expect(screen.getByLabelText(field).textContent).toBe(name));
      };
      const field = () => screen.getByLabelText<HTMLButtonElement>("List");
      await screen.findByLabelText("Board");
      expect([field().textContent, field().disabled]).toEqual(["Choose a board first", true]);
      await pick("Board", "Roadmap");
      await pick("List", "Doing");
      // Nothing says for sure that a card is on that board.
      const card = () => screen.getByLabelText<HTMLInputElement>("Card");
      fireEvent.change(card(), { target: { value: "c1" } });
      // The same board again changes nothing. Another one has other lists.
      await pick("Board", "Roadmap");
      expect([field().textContent, card().value]).toEqual(["Doing", "c1"]);
      await pick("Board", "Website");
      expect(card().value).toBe("c1");
      expect([field().textContent, field().disabled]).toEqual(["Choose…", false]);
      await pick("List", "Ready");
      expect(events.choices.mock.calls.flatMap(([{ setting: name, settings }]) => (name === "list_id" ? [settings] : []))).toEqual([{ board_id: "b1" }, { board_id: "b2" }]);
      fireEvent.click(row("Save"));
      await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
      expect(updateMock.mock.calls[0][0].trigger.source.settings.map(({ name, value, chosen }: { name: string; value: string; chosen?: boolean }) => [name, value, chosen])).toEqual([["note", "hi", undefined], ["card_id", "c1", true], ["board_id", "b2", true], ["list_id", "l2", true]]);
    });

    // Closest: "conditions picked from the options, or typed…", which has the same picker.
    test("a setting that takes several values is picked from its options, or typed", async () => {
      const ready = happens("READY", "Meeting ready", [setting("triggered_for", { label: "Triggered for", kind: "choice", many: true, options: ["my_recordings", "team_recordings"] }), setting("fields", { label: "Fields", many: true, default: "Name, Phone" })]);
      events.list.mockResolvedValue([{ connectionId: "conn_f", name: "Acme Fathom", provider: "fathom", service: "Fathom", outsiders: false, events: [ready] }]);
      live.automation = { ...stored, trigger: { kind: "connection.event", conditions: [], source: { connectionId: "conn_f", provider: "fathom", service: "Fathom", event: "READY", name: "Meeting ready", version: "7", settings: [] } } };
      render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
      await screen.findByLabelText("Triggered for");
      expect(screen.getByLabelText("Fields").textContent).toBe("Default (Name, Phone)");
      fireEvent.click(screen.getByLabelText("Fields"));
      fireEvent.change(screen.getByPlaceholderText("Type a value..."), { target: { value: "Email" } });
      fireEvent.keyDown(screen.getByPlaceholderText("Type a value..."), { key: "Enter" });
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      fireEvent.click(row("Save"));
      expect(screen.getByText("Triggered for is required")).toBeTruthy();
      fireEvent.click(screen.getByLabelText("Triggered for"));
      fireEvent.click(row("My recordings"));
      fireEvent.click(row("Team recordings"));
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      expect(screen.getByLabelText("Triggered for").textContent).toBe("My recordings, Team recordings");
      fireEvent.click(row("Save"));
      await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
      expect(updateMock.mock.calls[0][0].trigger.source.settings.map(({ name, value }: { name: string; value: unknown }) => [name, value])).toEqual([["fields", ["Email"]], ["triggered_for", ["my_recordings", "team_recordings"]]]);
    });

    // Closest: the test above, which picks what the list has.
    test("an ID that isn't listed can be typed, and a link is refused", async () => {
      const listTool = { tool: "BOARDS", inputs: [] };
      const sent = happens("MOVED", "Card moved", [setting("board_id", { label: "Board", listTool }), setting("to_board_id", { label: "To board" }), setting("card_id", { label: "Card", takesLink: true }), setting("note", { label: "Note" })]);
      events.list.mockResolvedValue([{ connectionId: "conn_t", name: "Acme Trello", provider: "trello", service: "Trello", outsiders: false, events: [sent] }]);
      events.choices.mockReset().mockResolvedValue([{ id: "x2DfMTz9", name: "Feedback" }, { id: "b2", name: "Website x2D4" }]);
      live.automation = { ...stored, trigger: { kind: "connection.event", conditions: [], source: { connectionId: "conn_t", provider: "trello", service: "Trello", event: "MOVED", name: "Card moved", version: "7", settings: [] } } };
      render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
      const search = async (text: string) => {
        if (!screen.queryByPlaceholderText("Search...")) fireEvent.click(await screen.findByLabelText("Board"));
        fireEvent.change(await screen.findByPlaceholderText("Search..."), { target: { value: text } });
      };
      const link = "https://trello.com/b/x2DfMTz9/plan";
      await search("x2DfMTz9");
      expect(await screen.findByRole("button", { name: "Feedback" })).toBeTruthy();
      await search(link);
      expect(screen.getByText("Board needs its ID, not a link")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Use ID/ })).toBeNull();
      await search("Feedbak");
      expect(screen.getByText("Nothing found.")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Use ID “Feedbak”" })).toBeTruthy();
      // An ID can be a part of another one's name, and needs no digit.
      await search("b");
      expect(screen.queryByRole("button", { name: /Use ID/ })).toBeNull();
      await search("x2D");
      expect(screen.getByRole("button", { name: "Use ID “x2D”" })).toBeTruthy();
      await search("Feed back");
      expect(screen.queryByRole("button", { name: /Use ID/ })).toBeNull();
      await search("Qr7sTUv8");
      fireEvent.click(await screen.findByRole("button", { name: "Use ID “Qr7sTUv8”" }));
      await waitFor(() => expect(screen.getByLabelText("Board").textContent).toBe("Qr7sTUv8"));

      const typed = ["To board", "Card", "Note"].map((name) => screen.getByLabelText<HTMLInputElement>(name));
      expect(typed.map(({ placeholder }) => placeholder)).toEqual(["Enter the ID", "Enter the ID", ""]);
      // The service says that a card's link will do. A note is no ID.
      for (const input of typed) fireEvent.change(input, { target: { value: link } });
      expect(screen.getAllByText(/not a link/).map(({ textContent }) => textContent)).toEqual(["To board needs its ID, not a link"]);
      fireEvent.change(typed[0], { target: { value: "x2DfMTz9" } });
      expect(screen.queryByText(/not a link/)).toBeNull();
    });

    // Closest: "conditions picked from the options, or typed…", whose fields are the same for every pull request. An event brings its own.
    test("an event's conditions are the fields that its service describes, each with what fits its kind", { timeout: 15_000 }, async () => {
      const fields = [
        field("id", "ID", "id"), field("title", "Title", "text"), field("labels", "Labels", "list", { listed: true }), field("repository", "Repository", "name"), field("points", "Points", "number"),
        field("open", "Open", "boolean"), field("lit", "Lit", "boolean"), field("new_status", "Size", "choice", { options: ["Big", "Small"] }),
      ];
      // "Mood" is a text now, which has no "Is any of". To the form it is as lost as a field that is gone.
      const issue = happens("ISSUE", "Issue created", [setting("team_id", { label: "Team" })], [...fields, field("mood", "Mood", "text")]);
      const many = happens("MANY", "Many", [], [...fields, ...Array.from({ length: 12 }, (_, index) => field(`part_${index}`, `Part ${index}`, "text"))]);
      events.list.mockResolvedValue([{ ...connections[0], events: [issue, many] }]);
      events.names.mockReset().mockResolvedValue(["Bug", "UI", "Needs  QA"]);
      const source = { connectionId: "conn_l", provider: "linear", service: "Linear", event: "ISSUE", name: "Issue created", version: "7", settings: [{ name: "team_id", label: "Team", value: "t2" }] };
      const lost = { field: "mood", operator: "any_of", values: ["Good"], label: "Mood" };
      // What these were saved with, before the service made them a yes or no.
      const both = { field: "open", operator: "any_of", values: ["true", "manual"], label: "Open" };
      const other = { field: "lit", operator: "any_of", values: ["manual"], label: "Lit" };
      const gone = { field: "away", operator: "any_of", values: ["true"], label: "Away", kind: "boolean" };
      live.automation = { ...stored, trigger: { kind: "connection.event", conditions: [lost, both, other, gone], source } };
      integrations.list = { review: "3.a", paused: null, tools: [] };
      render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
      await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("Open").value).toBe("Yes, manual"));
      expect(screen.getByLabelText<HTMLInputElement>("Lit")).toMatchObject({ value: "manual", disabled: true });
      // A yes or no takes one value, also when the catalog lost it. The others take several.
      const reads = (name: string) => screen.getByRole("button", { name: `Remove ${name}` }).parentElement!.textContent;
      expect(["Mood", "Open", "Away"].map(reads)).toEqual(["MoodIs any of", "OpenIs", "AwayIs"]);
      for (const name of ["Remove Open", "Remove Lit", "Remove Away"]) fireEvent.click(screen.getByRole("button", { name }));
      const add = async (name: string) => {
        fireEvent.pointerDown(await screen.findByRole("button", { name: "Add condition" }), { button: 0, ctrlKey: false });
        fireEvent.click(await screen.findByRole("menuitem", { name }));
        await waitFor(() => expect(document.activeElement?.textContent).toContain("Add condition"));
      };
      fireEvent.pointerDown(await screen.findByRole("button", { name: "Add condition" }), { button: 0, ctrlKey: false });
      expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["Title", "Labels", "Repository", "Points", "Open", "Lit", "Size"]);
      fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));
      await waitFor(() => expect(document.activeElement?.textContent).toContain("Add condition"));

      // The service's own labels, read with the event's settings.
      await waitFor(() => expect(events.names).toHaveBeenCalledWith({ projectId: "project_1", connectionId: "conn_l", field: "labels", settings: { team_id: "t2" } }));
      fireEvent.click(screen.getByLabelText("Labels values"));
      fireEvent.click(await screen.findByRole("button", { name: "Bug" }));
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      expect(screen.getByRole("combobox", { name: "Labels operator" }).textContent).toBe("Any of");
      // A picked name reads as it does in the list.
      const odd = "Needs⟨2 spaces⟩QA";
      for (const text of [`Bug, ${odd}`, "Bug"]) {
        fireEvent.click(screen.getByLabelText("Labels values"));
        fireEvent.click(await screen.findByRole("button", { name: odd }));
        fireEvent.keyDown(document.activeElement!, { key: "Escape" });
        expect(screen.getByLabelText("Labels values").textContent).toBe(text);
      }
      // Nothing lists this one, so it's typed.
      await add("Repository");
      expect(screen.getByLabelText("Repository values").textContent).toBe("Type a value");
      fireEvent.click(screen.getByLabelText("Repository values"));
      expect(screen.getByText("Type a value.")).toBeTruthy();
      fireEvent.change(screen.getByPlaceholderText("Type repository..."), { target: { value: "acme/web" } });
      fireEvent.click(screen.getByRole("button", { name: /Use .acme/ }));
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      await add("Points");
      fireEvent.keyDown(screen.getByRole("combobox", { name: "Points operator" }), { key: "Enter" });
      expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Is any of", "At least", "At most"]);
      fireEvent.click(screen.getByRole("option", { name: "At least" }));
      fireEvent.change(await screen.findByLabelText("Points at least"), { target: { value: "3" } });
      await add("Open");
      expect(screen.getByRole("combobox", { name: "Open" }).textContent).toBe("Yes");
      fireEvent.keyDown(screen.getByRole("combobox", { name: "Open" }), { key: "Enter" });
      fireEvent.click(screen.getByRole("option", { name: "No" }));
      await add("Size");
      fireEvent.click(screen.getByLabelText("Size values"));
      fireEvent.change(screen.getByPlaceholderText("Search size..."), { target: { value: "huge" } });
      expect(screen.queryByRole("button", { name: /Use/ })).toBeNull();
      fireEvent.change(screen.getByPlaceholderText("Search size..."), { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: "Big" }));
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });

      // A field called like one of Convoy's own isn't it, and one that the catalog lost stays until it is removed.
      expect(screen.getByText("When Linear reports “Issue created” and 6 more conditions pass, start a thread.")).toBeTruthy();
      expect(screen.getByLabelText<HTMLInputElement>("Mood").disabled).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      const conditions = [
        lost, { field: "labels", operator: "any_of", values: ["Bug"], label: "Labels" }, { field: "repository", operator: "any_of", values: ["acme/web"], label: "Repository" },
        { field: "points", operator: "at_least", values: ["3"], label: "Points" }, { field: "open", operator: "any_of", values: ["false"], label: "Open" }, { field: "new_status", operator: "any_of", values: ["Big"], label: "Size" },
      ];
      await waitFor(() => expect(updateMock).toHaveBeenLastCalledWith(expect.objectContaining({ trigger: { kind: "connection.event", conditions, source } })));

      // With another setting Convoy asks for the event as it is now, so a field that isn't there can't count. It doesn't go away by itself.
      updateMock.mockClear();
      await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(false));
      events.names.mockReturnValue(new Promise(() => {}));
      fireEvent.change(screen.getByLabelText("Team"), { target: { value: "t3" } });
      // Until this team's labels are there, the other one's aren't offered.
      fireEvent.click(screen.getByLabelText("Labels values"));
      expect([screen.queryByRole("button", { name: "UI" }), screen.queryByRole("button", { name: "Bug" })?.textContent]).toEqual([null, "Bug"]);
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(screen.getByText("This event has no “Mood” anymore. Remove the condition")).toBeTruthy();
      expect(updateMock).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Remove Mood" }));
      expect(screen.queryByText(/no “Mood”/)).toBeNull();

      // Another event keeps the conditions it has fields for. Many fields get a search.
      fireEvent.click(screen.getByLabelText("Trigger"));
      fireEvent.click(row(/^Acme Linear/));
      fireEvent.click(row("Many"));
      expect(screen.getByLabelText("Labels values").textContent).toBe("Bug");
      fireEvent.click(screen.getByRole("button", { name: "Add condition" }));
      fireEvent.change(screen.getByPlaceholderText("Search fields..."), { target: { value: "part 11" } });
      expect(row("Part 11")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Part 1" })).toBeNull();
      fireEvent.click(row("Part 11"));
      expect(screen.getByLabelText("Part 11 contains")).toBeTruthy();
      // The precheck gets the event, so its field shows how to read it.
      fireEvent.click(screen.getByText("Bash precheck"));
      expect(screen.getByText(/The script gets the event as JSON in \$CONVOY_EVENT\./)).toBeTruthy();
      expect(screen.getByLabelText<HTMLTextAreaElement>("Bash script").placeholder).toContain('<<< "$CONVOY_EVENT"');
      // For Convoy's own trigger, "Repository" is another field.
      fireEvent.click(screen.getByLabelText("Trigger"));
      fireEvent.click(row("Pull request opened"));
      expect(screen.getByText("No conditions")).toBeTruthy();
      expect(screen.queryByText(/CONVOY_EVENT/)).toBeNull();
    });

    // Closest: "a paused list says why…", whose automation still starts.
    test("an automation that no admin allowed to start on its event says so, and an admin allows it there", { timeout: 15_000 }, async () => {
      events.list.mockResolvedValue(connections);
      events.choices.mockReset().mockRejectedValue(new Error("down"));
      events.usage = { events: 1280 };
      const source = { connectionId: "conn_l", provider: "linear", service: "Linear", event: "ISSUE", name: "Issue created", version: "7", settings: [{ name: "team_id", label: "Team", value: "t2", shown: "Design" }] };
      const open = (over: object = {}, list: object = { review: "3.a", paused: null, tools: [] }) => {
        cleanup();
        live.automation = { ...stored, trigger: { kind: "connection.event", conditions: [], source }, startBlock: "waiting", ...over };
        integrations.list = list;
        render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
      };
      open();
      expect(screen.getByRole("alert").textContent).toBe("This automation doesn’t start on Linear events until you allow it.Allow");
      let allowed = (_review: string) => {};
      confirmMock.mockReturnValueOnce(new Promise((resolve) => (allowed = resolve)));
      fireEvent.click(row("Allow"));
      await waitFor(() => expect(confirmMock).toHaveBeenLastCalledWith({ automationId: "auto_1", review: "3.a" }));
      // The admin's own click changes what the page is for, so an edit waits for the answer, and then saves.
      fireEvent.click(screen.getByLabelText("Background thread"));
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
      await act(async () => allowed("3.a.b"));
      fireEvent.click(row("Save"));
      await waitFor(() => expect(updateMock).toHaveBeenLastCalledWith(expect.objectContaining({ review: "3.a.b" })));
      fireEvent.click(screen.getByLabelText("Background thread"));
      updateMock.mockClear();
      expect(screen.getByText("1,280 events this month")).toBeTruthy();
      // Without the list its ID can still be typed. Looking at it changes nothing.
      await waitFor(() => expect(screen.getByLabelText("Team").textContent).toBe("Design"));
      fireEvent.click(screen.getByLabelText("Team"));
      expect(await screen.findByText("Couldn’t load the list.")).toBeTruthy();
      expect(screen.getByLabelText<HTMLInputElement>("Team").value).toBe("t2");
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
      // Composio's own reason is about the whole automation, so it stays in sight over the runs.
      const eventError = "This event couldn’t be turned on. Composio says: “Team not found.”";
      open({ startBlock: undefined, eventError });
      expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([eventError]);
      // Composio is asked again by a save, so it works without a change, and says that there is none.
      await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(false));
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(updateMock.mock.calls).toEqual([[{ automationId: "auto_1" }]]));
      updateMock.mockClear();
      // Nothing was edited, so leaving doesn't ask.
      const unload = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
      open({ startBlock: undefined, eventError });
      await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(false));
      expect(unload()).toBe(false);
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed" } });
      expect(unload()).toBe(true);
      // Convoy refuses that save from anyone who can't manage the automation.
      open({ startBlock: undefined, eventError, canManage: false });
      await waitFor(() => expect(screen.getByLabelText("Team").textContent).toBe("Design"));
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
      open({ startBlock: undefined, eventError });
      fireEvent.mouseDown(screen.getByRole("tab", { name: "Runs" }));
      expect(screen.getByRole("alert").textContent).toBe(eventError);
      fireEvent.mouseDown(screen.getByRole("tab", { name: "Edit" }));
      expect(automationProblem({ actingUser: { name: "Sam" }, eventError, lastRun: { at: 1, outcome: "skipped", reason: "failed" } } as never)).toBe("Its event couldn't be turned on");
      open({ startBlock: undefined, toolsPaused: true }, { review: "4.a", paused: [{ by: "Sam", kind: "agent", name: "Triage" }], tools: [create] });
      expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual(["Sam edited the agent Triage. This automation doesn't start until you approve the edit.Approve"]);
      open({ startBlock: "gone" });
      expect(screen.getByRole("alert").textContent).toBe("This automation doesn’t start, because the Linear connection it used is gone. Pick another trigger.");
      open({ startBlock: "resource" });
      expect(screen.getByRole("alert").textContent).toBe("This automation doesn’t start, because the Linear connection can’t use Design anymore. Pick another team.");
      // One click allows both, so both are there.
      open({ toolsPaused: true }, { review: "4.a", paused: [{ by: "Sam", kind: "agent", name: "Triage" }], tools: [create] });
      expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual(["Sam edited the agent Triage. This automation doesn’t start on Linear events until you allow it.Allow"]);
      // It allows what is saved, so it goes once the form differs. Save says what the admin saw, which allows the event too.
      fireEvent.click(row("Edit the prompt"));
      expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
      fireEvent.click(row("Save"));
      await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
      expect(updateMock.mock.calls[0][0]).toMatchObject({ review: "4.a", actions: [{ kind: "start_thread" }] });
      // Who can't change it reads the names, and asks for no list.
      events.list.mockClear();
      [live.canUseThreads, live.canEditProject] = [false, false];
      open();
      expect(screen.getByRole("alert").textContent).toBe("This automation doesn’t start on Linear events until a workspace admin allows it.");
      expect(screen.getByLabelText<HTMLInputElement>("Team").value).toBe("Design");
      expect(events.list).not.toHaveBeenCalled();
      // Whose account it is, and who can write there, don't wait for the catalog.
      [live.canUseThreads, live.canEditProject] = [true, true];
      events.list.mockReturnValue(new Promise(() => {}));
      const orb = (settings: object[]) => ({ trigger: { kind: "connection.event", conditions: [], source: { connectionId: "conn_z", provider: "zorb", service: "Zorb", event: "FOUND", name: "Orb found", version: "6", settings } } });
      open(orb([]), { review: "3.a", paused: null, tools: [], connection: "Caves" });
      expect(screen.getByLabelText("Trigger").textContent).toBe("Orb foundCaves");
      expect(screen.getByText(/which can steer it/)).toBeTruthy();
      // One that only makes a task waits for an admin too, and no agent reads what outsiders write.
      open({ ...orb([]), actions: [{ kind: "create_task", listKey: "list:now" }] });
      expect(screen.getByRole("alert").textContent).toBe("This automation doesn’t start on Zorb events until you allow it.Allow");
      expect(screen.getByText("This automation creates tasks from what people outside your team write in Zorb. A task can set off other automations.")).toBeTruthy();
      expect(screen.getByText("When Zorb reports “Orb found”, create a task.")).toBeTruthy();
      expect(["Title", "Description"].map((name) => screen.getByRole("textbox", { name }).textContent)).toEqual(["{{event.title}}", "{{event.description}}"]);
      // The catalog has a new required setting, and lost one. Neither stops an edit of the prompt, and what is allowed stays in sight.
      events.list.mockResolvedValue(connections);
      open(orb([{ name: "spell", label: "Spell", value: "xyzzy" }]));
      expect(await screen.findByLabelText("Cave ID")).toBeTruthy();
      expect(screen.getByLabelText<HTMLInputElement>("Spell")).toMatchObject({ value: "xyzzy", disabled: true });
      fireEvent.click(row("Edit the prompt"));
      fireEvent.click(row("Save"));
      await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(false));
      // Nor an edit of the conditions.
      const { trigger } = orb([]);
      open({ trigger: { ...trigger, conditions: [{ field: "size", operator: "any_of", values: ["Big"], label: "Size" }] } });
      expect(await screen.findByLabelText("Cave ID")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Remove Size" }));
      fireEvent.click(row("Save"));
      await waitFor(() => expect(updateMock).toHaveBeenLastCalledWith(expect.objectContaining({ trigger })));
      await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(false));
      // Nor does a value that the catalog lost: the field says what is allowed until another is picked.
      open(orb([{ name: "cave", label: "Cave ID", value: "c_1" }, { name: "color", label: "Color", value: "pink" }, { name: "lit", label: "Lit", value: "manual" }]));
      await waitFor(() => expect(screen.getByLabelText("Color").textContent).toBe("pink"));
      await waitFor(() => expect(screen.getByLabelText("Lit").textContent).toBe("manual"));
      fireEvent.keyDown(screen.getByLabelText("Color"), { key: "Enter" });
      expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Not set", "pink", "red", "blue"]);
      // Two teams of one name have their IDs behind it, in the field and in its list.
      events.choices.mockReset().mockResolvedValue([{ id: "t1", name: "Platform" }, { id: "t2", name: "Platform" }]);
      open();
      fireEvent.click(await screen.findByRole("button", { name: "Team" }));
      expect(await screen.findByRole("button", { name: "Platform (t1)" })).toBeTruthy();
      expect(screen.getByLabelText("Team").textContent).toBe("Platform (t2)");
      open(orb([{ name: "spell", label: "Spell", value: "xyzzy" }]));
      await screen.findByLabelText("Cave ID");
      // A new value counts for the event as it is now.
      fireEvent.change(screen.getByLabelText("Cave ID"), { target: { value: "c_1" } });
      expect(screen.queryByLabelText("Spell")).toBeNull();
      [live.canUseThreads, live.canEditProject, events.usage] = [true, true, null];
    });

    test("an admin sets tools in a list of those that change data, and Save sends them with what the page showed", async () => {
      show({ review: "3", paused: null, tools: [] });
      expect(screen.getByText("No integrations").nextSibling?.textContent).toBe("Every change needs approval.");
      expect(screen.queryByText("This automation reads what people outside your team write in GitHub issues, which can steer it.")).toBeNull();
      fireEvent.pointerDown(screen.getByRole("button", { name: "Add integration" }), { button: 0, ctrlKey: false });
      // Not one with only reads, and not one that doesn't work.
      expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Acme"]);
      fireEvent.click(screen.getByRole("menuitem", { name: "Acme" }));
      const dialog = within(await screen.findByRole("dialog", { name: "Acme" }));
      // Those that are on for the project first. The reads aren't here, and the one list needs no header.
      const rows = async () => within(await dialog.findByRole("group", { name: "Tools that change data" })).getAllByRole("listitem").map((row) => row.textContent);
      expect(await rows()).toEqual(["Create issueAsk first", "Delete issueCan delete or overwriteAsk first", "Create labelOff in this workspace"]);
      expect(dialog.queryByRole("switch")).toBeNull();
      expect(dialog.getAllByRole("group")).toHaveLength(1);
      expect(dialog.queryByText(/^Changes|Read-only|approval/)).toBeNull();
      expect(dialog.getByRole("link").getAttribute("href")).toBe("/o/acme/WEB/settings/integrations?connection=conn_1&tab=agent");
      fireEvent.click(dialog.getByRole("button", { name: "Create label" }));
      expect(dialog.getByText("Adds a label.")).toBeTruthy();
      fireEvent.click(dialog.getByRole("button", { name: "Enabled only" }));
      expect(await rows()).toHaveLength(2);
      await set("Create issue", "Always allow");
      await set("Delete issue", "Always allow");
      // Leaving through the link asks first, because the choices are in the form already.
      fireEvent.click(dialog.getByRole("button", { name: "Enabled only" }));
      fireEvent.click(dialog.getByRole("link"));
      fireEvent.click(within(screen.getByRole("dialog", { name: "Unsaved changes" })).getByRole("button", { name: "Stay" }));
      fireEvent.click(dialog.getByRole("button", { name: "Done" }));
      const [row] = within(screen.getByRole("list", { name: "Integrations" })).getAllByRole("listitem");
      expect(row.textContent).toBe("Acme2 tools");
      // Outsiders set it off only with the box checked.
      expect(screen.queryByText("This automation reads what people outside your team write in GitHub issues, which can steer it.")).toBeNull();
      const outsiders = screen.getByRole("checkbox", { name: /people outside the repository/ });
      fireEvent.click(outsiders);
      expect(screen.getByText("This automation reads what people outside your team write in GitHub issues, which can steer it.")).toBeTruthy();
      fireEvent.click(outsiders);
      expect(screen.queryByText("This automation reads what people outside your team write in GitHub issues, which can steer it.")).toBeNull();
      // The one integration there is has its row, so there is none to add.
      expect(screen.queryByRole("button", { name: "Add integration" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(updateMock).toHaveBeenLastCalledWith({ automationId: "auto_1", review: "3", tools: [sent(create), sent(remove)] });
    });

    test("a tool goes back to Ask first, and one that became able to delete since asks until an admin allows it again", async () => {
      show({ review: "3.a", paused: null, tools: [create, { ...remove, destructive: false }] });
      fireEvent.click(screen.getByRole("button", { name: "Edit Acme" }));
      expect((await screen.findByRole("combobox", { name: "Create issue" })).textContent).toBe("Always allow");
      expect(screen.getByRole("combobox", { name: "Delete issue" }).textContent).toBe("Ask first");
      await set("Delete issue", "Always allow");
      await set("Create issue", "Ask first");
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      expect(screen.getByText("1 tool")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(updateMock).toHaveBeenLastCalledWith({ automationId: "auto_1", review: "3.a", tools: [sent(remove)] });
    });

    test("without the gateway's answer the dialog says so and tries again", async () => {
      show();
      integrations.tools.mockReset().mockRejectedValueOnce(new Error("down")).mockResolvedValue({ version: "v", latest: "v", review: "r", locked: 0, tools: offered });
      fireEvent.click(screen.getByRole("button", { name: "Edit Acme" }));
      expect(await screen.findByText(/Couldn’t load the tools/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByRole("combobox", { name: "Create issue" })).toBeTruthy();
      // With only reads there is nothing to choose, to search or to turn on.
      cleanup();
      show();
      integrations.tools.mockResolvedValue({ version: "v", latest: "v", review: "r", locked: 0, tools: offered.filter(({ effect }) => effect === "read") });
      fireEvent.click(screen.getByRole("button", { name: "Edit Acme" }));
      expect(await screen.findByText("This connection has no tools that change data.")).toBeTruthy();
      const dialog = within(screen.getByRole("dialog", { name: "Acme" }));
      for (const role of ["textbox", "searchbox", "listitem", "link"]) expect(dialog.queryByRole(role)).toBeNull();
    });

    test("removing an integration saves the rest, and a save without a change to the list leaves it out", () => {
      show();
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(updateMock).toHaveBeenLastCalledWith({ automationId: "auto_1", name: "Renamed" });
      cleanup();
      show();
      fireEvent.click(screen.getByRole("button", { name: "Remove Acme" }));
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(updateMock).toHaveBeenLastCalledWith({ automationId: "auto_1", review: "3.a", tools: [] });
    });

    // Closest: the two above. The admin's has one connection, whose button goes, and the other looks only at what Save sends.
    test("the first integration takes the empty text away and leaves the button, and someone who can only look gets the text alone", async () => {
      show({ review: "3", paused: null, tools: [] }, [{ ...on, connectionId: "conn_4", name: "Beta" }]);
      const add = screen.getByRole("button", { name: "Add integration" });
      fireEvent.pointerDown(add, { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Acme" }));
      await screen.findByRole("dialog", { name: "Acme" });
      await set("Create issue", "Always allow");
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      expect(screen.queryByText("No integrations")).toBeNull();
      expect(screen.getByRole("button", { name: "Add integration" })).toBe(add);
      await waitFor(() => expect(document.activeElement).toBe(add));
      cleanup();
      live.canEditProject = false;
      show({ review: "3", paused: null, tools: [] });
      expect(screen.getByText("No integrations").nextSibling?.textContent).toBe("Every change needs approval.");
      expect(screen.queryByRole("button", { name: "Add integration" })).toBeNull();
      live.canEditProject = true;
    });

    test("a paused list says why, and only an admin approves the edit, for what the form opened with", async () => {
      const paused = { review: "4.a", paused: [{ by: "Sam", kind: "agent", name: "Triage" }], tools: [create] };
      const page = show(paused);
      expect(screen.getByRole("alert").textContent).toBe("Sam edited the agent Triage. This automation asks before each change until you approve the edit.Approve");
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
      await waitFor(() => expect(confirmMock).toHaveBeenLastCalledWith({ automationId: "auto_1", review: "4.a" }));
      // Someone changes it again behind the open page, so what the form shows can't be approved anymore.
      integrations.list = { ...paused, review: "5.a" };
      page.rerender(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
      expect(within(screen.getByRole("alert")).getAllByRole("button").map((button) => button.textContent)).toEqual(["Reload"]);
      // With unsaved edits it asks first, and only once: the browser's own question doesn't follow. Safari on iOS has none.
      const reload = vi.fn();
      vi.stubGlobal("location", { ...window.location, origin: window.location.origin, reload });
      const unload = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
      const leaving = () => within(screen.getByRole("dialog", { name: "Unsaved changes" }));
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed" } });
      fireEvent.click(screen.getByRole("button", { name: "Reload" }));
      fireEvent.click(leaving().getByRole("button", { name: "Stay" }));
      expect([reload.mock.calls.length, unload(), screen.queryByRole("dialog")]).toEqual([0, true, null]);
      fireEvent.click(screen.getByRole("button", { name: "Reload" }));
      fireEvent.click(leaving().getByRole("button", { name: "Leave without saving" }));
      expect([reload.mock.calls.length, unload()]).toEqual([1, false]);
      // Without edits there is nothing to ask.
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Review PRs" } });
      fireEvent.click(screen.getByRole("button", { name: "Reload" }));
      expect([reload.mock.calls.length, screen.queryByRole("dialog")]).toEqual([2, null]);
      vi.unstubAllGlobals();
      cleanup();
      live.canEditProject = false;
      show({ ...paused, paused: [{ by: "Sam", kind: "automation" }, { by: "Kim", kind: "prompt", name: "file" }] });
      expect(screen.getByRole("alert").textContent).toBe("Sam edited this automation and Kim edited the prompt /file. This automation asks before each change until a workspace admin approves the edits.");
      expect(screen.getByText("1 tool")).toBeTruthy();
      cleanup();
      show({ ...paused, paused: [{ by: "Sam", kind: "automation" }] });
      expect(screen.getByRole("alert").textContent).toBe("Sam edited this automation. It asks before each change until a workspace admin approves the edit.");
      for (const name of ["Approve", "Add integration", "Edit Acme", "Remove Acme"]) expect(screen.queryByRole("button", { name })).toBeNull();
      live.canEditProject = true;
    });

    test("only an automation that starts a thread has the section", () => {
      live.automation = { ...stored, actions: [{ kind: "generate_pr_guide", composer }] };
      render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
      expect(screen.queryByText("Integrations")).toBeNull();
      cleanup();
      show();
      expect(screen.getByText("Integrations")).toBeTruthy();
      // Connections is a preview. Without it nobody can add one, so only a list that is there shows.
      window.localStorage.setItem(DEV_SETTINGS.connectionsPreview.storageKey, "0");
      cleanup();
      show();
      expect(screen.getByText("Integrations")).toBeTruthy();
      cleanup();
      show({ review: "3", paused: null, tools: [] });
      expect(screen.queryByText("Integrations")).toBeNull();
    });
  });

  test("a run limit pause shows the warning with Resume, and the runs list links what each run was about and only the viewer's threads", () => {
    live.automation = { ...stored, paused: true, pauseReason: "run_limit", runWindow: { startedAt: 0, count: 2 } };
    runs.results = [
      { _id: "run_6", at: Date.now(), about: { kind: "pull_request", id: "pr_7" }, aboutLabel: "PR 7", outcome: "pending" },
      { _id: "run_5", at: Date.now(), about: { kind: "pull_request", id: "pr_6" }, aboutLabel: "PR 6", outcome: "skipped", reason: "precheck", error: "No work", exitCode: 1 },
      { _id: "run_4", at: Date.now(), about: { kind: "commit", repositoryId: "repo_1", sha: "a5fc3ef0", repository: "acme/web" }, aboutLabel: "acme/web main @ a5fc3ef", outcome: "ran" },
      { _id: "run_3", at: Date.now(), about: { kind: "issue", id: "issue_7", repositoryId: "repo_1", number: 7 }, aboutLabel: "acme/web#7 Login fails", outcome: "ran" },
      { _id: "run_2", at: Date.now(), about: { kind: "pull_request", id: "pr_2", repositoryId: "repo_1", number: 5 }, aboutLabel: "acme/web#5 PR 5", outcome: "skipped", reason: "run_limit" },
      { _id: "run_1", at: Date.now(), about: { kind: "pull_request", id: "pr_1" }, aboutLabel: "acme/web#4 PR 4", outcome: "ran", threadId: "thread_1" },
      { _id: "run_q", at: Date.now(), about: { kind: "pull_request", id: "pr_9" }, aboutLabel: "acme/web#9 PR 9", outcome: "queued" },
      { _id: "run_0", at: Date.now(), about: { kind: "task", id: "task_1" }, aboutLabel: "WEB-3 Fix it", outcome: "ran" },
      { _id: "run_e", at: Date.now(), about: { kind: "connection_event", provider: "zorb", url: "https://zorb.example/7" }, aboutLabel: "Red orb", outcome: "ran" },
      { _id: "run_f", at: Date.now(), about: { kind: "connection_event", provider: "zorb" }, aboutLabel: "Blue orb", outcome: "ran" },
    ];
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.getByRole("alert").textContent).toContain("Paused after 2 runs in an hour");
    expect(screen.queryByText("acme/web#5 PR 5")).toBeNull();
    pickTab("Runs");
    // What is about the whole automation stays above both tabs.
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(setPausedMock).toHaveBeenCalledWith({ automationId: "auto_1", paused: false });
    expect(screen.getByText("acme/web#5 PR 5").closest("li")?.textContent).toContain("Runs per hour reached");
    expect(screen.getByText("acme/web#9 PR 9").closest("li")?.textContent).toContain("Queued: waiting for the automation space");
    expect(screen.getByText("Precheck pending")).toBeTruthy();
    expect(screen.getByText("Skipped: No work")).toBeTruthy();
    expect(screen.getByText("Exit 1")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Open thread" }).map((link) => link.getAttribute("href"))).toEqual(["/o/acme/WEB/threads/thread_1"]);
    // A pull request and an issue open in Convoy by repository ID, so a rename keeps them; a commit opens on GitHub in a new tab.
    expect(screen.getByRole("link", { name: "acme/web#5 PR 5" }).getAttribute("href")).toBe("/o/acme/WEB/pull-requests?repo=repo_1&pr=5");
    expect(screen.getByRole("link", { name: "acme/web#7 Login fails" }).getAttribute("href")).toBe("/o/acme/WEB/issues?repo=repo_1&issue=7");
    const commit = screen.getByRole("link", { name: "acme/web main @ a5fc3ef" });
    expect([commit.getAttribute("href"), commit.getAttribute("target"), commit.getAttribute("rel")]).toEqual(["https://github.com/acme/web/commit/a5fc3ef0", "_blank", "noopener noreferrer"]);
    const orb = screen.getByRole("link", { name: "Red orb" });
    expect([orb.getAttribute("href"), orb.getAttribute("target"), orb.getAttribute("rel")]).toEqual(["https://zorb.example/7", "_blank", "noopener noreferrer"]);
    expect(screen.queryByRole("link", { name: "Blue orb" })).toBeNull();
    // A row from before these links, or about a task, is text.
    expect(screen.queryByRole("link", { name: "acme/web#4 PR 4" })).toBeNull();
    expect(screen.queryByRole("link", { name: "WEB-3 Fix it" })).toBeNull();
    // A failed last run's "See its runs" moves focus to Runs, not only the view (UXR OS-2801 round 2).
    cleanup();
    window.history.replaceState(null, "", PAGE);
    live.automation = { ...stored, lastRun: { at: 0, outcome: "skipped", reason: "failed" } };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    fireEvent.click(screen.getByRole("button", { name: "See its runs" }));
    const tab = screen.getByRole("tab", { name: "Runs" });
    expect([document.activeElement, tab.getAttribute("aria-selected"), address()]).toEqual([tab, "true", `${PAGE}?tab=runs`]);
    expect(screen.getByRole("alert").textContent).toBe("The last run failed.");
  });

  // Closest: the run list test above, which opens the form first. None opens an address, or waits for the page.
  test("an address opens its tab, loading too, and a new automation has no tabs", () => {
    const selected = () => screen.getByRole("tab", { selected: true }).textContent;
    const show = (to: string) => {
      cleanup();
      window.history.replaceState(null, "", to);
      render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    };
    live.automation = undefined;
    show(`${PAGE}?tab=runs`);
    expect(screen.getByLabelText("Loading runs")).toBeTruthy();
    show(PAGE);
    expect(screen.queryByLabelText("Loading runs")).toBeNull();
    live.automation = stored;
    show(PAGE);
    expect(selected()).toBe("Edit");
    show(`${PAGE}?tab=nope`);
    expect(selected()).toBe("Edit");
    // Where the list was before it had a tab.
    for (const to of [`${PAGE}?tab=runs`, `${PAGE}#automation-runs`]) {
      show(to);
      expect(selected()).toBe("Runs");
      expect(screen.getByRole("region", { name: "No runs yet" })).toBeTruthy();
    }
    pickTab("Edit");
    expect([selected(), address()]).toEqual(["Edit", PAGE]);
    cleanup();
    live.automation = null;
    render(<AutomationSettingsPage mode="create" />);
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.getByLabelText("Name")).toBeTruthy();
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

  test("a checks failed rule reads its branch, and the branch picker suggests the pull requests' target branches", async () => {
    // Closest: the repository test above, on a pull request Trigger, whose branch reads "into".
    live.automation = {
      ...stored,
      trigger: {
        kind: "commit.checks_failed",
        conditions: [
          { field: "repository", operator: "any_of", values: ["repo_1"] },
          { field: "branch", operator: "any_of", values: ["main"] },
        ],
      },
    };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    await waitFor(() => expect(screen.getByText("When checks fail in acme/web on main, start a thread.")).toBeTruthy());
    fireEvent.click(screen.getByLabelText("Branch values"));
    expect(await screen.findByRole("button", { name: "release" })).toBeTruthy();
    // With no branch, every branch runs it.
    cleanup();
    live.automation = { ...stored, trigger: { kind: "commit.checks_failed", conditions: [] } };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    expect(screen.getByText("A failed check on any branch sets it off, pull request branches included.")).toBeTruthy();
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
    // Closest: the case test above, which stays on Is any of.
    live.automation = { ...stored, trigger: { kind: "pull_request.opened", conditions: [{ field: "target_branch", operator: "any_of", values: ["release/", "main"] }] } };
    render(<AutomationSettingsPage mode="detail" automationId="auto_1" />);
    const operator = screen.getByRole("combobox", { name: "Target branch operator" });
    expect(operator.textContent).toBe("Is any of");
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
