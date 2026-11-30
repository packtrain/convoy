// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import type { Id } from "@/convex/_generated/dataModel";
import { errors } from "@/convex/cli/errors";
import { ScheduledMessagesStrip } from ".";

const threadId = "thread_1" as Id<"cliThreads">;
const scheduledId = "sched_1" as Id<"cliScheduledMessages">;
let rows: unknown[] | undefined = [];
const sendNowMock = vi.fn();
const removeMock = vi.fn();

const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError } }));

vi.mock("convex/react", () => ({
  useQuery: () => rows,
  useMutation: (reference: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(reference).endsWith(":sendNow") ? sendNowMock : removeMock,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ScheduledMessagesStrip (OS-2661)", () => {
  test("renders nothing without scheduled messages", () => {
    rows = [];
    const { container } = render(<ScheduledMessagesStrip threadId={threadId} />);
    expect(container.firstChild).toBeNull();
  });

  test("shows the text and send time, and Send now / Delete act on that row", async () => {
    rows = [{ _id: scheduledId, content: "check usage", sendAt: new Date(2030, 0, 2, 9, 30).getTime(), createdAt: 1 }];
    render(<ScheduledMessagesStrip threadId={threadId} />);

    expect(screen.getByRole("list", { name: "Scheduled messages" })).toBeTruthy();
    expect(screen.getByText("check usage")).toBeTruthy();
    expect(screen.getByText(/Jan 2, 2030/)).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Send now/ })));
    expect(sendNowMock).toHaveBeenCalledWith({ scheduledMessageId: scheduledId });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Delete scheduled message: check usage" })));
    expect(removeMock).toHaveBeenCalledWith({ scheduledMessageId: scheduledId });
  });

  test("every row's actions are disabled while one of them is in flight", async () => {
    rows = [
      { _id: scheduledId, content: "check usage", sendAt: Date.now() + 60_000, createdAt: 1 },
      { _id: "sched_2", content: "later", sendAt: Date.now() + 120_000, createdAt: 2 },
    ];
    let settle!: () => void;
    sendNowMock.mockReturnValue(new Promise<void>((resolve) => (settle = resolve)));
    render(<ScheduledMessagesStrip threadId={threadId} />);

    // `aria-disabled`, not `disabled`: a disabled button drops keyboard focus to the page body.
    const disabled = () => screen.getAllByRole("button").map((button) => button.getAttribute("aria-disabled") === "true");
    const first = screen.getAllByRole("button", { name: /Send now/ })[0]!;
    first.focus();
    fireEvent.click(first);
    fireEvent.click(first);
    expect(sendNowMock).toHaveBeenCalledTimes(1);
    // The other row too: an enabled button that ignores its click is worse than a disabled one.
    expect(disabled().every(Boolean)).toBe(true);
    expect(document.activeElement).toBe(first);
    // Only the acted-on row says what is happening.
    expect(screen.getAllByText("Sending…")).toHaveLength(1);
    await act(async () => settle());
    expect(disabled().some(Boolean)).toBe(false);
  });

  test("marks a usage-limit continuation (OS-2662)", () => {
    rows = [
      { _id: scheduledId, content: "Continue where you stopped.", sendAt: Date.now() + 60_000, sentBy: { kind: "usageLimit" }, createdAt: 1 },
      { _id: "sched_2", content: "later", sendAt: Date.now() + 120_000, createdAt: 2 },
    ];
    render(<ScheduledMessagesStrip threadId={threadId} />);
    expect(screen.getAllByText("Usage limit")).toHaveLength(1);
  });

  test("shows the year only when it is not this year", () => {
    const nextYear = new Date().getFullYear() + 1;
    rows = [{ _id: scheduledId, content: "later", sendAt: new Date(nextYear, 0, 2, 9, 30).getTime(), createdAt: 1 }];
    render(<ScheduledMessagesStrip threadId={threadId} />);
    expect(screen.getByText(new RegExp(`Jan 2, ${nextYear}`))).toBeTruthy();
  });

  test("names today and tomorrow, with the transcript's time format", () => {
    const today = new Date();
    today.setHours(23, 5, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    rows = [
      { _id: scheduledId, content: "tonight", sendAt: today.getTime(), createdAt: 1 },
      { _id: "sched_2", content: "morning", sendAt: tomorrow.getTime(), createdAt: 2 },
    ];
    render(<ScheduledMessagesStrip threadId={threadId} />);
    expect(screen.getByText("Today, 11:05 PM")).toBeTruthy();
    expect(screen.getByText("Tomorrow, 09:00 AM")).toBeTruthy();
  });

  // The row already fired, or the CLI or an agent removed it: Delete got what it asked for.
  test("a row that is already gone deletes silently and says so on Send now", async () => {
    rows = [{ _id: scheduledId, content: "check usage", sendAt: Date.now() + 60_000, createdAt: 1 }];
    removeMock.mockRejectedValue(new ConvexError(errors.SCHEDULED_MESSAGE_NOT_FOUND));
    sendNowMock.mockRejectedValue(new ConvexError(errors.SCHEDULED_MESSAGE_NOT_FOUND));
    render(<ScheduledMessagesStrip threadId={threadId} />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Delete scheduled message/ })));
    expect(toastError).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Send now/ })));
    expect(toastError).toHaveBeenCalledWith("Already sent or deleted");
  });

  // The same action on the neighbour: Delete, Delete keeps deleting instead of sending.
  test.each([
    ["the next row", "sched_2", "Delete scheduled message: last"],
    ["the previous row when it was the last", "sched_3", "Delete scheduled message: middle"],
  ])("focus moves to %s when the focused row goes away", async (_case, goneId, expected) => {
    rows = [
      { _id: scheduledId, content: "first", sendAt: Date.now() + 60_000, createdAt: 1 },
      { _id: "sched_2", content: "middle", sendAt: Date.now() + 120_000, createdAt: 2 },
      { _id: "sched_3", content: "last", sendAt: Date.now() + 180_000, createdAt: 3 },
    ];
    removeMock.mockResolvedValue(null);
    const { rerender } = render(<ScheduledMessagesStrip threadId={threadId} />);
    const goneIndex = goneId === "sched_2" ? 1 : 2;
    const remove = screen.getAllByRole("button", { name: /^Delete scheduled message/ })[goneIndex]!;
    remove.focus();
    await act(async () => fireEvent.click(remove));
    rows = rows!.filter((row) => (row as { _id: string })._id !== goneId);
    rerender(<ScheduledMessagesStrip threadId={threadId} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: expected }));
  });

  test("a stale row's focus recovers too", async () => {
    rows = [
      { _id: scheduledId, content: "first", sendAt: Date.now() + 60_000, createdAt: 1 },
      { _id: "sched_2", content: "middle", sendAt: Date.now() + 120_000, createdAt: 2 },
    ];
    removeMock.mockRejectedValue(new ConvexError(errors.SCHEDULED_MESSAGE_NOT_FOUND));
    const { rerender } = render(<ScheduledMessagesStrip threadId={threadId} />);
    const remove = screen.getByRole("button", { name: "Delete scheduled message: first" });
    remove.focus();
    await act(async () => fireEvent.click(remove));
    rows = [rows![1]];
    rerender(<ScheduledMessagesStrip threadId={threadId} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete scheduled message: middle" }));
  });

  test("focus recovers when a focused row fires with no click", () => {
    rows = [
      { _id: scheduledId, content: "first", sendAt: Date.now() + 60_000, createdAt: 1 },
      { _id: "sched_2", content: "middle", sendAt: Date.now() + 120_000, createdAt: 2 },
    ];
    const { rerender } = render(<ScheduledMessagesStrip threadId={threadId} />);
    screen.getByRole("button", { name: "Send now: first" }).focus();
    rows = [rows![1]];
    rerender(<ScheduledMessagesStrip threadId={threadId} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Send now: middle" }));
  });

  test("a row that vanishes mid-flight frees the other rows at once", async () => {
    rows = [
      { _id: scheduledId, content: "first", sendAt: Date.now() + 60_000, createdAt: 1 },
      { _id: "sched_2", content: "middle", sendAt: Date.now() + 120_000, createdAt: 2 },
    ];
    removeMock.mockReturnValue(new Promise(() => {}));
    const { rerender } = render(<ScheduledMessagesStrip threadId={threadId} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete scheduled message: first" }));
    rows = [rows![1]];
    rerender(<ScheduledMessagesStrip threadId={threadId} />);
    const next = screen.getByRole("button", { name: "Send now: middle" }) as HTMLButtonElement;
    expect(next.disabled || next.getAttribute("aria-disabled") === "true").toBe(false);
  });

  test("fades the bottom edge while more rows are below", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(180);
    vi.spyOn(HTMLElement.prototype, "scrollTop", "get").mockReturnValue(0);
    rows = [{ _id: scheduledId, content: "first", sendAt: Date.now() + 60_000, createdAt: 1 }];
    render(<ScheduledMessagesStrip threadId={threadId} />);
    expect(screen.getByRole("list", { name: "Scheduled messages" }).className).toMatch(/mask-image/);
    vi.restoreAllMocks();
  });
});
