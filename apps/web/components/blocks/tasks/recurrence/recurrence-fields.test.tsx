/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "@/convex/_generated/dataModel";
import type { RecurrenceRule } from "@/lib/tasks/recurrence/rule";

// New module, so a new file: task-detail-metadata.test.tsx mocks it and checks only its place.
const { profilesMock, useQueryMock, agentsQueryMock, setMock, updateMock, removeMock, runNowMock, oneShotQueryMock, toastMock } = vi.hoisted(() => ({
  profilesMock: vi.fn(),
  useQueryMock: vi.fn(),
  agentsQueryMock: vi.fn(),
  updateMock: vi.fn(),
  setMock: vi.fn(),
  removeMock: vi.fn(),
  runNowMock: vi.fn(),
  oneShotQueryMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn() },
}));

const watchQuery = vi.hoisted(() => vi.fn(() => ({ onUpdate: vi.fn<(notify: () => void) => () => void>().mockReturnValue(vi.fn()), localQueryResult: vi.fn() })));
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, ...args: unknown[]) => (getFunctionName(ref).startsWith("agents/") ? agentsQueryMock : useQueryMock)(ref, ...args),
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (name === "tasks/core:update") return updateMock;
    return name.endsWith(":remove") ? removeMock : name.endsWith(":runNow") ? runNowMock : setMock;
  },
  useConvex: () => ({ query: oneShotQueryMock, watchQuery }),
}));
vi.mock("sonner", () => ({ toast: toastMock }));
// The real composer is a Tiptap editor; here it types a prompt, picks the profile's path and an agent, and shows the seeded prompt.
vi.mock("@/components/blocks/thread/thread-composer", () => ({
  ThreadComposer: ({
    initialInput,
    onInputChange,
    selectorsProps,
    workspaceSelector,
    workflowSelector,
  }: {
    initialInput: string;
    onInputChange: (text: string) => void;
    selectorsProps: { onPathChange: (profileId: string, pathId: string) => void; projectAgentId?: string; onProjectAgentChange: (id: string | undefined) => void };
    workspaceSelector: React.ReactNode;
    workflowSelector: React.ReactNode;
  }) => (
    <div>
      <p>Prompt: {initialInput}</p>
      <p>Agent: {selectorsProps.projectAgentId ?? "none"}</p>
      <button type="button" onClick={() => onInputChange("Triage")}>Type prompt</button>
      <button type="button" onClick={() => selectorsProps.onPathChange("profile_1", "path_1")}>Pick path</button>
      <button type="button" onClick={() => selectorsProps.onPathChange("profile_1", "folder_1")}>Pick folder</button>
      <button type="button" onClick={() => selectorsProps.onProjectAgentChange("agent_b")}>Pick Builder</button>
      {workspaceSelector}
      {workflowSelector}
    </div>
  ),
}));
// The real picker lists the project's workflows; here it picks one or none.
vi.mock("@/components/blocks/workflows/workflow-selector", () => ({
  WorkflowSelector: ({ value, onChange }: { value: { name: string } | null; onChange: (workflow: { _id: string; name: string } | null) => void }) => (
    <div>
      <p>Workflow: {value?.name ?? "none"}</p>
      <button type="button" onClick={() => onChange({ _id: "wf_1", name: "Release" })}>Pick Release</button>
      <button type="button" onClick={() => onChange(null)}>No workflow</button>
    </div>
  ),
}));
vi.mock("@/lib/routing/current-org-project-context", () => ({
  useOptionalCurrentOrgProject: () => ({ organizationId: "org_1", organizationSlug: "acme", projectAlias: "OS" }),
}));
vi.mock("@/lib/threads/hooks/use-cli-profiles", () => ({
  useCliProfiles: () => ({ profiles: profilesMock(), isLoading: false }),
}));
// The real picker reads Lists from Convex; here only the rows the popup adds and picks matter.
vi.mock("@/components/blocks/project/task-lists/task-list-management", () => ({
  TaskListPicker: ({ leadingRow, onSelectList }: { leadingRow: { label: string; onClick: () => void }; onSelectList: (list: { ref: string; name: string }) => void }) => (
    <div>
      <button type="button" onClick={leadingRow.onClick}>{leadingRow.label}</button>
      <button type="button" onClick={() => onSelectList({ ref: "SPRINT", name: "Sprint" })}>Sprint</button>
    </div>
  ),
}));
vi.mock("@/lib/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/navigation")>();
  return {
    ...actual,
    AppLink: ({ href, children, ...props }: { href: Parameters<typeof actual.href>[0]; children: React.ReactNode } & Omit<React.ComponentProps<"a">, "href">) => (
      <a href={actual.href(href)} {...props}>{children}</a>
    ),
    useRouteParams: () => ({ organizationSlug: "acme" }),
  };
});

import { RecurrenceChip, RecurrenceFields, RecurrenceMenuItems, RecurrenceOccurrences, RecurringTaskRow, RemoveRepeatDialog } from "./index";
import { threadDraftKey } from "@/components/blocks/thread/stored-thread-composer";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

const taskId = "task_1" as Id<"tasks">;
const rule: RecurrenceRule = { every: 1, unit: "week", weekdays: [1], dayOfMonth: 1, month: 0, time: "09:00" };
const plainTask = { _id: taskId, clientId: "client_1", refId: "OS-1", refNumber: 1, parentId: null, status: "To Do" as const, createdAt: 1, isArchived: false, delegatedToAgent: null };
const recurringTask = { ...plainTask, recurrence: { rule, timezone: "Asia/Tokyo", paused: false } };
const stored = {
  _id: "rec_1", taskId, rule, timezone: "Asia/Tokyo", paused: false, firstSlotAt: 1, nextFireAt: Date.parse("2030-01-07T00:00:00Z"), updatedAt: 1,
  actingUser: { name: "Alice", isMember: true },
  occurrences: [] as Array<{ _id: string; clientId: string; refId: string; name: string; status: string; slotAt: number }>,
  lastRun: null as null | Record<string, unknown>,
  skippedSinceSpawn: 0,
  startThread: false,
  datePrefix: true,
  backgroundThread: false,
  thread: null as null | Record<string, unknown>,
  agentGone: false,
};

const click = (element: HTMLElement) => act(async () => {
  fireEvent.click(element);
});

// Local times and zone names depend on the viewer's zone, so pin one with daylight saving.
const machineTimezone = process.env.TZ;
afterEach(() => {
  cleanup();
  process.env.TZ = machineTimezone;
});
const PROFILES = [{ _id: "profile_1", name: "laptop", isOnline: true, paths: [
  { id: "path_1", path: "/code", label: "code" },
  { id: "folder_1", path: "/work", label: "work" },
  { id: "repo_1", path: "/work/api", label: "api", kind: "repo", parentPathId: "folder_1" },
] }];

/** The viewer's zone name the popup adds after a local time when the rule runs elsewhere. */
const localZone = (slot: number) => new Intl.DateTimeFormat(undefined, { timeZoneName: "short" }).formatToParts(slot).find((part) => part.type === "timeZoneName")?.value;

beforeEach(() => {
  process.env.TZ = "America/Los_Angeles";
  // cmdk measures its list; jsdom has neither API.
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  vi.clearAllMocks();
  profilesMock.mockReturnValue(PROFILES);
  setMock.mockResolvedValue(null);
  updateMock.mockResolvedValue(null);
  agentsQueryMock.mockReturnValue([]);
  removeMock.mockResolvedValue(null);
  runNowMock.mockResolvedValue({ ok: true, occurrenceId: "task_2", refId: "OS-2" });
});

describe("RecurrenceFields", () => {
  test("a plain task saves the default weekly rule in the browser's timezone, without reading the Recurrence", async () => {
    render(<RecurrenceFields task={plainTask} />);
    expect(useQueryMock).toHaveBeenCalledWith(expect.anything(), "skip");

    await click(screen.getByRole("button", { name: /Does not repeat/ }));
    expect(screen.getByText("Every week on Mon at 09:00")).toBeTruthy();
    await click(screen.getByRole("button", { name: "Make recurring" }));

    expect(setMock).toHaveBeenCalledWith({ taskId, rule, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });

    // The date prefix is on by default; turning it off is saved.
    await click(screen.getByRole("button", { name: /Does not repeat/ }));
    const datePrefix = screen.getByRole("switch", { name: "Add the date to occurrence names" });
    expect(datePrefix.getAttribute("aria-checked")).toBe("true");
    await click(datePrefix);
    await click(screen.getByRole("button", { name: "Make recurring" }));
    expect(setMock).toHaveBeenLastCalledWith({ taskId, rule, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, datePrefix: false });
  });

  test("a Recurring task shows its rule, Next and Last run, and pauses from the popup", async () => {
    const lastRun = { outcome: "skipped", reason: "previous_open", slotAt: Date.parse("2029-12-31T00:00:00Z"), occurrenceRefId: "OS-3" };
    useQueryMock.mockReturnValue({ ...stored, lastRun, skippedSinceSpawn: 2 });
    const { rerender } = render(<RecurrenceFields task={recurringTask} />);

    expect(screen.getByText("Asia/Tokyo")).toBeTruthy();
    expect(screen.getByText("Next")).toBeTruthy();
    expect(screen.getByText("Skipped, OS-3 is still open").parentElement?.title).toBe("2 slots skipped since the last occurrence");
    // Next is local time beside a Tokyo rule, so it names the viewer's zone.
    expect(screen.getByText("Next").nextElementSibling?.textContent?.endsWith(` ${localZone(stored.nextFireAt)}`)).toBe(true);
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    expect(screen.getAllByText("Skipped, OS-3 is still open")).toHaveLength(2);
    // Keyboard users land in the form, not on the trigger behind it.
    expect(document.activeElement).toBe(screen.getByRole("spinbutton", { name: "Interval" }));
    expect(screen.getByText(new RegExp(`^Next \\(${localZone(stored.nextFireAt)}\\): `))).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    // Another client turns the date prefix off: the untouched switch follows it and the draft stays clean.
    useQueryMock.mockReturnValue({ ...stored, lastRun, skippedSinceSpawn: 2, datePrefix: false });
    rerender(<RecurrenceFields task={{ ...recurringTask }} />);
    expect(screen.getByRole("switch", { name: "Add the date to occurrence names" }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    await click(screen.getByRole("button", { name: "Pause" }));

    expect(setMock).toHaveBeenCalledWith({ taskId, paused: true });
  });

  // The test above opens it in the page; below 768 px the sidebar is a modal sheet with its own focus trap.
  test("inside a modal sheet, opening the popup still focuses Interval", async () => {
    useQueryMock.mockReturnValue(stored);
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>EMP-17</DialogTitle>
          <RecurrenceFields task={recurringTask} />
        </DialogContent>
      </Dialog>
    );
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    expect(document.activeElement).toBe(screen.getByRole("spinbutton", { name: "Interval" }));
  });

  test("an unavailable Last run names the Acting user only while they are still gone", () => {
    const lastRun = { outcome: "skipped", reason: "unavailable", slotAt: Date.parse("2029-12-31T00:00:00Z") };
    useQueryMock.mockReturnValue({ ...stored, lastRun, actingUser: { name: "Alice", isMember: false } });
    render(<RecurrenceFields task={recurringTask} />);
    expect(screen.getByText("Skipped, Alice is no longer in this workspace")).toBeTruthy();
    cleanup();

    // Bob saved Repeat and took over; the stored skip is about the user before him.
    useQueryMock.mockReturnValue({ ...stored, lastRun, actingUser: { name: "Bob", isMember: true } });
    render(<RecurrenceFields task={recurringTask} />);
    expect(screen.getByText("Skipped, the Acting user had left")).toBeTruthy();
    cleanup();

    useQueryMock.mockReturnValue({ ...stored, lastRun: { ...lastRun, missing: "cli_profile" } });
    render(<RecurrenceFields task={recurringTask} />);
    expect(screen.getByText("Skipped, the CLI profile is gone")).toBeTruthy();
    cleanup();

    // A created one links its Occurrence, as the Occurrences rows do.
    useQueryMock.mockReturnValue({ ...stored, lastRun: { outcome: "created", slotAt: lastRun.slotAt, occurrenceId: "task_3", occurrenceRefId: "OS-3" } });
    render(<RecurrenceFields task={recurringTask} />);
    expect(screen.getByText("OS-3").closest("a")?.getAttribute("href")).toBe("/o/acme/OS/tasks/OS-3");
  });

  // New: no test above mounts the composer or the Runs on row.
  test("Start a thread: Runs on and a gone profile's warning; the popup saves the switch and the picked composer", async () => {
    const projectId = "project_1" as Id<"projects">;
    const thread = { prompt: { displayContent: "Old" }, profileId: "profile_1", pathId: "path_1", cliType: "codex", profileName: "laptop", path: "/code", available: true };
    useQueryMock.mockReturnValue({ ...stored, targetList: null, startThread: true, thread });
    const { rerender } = render(<RecurrenceFields task={recurringTask} projectId={projectId} />);
    expect(screen.getByText("laptop · /code, as Alice")).toBeTruthy();

    // Background thread is off by default; turning it on is saved.
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    const background = screen.getByRole("switch", { name: "Run in a background thread" });
    expect(background.getAttribute("aria-checked")).toBe("false");
    // The description waits behind the info button beside the label.
    expect(screen.queryByText(/Keeps the thread out of the thread list/)).toBeNull();
    await click(screen.getByRole("button", { name: "About background threads" }));
    expect(screen.getByText(/Keeps the thread out of the thread list/)).toBeTruthy();
    await click(background);
    await click(screen.getByRole("button", { name: "Save" }));
    expect(setMock).toHaveBeenLastCalledWith({ taskId, rule, timezone: "Asia/Tokyo", backgroundThread: true });

    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    await click(screen.getByText("Bash precheck"));
    fireEvent.change(screen.getByLabelText("Bash script"), { target: { value: "exit 1" } });
    const timeout = screen.getByLabelText("Timeout (seconds)") as HTMLInputElement;
    expect(timeout.value).toBe("60");
    fireEvent.change(timeout, { target: { value: "180" } });
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    await click(screen.getByLabelText(/Allow this script/));
    await click(screen.getByRole("button", { name: "Save" }));
    expect(setMock.mock.lastCall?.[0]).toMatchObject({ checkScript: "exit 1", checkTimeoutSeconds: 180, authorizedPath: "/code" });
    useQueryMock.mockReturnValue({ ...stored, startThread: true, thread, checkScript: "exit 1" });
    rerender(<RecurrenceFields task={recurringTask} projectId={projectId} />);
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    await click(screen.getByLabelText(/Allow this script/));
    useQueryMock.mockReturnValue({ ...stored, startThread: true, thread, checkScript: "exit 0" });
    rerender(<RecurrenceFields task={recurringTask} projectId={projectId} />);
    expect(screen.getByLabelText(/Allow this script/).getAttribute("aria-checked")).toBe("false");
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));

    // Off: no composer, and only the switch is sent.
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    await click(screen.getByRole("switch", { name: "Start a thread for every occurrence" }));
    expect(screen.queryByRole("button", { name: "Type prompt" })).toBeNull();
    await click(screen.getByRole("button", { name: "Save" }));
    expect(setMock).toHaveBeenLastCalledWith({ taskId, rule, timezone: "Asia/Tokyo", startThread: false });

    // An edit made before turning it off is kept with the switch.
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    await click(screen.getByRole("button", { name: "Type prompt" }));
    await click(screen.getByRole("switch", { name: "Start a thread for every occurrence" }));
    await click(screen.getByRole("button", { name: "Save" }));
    expect(setMock).toHaveBeenLastCalledWith({
      taskId,
      rule,
      timezone: "Asia/Tokyo",
      startThread: false,
      thread: { prompt: { displayContent: "Triage" }, profileId: "profile_1", pathId: "path_1", cliType: "codex" },
    });

    // A deleted profile: the warning shows, and Save waits for the saver's own profile.
    useQueryMock.mockReturnValue({ ...stored, targetList: null, startThread: true, thread: { ...thread, profileId: "gone", available: false } });
    rerender(<RecurrenceFields task={{ ...recurringTask }} projectId={projectId} />);
    expect(screen.getByText("The CLI profile is gone. Pick one in Repeat")).toBeTruthy();
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    // One message for one problem, pointing at the control below it.
    expect(screen.queryByText("Pick your CLI profile and path")).toBeNull();
    // It sits under the composer whose picker fixes it.
    expect(
      screen.getByText("The CLI profile is gone. Pick one in the composer").compareDocumentPosition(screen.getByRole("button", { name: "Pick path" })) &
        Node.DOCUMENT_POSITION_PRECEDING
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    await click(screen.getByRole("button", { name: "Pick path" }));
    await click(screen.getByRole("button", { name: "Type prompt" }));
    await click(screen.getByRole("button", { name: "Save" }));
    expect(setMock).toHaveBeenLastCalledWith({
      taskId,
      rule,
      timezone: "Asia/Tokyo",
      thread: { prompt: { displayContent: "Triage" }, profileId: "profile_1", pathId: "path_1", cliType: "codex" },
    });
  });

  // The test above runs with a profile throughout; this one has none.
  test("without a CLI profile, the switch shows how to connect one instead of an error", async () => {
    profilesMock.mockReturnValue([]);
    render(<RecurrenceFields task={plainTask} projectId={"project_1" as Id<"projects">} />);
    await click(screen.getByRole("button", { name: /Does not repeat/ }));
    await click(screen.getByRole("switch", { name: "Start a thread for every occurrence" }));
    expect(screen.getByText(/Connect a CLI profile to start a thread\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Learn how" })).toBeTruthy();
    expect(screen.queryByText("Pick your CLI profile and path")).toBeNull();
    expect(screen.getByRole("button", { name: "Make recurring" }).hasAttribute("disabled")).toBe(true);
  });

  // The test above covers a stored composer; this one needs a delegated agent and a new Recurrence.
  test("the composer's agent is the task's: a new Recurrence starts on and seeded, a pick saves the delegation, a deleted one warns", async () => {
    const projectId = "project_1" as Id<"projects">;
    const agent = (id: string, name: string, prompt: string, workspace?: "worktree") => ({
      _id: id, name, appearance: { color: "#000" }, automation: { enabled: true, prompt: { displayContent: prompt }, cliType: "codex", workspace },
    });
    agentsQueryMock.mockReturnValue([agent("agent_a", "Reviewer", "Review it"), agent("agent_b", "Builder", "Build it", "worktree")]);
    const delegated = { type: "projectAgent" as const, projectAgentId: "agent_a" as Id<"projectAgents">, name: "Reviewer", appearance: { color: "#000" }, isDeleted: false };
    useQueryMock.mockReturnValue(null);
    const { rerender } = render(<RecurrenceFields task={{ ...plainTask, delegatedToAgent: delegated }} projectId={projectId} />);

    await click(screen.getByRole("button", { name: /Does not repeat/ }));
    expect(screen.getByRole("switch", { name: "Start a thread for every occurrence" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Prompt: Review it")).toBeTruthy();
    expect(screen.getByText("Agent: agent_a")).toBeTruthy();

    // Another agent replaces the unedited seed and its workspace; Save stores both and delegates the task.
    await click(screen.getByRole("button", { name: "Pick Builder" }));
    expect(screen.getByText("Prompt: Build it")).toBeTruthy();
    // A folder cannot hold a worktree: the choice hides and the thread works locally.
    await click(screen.getByRole("button", { name: "Pick folder" }));
    expect(screen.queryByRole("button", { name: "Worktree: New worktree" })).toBeNull();
    await click(screen.getByRole("button", { name: "Make recurring" }));
    expect(setMock.mock.lastCall?.[0].thread).not.toHaveProperty("workspace");
    await click(screen.getByRole("button", { name: /Does not repeat/ }));
    await click(screen.getByRole("button", { name: "Pick Builder" }));
    await click(screen.getByRole("button", { name: "Pick path" }));
    expect(screen.getByRole("button", { name: "Worktree: New worktree" })).toBeTruthy();
    await click(screen.getByRole("button", { name: "Make recurring" }));
    // One call: the agent is written in the same transaction.
    expect(setMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        startThread: true,
        thread: { prompt: { displayContent: "Build it" }, profileId: "profile_1", pathId: "path_1", workspace: "worktree", cliType: "codex" },
        delegatedToAgentId: "agent_b",
      })
    );
    expect(updateMock).not.toHaveBeenCalled();


    // A deleted agent warns in the sidebar and the popup.
    const thread = { prompt: { displayContent: "" }, profileId: "profile_1", pathId: "path_1", cliType: "codex", profileName: "laptop", path: "/code", available: true };
    useQueryMock.mockReturnValue({ ...stored, targetList: null, startThread: true, thread, agentGone: true });
    rerender(<RecurrenceFields task={{ ...recurringTask, delegatedToAgent: { ...delegated, isDeleted: true } }} projectId={projectId} />);
    expect(screen.getAllByText("The agent is gone. Pick another in Repeat")).toHaveLength(1);
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    expect(screen.getByText("The agent is gone. Pick another in the composer")).toBeTruthy();

    // A stored New worktree whose path became a folder saves as Work locally, without an edit.
    cleanup();
    useQueryMock.mockReturnValue({ ...stored, targetList: null, startThread: true, thread: { ...thread, pathId: "folder_1", workspace: "worktree" } });
    render(<RecurrenceFields task={{ ...recurringTask, delegatedToAgent: delegated }} projectId={projectId} />);
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    await click(screen.getByRole("button", { name: "Save" }));
    expect(setMock.mock.lastCall?.[0].thread).toEqual({ prompt: { displayContent: "" }, profileId: "profile_1", pathId: "folder_1", cliType: "codex" });

    // Without a project there is no composer, so the switch is not turned on.
    cleanup();
    render(<RecurrenceFields task={{ ...plainTask, delegatedToAgent: delegated }} />);
    await click(screen.getByRole("button", { name: /Does not repeat/ }));
    await click(screen.getByRole("button", { name: "Make recurring" }));
    expect(setMock.mock.lastCall?.[0]).not.toHaveProperty("startThread");
  });

  // The agent test above seeds from an agent; a workflow seeds from its definition, read once on pick.
  test("a workflow pick seeds the prompt and pills and saves its id; No workflow clears both; a deleted one warns", async () => {
    const projectId = "project_1" as Id<"projects">;
    oneShotQueryMock.mockImplementation(async () => ({
      _id: "wf_1",
      name: "Release",
      draftDefinition: {
        runInNewWorktree: true,
        lanes: [{ laneId: "l", name: "Executor", type: "single", defaults: { cliType: "claude-code", cliModel: "opus", cliEffort: "high", mode: "act" } }],
        stages: [{ stageId: "s", name: "Plan", steps: [{ stepId: "p", laneId: "l", action: { type: "prompt", content: { displayContent: "plan it" } } }] }],
      },
    }));
    const thread = { prompt: { displayContent: "" }, profileId: "profile_1", pathId: "path_1", cliType: "codex", profileName: "laptop", path: "/code", available: true, workflow: null };
    useQueryMock.mockReturnValue({ ...stored, targetList: null, startThread: true, thread });
    render(<RecurrenceFields task={recurringTask} projectId={projectId} />);

    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    await click(screen.getByRole("button", { name: "Pick Release" }));
    expect(screen.getByText("Prompt: plan it")).toBeTruthy();
    expect(screen.getByText("Workflow: Release")).toBeTruthy();
    // A Workflow run is not a thread, so the background switch goes.
    expect(screen.queryByRole("switch", { name: "Run in a background thread" })).toBeNull();
    await click(screen.getByRole("button", { name: "Save" }));
    expect(setMock.mock.lastCall?.[0].thread).toEqual({
      prompt: { displayContent: "plan it" }, profileId: "profile_1", pathId: "path_1", workspace: "worktree",
      cliType: "claude-code", cliModel: "opus", cliEffort: "high", mode: "act", workflowId: "wf_1",
    });

    // Leaving the workflow clears its unedited prompt; an edited one stays.
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    await click(screen.getByRole("button", { name: "Pick Release" }));
    await click(screen.getByRole("button", { name: "No workflow" }));
    expect(screen.getByText("Prompt:")).toBeTruthy();
    await click(screen.getByRole("button", { name: "Pick Release" }));
    await click(screen.getByRole("button", { name: "Type prompt" }));
    await click(screen.getByRole("button", { name: "No workflow" }));
    await click(screen.getByRole("button", { name: "Save" }));
    expect(setMock.mock.lastCall?.[0].thread).toMatchObject({ prompt: { displayContent: "Triage" } });
    // The workspace the workflow's New worktree replaced comes back.
    expect(setMock.mock.lastCall?.[0].thread).not.toHaveProperty("workflowId");
    expect(setMock.mock.lastCall?.[0].thread).not.toHaveProperty("workspace");

    // The pick reads the workflow first: an edit made meanwhile survives, a pick that a deselect overtook is
    // dropped, and a failed read says so.
    cleanup();
    const workflowDoc = await oneShotQueryMock.getMockImplementation()?.();
    render(<RecurrenceFields task={recurringTask} projectId={projectId} />);
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    let resolvePick: (value: unknown) => void = () => {};
    oneShotQueryMock.mockImplementationOnce(() => new Promise((resolve) => { resolvePick = resolve; }));
    await click(screen.getByRole("button", { name: "Pick Release" }));
    await click(screen.getByRole("button", { name: "Type prompt" }));
    await act(async () => resolvePick(workflowDoc));
    await click(screen.getByRole("button", { name: "Save" }));
    expect(setMock.mock.lastCall?.[0].thread).toMatchObject({ prompt: { displayContent: "Triage" }, workflowId: "wf_1" });
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    oneShotQueryMock.mockImplementationOnce(() => new Promise((resolve) => { resolvePick = resolve; }));
    await click(screen.getByRole("button", { name: "Pick Release" }));
    await click(screen.getByRole("button", { name: "No workflow" }));
    await act(async () => resolvePick(workflowDoc));
    expect(screen.getByText("Workflow: none")).toBeTruthy();
    oneShotQueryMock.mockRejectedValueOnce(new Error("offline"));
    await click(screen.getByRole("button", { name: "Pick Release" }));
    expect(toastMock.error).toHaveBeenCalledWith("Could not load the workflow");
    // A workflow deleted since the list loaded reads as null.
    toastMock.error.mockClear();
    oneShotQueryMock.mockResolvedValueOnce(null);
    await click(screen.getByRole("button", { name: "Pick Release" }));
    expect(toastMock.error).toHaveBeenCalledWith("Could not load the workflow");
    expect(screen.getByText("Workflow: none")).toBeTruthy();

    // A deleted workflow warns in the sidebar and the popup, and Runs on names it.
    cleanup();
    useQueryMock.mockReturnValue({ ...stored, targetList: null, startThread: true, thread: { ...thread, workflowId: "wf_1", workflow: { name: "Release", gone: true } } });
    render(<RecurrenceFields task={recurringTask} projectId={projectId} />);
    expect(screen.getByText("laptop · /code · workflow Release, as Alice")).toBeTruthy();
    expect(screen.getAllByText("The workflow is gone. Pick another in Repeat")).toHaveLength(1);
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    expect(screen.getByText("The workflow is gone. Pick another in the composer")).toBeTruthy();
  });

  test("a paused Recurring task reads Paused with Resume, and Remove repeat removes it after asking", async () => {
    useQueryMock.mockReturnValue({ ...stored, paused: true, nextFireAt: null });
    render(<RecurrenceFields task={{ ...recurringTask, recurrence: { ...recurringTask.recurrence, paused: true } }} />);

    expect(screen.getByText("Paused")).toBeTruthy();
    await click(screen.getAllByRole("button", { name: "Resume" })[0]);
    expect(setMock).toHaveBeenCalledWith({ taskId, paused: false });

    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    await click(screen.getByRole("button", { name: "Remove repeat" }));
    expect(removeMock).not.toHaveBeenCalled();
    expect(screen.getByText("Remove repeat? No more occurrences are created. Existing occurrences stay.")).toBeTruthy();
    await click(screen.getByRole("button", { name: "Remove repeat" }));
    expect(removeMock).toHaveBeenCalledWith({ taskId });

    // A slot paused it in a project nobody opened (docs/specs/recurring-tasks.md#inactive-project).
    cleanup();
    useQueryMock.mockReturnValue({ ...stored, paused: true, pauseReason: "inactive", nextFireAt: null });
    render(<RecurrenceFields task={{ ...recurringTask, recurrence: { ...recurringTask.recurrence, paused: true } }} />);
    expect(screen.getByText("Paused after 60 days without a visit")).toBeTruthy();
  });

  test("Run now in the popup creates an Occurrence; a gone Acting user shows the server's message", async () => {
    useQueryMock.mockReturnValue(stored);
    render(<RecurrenceFields task={recurringTask} />);
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    await click(screen.getByRole("button", { name: "Run now" }));
    expect(runNowMock).toHaveBeenCalledWith({ taskId });
    expect(toastMock.success).toHaveBeenCalledWith("Created OS-2");

    // A gone "Create in" List is named from what the mutation already read.
    for (const [fallback, text] of [
      [{ name: "Sprint" }, "Created OS-2 in the default List: Sprint is archived"],
      [{ name: null }, "Created OS-2 in the default List: its List was deleted"],
    ] as const) {
      runNowMock.mockResolvedValue({ ok: true, occurrenceId: "task_2", refId: "OS-2", fallback });
      await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
      await click(screen.getByRole("button", { name: "Run now" }));
      expect(toastMock.success).toHaveBeenLastCalledWith(text);
    }

    runNowMock.mockResolvedValue({ ok: false, message: "Alice is no longer in this workspace" });
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    await click(screen.getByRole("button", { name: "Run now" }));
    expect(toastMock.error).toHaveBeenCalledWith("Alice is no longer in this workspace");
    cleanup();
    const lastRun = { outcome: "precheck", precheck: "skipped", message: "No work", slotAt: 1 };
    useQueryMock.mockReturnValue({ ...stored, startThread: true, checkScript: "exit 1", lastRun, recentRuns: [lastRun] });
    runNowMock.mockResolvedValue({ ok: true, pending: true, requestId: "req" });
    render(<RecurrenceFields task={recurringTask} />);
    expect(screen.getByText(/Skipped: No work/)).toBeTruthy();
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    expect(screen.getByText("Recent runs")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Run options" })).toBeTruthy();
    await click(screen.getByRole("button", { name: "Run now" }));
    expect(toastMock.success).toHaveBeenLastCalledWith("Precheck pending: req", expect.anything());
  });

  test("a gone Acting user is named in the sidebar and the popup, and Save is on without a change", async () => {
    useQueryMock.mockReturnValue({ ...stored, actingUser: { name: "Alice", isMember: false } });
    render(<RecurrenceFields task={recurringTask} />);
    expect(screen.getByText("Alice is no longer in this workspace")).toBeTruthy();

    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    expect(screen.getAllByText("Alice is no longer in this workspace")).toHaveLength(2);
    await click(screen.getByRole("button", { name: "Save" }));
    expect(setMock).toHaveBeenCalledWith({ taskId, rule, timezone: "Asia/Tokyo" });
  });

  test("an Occurrence shows the one before it as Last occurrence, and opens it", async () => {
    const recurringId = "task_0" as Id<"tasks">;
    const occurrence = (id: string, slotAt: number, createdAt = slotAt) => ({
      ...plainTask, _id: id as Id<"tasks">, clientId: `client_${id}`, refId: `OS-${id}`, parentId: recurringId, createdAt,
      occurrenceOf: { taskId: recurringId, slotAt },
    });
    const first = occurrence("10", Date.parse("2030-01-07T09:00:00Z"));
    const second = occurrence("11", Date.parse("2030-01-14T09:00:00Z"));
    const duplicate = occurrence("12", second.occurrenceOf.slotAt, second.createdAt + 1);
    const other = { ...occurrence("13", Date.parse("2030-01-10T09:00:00Z")), occurrenceOf: { taskId: "task_9" as Id<"tasks">, slotAt: 1 } };
    const onOpenTask = vi.fn();

    const { rerender } = render(<RecurrenceFields task={duplicate} listTasks={[first, second, duplicate, other]} onOpenTask={onOpenTask} />);
    await click(screen.getByRole("button", { name: /OS-11/ }));
    expect(onOpenTask).toHaveBeenCalledWith("client_11");
    expect(useQueryMock).toHaveBeenLastCalledWith(expect.anything(), "skip");

    // The one before may be in a List the view has not loaded, so none found is no row, not "None".
    rerender(<RecurrenceFields task={first} listTasks={[first, second, duplicate, other]} onOpenTask={onOpenTask} />);
    expect(screen.queryByText("Last occurrence")).toBeNull();

    // A host that loads no List cannot tell either.
    rerender(<RecurrenceFields task={second} />);
    expect(screen.queryByText("Last occurrence")).toBeNull();
  });

  // The popup's other tests open no dropdown inside it; this one picks in the Create in picker.
  test("Create in: the sidebar names the List and warns once it is gone; the popup saves a List or Under this task", async () => {
    const projectId = "project_1" as Id<"projects">;
    const openCreateIn = () => act(async () => {
      fireEvent.pointerDown(screen.getByRole("button", { name: /^Create in/ }), { button: 0, ctrlKey: false });
    });
    useQueryMock.mockReturnValue({ ...stored, targetList: null });
    const { rerender } = render(<RecurrenceFields task={recurringTask} projectId={projectId} />);
    expect(screen.queryByText("Create in")).toBeNull();
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    expect(screen.getByRole("button", { name: /^Create in/ }).textContent).toBe("Under this task");
    await openCreateIn();
    await click(screen.getByRole("button", { name: "Sprint" }));
    expect(screen.getByRole("button", { name: "Pause" }).hasAttribute("disabled")).toBe(true);
    await click(screen.getByRole("button", { name: "Save" }));
    expect(setMock).toHaveBeenLastCalledWith({ taskId, rule, timezone: "Asia/Tokyo", targetList: "SPRINT" });

    useQueryMock.mockReturnValue({ ...stored, targetList: { ref: "SPRINT", name: "Sprint", gone: true } });
    rerender(<RecurrenceFields task={{ ...recurringTask }} projectId={projectId} />);
    expect(screen.getByText("Create in")).toBeTruthy();
    expect(screen.getByText("Sprint is archived. Occurrences go to the default List.")).toBeTruthy();
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    expect(screen.getAllByText("Sprint is archived. Occurrences go to the default List.")).toHaveLength(2);
    await openCreateIn();
    await click(screen.getByRole("button", { name: "Under this task" }));
    await click(screen.getByRole("button", { name: "Save" }));
    expect(setMock).toHaveBeenLastCalledWith({ taskId, rule, timezone: "Asia/Tokyo", targetList: null });

    // The List is deleted while the popup is open: an untouched choice follows it, and Save leaves it out.
    useQueryMock.mockReturnValue({ ...stored, targetList: { ref: "SPRINT", name: "Sprint", gone: false } });
    rerender(<RecurrenceFields task={{ ...recurringTask }} projectId={projectId} />);
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    useQueryMock.mockReturnValue({ ...stored, targetList: { ref: null, name: null, gone: true } });
    rerender(<RecurrenceFields task={{ ...recurringTask }} projectId={projectId} />);
    expect(screen.getAllByText("The List was deleted. Occurrences go to the default List.")).toHaveLength(2);
    expect(screen.getByRole("button", { name: /^Create in/ }).textContent).toBe("Deleted List");
    expect(screen.getByRole("button", { name: "Run now" }).hasAttribute("disabled")).toBe(false);
    await click(screen.getByRole("button", { name: "Tuesday" }));
    await click(screen.getByRole("button", { name: "Save" }));
    expect(setMock.mock.lastCall?.[0]).not.toHaveProperty("targetList");
  });

  test("Run now is off while the draft has unsaved changes and on a closed task", async () => {
    useQueryMock.mockReturnValue(stored);
    const { rerender } = render(<RecurrenceFields task={recurringTask} />);
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    await click(screen.getByRole("button", { name: "Tuesday" }));
    expect(screen.getByRole("button", { name: "Run now" }).hasAttribute("disabled")).toBe(true);

    rerender(<RecurrenceFields task={{ ...recurringTask, status: "Done" }} />);
    await click(screen.getByRole("button", { name: "Tuesday" }));
    expect(screen.getByRole("button", { name: "Run now" }).hasAttribute("disabled")).toBe(true);
  });

  test("a subtask has no Repeat row, and a read-only viewer gets no popup", () => {
    const { container, rerender } = render(<RecurrenceFields task={{ ...plainTask, parentId: "task_0" }} />);
    expect(container.textContent).toBe("");

    rerender(<RecurrenceFields task={plainTask} readOnlyReason="Viewers can't edit tasks" />);
    expect(screen.getByText("Does not repeat")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Does not repeat/ })).toBeNull();
  });
});

describe("threadDraftKey", () => {
  test("compares refs by value, whatever their key order", () => {
    const draft = { text: "/triage", profileId: "p", pathId: "x" };
    const stored = { type: "slash-command", canonicalKey: "org:triage", displayLabel: "/triage", id: "c1", key: "triage", scope: "organization" };
    const mounted = { type: "slash-command", id: "c1", scope: "organization", key: "triage", canonicalKey: "org:triage", displayLabel: "/triage" };
    const key = (ref: object) => threadDraftKey({ ...draft, document: { version: 1, refs: [ref as never] } });
    expect(key(stored)).toBe(key(mounted));
    // Work locally is stored as no workspace.
    const plain = { ...draft, document: { version: 1 as const, refs: [] } };
    expect(threadDraftKey({ ...plain, workspace: "local" })).toBe(threadDraftKey(plain));
  });
});

describe("repeat popup", () => {
  const openStored = async (storedRule: RecurrenceRule) => {
    useQueryMock.mockReturnValue({ ...stored, rule: storedRule });
    render(<RecurrenceFields task={{ ...recurringTask, recurrence: { ...recurringTask.recurrence, rule: storedRule } }} />);
    await click(screen.getByRole("button", { name: /^Every/ }));
  };

  test("toggling a weekday off and on again is no change", async () => {
    await openStored({ ...rule, weekdays: [1, 4] });
    await click(screen.getByRole("button", { name: "Monday" }));
    await click(screen.getByRole("button", { name: "Monday" }));
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
  });

  test("a rule that cannot be stored shows why instead of a preview, and Save stays off", async () => {
    await openStored({ ...rule, weekdays: [] });
    expect(screen.getByText("A weekly repeat needs at least one weekday")).toBeTruthy();
    await click(screen.getByRole("button", { name: "Tuesday" }));
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(false);
  });

  test("Pause is off while the draft has unsaved changes", async () => {
    await openStored(rule);
    await click(screen.getByRole("button", { name: "Tuesday" }));
    expect(screen.getByRole("button", { name: "Pause" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Pause" }).parentElement?.title).toBe("Save your changes first");
  });

  test("the timezone list offers UTC", async () => {
    await openStored(rule);
    await click(screen.getByRole("button", { name: "Timezone" }));
    const zones = screen.getAllByRole("option").map((option) => option.textContent);
    // UTC, then the viewer's own zone, once when the viewer is on UTC.
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const pinned = local === "UTC" ? ["UTC"] : ["UTC", local];
    expect(zones.slice(0, pinned.length)).toEqual(pinned);
    cleanup();

    // A stored zone the browser does not list (an alias) comes after the pinned two, not before them.
    useQueryMock.mockReturnValue({ ...stored, timezone: "US/Pacific" });
    render(<RecurrenceFields task={{ ...recurringTask, recurrence: { ...recurringTask.recurrence, timezone: "US/Pacific" } }} />);
    await click(screen.getByRole("button", { name: /^Every/ }));
    await click(screen.getByRole("button", { name: "Timezone" }));
    expect(screen.getAllByRole("option").slice(0, pinned.length + 1).map((option) => option.textContent)).toEqual([...pinned, "US/Pacific"]);
  });

  test("across a daylight-saving change, each preview date names its own zone", async () => {
    vi.useFakeTimers({ now: Date.parse("2027-03-06T12:00:00Z"), toFake: ["Date"] });
    try {
      useQueryMock.mockReturnValue({ ...stored, timezone: "UTC" });
      render(<RecurrenceFields task={{ ...recurringTask, recurrence: { ...recurringTask.recurrence, timezone: "UTC" } }} />);
      await click(screen.getByRole("button", { name: /^Every/ }));
      expect(screen.getByText(/^Next: /).textContent).toBe("Next: Mon, Mar 8, 01:00 PST; Mon, Mar 15, 02:00 PDT; Mon, Mar 22, 02:00 PDT");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("RecurrenceOccurrences", () => {
  test("lists the Occurrences newest first; a loaded one opens in place, another through its link", async () => {
    useQueryMock.mockReturnValue({
      ...stored,
      occurrences: [
        { _id: "task_3", clientId: "client_3", refId: "OS-3", name: "Weekly review", status: "To Do", slotAt: Date.parse("2030-01-14T09:00:00Z"), threadStatus: "waiting_input" },
        { _id: "task_2", clientId: "client_2", refId: "OS-2", name: "Weekly review", status: "Done", slotAt: Date.parse("2030-01-07T09:00:00Z") },
      ],
    });
    const onOpenTask = vi.fn();
    render(
      <RecurrenceOccurrences
        task={recurringTask}
        listTasks={[{ _id: "task_2" as Id<"tasks"> }]}
        onOpenTask={onOpenTask}
        organizationSlug="acme"
      />
    );

    const rows = screen.getAllByRole("listitem").map((row) => row.textContent);
    expect(rows[0]).toContain("OS-3");
    expect(rows[0]).toContain("Waiting");
    expect(rows[1]).toContain("OS-2");
    await click(screen.getByRole("button", { name: /OS-2/ }));
    expect(onOpenTask).toHaveBeenCalledWith("client_2");
    expect(screen.getByRole("link", { name: /OS-3/ }).getAttribute("href")).toBe("/o/acme/OS/tasks/OS-3");
  });

  test("says when there are none, and renders nothing for a plain task", () => {
    useQueryMock.mockReturnValue(stored);
    const { rerender, container } = render(<RecurrenceOccurrences task={recurringTask} />);
    expect(screen.getByText("No occurrences yet")).toBeTruthy();
    rerender(<RecurrenceOccurrences task={plainTask} />);
    expect(container.textContent).toBe("");
  });
});

describe("RecurrenceChip", () => {
  test("shows the warning after a failed Run now flagged it", () => {
    render(<RecurrenceChip task={{ ...recurringTask, recurrence: { ...recurringTask.recurrence, needsAttention: true } }} />);
    expect(screen.getByRole("button", { name: "Repeat needs attention: Every week on Mon at 09:00" }).title).toBe(
      "Repeat needs attention: Every week on Mon at 09:00. Open it to see why"
    );
  });

  test("a paused chip says so to screen readers", () => {
    render(<RecurrenceChip task={{ ...recurringTask, recurrence: { ...recurringTask.recurrence, paused: true } }} />);
    expect(screen.getByRole("button", { name: "Repeat paused: Every week on Mon at 09:00" })).toBeTruthy();
  });

  test("reads the Recurrence once when it opens", async () => {
    oneShotQueryMock.mockResolvedValue(stored);
    render(<RecurrenceChip task={recurringTask} />);
    await click(screen.getByRole("button", { name: "Repeat: Every week on Mon at 09:00" }));
    expect(oneShotQueryMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Next")).toBeTruthy();
  });

  test("while it loads, shows the rows of the stored rule's unit", async () => {
    oneShotQueryMock.mockReturnValue(new Promise(() => {}));
    const hourly = { ...recurringTask, recurrence: { ...recurringTask.recurrence, rule: { ...rule, unit: "hour" as const, every: 6 } } };
    render(<RecurrenceChip task={hourly} />);
    await click(screen.getByRole("button", { name: "Repeat: Every 6 hours" }));
    expect(screen.getByText("Timezone")).toBeTruthy();
    expect(screen.queryByText("On")).toBeNull();
    expect(screen.queryByText("At")).toBeNull();
  });

  test("closes again when the read fails", async () => {
    oneShotQueryMock.mockRejectedValue(new Error("offline"));
    render(<RecurrenceChip task={recurringTask} />);
    await click(screen.getByRole("button", { name: "Repeat: Every week on Mon at 09:00" }));
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  test("in the table, shows only the icon while the label does not fit, and the label once the full chip fits again", () => {
    const widths = { wrapper: 300, labelClient: 150, labelScroll: 150 };
    // The chip's own observer, not the tooltip's.
    let resize = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: () => void) {}
        observe(target: Element) {
          if (target.hasAttribute("data-recurrence-fit")) resize = this.callback;
        }
        unobserve() {}
        disconnect() {}
      }
    );
    const clientWidth = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute("data-recurrence-fit") ? widths.wrapper : this.hasAttribute("data-chip-label") ? widths.labelClient : 0;
    });
    const scrollWidth = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute("data-chip-label") ? widths.labelScroll : 0;
    });
    try {
      render(<RecurrenceChip task={recurringTask} fit />);
      const chip = () => screen.getByRole("button", { name: "Repeat: Every week on Mon at 09:00" });
      expect(chip().textContent).toBe("Every week on Mon at 09:00");

      // The label is cut by 70 px: icon only, details in the tooltip, room to grow back to the full 190 px chip.
      Object.assign(widths, { wrapper: 120, labelClient: 80 });
      act(() => resize());
      expect(chip().textContent).toBe("");
      expect(chip().title).toBe("");
      expect(chip().parentElement?.style.maxWidth).toBe("192px");
      fireEvent.focus(chip());
      expect(screen.getByRole("tooltip").textContent).toBe("Repeat: Every week on Mon at 09:00");
      fireEvent.blur(chip());

      act(() => {
        widths.wrapper = 191;
        resize();
      });
      expect(chip().textContent).toBe("");
      act(() => {
        Object.assign(widths, { wrapper: 192, labelClient: 150 });
        resize();
      });
      expect(chip().textContent).toBe("Every week on Mon at 09:00");
      expect(chip().title).toBe("Repeat: Every week on Mon at 09:00");
    } finally {
      clientWidth.mockRestore();
      scrollWidth.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  test("renders nothing for a plain task, and links an Occurrence's unloaded Recurring task by its stored ref", () => {
    const { container, rerender } = render(<RecurrenceChip task={plainTask} />);
    expect(container.textContent).toBe("");
    const occurrence = { ...plainTask, refId: "OS-12", refNumber: 12, occurrenceOf: { taskId: "task_0" as Id<"tasks">, slotAt: 1, refNumber: 7 } };
    rerender(<RecurrenceChip task={occurrence} />);
    expect(screen.getByText("OS-7").closest("a")?.getAttribute("href")).toBe("/o/acme/OS/tasks/OS-7");
    // A board card shows only the icon; the link stays and the ref moves to the tooltip.
    rerender(<RecurrenceChip task={occurrence} iconOnly />);
    const link = screen.getByRole("link", { name: "Open recurring task OS-7" });
    expect(link.getAttribute("href")).toBe("/o/acme/OS/tasks/OS-7");
    expect(link.textContent).toBe("");
    fireEvent.focus(link);
    expect(screen.getByRole("tooltip").textContent).toBe("Occurrence of OS-7");
    // An Occurrence from before the stored ref has no chip unless its Recurring task is loaded.
    rerender(<RecurrenceChip task={{ ...occurrence, occurrenceOf: { taskId: "task_0" as Id<"tasks">, slotAt: 1 } }} />);
    expect(container.textContent).toBe("");
  });
});

// New component; the Last occurrence test above is a different row with its own lookup.
describe("RecurringTaskRow", () => {
  const recurringId = "task_0" as Id<"tasks">;
  const occurrence = { occurrenceOf: { taskId: recurringId, slotAt: 1, refNumber: 7 } };
  const taskType = { key: "task", name: "Task" } as never;

  test("opens a loaded Recurring task in place, and reads one it lacks for its name and a link", async () => {
    const onOpenTask = vi.fn();
    const loaded = { _id: recurringId, clientId: "client_0", refId: "OS-7", name: "Standup", taskType };
    const { rerender } = render(<RecurringTaskRow task={occurrence} listTasks={[loaded]} onOpenTask={onOpenTask} organizationSlug="acme" />);
    expect(useQueryMock).toHaveBeenLastCalledWith(expect.anything(), "skip");
    await click(screen.getByRole("button", { name: /Standup/ }));
    expect(onOpenTask).toHaveBeenCalledWith("client_0");

    useQueryMock.mockReturnValue([{ _id: recurringId, refId: "OS-7", name: "Standup", taskType, isArchived: false }]);
    rerender(<RecurringTaskRow task={occurrence} listTasks={[]} onOpenTask={onOpenTask} organizationSlug="acme" />);
    expect(useQueryMock).toHaveBeenLastCalledWith(expect.anything(), { taskIds: [recurringId] });
    expect(screen.getByText("Recurring task")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Standup/ }).getAttribute("href")).toBe("/o/acme/OS/tasks/OS-7");

    // Deleted or out of reach: no row.
    useQueryMock.mockReturnValue([]);
    rerender(<RecurringTaskRow task={occurrence} listTasks={[]} organizationSlug="acme" />);
    expect(screen.queryByText("Recurring task")).toBeNull();
  });
});

describe("RecurrenceMenuItems", () => {
  const Item = ({ onClick, children }: { onClick?: () => void; children: React.ReactNode }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  );

  test("runs, pauses and asks before removing a Recurring task, and offers no Run now on a closed one", async () => {
    const onRemove = vi.fn();
    const { rerender } = render(<RecurrenceMenuItems task={{ ...recurringTask, status: "Done" }} Item={Item} onRemove={onRemove} />);
    expect(screen.queryByRole("button", { name: "Run now" })).toBeNull();
    rerender(<RecurrenceMenuItems task={recurringTask} Item={Item} onRemove={onRemove} />);
    expect(screen.queryByText("Skip precheck and run now")).toBeNull();
    rerender(<RecurrenceMenuItems task={{ ...recurringTask, recurrence: { ...recurringTask.recurrence, hasPrecheck: true } }} Item={Item} onRemove={onRemove} />);
    await click(screen.getByText("Skip precheck and run now"));
    expect(runNowMock).toHaveBeenCalledWith({ taskId, skipPrecheck: true });
    for (const requestId of ["first", "second"]) {
      runNowMock.mockResolvedValueOnce({ ok: true, pending: true, requestId, taskRef: "OS-1" });
      await click(screen.getByRole("button", { name: "Run now" }));
    }
    const watches = watchQuery.mock.results.slice(-2).map(({ value }) => value);
    expect(watches).toHaveLength(2);
    for (const watch of watches.reverse()) {
      watch.localQueryResult.mockReturnValue({ recentRuns: [
        { requestId: "second", outcome: "created", occurrenceRefId: "OS-3" },
        { requestId: "first", outcome: "precheck", precheck: "skipped", message: "Nothing ready" },
      ] });
      watch.onUpdate.mock.calls[0][0]();
      expect(watch.onUpdate.mock.results[0].value).toHaveBeenCalled();
    }
    expect(toastMock.success).toHaveBeenCalledWith("Created OS-3", expect.objectContaining({ id: "second" }));
    expect(toastMock.success).toHaveBeenCalledWith("Nothing ready", expect.objectContaining({ id: "first" }));
    await click(screen.getByRole("button", { name: "Run now" }));
    expect(runNowMock).toHaveBeenCalledWith({ taskId });
    await click(screen.getByRole("button", { name: "Pause repeat" }));
    await click(screen.getByRole("button", { name: "Remove repeat" }));
    expect(setMock).toHaveBeenCalledWith({ taskId, paused: true });
    expect(onRemove).toHaveBeenCalled();
    expect(removeMock).not.toHaveBeenCalled();

    cleanup();
    render(<RemoveRepeatDialog taskId={taskId} refId="OS-1" open onOpenChange={() => {}} />);
    expect(screen.getByText("Remove repeat from OS-1?")).toBeTruthy();
    await click(screen.getByRole("button", { name: "Remove repeat" }));
    expect(removeMock).toHaveBeenCalledWith({ taskId });
  });
});
