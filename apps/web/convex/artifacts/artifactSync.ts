import { ConvexError } from "convex/values";
import { defineSyncApi } from "../lib/collaboration/sync";
import { ProjectPermission } from "../../lib/authz/permissions";
import { errors } from "./errors";
import { logArtifactActivity } from "./lib/logger";
import { artifactContentCodec } from "../lib/contracts/taskDescription";
import { dataImageSources } from "../lib/contracts/artifactImages";
import { requireArtifactAccess, requireLiveEditableArtifact } from "./lib/permissions";
import { catchUpArtifactContent, normalizeArtifactId, readArtifactContent, sameArtifactMarkdown, updateArtifact } from "./lib/artifactsRepo";

// A Markdown artifact's content (docs/specs/task-artifacts.md#live-editing).
export const { getSnapshot, submitSnapshot, latestVersion, getSteps, submitSteps, open, heartbeat, disconnect, listPresence } = defineSyncApi({
  normalizeId: normalizeArtifactId,
  checkRead: (ctx, id) => requireArtifactAccess(ctx, id, ProjectPermission.TASK_VIEW),
  checkWrite: requireLiveEditableArtifact,
  codec: artifactContentCodec,
  // Editors reach the doc through steps and snapshots, so the data: rule holds here too.
  checkContent: (json) => {
    if (dataImageSources(json).length > 0) throw new ConvexError(errors.ARTIFACT_DATA_IMAGE);
  },
  initialContent: async (ctx, _id, { artifact }) => artifactContentCodec().parse(await readArtifactContent(ctx, artifact)),
  onSnapshot: async (ctx, id, doc, { edited, access: { user, artifact } }) => {
    const content = artifactContentCodec().serialize(doc);
    if (!edited) return await catchUpArtifactContent(ctx, artifact, content, user._id);
    const previousContent = await readArtifactContent(ctx, artifact);
    if (sameArtifactMarkdown(artifact, previousContent, content)) return;
    // A snapshot can cover several people's steps, and agents' too; its sender is logged as the editor.
    await updateArtifact(ctx, artifact, {}, user._id, undefined, { content, reason: "edit", previousContent });
    if (artifact.taskId) await logArtifactActivity(ctx, "artifact_updated", { taskId: artifact.taskId, userId: user._id, attribution: undefined, artifactId: artifact._id, fileName: artifact.fileName });
  },
});
