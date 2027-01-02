import { describe, expect, test } from "vitest";
import {
  RESOURCE_DRAG_MIME,
  dragHasArtifactForProject,
  dragHasFolderItemForProject,
  dragHasResourceForProject,
  dragHasTaskResourceForProject,
  dragPrivateCounts,
  readResourceDragPayload,
  readResourceDragPayloads,
  setResourceDragPayload,
  setResourceDragPayloads,
} from "./resource-drag";

function createDataTransfer(): DataTransfer {
  const store = new Map<string, string>();
  return {
    get types() {
      return [...store.keys()];
    },
    setData: (type: string, value: string) => {
      store.set(type, value);
    },
    getData: (type: string) => store.get(type) ?? "",
  } as unknown as DataTransfer;
}

describe("resource drag payload", () => {
  test("round-trips both kinds and gates by project", () => {
    for (const kind of ["artifact", "attachment"] as const) {
      const dataTransfer = createDataTransfer();
      setResourceDragPayload(dataTransfer, {
        kind,
        projectId: "project_1",
        resourceId: "resource_1",
        taskId: "task_1",
        name: "Plan",
      });

      expect(dragHasResourceForProject(dataTransfer, "project_1")).toBe(true);
      expect(dragHasResourceForProject(dataTransfer, "project_2")).toBe(false);
      // The composer accepts artifacts only, and must tell them apart on dragover (OS-3036).
      expect(dragHasArtifactForProject(dataTransfer, "project_1")).toBe(kind === "artifact");
      expect(dragHasArtifactForProject(dataTransfer, "project_2")).toBe(false);
      expect(readResourceDragPayload(dataTransfer)).toEqual({
        kind,
        projectId: "project_1",
        resourceId: "resource_1",
        taskId: "task_1",
        name: "Plan",
      });
    }
  });

  // docs/specs/project-artifacts.md#several-at-once. Every other drag here carries one item.
  test("several files and folders go to folders only, and a mixed drag is refused only where none fits", () => {
    const file = (resourceId: string, extra = {}) => ({ kind: "artifact" as const, projectId: "project_1", resourceId, name: resourceId, folderId: null, ...extra });
    const folder = { kind: "folder" as const, projectId: "project_1", resourceId: "folder_1", name: "Design", folderId: null, onlyInto: "team" as const };
    const drag = (...payloads: Parameters<typeof setResourceDragPayloads>[1]) => {
      const dataTransfer = createDataTransfer();
      setResourceDragPayloads(dataTransfer, payloads);
      return dataTransfer;
    };
    const mixed = [file("mine", { isPinned: true }), file("secret", { isPrivate: true }), file("theirs", { onlyInto: "team" }), folder];
    const several = drag(...mixed);
    expect(readResourceDragPayloads(several)).toEqual(mixed);
    // Only what turns private counts: not what is private already, nor what can't go in.
    expect(dragPrivateCounts(several)).toEqual({ files: 1, pinned: 1, staying: 2 });
    // A folder doesn't go into one below it, which a search can show beside it.
    const parent = { ...folder, resourceId: "folder_3", onlyInto: "private" as const };
    expect(dragPrivateCounts(drag(mixed[0], mixed[2], parent), ["folder_9", "folder_3"])).toEqual({ files: 1, pinned: 1, staying: 2 });
    expect(dragPrivateCounts(drag(mixed[0], parent), ["folder_9"])).toEqual({ files: 1, pinned: 1, staying: 0 });
    for (const into of [null, { id: "folder_2", kind: "private" }, { id: "folder_2", kind: "team" }] as const) expect(dragHasFolderItemForProject(several, "project_1", into)).toBe(true);
    expect(dragHasFolderItemForProject(several, "project_1", { id: "folder_1", kind: "team" })).toBe(false);
    expect(dragHasFolderItemForProject(drag(mixed[2], folder), "project_1", { id: "folder_2", kind: "private" })).toBe(false);

    // Tasks and the composer take one item, so they refuse it while it hovers and when it drops.
    expect(dragHasArtifactForProject(several, "project_1")).toBe(false);
    expect(dragHasTaskResourceForProject(several, "project_1")).toBe(false);
    expect(readResourceDragPayload(several)).toBeNull();

    const one = drag(mixed[0]);
    expect(readResourceDragPayload(one)).toEqual(mixed[0]);
    expect(readResourceDragPayloads(one)).toEqual([mixed[0]]);
    expect(dragPrivateCounts(one)).toBeNull();
    const malformed = createDataTransfer();
    malformed.setData(RESOURCE_DRAG_MIME, JSON.stringify([mixed[0], { kind: "folder" }]));
    expect(readResourceDragPayloads(malformed)).toEqual([]);
  });

  // docs/specs/project-artifacts.md#moving: each move target takes one direction, told apart on dragover.
  // Not folded into the round-trip above: that one loops over both kinds, and only artifacts can lack a task.
  test("a project artifact carries no task, and the gates tell it from a task's", () => {
    const fromProject = createDataTransfer();
    setResourceDragPayload(fromProject, { kind: "artifact", projectId: "project_1", resourceId: "resource_1", name: "Plan", isPrivate: true });
    const fromTask = createDataTransfer();
    setResourceDragPayload(fromTask, { kind: "artifact", projectId: "project_1", resourceId: "resource_2", taskId: "task_1", taskRef: "OS-1", name: "Spec" });

    expect(readResourceDragPayload(fromProject)).toEqual({ kind: "artifact", projectId: "project_1", resourceId: "resource_1", name: "Plan", isPrivate: true });
    // The ref names the source task in the move dialog.
    expect(readResourceDragPayload(fromTask)?.taskRef).toBe("OS-1");
    expect(dragHasArtifactForProject(fromProject, "project_1", "project")).toBe(true);
    expect(dragHasArtifactForProject(fromProject, "project_1", "task")).toBe(false);
    expect(dragHasArtifactForProject(fromTask, "project_1", "task")).toBe(true);
    expect(dragHasArtifactForProject(fromTask, "project_1", "project")).toBe(false);
    // Task rows move task resources only.
    expect(dragHasTaskResourceForProject(fromTask, "project_1")).toBe(true);
    expect(dragHasTaskResourceForProject(fromProject, "project_1")).toBe(false);

    // A folder takes the project's own files and folders, but never itself.
    const folder = createDataTransfer();
    setResourceDragPayload(folder, { kind: "folder", projectId: "project_1", resourceId: "folder_1", name: "Design", folderId: null });
    expect(readResourceDragPayload(folder)).toEqual({ kind: "folder", projectId: "project_1", resourceId: "folder_1", name: "Design", folderId: null });
    for (const own of [fromProject, folder]) expect(dragHasFolderItemForProject(own, "project_1", { id: "folder_2", kind: "team" })).toBe(true);
    expect(dragHasFolderItemForProject(folder, "project_1", null)).toBe(true);
    expect(dragHasFolderItemForProject(folder, "project_1", { id: "folder_1", kind: "team" })).toBe(false);
    // Type names are readable by any page while the drag hovers, so only a folder puts its ID in one.
    expect(fromProject.types.some((type) => type.includes("resource_1"))).toBe(false);
    expect(dragHasFolderItemForProject(folder, "project_2", { id: "folder_2", kind: "team" })).toBe(false);
    expect(dragHasFolderItemForProject(fromTask, "project_1", { id: "folder_2", kind: "team" })).toBe(false);
    // A folder goes only among its own kind, and the root takes both. An item without a limit goes anywhere (the loop above).
    const secret = createDataTransfer();
    setResourceDragPayload(secret, { kind: "folder", projectId: "project_1", resourceId: "folder_3", name: "Secret", folderId: null, onlyInto: "private" });
    expect(readResourceDragPayload(secret)?.onlyInto).toBe("private");
    expect(dragHasFolderItemForProject(secret, "project_1", { id: "folder_2", kind: "team" })).toBe(false);
    expect(dragHasFolderItemForProject(secret, "project_1", { id: "folder_2", kind: "private" })).toBe(true);
    expect(dragHasFolderItemForProject(secret, "project_1", null)).toBe(true);
    // Tasks and the composer take no folders.
    expect(dragHasArtifactForProject(folder, "project_1")).toBe(false);
    expect(dragHasTaskResourceForProject(folder, "project_1")).toBe(false);

    // An attachment always has a task.
    const taskless = createDataTransfer();
    taskless.setData(RESOURCE_DRAG_MIME, JSON.stringify({ kind: "attachment", projectId: "project_1", resourceId: "resource_1", name: "a.png" }));
    expect(readResourceDragPayload(taskless)).toBeNull();
  });

  test("rejects missing, malformed, and incomplete payloads", () => {
    expect(readResourceDragPayload(createDataTransfer())).toBeNull();

    const malformed = createDataTransfer();
    malformed.setData(RESOURCE_DRAG_MIME, "{not json");
    expect(readResourceDragPayload(malformed)).toBeNull();

    const wrongShape = createDataTransfer();
    wrongShape.setData(RESOURCE_DRAG_MIME, JSON.stringify({ projectId: 1 }));
    expect(readResourceDragPayload(wrongShape)).toBeNull();

    const missingResource = createDataTransfer();
    missingResource.setData(
      RESOURCE_DRAG_MIME,
      JSON.stringify({
        kind: "artifact",
        projectId: "project_1",
        taskId: "task_1",
        name: "Plan",
      })
    );
    expect(readResourceDragPayload(missingResource)).toBeNull();

    const emptyTask = createDataTransfer();
    emptyTask.setData(
      RESOURCE_DRAG_MIME,
      JSON.stringify({
        kind: "artifact",
        projectId: "project_1",
        resourceId: "resource_1",
        taskId: "",
        name: "Plan",
      })
    );
    expect(readResourceDragPayload(emptyTask)).toBeNull();

    // A folder has no task, and an unreadable source folder must not pass as an unknown one.
    for (const wrong of [{ kind: "folder", taskId: "task_1" }, { kind: "artifact", folderId: 1 }, { kind: "folder", folderId: "" }]) {
      const dataTransfer = createDataTransfer();
      dataTransfer.setData(RESOURCE_DRAG_MIME, JSON.stringify({ projectId: "project_1", resourceId: "resource_1", name: "Plan", ...wrong }));
      expect(readResourceDragPayload(dataTransfer)).toBeNull();
    }
  });

  test("rejects an unknown kind", () => {
    const unknownKind = createDataTransfer();
    unknownKind.setData(
      RESOURCE_DRAG_MIME,
      JSON.stringify({
        kind: "comment",
        projectId: "project_1",
        resourceId: "resource_1",
        taskId: "task_1",
        name: "Plan",
      })
    );

    expect(readResourceDragPayload(unknownKind)).toBeNull();
  });

  test("keeps the payload when the name is missing", () => {
    const noName = createDataTransfer();
    noName.setData(
      RESOURCE_DRAG_MIME,
      JSON.stringify({
        kind: "attachment",
        projectId: "project_1",
        resourceId: "resource_1",
        taskId: "task_1",
      })
    );

    expect(readResourceDragPayload(noName)).toEqual({
      kind: "attachment",
      projectId: "project_1",
      resourceId: "resource_1",
      taskId: "task_1",
      name: "attachment",
    });
  });
});
