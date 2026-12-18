/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setTaskDragPayload, type TaskDragPayload } from "@/lib/tasks/task-drag";
import { setResourceDragPayload, type ResourceDragKind } from "@/lib/tasks/resource-drag";
import { ThreadComposerTaskDropZone } from "./thread-composer-task-drop-zone";

function createDataTransfer(): DataTransfer {
  const store = new Map<string, string>();
  return {
    dropEffect: "none",
    get types() {
      return [...store.keys()];
    },
    setData: (type: string, value: string) => {
      store.set(type, value);
    },
    getData: (type: string) => store.get(type) ?? "",
  } as unknown as DataTransfer;
}

function taskDataTransfer(payload: TaskDragPayload): DataTransfer {
  const dataTransfer = createDataTransfer();
  setTaskDragPayload(dataTransfer, payload);
  return dataTransfer;
}

function resourceDataTransfer(kind: ResourceDragKind, projectId = "project_1"): DataTransfer {
  const dataTransfer = createDataTransfer();
  setResourceDragPayload(dataTransfer, { kind, projectId, resourceId: "artifact_1", taskId: "task_1", name: "Spec" });
  return dataTransfer;
}

function renderZone(props: Partial<Parameters<typeof ThreadComposerTaskDropZone>[0]> = {}) {
  const onDropTask = vi.fn();
  const onDropArtifact = vi.fn();
  // Stands in for the Tiptap editor, which would insert a drag's text.
  const editorDrop = vi.fn();
  render(
    <ThreadComposerTaskDropZone
      projectId="project_1"
      onDropTask={onDropTask}
      onDropArtifact={onDropArtifact}
      {...props}
    >
      <div data-testid="composer" onDrop={editorDrop}>composer</div>
    </ThreadComposerTaskDropZone>
  );
  const zone = screen.getByTestId("composer").parentElement as HTMLElement;
  return { onDropTask, onDropArtifact, editorDrop, zone };
}

describe("ThreadComposerTaskDropZone", () => {
  afterEach(cleanup);

  test("shows the overlay on dragover and attaches the first root task on drop", () => {
    const { onDropTask, zone } = renderZone();
    const dataTransfer = taskDataTransfer({
      projectId: "project_1",
      taskIds: ["task_1", "task_2"],
      taskRefIds: ["OS-1", "OS-2"],
    });

    fireEvent.dragOver(zone, { dataTransfer });
    expect(
      screen.getByTestId("thread-composer-task-drop-overlay")
    ).toBeDefined();

    const dropEvent = new Event("drop", {
      bubbles: true,
      cancelable: true,
    }) as Event & { dataTransfer?: DataTransfer };
    dropEvent.dataTransfer = dataTransfer;
    const stopPropagation = vi.spyOn(dropEvent, "stopPropagation");
    fireEvent(zone, dropEvent);

    expect(onDropTask).toHaveBeenCalledWith({ id: "task_1", refId: "OS-1" });
    expect(dropEvent.defaultPrevented).toBe(true);
    expect(stopPropagation).toHaveBeenCalled();
    expect(
      screen.queryByTestId("thread-composer-task-drop-overlay")
    ).toBeNull();
  });

  test("ignores drags for another project and file drags", () => {
    const { onDropTask, zone } = renderZone();

    const foreignProject = taskDataTransfer({
      projectId: "project_2",
      taskIds: ["task_1"],
      taskRefIds: ["OS-1"],
    });
    fireEvent.dragOver(zone, { dataTransfer: foreignProject });
    expect(
      screen.queryByTestId("thread-composer-task-drop-overlay")
    ).toBeNull();
    fireEvent.drop(zone, { dataTransfer: foreignProject });
    expect(onDropTask).not.toHaveBeenCalled();

    const files = createDataTransfer();
    files.setData("Files", "");
    fireEvent.dragOver(zone, { dataTransfer: files });
    expect(
      screen.queryByTestId("thread-composer-task-drop-overlay")
    ).toBeNull();
  });

  test("bails silently when the payload has no refIds", () => {
    const { onDropTask, zone } = renderZone();
    const dataTransfer = taskDataTransfer({
      projectId: "project_1",
      taskIds: ["task_1"],
    });

    fireEvent.drop(zone, { dataTransfer });
    expect(onDropTask).not.toHaveBeenCalled();
  });

  test("attaches a dropped artifact and ignores attachment drags (OS-3036)", () => {
    const { onDropArtifact, onDropTask, editorDrop, zone } = renderZone();
    const dataTransfer = resourceDataTransfer("artifact");

    fireEvent.dragOver(zone, { dataTransfer });
    expect(screen.getByText("Drop to attach artifact")).toBeDefined();

    const dropEvent = new Event("drop", { bubbles: true, cancelable: true }) as Event & { dataTransfer?: DataTransfer };
    dropEvent.dataTransfer = dataTransfer;
    const stopPropagation = vi.spyOn(dropEvent, "stopPropagation");
    fireEvent(zone, dropEvent);

    expect(onDropArtifact).toHaveBeenCalledWith({ artifactId: "artifact_1", name: "Spec" });
    expect(onDropTask).not.toHaveBeenCalled();
    expect(dropEvent.defaultPrevented).toBe(true);
    expect(stopPropagation).toHaveBeenCalled();
    expect(screen.queryByTestId("thread-composer-task-drop-overlay")).toBeNull();

    // A project artifact attaches too, the same as picking it from `@` (docs/specs/project-artifacts.md#threads).
    const projectArtifact = createDataTransfer();
    setResourceDragPayload(projectArtifact, { kind: "artifact", projectId: "project_1", resourceId: "artifact_2", name: "Notes", isPrivate: true });
    fireEvent.dragOver(zone, { dataTransfer: projectArtifact });
    expect(screen.getByText("Drop to attach artifact")).toBeDefined();
    fireEvent.drop(zone, { dataTransfer: projectArtifact });
    expect(onDropArtifact).toHaveBeenLastCalledWith({ artifactId: "artifact_2", name: "Notes" });

    // Refused Convoy drags are still swallowed: a card is a link, and the editor would insert its text.
    const foreignArtifact = resourceDataTransfer("artifact", "project_2");
    foreignArtifact.setData("text/plain", "Notes Updated just now");
    const editor = screen.getByTestId("composer");
    for (const ignored of [resourceDataTransfer("attachment"), foreignArtifact]) {
      fireEvent.dragOver(editor, { dataTransfer: ignored });
      expect(screen.queryByTestId("thread-composer-task-drop-overlay")).toBeNull();
      expect(fireEvent.drop(editor, { dataTransfer: ignored })).toBe(false);
    }
    expect(onDropArtifact).toHaveBeenCalledTimes(2);
    expect(editorDrop).not.toHaveBeenCalled();
  });

  test("ignores artifact drags without an onDropArtifact handler", () => {
    const { zone } = renderZone({ onDropArtifact: undefined });

    fireEvent.dragOver(zone, { dataTransfer: resourceDataTransfer("artifact") });
    expect(screen.queryByTestId("thread-composer-task-drop-overlay")).toBeNull();
  });

  test("is inert when disabled", () => {
    const { onDropTask, zone } = renderZone({ taskDropDisabled: true });
    const dataTransfer = taskDataTransfer({
      projectId: "project_1",
      taskIds: ["task_1"],
      taskRefIds: ["OS-1"],
    });

    fireEvent.dragOver(zone, { dataTransfer });
    expect(
      screen.queryByTestId("thread-composer-task-drop-overlay")
    ).toBeNull();
    fireEvent.drop(zone, { dataTransfer });
    expect(onDropTask).not.toHaveBeenCalled();
  });
});
