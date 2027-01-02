import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { AGENT, getAuthenticatedAccess } from "../../lib/access/auth";
import {
  authorizeProjectAccess,
  getPrincipalUserId,
  requireAuthorizedProject,
  type AuthorizedProjectAccess,
  type ProjectAccessPrincipal,
} from "../../lib/access/permissions";
import { ensure } from "../../lib/shared/ensure";
import { ProjectPermission } from "../../../lib/authz/permissions";
import { errors } from "../errors";
import { errors as taskErrors } from "../../tasks/errors";
import { getVisibleArtifactById, isArtifactVisibleTo } from "./artifactsRepo";
import { getVisibleArtifactFolderById } from "./artifactFoldersRepo";
import { getActiveTaskById, getTaskById } from "../../tasks/lib/tasksRepo";
import { canHaveLiveDoc } from "./validators";

/**
 * Throws unless the artifact exists for the principal (on a live task, for a task artifact; its owner's, if private)
 * and the principal has `permission` on its project (docs/specs/project-artifacts.md#permissions). `task` is null for a project artifact.
 */
export async function requireArtifactAccess(
  ctx: QueryCtx | MutationCtx,
  artifactId: Id<"artifacts">,
  permission: ProjectPermission,
  apiKey?: string
) {
  const { user, principal } = await getAuthenticatedAccess(ctx, apiKey, AGENT);
  return { user, principal, ...(await requireArtifactAccessAs(ctx, principal, artifactId, permission)) };
}

/** `requireArtifactAccess` for a principal already resolved, so a batch signs in once. */
export async function requireArtifactAccessAs(
  ctx: QueryCtx | MutationCtx,
  principal: ProjectAccessPrincipal,
  artifactId: Id<"artifacts">,
  permission: ProjectPermission
) {
  const artifact = await ensure(getVisibleArtifactById(ctx, artifactId, getPrincipalUserId(principal))).notNull(errors.ARTIFACT_NOT_FOUND);
  const task = artifact.taskId ? await ensure(getTaskById(ctx, artifact.taskId)).notDeleted(taskErrors.TASK_NOT_FOUND) : null;
  await requireAuthorizedProject(ctx, principal, artifact.projectId, permission);
  return { artifact, task };
}

/**
 * Read access without throwing: null when the artifact, its live task, or `TASK_VIEW` on its project is missing,
 * or the artifact is someone else's private one.
 * `access` is the project authorization, for callers that check more permissions on it.
 */
export async function getReadableArtifact(
  ctx: QueryCtx | MutationCtx,
  principal: ProjectAccessPrincipal,
  artifact: Doc<"artifacts"> | null
): Promise<{ artifact: Doc<"artifacts">; access: AuthorizedProjectAccess } | null> {
  if (!artifact || !isArtifactVisibleTo(artifact, getPrincipalUserId(principal))) return null;
  if (artifact.taskId && !(await getActiveTaskById(ctx, artifact.taskId))) return null;
  const access = await authorizeProjectAccess(ctx, principal, artifact.projectId, ProjectPermission.TASK_VIEW);
  return access ? { artifact, access } : null;
}

/** Edit access to the artifact itself: an archived task's artifacts are read-only (docs/specs/task-artifacts.md#live-editing). */
export async function requireWritableArtifact(ctx: MutationCtx, artifactId: Id<"artifacts">, apiKey?: string) {
  const found = await requireArtifactAccess(ctx, artifactId, ProjectPermission.TASK_UPDATE, apiKey);
  ensure(found.task?.isArchived ?? false).isFalse(errors.ARTIFACT_ARCHIVED_READ_ONLY);
  return found;
}

/** Throws unless the folder exists for the caller, who may edit its project's artifacts (docs/specs/project-artifacts.md#folders). */
export async function requireWritableArtifactFolder(ctx: MutationCtx, folderId: Id<"artifactFolders">, apiKey?: string) {
  const { user, principal } = await getAuthenticatedAccess(ctx, apiKey);
  return { user, ...(await requireWritableArtifactFolderAs(ctx, principal, folderId)) };
}

/** `requireWritableArtifactFolder` for a principal already resolved. */
export async function requireWritableArtifactFolderAs(ctx: MutationCtx, principal: ProjectAccessPrincipal, folderId: Id<"artifactFolders">) {
  const folder = await ensure(getVisibleArtifactFolderById(ctx, folderId, getPrincipalUserId(principal))).notNull(errors.ARTIFACT_FOLDER_NOT_FOUND);
  const { project } = await requireAuthorizedProject(ctx, principal, folder.projectId, ProjectPermission.TASK_UPDATE);
  return { folder, project };
}

/** The folder a write puts something into: one the user can see, in this project. Callers have checked access to the project. */
export async function requireArtifactFolderIn(ctx: MutationCtx, projectId: Id<"projects">, folderId: Id<"artifactFolders">, userId: Id<"users">) {
  const folder = await ensure(getVisibleArtifactFolderById(ctx, folderId, userId)).notNull(errors.ARTIFACT_FOLDER_NOT_FOUND);
  ensure(folder.projectId).eq(projectId, errors.ARTIFACT_FOLDER_NOT_FOUND);
  return folder;
}

/** Live edits need a writable Markdown artifact. Format first: unarchiving would not make HTML editable. */
export async function requireLiveEditableArtifact(ctx: MutationCtx, artifactId: Id<"artifacts">) {
  const found = await requireArtifactAccess(ctx, artifactId, ProjectPermission.TASK_UPDATE);
  ensure(canHaveLiveDoc(found.artifact)).isTrue(errors.ARTIFACT_LIVE_MARKDOWN_ONLY);
  ensure(found.task?.isArchived ?? false).isFalse(errors.ARTIFACT_ARCHIVED_READ_ONLY);
  return found;
}
