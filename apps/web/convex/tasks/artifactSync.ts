import { ConvexError } from "convex/values";
import { defineSyncApi } from "../lib/collaboration/sync";
import { getAuthenticatedAccess } from "../lib/access/auth";
import { requireAuthorizedProject } from "../lib/access/permissions";
import { ProjectPermission } from "../../lib/authz/permissions";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { errors } from "./errors";
import { logTaskActivity } from "./lib/activity/logger";
import { artifactContentCodec, dataImageSources } from "../lib/contracts/taskDescription";
import { canHaveLiveDoc } from "./lib/artifacts/validators";
import { getArtifactById, normalizeTaskArtifactId, patchArtifactContentCopy, updateArtifact } from "./lib/taskArtifactsRepo";
import { getActiveTaskById } from "./lib/tasksRepo";

async function requireArtifact(ctx: QueryCtx | MutationCtx, id: Id<"taskArtifacts">, permission: ProjectPermission) {
  const { user, principal } = await getAuthenticatedAccess(ctx);
  const artifact = await getArtifactById(ctx, id);
  if (!artifact) throw new ConvexError(errors.ARTIFACT_NOT_FOUND);
  const task = await getActiveTaskById(ctx, artifact.taskId);
  if (!task) throw new ConvexError(errors.TASK_NOT_FOUND);
  await requireAuthorizedProject(ctx, principal, task.projectId, permission);
  return { user, artifact, task };
}

/** Live edits need a Markdown artifact on a task that isn't archived. */
async function requireLiveEditable(ctx: MutationCtx, id: Id<"taskArtifacts">) {
  const found = await requireArtifact(ctx, id, ProjectPermission.TASK_UPDATE);
  if (!canHaveLiveDoc(found.artifact)) throw new ConvexError(errors.ARTIFACT_LIVE_MARKDOWN_ONLY);
  if (found.task.isArchived) throw new ConvexError(errors.ARTIFACT_ARCHIVED_READ_ONLY);
  return found;
}

// A Markdown artifact's content (docs/specs/task-artifacts.md#live-editing).
export const { getSnapshot, submitSnapshot, latestVersion, getSteps, submitSteps, open } = defineSyncApi({
  normalizeId: normalizeTaskArtifactId,
  checkRead: async (ctx, id) => {
    await requireArtifact(ctx, id, ProjectPermission.TASK_VIEW);
  },
  checkWrite: async (ctx, id) => {
    await requireLiveEditable(ctx, id);
  },
  codec: artifactContentCodec,
  // Editors reach the doc through steps and snapshots, so the data: rule holds here too.
  checkContent: (json) => {
    if (dataImageSources(json).length > 0) throw new ConvexError(errors.ARTIFACT_DATA_IMAGE);
  },
  initialContent: async (ctx, id) => {
    const { artifact } = await requireLiveEditable(ctx, id);
    return artifactContentCodec().parse(artifact.content);
  },
  onSnapshot: async (ctx, id, doc, { edited }) => {
    const { user, artifact } = await requireLiveEditable(ctx, id);
    const content = artifactContentCodec().serialize(doc);
    if (!edited) return await patchArtifactContentCopy(ctx, id, content);
    if (content === artifact.content) return;
    // Steps carry no author, so the snapshot's sender is logged as the editor.
    await updateArtifact(ctx, id, { content }, user._id);
    await logTaskActivity.artifactUpdated(ctx, { taskId: artifact.taskId, userId: user._id, attribution: undefined, fileName: artifact.fileName });
  },
});
