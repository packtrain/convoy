/** @vitest-environment jsdom */
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { TaskNoticeGroupToolEvent } from "@/lib/cli-stream-ui/types";
import type { TaskNoticeGroupPart as TaskNoticeGroupPartModel } from "@/lib/cli-stream-ui/types";
import type { CliUiPartRenderContext } from "./lib/part-renderer-registry";
import { TaskNoticeGroupPart } from "./task-notice-group-part";

afterEach(cleanup);

const context = { partIndex: 0, message: {} } as unknown as CliUiPartRenderContext;

function group(subtype: string): TaskNoticeGroupPartModel {
  return {
    type: "task-notice-group",
    groupKey: "claude::tool-1",
    notices: [
      {
        code: `claude-system-${subtype}`,
        title: "Run tests",
        message: subtype,
        detailsJson: JSON.stringify({ subtype, payload: { task_id: "t1", description: "Run tests" } }),
      },
    ],
  };
}

test("a started task shows the shared spinner", () => {
  render(<TaskNoticeGroupPart part={group("task_started")} context={context} />);
  expect(screen.getByText(/Run tests \(started\)/)).toBeTruthy();
  expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy();
});

test("an open sub-agent card mounts only its newest child tool rows (OS-3182)", () => {
  // An observer that never reports an intersection: every older row stays far.
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  try {
    const childToolEvents = Array.from(
      { length: 60 },
      (_, index) =>
        ({ kind: "tool-input", toolName: "Bash", toolCallId: `child_${index}`, inputJson: JSON.stringify({ command: `child cmd ${index}` }) }) as TaskNoticeGroupToolEvent
    );
    render(<TaskNoticeGroupPart part={{ ...group("task_started"), childToolEvents }} context={context} />);
    fireEvent.click(screen.getByText(/Run tests \(started\)/));

    expect(screen.queryByText("child cmd 0")).toBeNull();
    expect(screen.getByText("child cmd 59")).toBeDefined();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("an open sub-agent card with only nested agents mounts only its newest ones (OS-3182 review round 2)", () => {
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  try {
    const nested = Array.from({ length: 60 }, (_, index): TaskNoticeGroupPartModel => ({
      ...group("task_started"),
      groupKey: `claude::nested-${index}`,
      notices: [{ code: "claude-system-task_started", title: `Nested ${index}`, message: "task_started", detailsJson: JSON.stringify({ subtype: "task_started", payload: { task_id: `n${index}`, description: `Nested ${index}` } }) }],
    }));
    render(<TaskNoticeGroupPart part={{ ...group("task_started"), childTaskNoticeGroups: nested }} context={context} />);
    fireEvent.click(screen.getByText(/Run tests \(started\)/));

    expect(screen.queryByText(/Nested 0 \(/)).toBeNull();
    expect(screen.getByText(/Nested 59 \(/)).toBeDefined();
  } finally {
    vi.unstubAllGlobals();
  }
});
