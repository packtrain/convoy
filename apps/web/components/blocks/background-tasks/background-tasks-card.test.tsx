/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { CliThreadBackgroundTasks } from "@/convex/lib/contracts/validators";
import { BackgroundTasksCard } from "./index";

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

test("updates inline, hides when empty, and returns for new jobs", () => {
  const { rerender } = render(<BackgroundTasksCard snapshot={snapshot} />);
  expect(screen.getByText("Run integration tests")).toBeTruthy();
  expect(screen.getByText("Shell command")).toBeTruthy();
  expect(screen.getByText("Review authentication changes")).toBeTruthy();
  rerender(<BackgroundTasksCard snapshot={{ ...snapshot, totalCount: 1, tasks: [snapshot.tasks[1]] }} />);
  expect(screen.queryByText("Run integration tests")).toBeNull();
  expect(screen.getByRole("region", { name: "1 job running" })).toBeTruthy();
  const command = "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: example.ts\n@@\n-old\n+new";
  rerender(<BackgroundTasksCard snapshot={{ ...snapshot, sessionId: "process-2",
    tasks: [{ ...snapshot.tasks[0], description: command }, snapshot.tasks[1]] }} />);
  expect(screen.getByTitle(command, { collapseWhitespace: false }).classList.contains("line-clamp-3")).toBe(true);
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  rerender(<BackgroundTasksCard snapshot={{ ...snapshot, totalCount: 0, tasks: [] }} />);
  expect(screen.queryByRole("region")).toBeNull();
  expect(screen.queryByRole("list")).toBeNull();
  rerender(<BackgroundTasksCard snapshot={snapshot} />);
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
});

test("unknown types remain readable and bounded lists disclose the full count", () => {
  render(<BackgroundTasksCard snapshot={{ ...snapshot, totalCount: 201,
    tasks: [{ id: "new-type", type: "future_task", description: "Future background work" }] }} />);
  expect(screen.getByText("Future background work")).toBeTruthy();
  expect(screen.getByText("Background task")).toBeTruthy();
  expect(screen.getByText("Showing 1 of 201 jobs.")).toBeTruthy();
});

test("absent snapshots render nothing", () => {
  const { container } = render(<BackgroundTasksCard />);
  expect(container.childElementCount).toBe(0);
});

test("retains jobs and distinguishes shutdown feedback from running jobs", () => {
  const stop = { runId: "run", messageId: snapshot.messageId, requestedAt: 1,
    status: "stopping" as const, jobs: snapshot };
  const { rerender } = render(<BackgroundTasksCard stopConfirmation={stop} />);
  expect(screen.getByText("Run integration tests")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Running background tasks" })).toBeNull();
  rerender(<BackgroundTasksCard stopConfirmation={{ ...stop, status: "unconfirmed" }} />);
  expect(screen.getByRole("region", { name: "Couldn't confirm stopped" })).toBeTruthy();
  expect(screen.getByText("Run integration tests")).toBeTruthy();
  rerender(<BackgroundTasksCard stopConfirmation={{ ...stop, status: "stopped", acknowledgedAt: Date.now() }} />);
  expect(screen.getByRole("region", { name: "Runtime stopped" })).toBeTruthy();
  expect(screen.getByText(/Detached processes and remote jobs may still be running/)).toBeTruthy();
});

test.each(["stopping", "unconfirmed", "stopped"] as const)("current jobs replace the previous %s card", (status) => {
  render(<BackgroundTasksCard snapshot={snapshot} stopConfirmation={{
    runId: "old", messageId: "old_message" as Id<"cliMessages">, requestedAt: 1,
    status, acknowledgedAt: Date.now(),
  }} />);
  expect(screen.getAllByRole("region")).toHaveLength(1);
  expect(screen.getByRole("region", { name: "2 jobs running" })).toBeTruthy();
});

test("dismisses confirmed shutdown five seconds after acknowledgment and stays hidden on remount", () => {
  vi.useFakeTimers();
  const stop = { runId: "old", messageId: snapshot.messageId, requestedAt: Date.now() - 1000,
    acknowledgedAt: Date.now(), status: "stopped" as const };
  const { unmount } = render(<BackgroundTasksCard stopConfirmation={stop} />);
  expect(screen.getByRole("region", { name: "Runtime stopped" })).toBeTruthy();
  act(() => vi.advanceTimersByTime(4999));
  expect(screen.getByRole("region", { name: "Runtime stopped" })).toBeTruthy();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.queryByRole("region")).toBeNull();
  unmount();
  render(<BackgroundTasksCard stopConfirmation={stop} />);
  expect(screen.queryByRole("region")).toBeNull();
});

test("keeps unresolved stops visible and starts dismissal only on acknowledgment", () => {
  vi.useFakeTimers();
  const stop = { runId: "old", messageId: snapshot.messageId, requestedAt: Date.now() };
  const { rerender } = render(<BackgroundTasksCard stopConfirmation={{ ...stop, status: "stopping" }} />);
  act(() => vi.advanceTimersByTime(10000));
  expect(screen.getByRole("region", { name: "Stopping…" })).toBeTruthy();
  rerender(<BackgroundTasksCard stopConfirmation={{ ...stop, status: "unconfirmed" }} />);
  act(() => vi.advanceTimersByTime(10000));
  expect(screen.getByRole("region", { name: "Couldn't confirm stopped" })).toBeTruthy();
  rerender(<BackgroundTasksCard stopConfirmation={{ ...stop, status: "stopped", acknowledgedAt: Date.now() }} />);
  expect(screen.getByRole("region", { name: "Runtime stopped" })).toBeTruthy();
  act(() => vi.advanceTimersByTime(5000));
  expect(screen.queryByRole("region")).toBeNull();
  rerender(<BackgroundTasksCard stopConfirmation={{ ...stop, runId: "next", status: "stopping" }} />);
  expect(screen.getByRole("region", { name: "Stopping…" })).toBeTruthy();
});
