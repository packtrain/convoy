// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import type { Id } from "@/convex/_generated/dataModel";
import { ScheduledMessagesStrip } from ".";

const threadId = "thread_1" as Id<"cliThreads">;
const scheduledId = "sched_1" as Id<"cliScheduledMessages">;
let rows: unknown[] | undefined = [];
const sendNowMock = vi.fn();
const removeMock = vi.fn();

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

    expect(screen.getByText("check usage")).toBeTruthy();
    expect(screen.getByText(/Jan 2, 2030/)).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Send now/ })));
    expect(sendNowMock).toHaveBeenCalledWith({ scheduledMessageId: scheduledId });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Delete scheduled message" })));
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

    const buttons = () => screen.getAllByRole("button") as HTMLButtonElement[];
    fireEvent.click(screen.getAllByRole("button", { name: /Send now/ })[0]!);
    fireEvent.click(screen.getAllByRole("button", { name: /Send now/ })[0]!);
    expect(sendNowMock).toHaveBeenCalledTimes(1);
    // The other row too: an enabled button that ignores its click is worse than a disabled one.
    expect(buttons().every((button) => button.disabled)).toBe(true);
    await act(async () => settle());
    expect(buttons().every((button) => !button.disabled)).toBe(true);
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
});
