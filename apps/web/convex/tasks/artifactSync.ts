import { ConvexError } from "convex/values";
import { defineSyncApi } from "../lib/collaboration/sync";
import { ProjectPermission } from "../../lib/authz/permissions";
import { errors } from "./errors";
import { logTaskActivity } from "./lib/activity/logger";
import { artifactContentCodec } from "../lib/contracts/taskDescription";
import { dataImageSources } from "../lib/contracts/artifactImages";
import { requireArtifactAccess, requireLiveEditableArtifact } from "./lib/artifacts/permissions";
import { normalizeArtifactId, patchArtifactContentCopy, readArtifactContent, updateArtifact } from "./lib/artifacts/artifactsRepo";

// A Markdown artifact's content (docs/specs/task-artifacts.md#live-editing).
export const { getSnapshot, submitSnapshot, latestVersion, getSteps, submitSteps, open } = defineSyncApi({
  normalizeId: normalizeArtifactId,
  checkRead: async (ctx, id) => {
    await requireArtifactAccess(ctx, id, ProjectPermission.TASK_VIEW);
  },
  checkWrite: requireLiveEditableArtifact,
  codec: artifactContentCodec,
  // Editors reach the doc through steps and snapshots, so the data: rule holds here too.
  checkContent: (json) => {
    if (dataImageSources(json).length > 0) throw new ConvexError(errors.ARTIFACT_DATA_IMAGE);
  },
  initialContent: async (ctx, _id, { artifact }) => artifactContentCodec().parse(await readArtifactContent(ctx, artifact)),
  onSnapshot: async (ctx, id, doc, { edited, access: { user, artifact } }) => {
    const content = artifactContentCodec().serialize(doc);
    if (!edited) return await patchArtifactContentCopy(ctx, artifact, content);
    if (content === (await readArtifactContent(ctx, artifact))) return;
    // Steps carry no author, so the snapshot's sender is logged as the editor.
    await updateArtifact(ctx, artifact, { content }, user._id);
    await logTaskActivity.artifactUpdated(ctx, { taskId: artifact.taskId, userId: user._id, attribution: undefined, fileName: artifact.fileName });
  },
});
