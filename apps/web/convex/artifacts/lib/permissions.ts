import type { Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { AGENT, getAuthenticatedAccess } from "../../lib/access/auth";
import { requireAuthorizedProject } from "../../lib/access/permissions";
import { ensure } from "../../lib/shared/ensure";
import { ProjectPermission } from "../../../lib/authz/permissions";
import { errors } from "../errors";
import { errors as taskErrors } from "../../tasks/errors";
import { getArtifactById } from "./artifactsRepo";
import { getTaskById } from "../../tasks/lib/tasksRepo";
import { canHaveLiveDoc } from "./validators";

/** Throws unless the artifact and its task exist and the principal has `permission` on the task's project. */
export async function requireArtifactAccess(
  ctx: QueryCtx | MutationCtx,
  artifactId: Id<"artifacts">,
  permission: ProjectPermission,
  apiKey?: string
) {
  const { user, principal } = await getAuthenticatedAccess(ctx, apiKey, AGENT);
  const artifact = await ensure(getArtifactById(ctx, artifactId)).notNull(errors.ARTIFACT_NOT_FOUND);
  const task = await ensure(getTaskById(ctx, artifact.taskId)).notDeleted(taskErrors.TASK_NOT_FOUND);
  await requireAuthorizedProject(ctx, principal, task.projectId, permission);
  return { user, principal, artifact, task };
}

/** Edit access to the artifact itself: an archived task's artifacts are read-only (docs/specs/task-artifacts.md#live-editing). */
export async function requireWritableArtifact(ctx: MutationCtx, artifactId: Id<"artifacts">, apiKey?: string) {
  const found = await requireArtifactAccess(ctx, artifactId, ProjectPermission.TASK_UPDATE, apiKey);
  ensure(found.task.isArchived).isFalse(errors.ARTIFACT_ARCHIVED_READ_ONLY);
  return found;
}

/** Live edits need a writable Markdown artifact. Format first: unarchiving would not make HTML editable. */
export async function requireLiveEditableArtifact(ctx: MutationCtx, artifactId: Id<"artifacts">) {
  const found = await requireArtifactAccess(ctx, artifactId, ProjectPermission.TASK_UPDATE);
  ensure(canHaveLiveDoc(found.artifact)).isTrue(errors.ARTIFACT_LIVE_MARKDOWN_ONLY);
  ensure(found.task.isArchived).isFalse(errors.ARTIFACT_ARCHIVED_READ_ONLY);
  return found;
}
