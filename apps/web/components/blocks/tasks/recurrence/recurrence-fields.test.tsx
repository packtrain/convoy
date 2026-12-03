/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "@/convex/_generated/dataModel";
import type { RecurrenceRule } from "@/lib/tasks/recurrence/rule";

// New module, so a new file: task-detail-metadata.test.tsx mocks it and checks only its place.
const { useQueryMock, setMock, removeMock, runNowMock, oneShotQueryMock, toastMock } = vi.hoisted(() => ({
  useQueryMock: vi.fn(),
  setMock: vi.fn(),
  removeMock: vi.fn(),
  runNowMock: vi.fn(),
  oneShotQueryMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    return name.endsWith(":remove") ? removeMock : name.endsWith(":runNow") ? runNowMock : setMock;
  },
  useConvex: () => ({ query: oneShotQueryMock }),
}));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/lib/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/navigation")>();
  return {
    ...actual,
    AppLink: ({ href, children, className }: { href: Parameters<typeof actual.href>[0]; children: React.ReactNode; className?: string }) => (
      <a href={actual.href(href)} className={className}>{children}</a>
    ),
  };
});

import { RecurrenceChip, RecurrenceFields, RecurrenceMenuItems, RecurrenceOccurrences } from "./index";

const taskId = "task_1" as Id<"tasks">;
const rule: RecurrenceRule = { every: 1, unit: "week", weekdays: [1], dayOfMonth: 1, month: 0, time: "09:00" };
const plainTask = { _id: taskId, clientId: "client_1", refId: "OS-1", parentId: null, status: "To Do" as const, createdAt: 1, isArchived: false };
const recurringTask = { ...plainTask, recurrence: { rule, timezone: "Asia/Tokyo", paused: false } };
const stored = {
  _id: "rec_1", taskId, rule, timezone: "Asia/Tokyo", paused: false, firstSlotAt: 1, nextFireAt: Date.parse("2030-01-07T00:00:00Z"), updatedAt: 1,
  actingUser: { name: "Alice", isMember: true },
  occurrences: [] as Array<{ _id: string; clientId: string; refId: string; name: string; status: string; slotAt: number }>,
  lastRun: null as null | Record<string, unknown>,
  skippedSinceSpawn: 0,
};

const click = (element: HTMLElement) => act(async () => {
  fireEvent.click(element);
});

afterEach(cleanup);
beforeEach(() => {
  // cmdk measures its list; jsdom has neither API.
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  vi.clearAllMocks();
  setMock.mockResolvedValue(null);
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
  });

  test("a Recurring task shows its rule, Next and Last run, and pauses from the popup", async () => {
    const lastRun = { outcome: "skipped", reason: "previous_open", slotAt: Date.parse("2029-12-31T00:00:00Z"), occurrenceRefId: "OS-3" };
    useQueryMock.mockReturnValue({ ...stored, lastRun, skippedSinceSpawn: 2 });
    render(<RecurrenceFields task={recurringTask} />);

    expect(screen.getByText("Asia/Tokyo")).toBeTruthy();
    expect(screen.getByText("Next")).toBeTruthy();
    expect(screen.getByText("Skipped, OS-3 is still open").parentElement?.title).toBe("2 slots skipped since the last occurrence");
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    expect(screen.getAllByText("Skipped, OS-3 is still open")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    await click(screen.getByRole("button", { name: "Pause" }));

    expect(setMock).toHaveBeenCalledWith({ taskId, paused: true });
  });

  test("an unavailable Last run names the Acting user only while they are still gone", () => {
    const lastRun = { outcome: "skipped", reason: "unavailable", slotAt: Date.parse("2029-12-31T00:00:00Z") };
    useQueryMock.mockReturnValue({ ...stored, lastRun, actingUser: { name: "Alice", isMember: false } });
    render(<RecurrenceFields task={recurringTask} />);
    expect(screen.getByText("Skipped, Alice is no longer in this project")).toBeTruthy();
    cleanup();

    // Bob saved Repeat and took over; the stored skip is about the user before him.
    useQueryMock.mockReturnValue({ ...stored, lastRun, actingUser: { name: "Bob", isMember: true } });
    render(<RecurrenceFields task={recurringTask} />);
    expect(screen.getByText("Skipped, the Acting user had left")).toBeTruthy();
  });

  test("a paused Recurring task reads Paused with Resume, and Remove repeat removes it", async () => {
    useQueryMock.mockReturnValue({ ...stored, paused: true, nextFireAt: null });
    render(<RecurrenceFields task={{ ...recurringTask, recurrence: { ...recurringTask.recurrence, paused: true } }} />);

    await click(screen.getAllByRole("button", { name: "Resume" })[0]);
    expect(setMock).toHaveBeenCalledWith({ taskId, paused: false });

    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    await click(screen.getByRole("button", { name: "Remove repeat" }));
    expect(removeMock).toHaveBeenCalledWith({ taskId });
  });

  test("Run now in the popup creates an Occurrence; a gone Acting user shows the server's message", async () => {
    useQueryMock.mockReturnValue(stored);
    render(<RecurrenceFields task={recurringTask} />);
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    await click(screen.getByRole("button", { name: "Run now" }));
    expect(runNowMock).toHaveBeenCalledWith({ taskId });
    expect(toastMock.success).toHaveBeenCalledWith("Created OS-2");

    runNowMock.mockResolvedValue({ ok: false, message: "Alice is no longer in this project" });
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    await click(screen.getByRole("button", { name: "Run now" }));
    expect(toastMock.error).toHaveBeenCalledWith("Alice is no longer in this project");
  });

  test("a gone Acting user is named in the sidebar and the popup, and Save is on without a change", async () => {
    useQueryMock.mockReturnValue({ ...stored, actingUser: { name: "Alice", isMember: false } });
    render(<RecurrenceFields task={recurringTask} />);
    expect(screen.getByText("Alice is no longer in this project")).toBeTruthy();

    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    expect(screen.getAllByText("Alice is no longer in this project")).toHaveLength(2);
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

    rerender(<RecurrenceFields task={first} listTasks={[first, second, duplicate, other]} onOpenTask={onOpenTask} />);
    expect(screen.getByText("Last occurrence")).toBeTruthy();
    expect(screen.getByText("None")).toBeTruthy();

    // A host that loads no List cannot tell, so the row is left out.
    rerender(<RecurrenceFields task={second} />);
    expect(screen.queryByText("Last occurrence")).toBeNull();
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
  });

  test("the timezone list offers UTC", async () => {
    await openStored(rule);
    await click(screen.getByRole("button", { name: "Timezone" }));
    expect(screen.getByRole("option", { name: "UTC" })).toBeTruthy();
  });
});

describe("RecurrenceOccurrences", () => {
  test("lists the Occurrences newest first; a loaded one opens in place, another through its link", async () => {
    useQueryMock.mockReturnValue({
      ...stored,
      occurrences: [
        { _id: "task_3", clientId: "client_3", refId: "OS-3", name: "Weekly review", status: "To Do", slotAt: Date.parse("2030-01-14T09:00:00Z") },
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
    expect(rows[1]).toContain("OS-2");
    await click(screen.getByRole("button", { name: /OS-2/ }));
    expect(onOpenTask).toHaveBeenCalledWith("client_2");
    expect(screen.getByRole("link", { name: /OS-3/ }).getAttribute("href")).toBe("/o/acme/OS?task=OS-3");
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
    expect(screen.getByRole("button", { name: "Repeat needs attention: Every week on Mon at 09:00" })).toBeTruthy();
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

  test("renders nothing for a plain task", () => {
    const { container } = render(<RecurrenceChip task={plainTask} />);
    expect(container.textContent).toBe("");
  });
});

describe("RecurrenceMenuItems", () => {
  const Item = ({ onClick, children }: { onClick?: () => void; children: React.ReactNode }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  );

  test("runs, pauses and removes a Recurring task, and offers no Run now on a closed one", async () => {
    const { rerender } = render(<RecurrenceMenuItems task={{ ...recurringTask, status: "Done" }} Item={Item} />);
    expect(screen.queryByRole("button", { name: "Run now" })).toBeNull();
    rerender(<RecurrenceMenuItems task={recurringTask} Item={Item} />);
    await click(screen.getByRole("button", { name: "Run now" }));
    expect(runNowMock).toHaveBeenCalledWith({ taskId });
    await click(screen.getByRole("button", { name: "Pause repeat" }));
    await click(screen.getByRole("button", { name: "Remove repeat" }));
    expect(setMock).toHaveBeenCalledWith({ taskId, paused: true });
    expect(removeMock).toHaveBeenCalledWith({ taskId });
  });
});
