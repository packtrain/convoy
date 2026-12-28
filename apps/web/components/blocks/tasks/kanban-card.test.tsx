/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ReactNode } from "react";
import { KanbanCard } from "./kanban-card";
import { createDefaultTask } from "@/lib/tasks/defaults";
import { Status } from "@/lib/tasks/status";
import { resolveTaskTypeSummary } from "@/lib/tasks/task-types";
import type { Id } from "@/convex/_generated/dataModel";
import type { TaskAssigneeChange } from "@/lib/tasks/assignees";
import type { Task, TaskAssigneeDetails } from "@/lib/tasks/types";

vi.mock("@/lib/navigation", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/navigation")>(),
  useRouteParams: () => ({ organizationSlug: "contoso", projectAlias: "OS" }),
}));
const { listThreads } = vi.hoisted(() => ({ listThreads: vi.fn((): unknown => []) }));
vi.mock("convex/react", async (importOriginal) => ({
  ...await importOriginal<typeof import("convex/react")>(),
  useQuery: listThreads,
}));
vi.mock("@/components/blocks/thread/thread-mini-preview", () => ({
  ThreadMiniPreview: () => null,
}));
vi.mock("@/components/blocks/tasks/task-thread-composer", () => ({
  TaskThreadComposer: ({ task }: { task: Task }) => <button>Compose for {task.refId}</button>,
}));

vi.mock("@/components/blocks/tasks/status-dropdown-menu", () => ({
  StatusDropdownMenu: ({
    trigger,
    status,
    onStatusChange,
    isEditable = true,
  }: {
    trigger?: ReactNode;
    status: string;
    onStatusChange: (status: string) => void;
    isEditable?: boolean;
  }) => (
    <div>
      {trigger ?? <span>Status: {status}</span>}
      {isEditable ? (
        <button type="button" onClick={() => onStatusChange("Done")}>
          Select Done
        </button>
      ) : null}
    </div>
  ),
}));

vi.mock("@/components/blocks/tasks/task-table/cells/priority-cell", () => ({
  PriorityCell: ({
    trigger,
    priority,
    onPriorityChange,
    isEditable = true,
  }: {
    trigger?: ReactNode;
    priority: string;
    onPriorityChange: (priority: string) => void;
    isEditable?: boolean;
  }) => (
    <div>
      {trigger ?? <span>Priority: {priority}</span>}
      {isEditable ? (
        <button type="button" onClick={() => onPriorityChange("Critical")}>
          Select Critical
        </button>
      ) : null}
    </div>
  ),
}));

vi.mock("@/components/blocks/tasks/task-table/cells/assignee-selector", () => ({
  AssigneeSelector: ({
    trigger,
    assignee,
    onAssigneeChange,
    isEditable = true,
  }: {
    trigger?: ReactNode;
    assignee?: TaskAssigneeDetails;
    onAssigneeChange: (change: TaskAssigneeChange) => void;
    isEditable?: boolean;
  }) => {
    const displayName = assignee?.type === "user" ? assignee.name : null;
    return (
      <div>
        {trigger ?? <span>Assignee: {displayName ?? "Unassigned"}</span>}
        {displayName ? <span>{displayName.split(" ").map((part) => part[0]).join("")}</span> : null}
        {isEditable ? (
          <button
            type="button"
            onClick={() =>
              onAssigneeChange({
                assigneeId: "user-2" as Id<"users">,
                assigneeDetails: {
                  type: "user",
                  userId: "user-2" as Id<"users">,
                  name: "Grace Hopper",
                  avatarUrl: null,
                },
              })
            }
          >
            Select Assignee
          </button>
        ) : null}
      </div>
    );
  },
}));

vi.mock("@/components/lingua-time/datetime-picker", () => ({
  DateTimePicker: ({
    dateTime,
    setDateTime,
    isEditable = true,
  }: {
    dateTime?: Date;
    setDateTime: (date: Date | undefined) => void;
    isEditable?: boolean;
  }) => (
    <div>
      {dateTime ? <span>{dateTime.toLocaleString("en-US", { month: "short", day: "numeric" })}</span> : null}
      {isEditable ? (
        <button
          type="button"
          onClick={() => setDateTime(new Date("2026-02-01T12:00:00.000Z"))}
        >
          Select Date
        </button>
      ) : null}
    </div>
  ),
}));

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    _id: "task-1" as Id<"tasks">,
    clientId: "client-1",
    ...createDefaultTask({
      refNumber: 12,
      refId: "OS-12",
      name: "Build a real board card",
      description: "Render the shared task model with compact metadata.",
      status: Status.IN_PROGRESS,
      taskType: resolveTaskTypeSummary("feature"),
      priority: "High",
      assignee: {
        type: "user",
        userId: "user-1" as Id<"users">,
        name: "Sam Chen",
        avatarUrl: null,
      },
      dueDate: new Date("2026-01-25T12:00:00.000Z").getTime(),
    }),
    ...overrides,
  };
}

describe("KanbanCard", () => {
  afterEach(() => {
    cleanup();
    listThreads.mockReset();
    vi.unstubAllGlobals();
  });

  test("renders task metadata from the shared Task model", () => {
    render(
      <KanbanCard
        task={makeTask()}
        subtaskProgress={{ completed: 2, total: 5 }}
        showDescription
      />
    );

    expect(screen.getByText("Build a real board card")).toBeDefined();
    expect(
      screen.getByText("Render the shared task model with compact metadata.")
    ).toBeDefined();
    expect(screen.getByText("OS-12")).toBeDefined();
    expect(screen.getByText("Type: Feature")).toBeDefined();
    expect(screen.getByText("Status: In Progress")).toBeDefined();
    expect(screen.getByText("Priority: High")).toBeDefined();
    expect(screen.getByText("Assignee: Sam Chen")).toBeDefined();
    expect(screen.getByText("SC")).toBeDefined();
    expect(screen.getByText("2/5")).toBeDefined();
    expect(screen.getByText(/25 Jan|Jan 25/)).toBeDefined();
  });

  test("omits optional metadata when values are absent", () => {
    const { container } = render(
      <KanbanCard
        projectId={"project-1" as Id<"projects">}
        canUseThreads
        task={makeTask({
          priority: "None",
          assignee: null,
          dueDate: null,
        })}
        subtaskProgress={{ completed: 0, total: 0 }}
      />
    );

    expect(screen.getByText("Priority: None")).toBeDefined();
    expect(screen.getByText("Assignee: Unassigned")).toBeDefined();
    expect(container.querySelector("[data-kanban-card-due-date]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Select Date" })).toBeNull();
    expect(screen.queryByText("0/0")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start thread" }));
    expect(screen.getByText("Compose for OS-12")).toBeTruthy();
  });

  test("hides card metadata controlled by hidden task table columns", () => {
    const { container } = render(
      <KanbanCard
        task={makeTask()}
        hiddenTaskTableColumns={["priority", "dueDate", "assignee"]}
      />
    );

    expect(screen.queryByText("Priority: High")).toBeNull();
    expect(screen.queryByText("Assignee: Sam Chen")).toBeNull();
    expect(container.querySelector("[data-kanban-card-due-date]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Select Critical" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Select Assignee" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Select Date" })).toBeNull();
  });

  test("keeps tags visibility setting from affecting current kanban card metadata", () => {
    render(<KanbanCard task={makeTask()} hiddenTaskTableColumns={["tags"]} />);

    expect(screen.getByText("Priority: High")).toBeDefined();
    expect(screen.getByText("Assignee: Sam Chen")).toBeDefined();
    expect(screen.getByText(/25 Jan|Jan 25/)).toBeDefined();
  });

  test("renders serialized editor descriptions as plain preview text", () => {
    render(
      <KanbanCard
        task={makeTask({
          description: JSON.stringify({
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "Preview from rich text." }],
              },
            ],
          }),
        })}
        showDescription
      />
    );

    expect(screen.getByText("Preview from rich text.")).toBeDefined();
  });

  test("renders plain descriptions that look like non-document JSON", () => {
    render(<KanbanCard task={makeTask({ description: "[1,2,3]" })} showDescription />);

    expect(screen.getByText("[1,2,3]")).toBeDefined();
  });

  test("applies Board presentation states", () => {
    render(
      <KanbanCard
        task={makeTask({ status: Status.CANCELED })}
        presentation={{
          hideStatus: true,
          emphasizeStatus: true,
        }}
      />
    );

    expect(screen.queryByText("Status: Canceled")).toBeNull();
  });

  test.each([
    [Status.DONE, true],
    [Status.CANCELED, true],
    [Status.IN_PROGRESS, false],
  ])("strikes through %s titles: %s", (status, struck) => {
    render(<KanbanCard task={makeTask({ status })} />);

    expect(
      screen.getByText("Build a real board card").className.includes("line-through")
    ).toBe(struck);
  });

  test("keeps compact footer controls in tight flex-aligned wrappers", () => {
    const { container } = render(<KanbanCard task={makeTask()} />);

    const statusWrapper = container.querySelector("[data-kanban-card-status]");
    const dueDateWrapper = container.querySelector("[data-kanban-card-due-date]");
    const priorityWrapper = container.querySelector("[data-kanban-card-priority]");
    const assigneeWrapper = container.querySelector("[data-kanban-card-assignee]");

    expect(statusWrapper?.className).toBe("flex items-center");
    expect(dueDateWrapper?.className).toBe("flex items-center");
    expect(priorityWrapper?.className).toBe("flex items-center");
    expect(assigneeWrapper?.className).toBe("flex items-center");
  });

  test("hides the description preview unless showDescription is on", () => {
    const { rerender } = render(<KanbanCard task={makeTask()} />);

    expect(screen.queryByText("Render the shared task model with compact metadata.")).toBeNull();

    rerender(<KanbanCard task={makeTask()} showDescription />);
    expect(screen.getByText("Render the shared task model with compact metadata.")).toBeDefined();
  });

  // No existing test renders an image.
  test("shows the cover only where the host asks for it, and falls back to the plain card when it fails", () => {
    const task = makeTask({ cover: { attachmentId: "file-1" as Id<"taskAttachments">, url: "https://files.example/a.png" } });
    const { container, rerender } = render(<KanbanCard task={task} />);
    expect(container.querySelector("img")).toBeNull();

    rerender(<KanbanCard task={task} showCover />);
    const image = container.querySelector("img")!;
    expect(image.getAttribute("loading")).toBe("lazy");
    // The browser's own image drag would cancel the card's.
    expect(image.getAttribute("draggable")).toBe("false");

    expect(image.getAttribute("src")).toBe("/_next/image?url=https%3A%2F%2Ffiles.example%2Fa.png&w=640&q=75");

    // No thumbnail (an SVG, or a server that can't reach the file): the original, then nothing.
    fireEvent.error(image);
    expect(container.querySelector("img")?.getAttribute("src")).toBe("https://files.example/a.png");
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText(task.name)).toBeTruthy();

    // A new cover gets its own attempt.
    rerender(<KanbanCard task={{ ...task, cover: { ...task.cover!, url: "https://files.example/b.png" } }} showCover />);
    expect(container.querySelector("img")?.getAttribute("src")).toContain("b.png&w=640");

    // The placeholder icon goes once the image is in, or a transparent one would show it.
    expect(container.querySelector(".lucide-image")).not.toBeNull();
    fireEvent.load(container.querySelector("img")!);
    expect(container.querySelector(".lucide-image")).toBeNull();

    rerender(<KanbanCard task={{ ...task, cover: { ...task.cover!, url: null } }} showCover />);
    expect(container.querySelector("img")).toBeNull();
  });

  test("shows the label chip in the footer unless the label column is hidden", () => {
    const label = { name: "Frontend", color: "#3b82f6" };
    const { rerender } = render(<KanbanCard task={makeTask()} label={label} />);

    expect(screen.getByText("Frontend").closest("[data-kanban-card-footer]")).not.toBeNull();

    rerender(<KanbanCard task={makeTask()} label={label} hiddenTaskTableColumns={["label"]} />);
    expect(screen.queryByText("Frontend")).toBeNull();
  });

  test("opens task details from one real button without nesting button roles", () => {
    const task = makeTask();
    const onClick = vi.fn();

    const { container } = render(
      <KanbanCard task={task} onClick={onClick} onTaskUpdate={vi.fn()} />
    );

    const detailTrigger = screen.getByRole("button", {
      name: "Open task details for Build a real board card",
    });
    expect(detailTrigger.tagName).toBe("BUTTON");
    expect(detailTrigger.hasAttribute("data-task-card-body")).toBe(true);
    expect(container.querySelector("[role='button']")).toBeNull();
    expect(detailTrigger.querySelector("button")).toBeNull();

    fireEvent.click(detailTrigger);

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith(task);
  });

  // Extends the test above: on the task page each card is a real link (docs/specs/task-page.md#layout).
  test("with an href the title is a link, and a Mod-click leaves the in-place open alone", () => {
    const task = makeTask();
    const onClick = vi.fn();
    const { container } = render(<KanbanCard task={task} onClick={onClick} href={{ pathname: "/o/acme/OS/tasks/OS-1" }} />);

    const link = screen.getByRole("link", { name: "Open Build a real board card" });
    expect(link.getAttribute("href")).toBe("/o/acme/OS/tasks/OS-1");
    fireEvent.click(link, { metaKey: true });
    expect(onClick).not.toHaveBeenCalled();

    // A Mod-click elsewhere on the card opens the link in a new tab too, not the task in place.
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    fireEvent.click(container.querySelector("[data-kanban-card]")!, { ctrlKey: true });
    expect(open).toHaveBeenCalledWith("/o/acme/OS/tasks/OS-1", "_blank");
    expect(onClick).not.toHaveBeenCalled();
    open.mockRestore();
  });

  test("an Occurrence's icon names its Recurring task and opens it, not the Occurrence (OS-2635)", () => {
    const recurring = makeTask({ _id: "task-recurring" as Id<"tasks">, clientId: "client-recurring", refId: "OS-10" });
    const task = makeTask({ parentId: recurring._id, occurrenceOf: { taskId: recurring._id, slotAt: 1 } });
    const onClick = vi.fn();

    // The tooltip measures itself.
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    render(<KanbanCard task={task} recurringTask={recurring} occurrenceChip onClick={onClick} />);
    const chip = screen.getByRole("button", { name: "Open recurring task OS-10" });
    // Icon only, inline before the title's first word; the ref is in the tooltip.
    expect(chip.textContent).toBe("");
    const title = screen.getByRole("heading");
    expect(title.contains(chip)).toBe(true);
    expect(chip.compareDocumentPosition(screen.getByText(task.name)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("button", { name: `Open task details for ${task.name}` }).contains(chip)).toBe(false);
    fireEvent.focus(chip);
    expect(screen.getByRole("tooltip").textContent).toBe("Occurrence of OS-10");
    fireEvent.blur(chip);

    fireEvent.click(chip);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith(recurring);

    // In another List the board lacks the Recurring task; the chip reads the stored ref (OS-2636).
    cleanup();
    const inList = makeTask({ refId: "OS-12", refNumber: 12, occurrenceOf: { taskId: recurring._id, slotAt: 1, refNumber: 10 } });
    render(<KanbanCard task={inList} occurrenceChip onClick={onClick} />);
    expect(screen.getByLabelText(/recurring task OS-10|Occurrence of OS-10/).closest("h4")).not.toBeNull();

    // Hosts other than the board (mobile list, Subtasks) do not ask for the chip.
    cleanup();
    render(<KanbanCard task={inList} onClick={onClick} />);
    expect(screen.queryByLabelText(/recurring task OS-10|Occurrence of OS-10/)).toBeNull();
  });

  test("opens details from footer display metadata and subtask progress", () => {
    const task = makeTask({ dueDate: null });
    const onClick = vi.fn();

    const { container } = render(
      <KanbanCard
        task={task}
        subtaskProgress={{ completed: 2, total: 5 }}
        onClick={onClick}
      />
    );

    fireEvent.click(container.querySelector("[data-kanban-card-footer]")!);
    fireEvent.click(screen.getByText("2/5"));

    expect(onClick).toHaveBeenCalledTimes(2);
    expect(onClick).toHaveBeenCalledWith(task);
  });

  test("keeps footer metadata controls from opening task details", () => {
    const task = makeTask({
      agentThreadWork: [{
        threadId: "thread-1" as Id<"cliThreads">,
        threadTitle: "Review team environments",
        userId: "user-1" as Id<"users">,
        userName: "Sam Chen",
        cliType: "claude-code",
        status: "completed",
        source: "manual_attachment",
        createdAt: 1,
        updatedAt: 2,
      }],
    });
    const onClick = vi.fn();
    const onTaskUpdate = vi.fn();

    const props = { task, onClick, onTaskUpdate, projectId: "project-1" as Id<"projects"> };
    const { rerender } = render(<KanbanCard {...props} canUseThreads={false} />);
    expect(screen.queryByRole("button", { name: "Start thread" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Agent thread work: Done" }));
    fireEvent.click(screen.getByText("Review team environments"));
    expect(screen.getByText("Done")).toBeTruthy();
    listThreads.mockReturnValue([{ _id: "thread-1", title: "Existing run", lastActivityAt: 1 }]);
    rerender(<KanbanCard {...props} canUseThreads />);

    fireEvent.click(screen.getByRole("button", { name: "Select Done" }));
    fireEvent.click(screen.getByRole("button", { name: "Select Critical" }));
    fireEvent.click(screen.getByRole("button", { name: "Select Assignee" }));
    fireEvent.click(screen.getByRole("button", { name: "Select Date" }));

    expect(screen.queryByRole("button", { name: "Start thread" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Agent thread work: Done" })).toBeNull();
    const runs = screen.getByRole("button", { name: "Task agent threads" });
    expect(runs.querySelectorAll("svg")).toHaveLength(2);
    fireEvent.click(runs);
    expect(screen.getByText("Existing run")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start new" }));
    fireEvent.click(screen.getByRole("button", { name: "Compose for OS-12" }));

    expect(onClick).not.toHaveBeenCalled();
    expect(onTaskUpdate).toHaveBeenCalled();
  });

  test("uses shared controls to update editable metadata", async () => {
    const task = makeTask();
    const onTaskUpdate = vi.fn();

    render(<KanbanCard task={task} onTaskUpdate={onTaskUpdate} />);

    fireEvent.click(screen.getByRole("button", { name: "Select Done" }));
    fireEvent.click(screen.getByRole("button", { name: "Select Critical" }));
    fireEvent.click(screen.getByRole("button", { name: "Select Assignee" }));
    fireEvent.click(screen.getByRole("button", { name: "Select Date" }));
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Change task type: Feature" })
    );
    fireEvent.click(await screen.findByText("Task"));

    expect(onTaskUpdate).toHaveBeenCalledWith(task._id, { status: "Done" });
    expect(onTaskUpdate).toHaveBeenCalledWith(task._id, {
      priority: "Critical",
    });
    expect(onTaskUpdate).toHaveBeenCalledWith(task._id, {
      assigneeId: "user-2",
      assigneeDetails: {
        type: "user",
        userId: "user-2",
        name: "Grace Hopper",
        avatarUrl: null,
      },
    });
    expect(onTaskUpdate).toHaveBeenCalledWith(task._id, {
      dueDate: new Date("2026-02-01T12:00:00.000Z").getTime(),
    });
    expect(onTaskUpdate).toHaveBeenCalledWith(
      task._id,
      expect.objectContaining({ taskTypeKey: "task" })
    );
  });
});
