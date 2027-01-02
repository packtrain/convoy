/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { errors } from "@/convex/artifacts/errors";
import { setResourceDragPayload, type ResourceDragPayload } from "@/lib/tasks/resource-drag";
import { useArtifactMoveDrop } from "./use-artifact-move-drop";

const { moveMock, batchMock, toastSuccess, toastError } = vi.hoisted(() => ({ moveMock: vi.fn(), batchMock: vi.fn(), toastSuccess: vi.fn(), toastError: vi.fn() }));
vi.mock("convex/react", () => ({
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (getFunctionName(fn) === getFunctionName(api.artifacts.batch.move) ? batchMock : moveMock),
}));
/** What the batch answers for one item that went. */
const went = (visibility: "private" | "team", unpinned = false) => ({ moved: [{ kind: "artifact", id: "moved", from: { taskId: null, folderId: null, visibility }, unpinned }], failed: [] });
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: toastError } }));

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

    // The page's cards know their folder, so a move to another one since the drag is rejected too.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    drop({ ...teamArtifact, folderId: "folder_1" });
    fireEvent.click(screen.getByRole("button", { name: "Move to OS-2" }));
    await waitFor(() => expect(moveMock).toHaveBeenLastCalledWith({ artifactId: "artifact_team", taskId: "task_2", expectedTaskId: null, expectedFolderId: "folder_1" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // A lost connection can be retried; a move the server refused can't, and this dialog has nothing to change.
    drop({ ...teamArtifact, folderId: "folder_1" });
    for (const [error, staysOpen] of [[new Error("offline"), true], [new ConvexError(errors.ARTIFACT_MOVED), false]] as const) {
      moveMock.mockRejectedValueOnce(error);
      toastError.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Move to OS-2" }));
      await waitFor(() => expect(toastError).toHaveBeenCalled());
      if (staysOpen) await screen.findByRole("button", { name: "Move to OS-2" });
      else await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
    drop({ ...teamArtifact, folderId: "folder_2" });
    fireEvent.click(screen.getByRole("button", { name: "Move to OS-2" }));
    await waitFor(() => expect(moveMock).toHaveBeenLastCalledWith(expect.objectContaining({ expectedFolderId: "folder_2" })));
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

  // The targets above confirm every drop; within the project nothing about who sees it changes, so this one doesn't.
  test("a folder takes the project's files and folders at once, and a task's artifact after a confirm", async () => {
    moveMock.mockResolvedValue(null);
    batchMock.mockResolvedValue(went("private"));
    const design = { folderId: "folder_1" as Id<"artifactFolders">, folderName: "Design" };
    render(<Target to={design} />);

    drop({ ...privateArtifact, folderId: null });
    expect(screen.queryByRole("dialog")).toBeNull();
    // Where it was dragged from, so a move since then is rejected.
    expect(batchMock).toHaveBeenCalledWith({ items: [{ kind: "artifact", id: "artifact_private", expectedTaskId: null, expectedFolderId: null }], taskId: null, folderId: "folder_1" });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('"Notes" moved to "Design" and stays private'));

    // A sidebar pin doesn't know its folder, so it claims none.
    drop({ ...teamArtifact, isPinned: true });
    expect(batchMock).toHaveBeenLastCalledWith({ items: [{ kind: "artifact", id: "artifact_team", expectedTaskId: null }], taskId: null, folderId: "folder_1" });

    // Already there, or the folder itself: nothing to do.
    batchMock.mockClear();
    drop({ ...teamArtifact, folderId: "folder_1" });
    drop({ kind: "folder", projectId: "project_1", resourceId: "folder_1", name: "Design", folderId: null });
    expect(batchMock).not.toHaveBeenCalled();
    drop({ kind: "folder", projectId: "project_1", resourceId: "folder_2", name: "Q3", folderId: null });
    expect(batchMock).toHaveBeenCalledWith({ items: [{ kind: "folder", id: "folder_2", expectedFolderId: null }], taskId: null, folderId: "folder_1" });

    drop(taskArtifact);
    expect(screen.getByRole("dialog").textContent).toContain('Move "Spec" to "Design"?');
    expect(screen.getByRole("dialog").textContent).toContain("It leaves OS-1");
    fireEvent.click(screen.getByRole("button", { name: "Move to folder" }));
    await waitFor(() => expect(moveMock).toHaveBeenCalledWith({ artifactId: "artifact_task", taskId: null, folderId: "folder_1", expectedTaskId: "task_1" }));
  });

  // The team folder above changes nobody's access; this one takes the file from the team, so each way in says so.
  test("a private folder says the file turns private, and refuses what only a team folder takes", async () => {
    moveMock.mockResolvedValue(null);
    const onPageDragOver = vi.fn();
    render(
      <div onDragOver={onPageDragOver}>
        <Target to={{ folderId: "folder_9" as Id<"artifactFolders">, folderName: "Mine", isPrivate: true }} />
      </div>
    );

    // Someone else's artifact on a task. The page behind would offer to move it somewhere else, so it mustn't see the drag.
    drop({ ...taskArtifact, onlyInto: "team" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onPageDragOver).not.toHaveBeenCalled();

    drop({ ...teamArtifact, folderId: null, onlyInto: "team" });
    drop({ kind: "folder", projectId: "project_1", resourceId: "folder_2", name: "Q3", folderId: null, onlyInto: "team" });
    expect(batchMock).not.toHaveBeenCalled();

    // The toast tells what the server did, not what the drag said.
    batchMock.mockResolvedValueOnce(went("team")).mockResolvedValueOnce(went("team", true)).mockResolvedValue(went("private"));
    drop({ ...teamArtifact, folderId: null });
    await waitFor(() => expect(toastSuccess).toHaveBeenLastCalledWith('"Runbook" moved to "Mine". Now Private: only you and your agents can see it'));
    drop({ ...teamArtifact, isPinned: true });
    await waitFor(() => expect(toastSuccess).toHaveBeenLastCalledWith('"Runbook" moved to "Mine". Now Private and unpinned: only you and your agents can see it'));
    drop({ ...privateArtifact, folderId: null });
    await waitFor(() => expect(toastSuccess).toHaveBeenLastCalledWith('"Notes" moved to "Mine"'));
    // Another folder beside it has its name, so the toast says which one.
    cleanup();
    render(<Target to={{ folderId: "folder_9" as Id<"artifactFolders">, folderName: "Mine", isPrivate: true, distinction: "Mar 5, 2026" }} />);
    drop({ ...privateArtifact, folderId: null });
    await waitFor(() => expect(toastSuccess).toHaveBeenLastCalledWith('"Notes" moved to "Mine" (Mar 5, 2026)'));

    drop(taskArtifact);
    expect(screen.getByRole("dialog").textContent).toContain("becomes Private, so only you and your agents see it");
    expect(screen.getByRole("dialog").textContent).not.toContain("as Team");
  });
});
