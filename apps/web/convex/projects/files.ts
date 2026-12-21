import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { ProjectPermission } from "../../lib/authz/permissions";
import { href } from "../../lib/navigation/target";
import { appRoute } from "../../lib/navigation/routes";
import { AGENT, getAuthenticatedAccess } from "../lib/access/auth";
import { requireAuthorizedProject } from "../lib/access/permissions";
import { IMAGE_EXTENSIONS_BY_CONTENT_TYPE, MAX_ATTACHMENT_SIZE, MAX_ATTACHMENT_SIZE_MB } from "../lib/constants";
import { ensure } from "../lib/shared/ensure";
import { isSafeFileName } from "../lib/shared/strings";
import { getStorageBlob, isStorageClaimed } from "../lib/storageRepo";
import { getTaskById } from "../tasks/lib/tasksRepo";
import { errors as taskErrors } from "../tasks/errors";
import { errors } from "./errors";
import { getProjectFileByUnsafeId, insertProjectFile } from "./lib/projectFilesRepo";

// Project files: images in Markdown artifacts, behind a stable public link (docs/specs/project-files.md).

const uploadTargetArgs = { taskId: v.optional(v.id("tasks")), projectId: v.optional(v.id("projects")) };

/** Whoever can edit the task's (or the project's) artifacts may add files to its project. */
async function requireArtifactEditor(
  ctx: MutationCtx,
  target: { taskId?: Id<"tasks">; projectId?: Id<"projects"> },
  apiKey: string | undefined
) {
  const { user, principal } = await getAuthenticatedAccess(ctx, apiKey, AGENT);
  ensure((target.taskId === undefined) !== (target.projectId === undefined)).isTrue(errors.PROJECT_FILE_TARGET_REQUIRED);
  const projectId = target.taskId
    ? (await ensure(getTaskById(ctx, target.taskId)).notDeleted(taskErrors.TASK_NOT_FOUND)).projectId
    : target.projectId!;
  await requireAuthorizedProject(ctx, principal, projectId, ProjectPermission.TASK_UPDATE);
  return { user, projectId };
}

/** Step 1 of an upload: a storage upload URL. */
export const generateUploadUrl = mutation({
  args: { ...uploadTargetArgs, apiKey: v.optional(v.string()) },
  returns: v.string(),
  handler: async (ctx, { apiKey, ...target }) => {
    await requireArtifactEditor(ctx, target, apiKey);
    return ctx.storage.generateUploadUrl();
  },
});

/**
 * Step 2: records the uploaded image as a file of the task's project and returns its `/files/<id>` link.
 * A bad name, a blob over the cap or one of no supported image type is deleted and returned as `ok: false`, since a throw would undo the delete.
 */
export const createProjectFile = mutation({
  args: { ...uploadTargetArgs, storageId: v.id("_storage"), fileName: v.string(), apiKey: v.optional(v.string()) },
  returns: v.union(
    v.object({ ok: v.literal(true), fileId: v.id("projectFiles"), url: v.string() }),
    v.object({ ok: v.literal(false), error: v.string() })
  ),
  handler: async (ctx, { storageId, fileName, apiKey, ...target }) => {
    const { user, projectId } = await requireArtifactEditor(ctx, target, apiKey);
    const blob = await getStorageBlob(ctx, storageId);
    // A claimed blob is someone else's file; registering it again would hand out a second link.
    if (!blob || (await isStorageClaimed(ctx, storageId))) throw new ConvexError(errors.PROJECT_FILE_NOT_UPLOADED);
    const contentType = blob.contentType ?? "";
    const error = !isSafeFileName(fileName)
      ? errors.PROJECT_FILE_NAME_INVALID
      : blob.size > MAX_ATTACHMENT_SIZE
        ? errors.projectFileTooLarge(MAX_ATTACHMENT_SIZE_MB)
        : !IMAGE_EXTENSIONS_BY_CONTENT_TYPE.has(contentType)
          ? errors.PROJECT_FILE_IMAGE_ONLY
          : null;
    if (error) {
      await ctx.storage.delete(storageId);
      return { ok: false as const, error };
    }
    const fileId = await insertProjectFile(ctx, { projectId, storageId, fileName, contentType, size: blob.size, createdBy: user._id });
    return { ok: true as const, fileId, url: href(appRoute.projectFile(fileId)) };
  },
});

/** Public, with no access check: the link is the permission (docs/specs/project-files.md#access). */
export const getProjectFileUrl = query({
  args: { fileId: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { fileId }) => {
    const file = await getProjectFileByUnsafeId(ctx, fileId);
    return file ? ctx.storage.getUrl(file.storageId) : null;
  },
});
