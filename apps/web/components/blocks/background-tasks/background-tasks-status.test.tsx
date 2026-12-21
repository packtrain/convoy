/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { CliThreadBackgroundTasks } from "@/convex/lib/contracts/validators";
import { BackgroundTasksStatus } from "./index";

afterEach(() => { cleanup(); vi.useRealTimers(); });

const snapshot: CliThreadBackgroundTasks = {
  messageId: "message_1" as Id<"cliMessages">,
  sessionId: "process-1",
  totalCount: 2,
  tasks: [
    { id: "shell", type: "local_bash", description: "Run integration tests" },
    { id: "agent", type: "local_agent", description: "Review authentication changes" },
  ],
};

const open = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

test("adds a collapsed job count to Working and keeps Working when jobs end", () => {
  const { rerender } = render(<BackgroundTasksStatus working snapshot={snapshot} />);
  expect(screen.getByText("Working")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Running 2 jobs" }).getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("Run integration tests")).toBeNull();
  open("Running 2 jobs");
  expect(screen.getByText("Run integration tests")).toBeTruthy();
  expect(screen.getByText("Shell command")).toBeTruthy();
  expect(screen.getByText("Review authentication changes")).toBeTruthy();
  rerender(<BackgroundTasksStatus working snapshot={{ ...snapshot, totalCount: 1, tasks: [snapshot.tasks[1]] }} />);
  expect(screen.queryByText("Run integration tests")).toBeNull();
  expect(screen.getByRole("button", { name: "Running 1 job" }).getAttribute("aria-expanded")).toBe("true");
  const command = "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: example.ts\n@@\n-old\n+new";
  rerender(<BackgroundTasksStatus working snapshot={{ ...snapshot, sessionId: "process-2",
    tasks: [{ ...snapshot.tasks[0], description: command }, snapshot.tasks[1]] }} />);
  open("Running 2 jobs");
  expect(screen.getByTitle(command, { collapseWhitespace: false }).classList.contains("line-clamp-3")).toBe(true);
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  rerender(<BackgroundTasksStatus working snapshot={{ ...snapshot, totalCount: 0, tasks: [] }} />);
  expect(screen.getByText("Working")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("list")).toBeNull();
});

test("unknown types remain readable and bounded lists disclose the full count", () => {
  render(<BackgroundTasksStatus snapshot={{ ...snapshot, totalCount: 201,
    tasks: [{ id: "new-type", type: "future_task", description: "Future background work" }] }} />);
  expect(screen.queryByText("Working")).toBeNull();
  open("Running 201 jobs");
  expect(screen.getByText("Future background work")).toBeTruthy();
  expect(screen.getByText("Background task")).toBeTruthy();
  expect(screen.getByText("Showing 1 of 201 jobs.")).toBeTruthy();
});

test("absent snapshots render nothing unless working", () => {
  const { container, rerender } = render(<BackgroundTasksStatus />);
  expect(container.childElementCount).toBe(0);
  rerender(<BackgroundTasksStatus working />);
  expect(screen.getByText("Working")).toBeTruthy();
});

test("retains jobs and distinguishes shutdown feedback from running jobs", () => {
  const stop = { runId: "run", messageId: snapshot.messageId, requestedAt: 1,
    status: "stopping" as const, jobs: snapshot };
  const { rerender } = render(<BackgroundTasksStatus stopConfirmation={stop} />);
  open("Stopping…");
  expect(screen.getByText("Run integration tests")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Running background tasks" })).toBeNull();
  rerender(<BackgroundTasksStatus stopConfirmation={{ ...stop, status: "unconfirmed" }} />);
  expect(screen.getByRole("button", { name: "Couldn't confirm stopped" })).toBeTruthy();
  expect(screen.getByText("Run integration tests")).toBeTruthy();
  rerender(<BackgroundTasksStatus stopConfirmation={{ ...stop, status: "stopped", acknowledgedAt: Date.now() }} />);
  expect(screen.getByRole("button", { name: "Runtime stopped" })).toBeTruthy();
  expect(screen.getByText(/Detached processes and remote jobs may still be running/)).toBeTruthy();
});

test.each(["stopping", "unconfirmed", "stopped"] as const)("current jobs replace the previous %s notice", (status) => {
  render(<BackgroundTasksStatus snapshot={snapshot} stopConfirmation={{
    runId: "old", messageId: "old_message" as Id<"cliMessages">, requestedAt: 1,
    status, acknowledgedAt: Date.now(),
  }} />);
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Running 2 jobs" })).toBeTruthy();
});

test("dismisses confirmed shutdown five seconds after acknowledgment and stays hidden on remount", () => {
  vi.useFakeTimers();
  const stop = { runId: "old", messageId: snapshot.messageId, requestedAt: Date.now() - 1000,
    acknowledgedAt: Date.now(), status: "stopped" as const };
  const { unmount } = render(<BackgroundTasksStatus stopConfirmation={stop} />);
  expect(screen.getByRole("button", { name: "Runtime stopped" })).toBeTruthy();
  act(() => vi.advanceTimersByTime(4999));
  expect(screen.getByRole("button", { name: "Runtime stopped" })).toBeTruthy();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.queryByRole("button")).toBeNull();
  unmount();
  render(<BackgroundTasksStatus stopConfirmation={stop} />);
  expect(screen.queryByRole("button")).toBeNull();
});

test("keeps unresolved stops visible and starts dismissal only on acknowledgment", () => {
  vi.useFakeTimers();
  const stop = { runId: "old", messageId: snapshot.messageId, requestedAt: Date.now() };
  const { rerender } = render(<BackgroundTasksStatus stopConfirmation={{ ...stop, status: "stopping" }} />);
  act(() => vi.advanceTimersByTime(10000));
  expect(screen.getByRole("button", { name: "Stopping…" })).toBeTruthy();
  rerender(<BackgroundTasksStatus stopConfirmation={{ ...stop, status: "unconfirmed" }} />);
  act(() => vi.advanceTimersByTime(10000));
  expect(screen.getByRole("button", { name: "Couldn't confirm stopped" })).toBeTruthy();
  rerender(<BackgroundTasksStatus stopConfirmation={{ ...stop, status: "stopped", acknowledgedAt: Date.now() }} />);
  expect(screen.getByRole("button", { name: "Runtime stopped" })).toBeTruthy();
  act(() => vi.advanceTimersByTime(5000));
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<BackgroundTasksStatus stopConfirmation={{ ...stop, runId: "next", status: "stopping" }} />);
  expect(screen.getByRole("button", { name: "Stopping…" })).toBeTruthy();
});
