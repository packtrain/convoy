import { ConvexError } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { IMAGE_EXTENSIONS_BY_CONTENT_TYPE } from "../../lib/constants";
import { getStorageBlob } from "../../lib/storageRepo";
import { errors } from "../errors";
import { getTaskAttachmentById } from "./taskAttachmentsRepo";
import type { Status } from "@/lib/tasks/status";
import { isAllowedProjectTaskStatus } from "@/lib/tasks/status-policy";

export function assertProjectAllowsStatus(project: Doc<"projects">, status: Status) {
  if (!isAllowedProjectTaskStatus(project, status)) {
    throw new ConvexError(`Status '${status}' is disabled for this workspace`);
  }
}

/** Pass the stored blob's type: the attachment row holds whatever the uploader claimed. */
export function assertCoverImageType(contentType: string | undefined) {
  if (!contentType || !IMAGE_EXTENSIONS_BY_CONTENT_TYPE.has(contentType)) throw new ConvexError(errors.COVER_IMAGE_UNSUPPORTED);
}

/** The stored cover for one of the task's own image attachments (docs/specs/task-covers.md). */
export async function requireTaskCover(
  ctx: MutationCtx,
  taskId: Id<"tasks">,
  attachmentId: Id<"taskAttachments">
): Promise<NonNullable<Doc<"tasks">["cover"]>> {
  const attachment = await getTaskAttachmentById(ctx, attachmentId);
  // One answer for a missing row and another task's, so ids stay opaque.
  if (attachment?.taskId !== taskId) throw new ConvexError(errors.COVER_NOT_ATTACHED);
  const blob = await getStorageBlob(ctx, attachment.storageId);
  if (!blob) throw new ConvexError(errors.COVER_FILE_MISSING);
  assertCoverImageType(blob.contentType);
  return { attachmentId, storageId: attachment.storageId };
}
