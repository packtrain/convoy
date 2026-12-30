/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { Status, type Task } from "@/lib/tasks/types";
import { getDefaultTaskTypeSummary } from "@/lib/tasks/task-types";
import { TaskTimelineComposer } from "./task-timeline-composer";

vi.mock("@/components/blocks/tasks/comments", () => ({
  CommentComposer: ({ disabled, collapsible }: { disabled?: boolean; collapsible?: boolean }) => (
    <textarea aria-label="Comment composer" disabled={disabled} data-collapsible={collapsible} />
  ),
}));

vi.mock("@/components/blocks/tasks/task-thread-composer", () => ({
  TaskThreadComposer: ({
    focusRequestKey,
    collapsible,
    onOpenChange,
  }: {
    focusRequestKey?: number;
    collapsible?: boolean;
    onOpenChange?: (open: boolean) => void;
  }) => (
    <div>
      <textarea aria-label="Thread composer" data-collapsible={collapsible} onFocus={() => onOpenChange?.(true)} />
      <span data-testid="thread-focus-key">{String(focusRequestKey ?? 0)}</span>
    </div>
  ),
}));

function buildTask(overrides: Partial<Task> = {}): Task {
  return {
    delegatedToAgent: null,
    _id: "task_1" as Task["_id"],
    clientId: "task_1",
    refNumber: 1,
    refId: "ABC-1",
    name: "Task name",
    description: null,
    taskType: getDefaultTaskTypeSummary(),
    priority: "None",
    dueDate: null,
    status: Status.TODO,
    assignee: null,
    tags: [],
    rank: "0|hzzzzz:",
    parentId: null,
    createdAt: Date.now(),
    isArchived: false,
    ...overrides,
  };
}

const THREAD_CONTEXT = {
  projectId: "project_1" as Id<"projects">,
  organizationSlug: "contoso",
  projectAlias: "OS",
};

function renderComposer(
  overrides: Partial<Parameters<typeof TaskTimelineComposer>[0]> = {}
) {
  const onModeChange = vi.fn();
  const result = render(
    <TaskTimelineComposer
      task={buildTask()}
      threadContext={THREAD_CONTEXT}
      mode="thread"
      onModeChange={onModeChange}
      threadFocusRequestKey={0}
      sortDirection="asc"
      {...overrides}
    />
  );
  return { ...result, onModeChange };
}

/** True when the mode buttons precede the composers in document order. */
function modesPrecedeComposers(): boolean {
  const modes = screen.getByRole("group", { name: "Composer" });
  const composer = screen.getByLabelText("Thread composer");
  return Boolean(modes.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING);
}

const modeButton = (name: string) => screen.getByRole("button", { name });

describe("TaskTimelineComposer", () => {
  afterEach(() => {
    cleanup();
  });

  test("opens the thread side by default, with both modes on top", () => {
    renderComposer();

    expect(modeButton("Start a thread").getAttribute("aria-pressed")).toBe("true");
    expect(modeButton("Add comment").getAttribute("aria-pressed")).toBe("false");
  });

  test("a mode button requests its mode rather than swapping locally", () => {
    // Mode is owned by the sidebar so the metadata row's "+" can drive it too.
    const { onModeChange } = renderComposer();

    fireEvent.click(modeButton("Add comment"));

    expect(onModeChange).toHaveBeenCalledWith("comment");
  });

  test("comment mode presses Add comment", () => {
    renderComposer({ mode: "comment" });

    expect(modeButton("Add comment").getAttribute("aria-pressed")).toBe("true");
    expect(modeButton("Start a thread").getAttribute("aria-pressed")).toBe("false");
  });

  test("both sides collapse to one line at rest", () => {
    renderComposer();

    expect(screen.getByLabelText("Thread composer").dataset.collapsible).toBe("true");
    expect(screen.getByLabelText("Comment composer").dataset.collapsible).toBe("true");
  });

  // The open thread tray rises over the Activity header, which hides on this mark.
  test("marks itself open while the thread side is open", () => {
    const { container } = renderComposer();
    expect(container.querySelector("[data-composer-open]")).toBeNull();

    fireEvent.focus(screen.getByLabelText("Thread composer"));

    expect(container.querySelector("[data-composer-open]")).not.toBeNull();
  });

  test("a thread draft left open behind comment mode does not mark it open", () => {
    const { container, rerender } = renderComposer();
    fireEvent.focus(screen.getByLabelText("Thread composer"));

    rerender(
      <TaskTimelineComposer
        task={buildTask()}
        threadContext={THREAD_CONTEXT}
        mode="comment"
        onModeChange={vi.fn()}
        threadFocusRequestKey={0}
        sortDirection="asc"
      />
    );

    expect(container.querySelector("[data-composer-open]")).toBeNull();
  });

  test("keeps the collapsed composer mounted so its pending state survives", () => {
    // Unmounting would drop in-flight comment attachment uploads and tear down
    // the thread composer's draft provider mid-edit.
    renderComposer({ mode: "comment" });

    expect(screen.getByLabelText("Comment composer")).toBeTruthy();
    expect(screen.getByLabelText("Thread composer")).toBeTruthy();
  });

  test("without project context there is no thread side and no mode buttons", () => {
    renderComposer({
      threadContext: undefined,
      // Even asked for `thread`, there is nothing to show.
      mode: "thread",
    });

    expect(screen.getByLabelText("Comment composer")).toBeTruthy();
    expect(screen.queryByLabelText("Thread composer")).toBeNull();
    expect(screen.queryByRole("group", { name: "Composer" })).toBeNull();
  });

  test("forwards the focus request key to the thread composer", () => {
    renderComposer({ threadFocusRequestKey: 3 });

    expect(screen.getByTestId("thread-focus-key").textContent).toBe("3");
  });

  test("an archived task disables the comment composer", () => {
    renderComposer({ task: buildTask({ isArchived: true }), mode: "comment" });

    expect(screen.getByLabelText("Comment composer")).toHaveProperty("disabled", true);
  });
});

describe("TaskTimelineComposer order", () => {
  afterEach(cleanup);

  // The mode buttons label the input under them, so they stay on top whichever way the stream reads.
  test("keeps the mode buttons above the composer in both directions", () => {
    const { unmount } = renderComposer({ sortDirection: "asc" });
    expect(modesPrecedeComposers()).toBe(true);
    unmount();

    renderComposer({ sortDirection: "desc", mode: "comment" });
    expect(modesPrecedeComposers()).toBe(true);
  });

  // A reorder must move the mounted instances, not remount them: a remount
  // drops in-flight attachment uploads and tears down the draft provider.
  test("keeps the composers mounted across a direction flip", () => {
    const { rerender } = render(
      <TaskTimelineComposer
        task={buildTask()}
        threadContext={THREAD_CONTEXT}
        mode="thread"
        onModeChange={vi.fn()}
        threadFocusRequestKey={0}
        sortDirection="asc"
      />
    );

    const before = screen.getByLabelText("Thread composer");

    rerender(
      <TaskTimelineComposer
        task={buildTask()}
        threadContext={THREAD_CONTEXT}
        mode="thread"
        onModeChange={vi.fn()}
        threadFocusRequestKey={0}
        sortDirection="desc"
      />
    );

    // The same DOM node, moved — a remount would produce a different one.
    expect(screen.getByLabelText("Thread composer")).toBe(before);
  });

  describe("without comment access (docs/specs/read-only-viewer-ux.md)", () => {
    test("a viewer sees a one-line note instead of a dead composer", () => {
      renderComposer({ canComment: false, threadContext: undefined });

      expect(screen.getByText("You have view-only access to this workspace")).toBeTruthy();
      expect(screen.queryByLabelText("Comment composer")).toBeNull();
      expect(screen.queryByRole("button")).toBeNull();
    });

    test("keeps the thread side alone, with no mode to swap to comments", () => {
      renderComposer({ canComment: false, mode: "comment" });

      expect(screen.queryByLabelText("Comment composer")).toBeNull();
      expect(screen.getByLabelText("Thread composer")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /add comment/i })).toBeNull();
    });
  });
});
