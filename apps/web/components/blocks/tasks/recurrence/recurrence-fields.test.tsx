/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "@/convex/_generated/dataModel";
import type { RecurrenceRule } from "@/lib/tasks/recurrence/rule";

// New module, so a new file: task-detail-metadata.test.tsx mocks it and checks only its place.
const { useQueryMock, setMock, removeMock, oneShotQueryMock } = vi.hoisted(() => ({
  useQueryMock: vi.fn(),
  setMock: vi.fn(),
  removeMock: vi.fn(),
  oneShotQueryMock: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useMutation: (ref: FunctionReference<"mutation">) => (getFunctionName(ref).endsWith(":remove") ? removeMock : setMock),
  useConvex: () => ({ query: oneShotQueryMock }),
}));

import { RecurrenceChip, RecurrenceFields, RecurrenceMenuItems } from "./index";

const taskId = "task_1" as Id<"tasks">;
const rule: RecurrenceRule = { every: 1, unit: "week", weekdays: [1], dayOfMonth: 1, month: 0, time: "09:00" };
const plainTask = { _id: taskId, refId: "OS-1", parentId: null };
const recurringTask = { ...plainTask, recurrence: { rule, timezone: "Asia/Tokyo", paused: false } };
const stored = { _id: "rec_1", taskId, rule, timezone: "Asia/Tokyo", paused: false, firstSlotAt: 1, nextFireAt: Date.parse("2030-01-07T00:00:00Z"), updatedAt: 1 };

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

  test("a Recurring task shows its rule and Next, and pauses from the popup", async () => {
    useQueryMock.mockReturnValue(stored);
    render(<RecurrenceFields task={recurringTask} />);

    expect(screen.getByText("Asia/Tokyo")).toBeTruthy();
    expect(screen.getByText("Next")).toBeTruthy();
    await click(screen.getByRole("button", { name: /Every week on Mon at 09:00/ }));
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    await click(screen.getByRole("button", { name: "Pause" }));

    expect(setMock).toHaveBeenCalledWith({ taskId, paused: true });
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

describe("RecurrenceChip", () => {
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

  test("pauses and removes a Recurring task", async () => {
    render(<RecurrenceMenuItems task={recurringTask} Item={Item} />);
    await click(screen.getByRole("button", { name: "Pause repeat" }));
    await click(screen.getByRole("button", { name: "Remove repeat" }));
    expect(setMock).toHaveBeenCalledWith({ taskId, paused: true });
    expect(removeMock).toHaveBeenCalledWith({ taskId });
  });
});
