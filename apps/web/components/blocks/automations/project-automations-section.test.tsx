/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { appRoute, href } from "@/lib/navigation";
import { ProjectAutomationsSection } from "./project-automations-section";

// New file: no test renders the list. The row's warning and last result come from the Automation's own fields.
const live = vi.hoisted(() => ({ automations: [] as unknown[], requests: [] as unknown[], canChange: true, canUseThreads: true, save: vi.fn(), decide: vi.fn(), push: vi.fn() }));
const convexClient = vi.hoisted(() => ({ query: async () => [{ id: "repo_1", name: "acme/web" }] }));
vi.mock("convex/react", () => ({
  useQuery: (ref: string, args: unknown) =>
    args === "skip" ? undefined : ({ pending: live.requests, list: live.automations, runLimit: { runsPerHour: 100, canChange: live.canChange } } as Record<string, unknown>)[ref],
  useMutation: (ref: string) => ref === "setRunLimit" ? live.save : ref === "decide" ? live.decide : vi.fn(),
  useConvex: () => convexClient,
}));
vi.mock("@/convex/_generated/api", () => ({
  api: { automations: { core: { list: "list", runLimit: "runLimit", setRunLimit: "setRunLimit", setPaused: "setPaused", remove: "remove", repositories: "repositories" } }, integrations: { automationTools: { pending: "pending", decide: "decide" } } },
}));
vi.mock("@/lib/authz/use-project-permissions", () => ({ useProjectPermissions: () => ({ canUseThreads: live.canUseThreads }) }));
vi.mock("@/lib/navigation", async (importOriginal) => ({ ...(await importOriginal<object>()), useNavigation: () => ({ push: live.push }) }));

const base = {
  projectId: "project_1",
  paused: false,
  runAs: "member",
  trigger: { kind: "pull_request.opened", conditions: [{ field: "repository", operator: "any_of", values: ["repo_1"] }] },
  actions: [{ kind: "start_thread", composer: {}, background: true }],
  actingUser: { _id: "user_1", name: "Alice" },
  canManage: true,
  createdAt: 0,
};
const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000;

const section = () => <ProjectAutomationsSection projectId={"project_1" as never} organizationSlug="acme" projectAlias="WEB" />;
const renderSection = () => render(section());

describe("ProjectAutomationsSection", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    live.canChange = live.canUseThreads = true;
  });

  test("what agents asked for waits above the list in one deck, and says whose agent it was", async () => {
    vi.useFakeTimers();
    const request = { card: "thread_1", created: true, runsAs: null, review: "r", paused: null, askedBy: "Sam", trigger: "issue.opened", actions: ["start_thread"], hasConditions: false, event: null, outsideAuthors: null, prompt: "", project: { name: "Website", alias: "WEB", organizationSlug: "acme" }, tools: [{ connectionId: "c", operation: "LINEAR_CREATE_ISSUE", name: "Create issue", destructive: false, connection: "Acme", provider: "linear", service: "Linear" }] };
    live.automations = [{ ...base, _id: "a1", name: "One" }, { ...base, _id: "a2", name: "Two" }];
    const other = { ...request, card: "user_2", askedBy: "Kim", created: false, automationId: "a2", name: "Two", review: "r3" };
    live.requests = [{ ...request, automationId: "a1", name: "One" }, { ...request, automationId: "a2", name: "Two", review: "r2" }, other];
    const view = renderSection();
    const allow = () => screen.getByRole<HTMLButtonElement>("button", { name: "Allow" });
    const wait = () => act(() => void vi.advanceTimersByTime(1000));
    expect(screen.getByRole("button", { name: "3 pending requests" })).toBeTruthy();
    expect(within(screen.getByRole("group", { name: "Pending request: One" })).getByText("Sam’s agent set this up")).toBeTruthy();
    wait();
    await act(async () => fireEvent.click(allow()));
    expect(live.decide).toHaveBeenCalledExactlyOnceWith({ allow: true, items: [{ automationId: "a1", review: "r" }] });
    // The next card comes to where the first one was, under the pointer.
    live.requests = [other];
    view.rerender(section());
    expect(screen.getByText("Kim’s agent changed this")).toBeTruthy();
    expect(allow().disabled).toBe(true);
    wait();
    expect(allow().disabled).toBe(false);
    live.requests = [];
  });

  test("each row reads its rule, who it runs as, and its last result, or the warning that takes its place", async () => {
    live.automations = [
      { ...base, _id: "a1", name: "Ran", lastRun: { at: minutesAgo(5), outcome: "ran" } },
      { ...base, _id: "a2", name: "Limited", paused: true, pauseReason: "run_limit", runWindow: { startedAt: 0, count: 100 }, lastRun: { at: minutesAgo(1), outcome: "skipped", reason: "run_limit" } },
      { ...base, _id: "a3", name: "Gone", lastRun: { at: minutesAgo(1), outcome: "skipped", reason: "unavailable", missing: "acting_user" } },
      { ...base, _id: "a4", name: "Failed", lastRun: { at: minutesAgo(1), outcome: "skipped", reason: "failed" } },
      {
        ...base,
        _id: "a5",
        name: "Bounce",
        trigger: { kind: "task.status_changed", conditions: [{ field: "old_status", operator: "any_of", values: ["To Do"] }, { field: "new_status", operator: "any_of", values: ["In Progress"] }] },
        lastRun: { at: minutesAgo(1), outcome: "skipped", reason: "round_limit" },
      },
      // docs/specs/automations.md#create-a-task: the List warning comes from the List, so unarchiving it clears the last skip.
      { ...base, _id: "a6", name: "Import", goneList: "create_task", lastRun: { at: minutesAgo(5), outcome: "ran" } },
      { ...base, _id: "a7", name: "Matcher", goneList: "condition", lastRun: { at: minutesAgo(5), outcome: "ran" } },
      { ...base, _id: "a8", name: "Restored", lastRun: { at: minutesAgo(5), outcome: "skipped", reason: "unavailable", missing: "list" } },
      // A project run waiting for its workspace is neither skipped nor failed (CR OS-2921 round 1 #9).
      { ...base, _id: "a9", name: "Waiting", runAs: "project", lastRun: { at: minutesAgo(2), outcome: "queued" } },
      // On a connection's event (docs/specs/connectors.md#who-may-use-an-event).
      ...[{ name: "Orbs", lastRun: { at: minutesAgo(5), outcome: "ran" } }, { name: "Unallowed", startBlock: "waiting" }, { name: "Edited", toolsPaused: true }, { name: "Unplugged", startBlock: "gone" }].map((over) => ({ ...base, _id: over.name, trigger: { kind: "connection.event", conditions: [], source: { provider: "zorb", service: "Zorb", name: "Orb found" } }, ...over })),
    ];
    renderSection();
    const row = (name: string) => screen.getByText(name).closest("a")!.textContent;
    await waitFor(() => expect(row("Ran")).toContain("When a pull request opens in acme/web, start a thread · as Alice · ran 5m ago"));
    expect(row("Limited")).toContain("Paused after 100 runs in an hour");
    // The warning sits on the name's line, after the Paused badge (OS-2801 user review).
    const nameLine = screen.getByText("Paused after 100 runs in an hour").closest("[data-automation-problem]")!.parentElement!;
    expect(nameLine.textContent).toBe("LimitedPausedPaused after 100 runs in an hour");
    // Below sm the triangle takes the Trigger icon's place and the text stays for screen readers only (OS-2801 user review).
    const link = screen.getByText("Limited").closest("a")!;
    expect(link.querySelector("[data-automation-tile-warning]")!.getAttribute("class")).toContain("sm:hidden");
    expect(link.querySelector("[data-automation-tile-trigger]")!.getAttribute("class")).toContain("max-sm:hidden");
    expect(screen.getByText("Paused after 100 runs in an hour").closest("[data-automation-problem]")!.getAttribute("class")).toContain("max-sm:sr-only");
    const quiet = screen.getByText("Ran").closest("a")!;
    expect(quiet.querySelector("[data-automation-tile-warning]")).toBeNull();
    expect(quiet.querySelector("[data-automation-tile-trigger]")!.getAttribute("class") ?? "").not.toContain("hidden");
    expect(screen.getByRole("switch", { name: "Run Ran" })).toBeTruthy();
    expect(row("Gone")).toContain("Alice can no longer run this automation in this workspace");
    expect(row("Failed")).toContain("The last run failed");
    expect(row("Ran")).not.toContain("could not");
    expect(row("Bounce")).toContain("BounceRound limit reachedWhen a task's status changes from To Do to In Progress, start a thread · as Alice");
    expect(row("Import")).toContain("The List for new tasks is archived or deleted");
    expect(row("Matcher")).toContain("A List in its conditions is archived or deleted");
    expect(row("Restored")).toContain("skipped 5m ago");
    expect(row("Restored")).not.toContain("archived or deleted");
    expect(row("Waiting")).toContain("as Workspace · queued 2m ago");
    expect(row("Orbs")).toContain("OrbsWhen Zorb reports “Orb found”, start a thread · as Alice · ran 5m ago");
    expect(row("Unallowed")).toContain("Doesn't start until an admin allows it");
    expect(row("Edited")).toContain("Doesn't start until an admin approves an edit");
    expect(row("Unplugged")).toContain("The connection it starts on is gone");
  });

  test("with no automations, templates open drafts and Runs per hour is hidden", async () => {
    live.automations = [];
    renderSection();
    expect(screen.getByText("No automations yet")).toBeTruthy();
    const newHref = href(appRoute.projectAutomationNew("acme", "WEB"));
    expect(screen.getByRole("link", { name: "New automation" }).getAttribute("href")).toBe(newHref);
    for (const [name, template] of [
      ["Write a PR Guide", "pr-guide"],
      ["Issue to task", "issue-task"],
      ["Debug failures", "debug-checks"],
      ["Plan new tasks", "plan-tasks"],
    ]) {
      fireEvent.click(screen.getByRole("button", { name }));
      expect(href(live.push.mock.lastCall![0])).toBe(`${newHref}?template=${template}`);
    }
    expect(screen.queryByLabelText("Runs per hour")).toBeNull();
  });

  // The empty test above has no limit to edit, and the row test covers only what rows say.
  test("with an automation, Runs per hour saves inline", async () => {
    live.automations = [{ ...base, _id: "a1", name: "Ran" }];
    renderSection();
    expect((screen.getByLabelText("Runs per hour") as HTMLInputElement).value).toBe("100");
    // Invalid limits stay local.
    fireEvent.change(screen.getByLabelText("Runs per hour"), { target: { value: "0" } });
    expect(screen.getByText("Enter a whole number from 1 to 10,000.")).toBeTruthy();
    expect(screen.getByLabelText("Runs per hour").getAttribute("aria-invalid")).toBe("true");
    fireEvent.blur(screen.getByLabelText("Runs per hour"));
    expect(live.save).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Runs per hour"), { target: { value: "" } });
    expect(screen.getByText("Enter a whole number from 1 to 10,000.")).toBeTruthy();
    const input = screen.getByLabelText("Runs per hour");
    fireEvent.keyDown(input, { key: "Escape" });
    expect((input as HTMLInputElement).value).toBe("100");
    input.focus();
    fireEvent.change(input, { target: { value: "42" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(live.save).toHaveBeenCalledWith({ projectId: "project_1", runsPerHour: 42 }));
  });

  // The admin tests above cannot cover a viewer without either permission.
  test("viewers can read the limit but cannot create rules or edit the limit", () => {
    live.automations = [{ ...base, _id: "a1", name: "Ran" }];
    live.canChange = live.canUseThreads = false;
    renderSection();
    expect((screen.getByLabelText("Runs per hour") as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByText("New automation")).toBeNull();
    cleanup();
    live.automations = [];
    renderSection();
    expect(screen.queryByText("New automation")).toBeNull();
    expect(screen.queryByText("Or start with a template")).toBeNull();
  });
});
