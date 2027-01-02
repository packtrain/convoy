// Cross-surface resource drag payload. The task-details Resources section
// writes it on drag start so task rows can accept the drag and move the
// artifact or attachment (OS-1711), and the Artifacts page for its files and
// folders (OS-3496). Mirrors task-drag.ts.
export const RESOURCE_DRAG_MIME = "application/x-convoy-resource";
const RESOURCE_DRAG_PROJECT_MIME_PREFIX = "application/x-convoy-resource-project-";
// Kind marker for targets that accept one kind only, e.g. the thread composer (OS-3036).
const RESOURCE_DRAG_KIND_MIME_PREFIX = "application/x-convoy-resource-kind-";
// A project artifact or folder, with no task (docs/specs/project-artifacts.md#moving).
const RESOURCE_DRAG_FROM_PROJECT_MIME = "application/x-convoy-resource-from-project";
// The dragged folder, so it can refuse itself while the drag hovers.
const RESOURCE_DRAG_FOLDER_ID_MIME_PREFIX = "application/x-convoy-resource-folder-id-";
// The item's `onlyInto`, so a folder of the other kind can refuse it while the drag hovers.
const RESOURCE_DRAG_ONLY_INTO_MIME_PREFIX = "application/x-convoy-resource-only-into-";

// The item's `isPinned`, so a private folder can say what the drop does to the pin.
const RESOURCE_DRAG_PINNED_MIME = "application/x-convoy-resource-pinned";

// Several of the project's own files and folders: how many files a private folder would make private, how many of those are pinned, and how many items it refuses.
const RESOURCE_DRAG_SEVERAL_MIME_PREFIX = "application/x-convoy-resource-several-";

const RESOURCE_KINDS = ["artifact", "attachment", "folder"] as const;

export type ResourceDragKind = (typeof RESOURCE_KINDS)[number];

const FOLDER_KINDS = ["private", "team"] as const;
export type FolderKind = (typeof FOLDER_KINDS)[number];

export interface ResourceDragPayload {
  kind: ResourceDragKind;
  projectId: string;
  // `artifacts`, `taskAttachments` or `artifactFolders` id, per `kind`.
  resourceId: string;
  // Owning task, so a drop on it can be ignored as a no-op. Absent on a project artifact or folder.
  taskId?: string;
  // The owning task's ref, for the move dialog's copy.
  taskRef?: string;
  name: string;
  // The folder a project artifact or folder is in; null at the root, absent when the source doesn't know (a sidebar pin).
  folderId?: string | null;
  // A private project artifact, so a move into a task can say it becomes Team.
  isPrivate?: boolean;
  // Dragged from its sidebar pin, so a move into a task can say it leaves the sidebar.
  isPinned?: boolean;
  // The one kind of folder that takes it; absent when both do (docs/specs/project-artifacts.md#private-folders).
  onlyInto?: FolderKind;
}

// DataTransfer values are unreadable during dragover, so the project scope is
// also encoded into the type name for target gating. One marker for both kinds:
// task rows accept them identically. Browsers lowercase custom types; Convex
// ids are already lowercase, normalize defensively.
function resourceDragProjectMime(projectId: string): string {
  return `${RESOURCE_DRAG_PROJECT_MIME_PREFIX}${projectId.toLowerCase()}`;
}

export function setResourceDragPayload(
  dataTransfer: DataTransfer,
  payload: ResourceDragPayload
): void {
  dataTransfer.setData(RESOURCE_DRAG_MIME, JSON.stringify(payload));
  dataTransfer.setData(resourceDragProjectMime(payload.projectId), "");
  dataTransfer.setData(`${RESOURCE_DRAG_KIND_MIME_PREFIX}${payload.kind}`, "");
  if (payload.kind === "folder") dataTransfer.setData(`${RESOURCE_DRAG_FOLDER_ID_MIME_PREFIX}${payload.resourceId.toLowerCase()}`, "");
  if (payload.onlyInto) dataTransfer.setData(`${RESOURCE_DRAG_ONLY_INTO_MIME_PREFIX}${payload.onlyInto}`, "");
  if (payload.isPinned) dataTransfer.setData(RESOURCE_DRAG_PINNED_MIME, "");
  if (payload.taskId === undefined) dataTransfer.setData(RESOURCE_DRAG_FROM_PROJECT_MIME, "");
}

/**
 * Several of the project's own files and folders in one drag, for its folders only: without a kind marker and a
 * single payload, tasks and the composer refuse it (docs/specs/project-artifacts.md#several-at-once).
 */
export function setResourceDragPayloads(dataTransfer: DataTransfer, payloads: ResourceDragPayload[]): void {
  if (payloads.length === 1) return setResourceDragPayload(dataTransfer, payloads[0]);
  dataTransfer.setData(RESOURCE_DRAG_MIME, JSON.stringify(payloads));
  dataTransfer.setData(resourceDragProjectMime(payloads[0].projectId), "");
  dataTransfer.setData(RESOURCE_DRAG_FROM_PROJECT_MIME, "");
  for (const { kind, resourceId } of payloads) {
    if (kind === "folder") dataTransfer.setData(`${RESOURCE_DRAG_FOLDER_ID_MIME_PREFIX}${resourceId.toLowerCase()}`, "");
  }
  // Refused only where none of them fits; the rest of a mixed drag goes in.
  const [onlyInto, ...others] = new Set(payloads.map((payload) => payload.onlyInto));
  if (onlyInto && others.length === 0) dataTransfer.setData(`${RESOURCE_DRAG_ONLY_INTO_MIME_PREFIX}${onlyInto}`, "");
  const turnPrivate = payloads.filter((payload) => payload.kind === "artifact" && !payload.isPrivate && payload.onlyInto !== "team");
  dataTransfer.setData(`${RESOURCE_DRAG_SEVERAL_MIME_PREFIX}${turnPrivate.length}-${turnPrivate.filter((payload) => payload.isPinned).length}-${payloads.filter((payload) => payload.onlyInto === "team").length}`, "");
}

/** For a drag of several: how many files a private folder would make private, how many of those are pinned, and how many items stay: only team folders take them, or the folder is in them (`above`). Null for a single item. */
export function dragPrivateCounts(dataTransfer: DataTransfer, above: string[] = []): { files: number; pinned: number; staying: number } | null {
  const marker = dataTransfer.types.find((type) => type.startsWith(RESOURCE_DRAG_SEVERAL_MIME_PREFIX));
  if (!marker) return null;
  const [files, pinned, staying] = marker.slice(RESOURCE_DRAG_SEVERAL_MIME_PREFIX.length).split("-").map(Number);
  const around = above.filter((id) => dataTransfer.types.includes(`${RESOURCE_DRAG_FOLDER_ID_MIME_PREFIX}${id.toLowerCase()}`)).length;
  return { files, pinned, staying: staying + around };
}

export function dragHasResourceForProject(
  dataTransfer: DataTransfer,
  projectId: string
): boolean {
  return dataTransfer.types.includes(resourceDragProjectMime(projectId));
}

/** An artifact of the project; `from` narrows it to a task's artifacts or the project's own. */
export function dragHasArtifactForProject(
  dataTransfer: DataTransfer,
  projectId: string,
  from?: "task" | "project"
): boolean {
  return (
    dragHasResourceForProject(dataTransfer, projectId) &&
    dataTransfer.types.includes(`${RESOURCE_DRAG_KIND_MIME_PREFIX}artifact`) &&
    (from === undefined || dataTransfer.types.includes(RESOURCE_DRAG_FROM_PROJECT_MIME) === (from === "project"))
  );
}

/** False for an item that only a folder of the other kind takes. */
export function dragFitsFolderKind(dataTransfer: DataTransfer, kind: FolderKind): boolean {
  return !FOLDER_KINDS.some((other) => other !== kind && dataTransfer.types.includes(`${RESOURCE_DRAG_ONLY_INTO_MIME_PREFIX}${other}`));
}

export function dragIsPinned(dataTransfer: DataTransfer): boolean {
  return dataTransfer.types.includes(RESOURCE_DRAG_PINNED_MIME);
}

/** One of the project's own artifacts or folders that the folder `into` can take, or the root (null): not itself, nor one only the other kind takes. */
export function dragHasFolderItemForProject(dataTransfer: DataTransfer, projectId: string, into: { id: string; kind: FolderKind } | null): boolean {
  if (!dragHasResourceForProject(dataTransfer, projectId) || !dataTransfer.types.includes(RESOURCE_DRAG_FROM_PROJECT_MIME)) return false;
  return (
    into === null ||
    (!dataTransfer.types.includes(`${RESOURCE_DRAG_FOLDER_ID_MIME_PREFIX}${into.id.toLowerCase()}`) && dragFitsFolderKind(dataTransfer, into.kind))
  );
}

/** A resource on one of the project's tasks, the only kind task rows move. */
export function dragHasTaskResourceForProject(dataTransfer: DataTransfer, projectId: string): boolean {
  return dragHasResourceForProject(dataTransfer, projectId) && !dataTransfer.types.includes(RESOURCE_DRAG_FROM_PROJECT_MIME);
}

/**
 * Any project's resource drag. Drop targets gate on the project-scoped marker
 * above; this only says "this drag is a resource", so a rejected one can be
 * shown as rejected instead of falling through to a reorder affordance.
 */
export function dragHasResource(dataTransfer: DataTransfer): boolean {
  return dataTransfer.types.includes(RESOURCE_DRAG_MIME);
}

function isResourceKind(value: unknown): value is ResourceDragKind {
  return RESOURCE_KINDS.includes(value as ResourceDragKind);
}

function readDragData(dataTransfer: DataTransfer): unknown {
  try {
    return JSON.parse(dataTransfer.getData(RESOURCE_DRAG_MIME));
  } catch {
    return null;
  }
}

/** One item; null for a drag of several. */
export function readResourceDragPayload(dataTransfer: DataTransfer): ResourceDragPayload | null {
  return parseResourceDragPayload(readDragData(dataTransfer));
}

/** One item or several; empty when any of them is malformed. */
export function readResourceDragPayloads(dataTransfer: DataTransfer): ResourceDragPayload[] {
  const data = readDragData(dataTransfer);
  const payloads = (Array.isArray(data) ? data : [data]).map(parseResourceDragPayload);
  return payloads.every((payload) => payload !== null) ? payloads : [];
}

function parseResourceDragPayload(parsed: unknown): ResourceDragPayload | null {
  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }

  const { kind, projectId, resourceId, taskId, taskRef, name, folderId, isPrivate, isPinned, onlyInto } = parsed as Record<
    string,
    unknown
  >;
  if (!isResourceKind(kind)) {
    return null;
  }
  // One check per field so each narrows — no casts on untrusted input.
  if (typeof projectId !== "string" || projectId.length === 0) {
    return null;
  }
  if (typeof resourceId !== "string" || resourceId.length === 0) {
    return null;
  }
  // Only the project's own artifacts and folders have no task.
  if (taskId === undefined) {
    if (kind === "attachment") return null;
  } else if (kind === "folder" || typeof taskId !== "string" || taskId.length === 0) {
    return null;
  }
  // Absent means unknown and skips the server's stale check, so a malformed one can't pass as absent.
  if (folderId !== undefined && folderId !== null && (typeof folderId !== "string" || folderId.length === 0)) {
    return null;
  }

  return {
    kind,
    projectId,
    resourceId,
    ...(taskId !== undefined && { taskId }),
    ...(typeof taskRef === "string" && taskRef.length > 0 && { taskRef }),
    // A missing name only costs the toast its label.
    name: typeof name === "string" && name.length > 0 ? name : kind,
    ...(folderId !== undefined && { folderId }),
    ...(isPrivate === true && { isPrivate }),
    ...(isPinned === true && { isPinned }),
    // The server checks it again, so a malformed one may pass as absent.
    ...(FOLDER_KINDS.includes(onlyInto as FolderKind) && { onlyInto: onlyInto as FolderKind }),
  };
}
