/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { setResourceDragPayload, type ResourceDragPayload } from "@/lib/tasks/resource-drag";
import { useArtifactMoveDrop } from "./use-artifact-move-drop";

const { moveMock } = vi.hoisted(() => ({ moveMock: vi.fn() }));
vi.mock("convex/react", () => ({ useMutation: () => moveMock }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function dataTransferWith(payload: ResourceDragPayload): DataTransfer {
  const store = new Map<string, string>();
  const dataTransfer = {
    get types() {
      return [...store.keys()];
    },
    setData: (type: string, value: string) => void store.set(type, value),
    getData: (type: string) => store.get(type) ?? "",
    dropEffect: "none",
  } as unknown as DataTransfer;
  setResourceDragPayload(dataTransfer, payload);
  return dataTransfer;
}

const taskArtifact = { kind: "artifact", projectId: "project_1", resourceId: "artifact_task", taskId: "task_1", taskRef: "OS-1", name: "Spec" } as const;
const privateArtifact = { kind: "artifact", projectId: "project_1", resourceId: "artifact_private", name: "Notes", isPrivate: true } as const;
const teamArtifact = { kind: "artifact", projectId: "project_1", resourceId: "artifact_team", name: "Runbook" } as const;
const task = { taskId: "task_2" as Id<"tasks">, taskRef: "OS-2" };

// A new file: no hook test held a drop target with a dialog to extend.
function Target({ to }: { to: Parameters<typeof useArtifactMoveDrop>[0]["to"] }) {
  const { dropProps, dialog } = useArtifactMoveDrop({ projectId: "project_1", to });
  return (
    <>
      <div data-testid="target" {...dropProps} />
      {dialog}
    </>
  );
}

function drop(payload: ResourceDragPayload) {
  const dataTransfer = dataTransferWith(payload);
  fireEvent.dragOver(screen.getByTestId("target"), { dataTransfer });
  fireEvent.drop(screen.getByTestId("target"), { dataTransfer });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// docs/specs/project-artifacts.md#moving
describe("useArtifactMoveDrop", () => {
  test("the project takes a task artifact after a confirm, and ignores its own", async () => {
    moveMock.mockResolvedValue(null);
    render(<Target to="project" />);

    drop(privateArtifact);
    expect(screen.queryByRole("dialog")).toBeNull();

    drop(taskArtifact);
    expect(screen.getByRole("dialog").textContent).toContain('Move "Spec" to the workspace?');
    expect(screen.getByRole("dialog").textContent).toContain("It leaves OS-1");
    fireEvent.click(screen.getByRole("button", { name: "Move to workspace" }));
    // The source it was dragged from, so a move since then is rejected.
    await waitFor(() => expect(moveMock).toHaveBeenCalledWith({ artifactId: "artifact_task", taskId: null, expectedTaskId: "task_1" }));
  });

  test("a task takes a project artifact, and says a private one is private now", async () => {
    moveMock.mockResolvedValue(null);
    render(<Target to={task} />);

    drop(taskArtifact);
    expect(screen.queryByRole("dialog")).toBeNull();

    drop(privateArtifact);
    expect(screen.getByRole("dialog").textContent).toContain("It's private now. It leaves the workspace's artifacts for OS-2's Resources");
    // Only project artifacts are pinned, so a pinned one leaves the sidebar too.
    expect(screen.getByRole("dialog").textContent).toContain("If it's pinned, it leaves the sidebar.");
    fireEvent.click(screen.getByRole("button", { name: "Move to OS-2" }));
    await waitFor(() => expect(moveMock).toHaveBeenCalledWith({ artifactId: "artifact_private", taskId: "task_2", expectedTaskId: null }));
  });

  // The card's visibility is from drag start and can change while the dialog is open, so every move into a task says Team.
  test("a move into a task states the Team outcome for a Team card too", () => {
    render(<Target to={task} />);
    drop(teamArtifact);
    expect(screen.getByRole("dialog").textContent).toContain("where everyone in the workspace sees it");
  });

  // A drag from a sidebar pin is known to be pinned, so the dialog doesn't hedge.
  test("a move from a pinned row says it leaves the sidebar", () => {
    render(<Target to={task} />);
    drop({ ...teamArtifact, isPinned: true });
    expect(screen.getByRole("dialog").textContent).toContain("It leaves the sidebar.");
    expect(screen.getByRole("dialog").textContent).not.toContain("If it's pinned");
  });

  test("with no target it takes nothing, and a target that goes or changes drops the pending move", () => {
    const { rerender } = render(<Target to={null} />);
    drop(taskArtifact);
    drop(privateArtifact);
    expect(screen.queryByRole("dialog")).toBeNull();

    // The task turns read-only, or another task takes the section, while the dialog is open.
    for (const next of [null, { taskId: "task_3" as Id<"tasks">, taskRef: "OS-3" }]) {
      rerender(<Target to={task} />);
      drop(privateArtifact);
      expect(screen.getByRole("dialog")).toBeTruthy();
      rerender(<Target to={next} />);
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    // A new object for the same task keeps it.
    rerender(<Target to={task} />);
    drop(privateArtifact);
    rerender(<Target to={{ ...task }} />);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});
