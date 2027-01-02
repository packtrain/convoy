import { ConvexError } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { hasProjectAccess, type AuthenticatedAccess } from "../../lib/access/permissions";
import type { Attribution } from "../../lib/contracts/attribution";
import { ensure } from "../../lib/shared/ensure";
import { ProjectPermission } from "../../../lib/authz/permissions";
import { errors as taskErrors } from "../../tasks/errors";
import { getTaskById, patchTask, transferTaskResourceCount } from "../../tasks/lib/tasksRepo";
import { errors } from "../errors";
import {
  cachedFolderReader,
  deleteArtifactFolder,
  getVisibleArtifactFolderById,
  listArtifactFolderPath,
  listPrivateArtifactFolders,
  listPrivateArtifactsOnlyIn,
  listTeamArtifactFolders,
  moveArtifactFolder,
  type FolderReads,
} from "./artifactFoldersRepo";
import { addArtifactPin, getArtifactPin } from "./artifactPinsRepo";
import { deleteArtifact, getVisibleArtifactById, moveArtifact, setArtifactFolder, setArtifactVisibility } from "./artifactsRepo";
import { logArtifactActivity } from "./logger";
import { requireArtifactAccessAs, requireArtifactFolderIn, requireWritableArtifactFolderAs } from "./permissions";
import type { ArtifactBatchUndoItem, ArtifactMoved, ArtifactVisibility } from "./validators";

// Moving and deleting one artifact or folder, for the single mutations and the batch ones.
// Every check runs before the first write: a batch catches a failed item and keeps the rest.

// Per visibility and owner, so a teammate's hidden private folders never count against anyone else.
export const MAX_FOLDERS_PER_PARENT = 200;
// ponytail: a folder with more files of departed members stays undeletable; batch the move if that happens.
const MAX_ABANDONED_ARTIFACTS = 200;

export type Caller = { user: Doc<"users">; principal: AuthenticatedAccess };

/** `expected*`: the place the caller saw it in (null: the project, the root); a move since then is rejected. */
type ArtifactMove = {
  taskId: Id<"tasks"> | null;
  /** Null is the root. Absent, a task artifact lands at the root and a project one stays in its folder. */
  folderId?: Id<"artifactFolders"> | null;
  expectedTaskId?: Id<"tasks"> | null;
  expectedFolderId?: Id<"artifactFolders"> | null;
};

export async function moveArtifactTo(
  ctx: MutationCtx,
  { user, principal }: Caller,
  artifactId: Id<"artifacts">,
  to: ArtifactMove,
  attribution: Attribution | undefined
): Promise<ArtifactMoved> {
  const { artifact, task } = await requireArtifactAccessAs(ctx, principal, artifactId, ProjectPermission.TASK_UPDATE);
  const from = { taskId: artifact.taskId ?? null, folderId: artifact.folderId ?? null, visibility: artifact.visibility ?? "team" };
  if (
    (to.expectedTaskId !== undefined && from.taskId !== to.expectedTaskId) ||
    (to.expectedFolderId !== undefined && from.folderId !== to.expectedFolderId)
  ) {
    throw new ConvexError(errors.ARTIFACT_MOVED);
  }
  ensure(to.taskId !== null && to.folderId !== undefined).isFalse(errors.ARTIFACT_FOLDER_PROJECT_ONLY);
  const folder = to.folderId ? await requireArtifactFolderIn(ctx, artifact.projectId, to.folderId, user._id) : null;
  // It becomes private there, which only its owner decides (docs/specs/project-artifacts.md#private-folders).
  if (folder?.visibility === "private") ensure(artifact.createdBy).eq(user._id, errors.ARTIFACT_FOLDER_OWNER_ONLY);

  // Into a task or a private folder, the writes below drop its pin.
  const unpinned = (to.taskId !== null || folder?.visibility === "private") && (await getArtifactPin(ctx, artifact._id)) !== null;
  if (from.taskId === to.taskId) {
    const stays = to.taskId !== null || to.folderId === undefined || from.folderId === to.folderId;
    if (!stays) await setArtifactFolder(ctx, artifact._id, folder);
    return { from, unpinned: !stays && unpinned };
  }

  const target = to.taskId ? await ensure(getTaskById(ctx, to.taskId)).notDeleted(taskErrors.TASK_NOT_FOUND) : null;
  // Same project only: TASK_UPDATE is project-scoped, so the source check
  // above covers the target, and comments keep their project scope.
  if (target) ensure(target.projectId).eq(artifact.projectId, taskErrors.TASKS_SAME_PROJECT);

  await moveArtifact(ctx, artifact, { taskId: target?._id, folder }, user._id, attribution);
  await transferTaskResourceCount(ctx, { from: task, to: target, field: "artifactCount" });
  const logged = { userId: user._id, attribution, artifactId: artifact._id, fileName: artifact.fileName };
  if (task) await logArtifactActivity(ctx, "artifact_removed", { ...logged, taskId: task._id });
  if (target) await logArtifactActivity(ctx, "artifact_added", { ...logged, taskId: target._id });
  return { from, unpinned };
}

export async function removeArtifact(
  ctx: MutationCtx,
  { user, principal }: Caller,
  artifactId: Id<"artifacts">,
  attribution: Attribution | undefined
): Promise<void> {
  const { artifact, task } = await requireArtifactAccessAs(ctx, principal, artifactId, ProjectPermission.TASK_UPDATE);
  await deleteArtifact(ctx, artifact);
  if (!task) return;
  // Clamped at zero so defensive cleanup/retry paths can't go negative.
  await patchTask(ctx, task._id, { artifactCount: Math.max(0, (task.artifactCount ?? 0) - 1) }, { bumpUpdatedAt: false });
  await logArtifactActivity(ctx, "artifact_removed", {
    taskId: task._id,
    userId: user._id,
    attribution,
    artifactId: artifact._id,
    fileName: artifact.fileName,
  });
}

export async function requireRoomForFolder(
  ctx: MutationCtx,
  { projectId, parentId, visibility, userId }: { projectId: Id<"projects">; parentId?: Id<"artifactFolders">; visibility: ArtifactVisibility; userId: Id<"users"> },
  /** Shared by a batch, so a full place is read once and not once per folder. */
  taken = new Map<string, number>()
): Promise<void> {
  const place = `${projectId}:${parentId ?? ""}:${visibility}`;
  const count =
    taken.get(place) ??
    (
      await (visibility === "team"
        ? listTeamArtifactFolders(ctx, projectId, parentId, MAX_FOLDERS_PER_PARENT)
        : listPrivateArtifactFolders(ctx, projectId, parentId, userId, MAX_FOLDERS_PER_PARENT))
    ).length;
  taken.set(place, count);
  ensure(count < MAX_FOLDERS_PER_PARENT).isTrue(errors.artifactFolderLimit(MAX_FOLDERS_PER_PARENT));
  taken.set(place, count + 1);
}

/** What a batch reads once: how many folders each visibility has in a place, and the folders above the destinations. */
export type FolderDestinationReads = { taken: Map<string, number>; folders: FolderReads };
export const noReads = (): FolderDestinationReads => ({ taken: new Map(), folders: new Map() });

export async function moveFolderTo(
  ctx: MutationCtx,
  { user, principal }: Caller,
  folderId: Id<"artifactFolders">,
  to: { parentId: Id<"artifactFolders"> | null; expectedParentId?: Id<"artifactFolders"> | null },
  reads = noReads()
): Promise<ArtifactMoved> {
  const { folder } = await requireWritableArtifactFolderAs(ctx, principal, folderId);
  const from = { taskId: null, folderId: folder.parentId ?? null, visibility: folder.visibility };
  if (to.expectedParentId !== undefined) ensure(from.folderId).eq(to.expectedParentId, errors.ARTIFACT_FOLDER_MOVED);
  if (from.folderId === to.parentId) return { from, unpinned: false };
  const parent = to.parentId ? await requireArtifactFolderIn(ctx, folder.projectId, to.parentId, user._id) : null;
  if (parent) ensure(parent.visibility).eq(folder.visibility, errors.ARTIFACT_FOLDER_VISIBILITY);
  const path = parent ? await listArtifactFolderPath(ctx, parent, cachedFolderReader(ctx, reads.folders)) : [];
  ensure(path.some((above) => above._id === folder._id)).isFalse(errors.ARTIFACT_FOLDER_INTO_ITSELF);
  await requireRoomForFolder(ctx, { projectId: folder.projectId, parentId: parent?._id, visibility: folder.visibility, userId: user._id }, reads.taken);
  await moveArtifactFolder(ctx, folder._id, parent?._id, user._id);
  reads.folders.set(folder._id, Promise.resolve({ ...folder, parentId: parent?._id }));
  return { from, unpinned: false };
}

/**
 * Puts back what a move within the project put into `movedTo` (null: the root): its place, and for a file the move made
 * private, the team's access and its pin. `unpinned` says it is back without that pin. One that changed since stays
 * (docs/specs/project-artifacts.md#undo).
 */
export async function undoMove(
  ctx: MutationCtx,
  caller: Caller,
  { kind, id, from, unpinned }: ArtifactBatchUndoItem,
  movedTo: { folderId: Id<"artifactFolders"> | null; isPrivate: boolean },
  reads: FolderDestinationReads
): Promise<ArtifactMoved> {
  const userId = caller.user._id;
  const artifact = kind === "artifact" ? await ensure(getVisibleArtifactById(ctx, id, userId)).notNull(errors.ARTIFACT_NOT_FOUND) : null;
  const { projectId } = artifact ?? (await ensure(getVisibleArtifactFolderById(ctx, id as Id<"artifactFolders">, userId)).notNull(errors.ARTIFACT_FOLDER_NOT_FOUND));
  // One in another project counts as gone too, so the answer doesn't confirm it exists.
  const folder = from.folderId ? await getVisibleArtifactFolderById(ctx, from.folderId, userId) : null;
  if (from.folderId) ensure(folder?.projectId).eq(projectId, errors.ARTIFACT_OLD_FOLDER_GONE);
  // The caller says where it was, so a private folder must not end up with a shared file.
  if (from.visibility === "team") ensure(folder?.visibility === "private").isFalse(errors.ARTIFACT_FOLDER_PRIVATE);
  if (!artifact) return moveFolderTo(ctx, caller, id as Id<"artifactFolders">, { parentId: from.folderId, expectedParentId: movedTo.folderId }, reads);

  ensure(!artifact.taskId && (artifact.folderId ?? null) === movedTo.folderId).isTrue(errors.ARTIFACT_MOVED);
  // What the move left. Anything else its owner chose since, and Undo must not override that.
  ensure(artifact.visibility ?? "team").eq(movedTo.isPrivate ? "private" : from.visibility, errors.ARTIFACT_VISIBILITY_CHANGED);
  const back = await moveArtifactTo(ctx, caller, artifact._id, { taskId: null, folderId: from.folderId, expectedTaskId: null, expectedFolderId: movedTo.folderId }, undefined);
  if (!movedTo.isPrivate || from.visibility === "private") return back;
  // Only its owner sees a private file, so this is the owner sharing it again.
  await setArtifactVisibility(ctx, artifact._id, "team");
  if (!unpinned) return back;
  return { ...back, unpinned: !(await addArtifactPin(ctx, artifact, userId)) };
}

/** Only an empty folder. A member's hidden private artifact counts; a departed member's moves to the root instead. */
export async function removeFolder(ctx: MutationCtx, { principal }: Caller, folderId: Id<"artifactFolders">): Promise<void> {
  const { folder, project } = await requireWritableArtifactFolderAs(ctx, principal, folderId);
  const artifacts = await ensure(listPrivateArtifactsOnlyIn(ctx, folder, MAX_ABANDONED_ARTIFACTS)).notNull(errors.ARTIFACT_FOLDER_NOT_EMPTY);
  const owners = [...new Set(artifacts.map((artifact) => artifact.createdBy))];
  const stillHere = await Promise.all(owners.map((owner) => hasProjectAccess(ctx, owner, project, ProjectPermission.TASK_VIEW)));
  ensure(stillHere.includes(true)).isFalse(errors.ARTIFACT_FOLDER_NOT_EMPTY);
  await deleteArtifactFolder(ctx, folder._id, artifacts);
}
