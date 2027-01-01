import { ConvexError } from "convex/values";
import type { Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx } from "../../../_generated/server";
import type { CliMessageAttachmentInput, CliMessageAttachmentReuse, CliMessageRole } from "../../../lib/contracts/validators";
import { MAX_ANNOTATION_MARKS, MAX_ANNOTATION_PEN_POINTS, MAX_ATTACHMENT_CAPTION_LENGTH, MAX_MESSAGE_ATTACHMENTS } from "../../../lib/constants";
import type { ProjectAccessPrincipal } from "../../../lib/access/permissions";
import { ensure } from "../../../lib/shared/ensure";
import { isSafeFileName } from "../../../lib/shared/strings";
import { deleteStorageIfUnreferenced, getStorageSize } from "../../../lib/storageRepo";
import { errors } from "../../errors";
import { getMessageById, normalizeMessageId } from "../cliMessagesRepo";
import { getAccessibleThread } from "../permissions";
import { replyFileRef } from "../validators";
import { deletePendingUpload, listPendingUploadsByStorageId } from "../cliMessagePendingUploadsRepo";
import { deleteAttachmentRef, insertAttachmentRef, isStorageReferencedInThread, listAttachmentRefsByMessage } from "../cliMessageAttachmentRefsRepo";

export function assertValidMessageAttachments(attachments: CliMessageAttachmentInput[] | undefined): CliMessageAttachmentInput[] {
  const normalized = attachments ?? [];
  if (normalized.length > MAX_MESSAGE_ATTACHMENTS) {
    throw new ConvexError(`A message can include at most ${MAX_MESSAGE_ATTACHMENTS} attachments`);
  }
  for (const attachment of normalized) {
    ensure(isSafeFileName(attachment.fileName)).isTrue(errors.ATTACHMENT_FILE_NAME_INVALID);
    ensure(attachment.display !== "inline" || attachment.contentType === "text/html").isTrue(errors.ATTACHMENT_INLINE_NOT_HTML);
    ensure(attachment.caption?.length ?? 0).lte(MAX_ATTACHMENT_CAPTION_LENGTH, errors.attachmentCaptionTooLong(MAX_ATTACHMENT_CAPTION_LENGTH));
  }
  assertValidAnnotations(normalized);

  return normalized;
}

/** Limits per annotated image, and crops of one group agreeing on everything but their crop (OS-2773). */
function assertValidAnnotations(attachments: CliMessageAttachmentInput[]): void {
  const groups = new Map<string, string>();
  for (const { annotation } of attachments) {
    if (!annotation) continue;
    const { marks, original, frames, whole } = annotation;
    ensure(marks.length).lte(MAX_ANNOTATION_MARKS, errors.ANNOTATION_TOO_LARGE);
    const points = marks.reduce((sum, mark) => sum + (mark.kind === "pen" ? mark.points.length : 0), 0);
    ensure(points).lte(MAX_ANNOTATION_PEN_POINTS, errors.ANNOTATION_TOO_LARGE);
    for (const mark of marks) {
      if (mark.kind === "note") {
        ensure(mark.comment.length).lte(MAX_ATTACHMENT_CAPTION_LENGTH, errors.attachmentCaptionTooLong(MAX_ATTACHMENT_CAPTION_LENGTH));
      }
    }
    ensure(isSafeFileName(original.fileName)).isTrue(errors.ATTACHMENT_FILE_NAME_INVALID);
    const shared = JSON.stringify({ original, marks, frames, whole });
    ensure(groups.get(annotation.group) ?? shared).eq(shared, errors.ANNOTATION_GROUP_MISMATCH);
    groups.set(annotation.group, shared);
  }
}

/** The originals behind a message's annotated crops, once each. */
export function annotationOriginalIds(attachments: Pick<CliMessageAttachmentInput, "annotation">[]): Id<"_storage">[] {
  return [...new Set(attachments.flatMap(({ annotation }) => (annotation ? [annotation.original.storageId] : [])))];
}

/** Every blob a message holds a ref for: its files plus their originals. */
export function attachmentStorageIds(attachments: Pick<CliMessageAttachmentInput, "storageId" | "annotation">[]): Id<"_storage">[] {
  return [...new Set([...attachments.map((attachment) => attachment.storageId), ...annotationOriginalIds(attachments)])];
}

/**
 * An original is the sender's pending upload, whose claim is spent, or a blob a message
 * of the same thread already references, such as the agent's screenshot (OS-2773).
 */
async function claimAnnotationOriginal(
  ctx: MutationCtx,
  owner: { userId: Id<"users">; projectId: Id<"projects"> },
  threadId: Id<"cliThreads">,
  storageId: Id<"_storage">
): Promise<void> {
  const pendingRows = await listPendingUploadsByStorageId(ctx, storageId);
  const owned = pendingRows.filter((row) => row.userId === owner.userId && row.projectId === owner.projectId);
  if (owned.length > 0) {
    await Promise.all(owned.map((row) => deletePendingUpload(ctx, row._id)));
    return;
  }
  ensure(await isStorageReferencedInThread(ctx, storageId, threadId)).isTrue(errors.ANNOTATION_ORIGINAL_NOT_FOUND);
}

/** Reject a `fileSize` that disagrees with the stored blob (OS-1676). Call only once ownership is proven. */
export async function assertStoredAttachmentSize(
  ctx: MutationCtx,
  { storageId, fileSize }: Pick<CliMessageAttachmentInput, "storageId" | "fileSize">
): Promise<void> {
  const size = await ensure(getStorageSize(ctx, storageId)).notNull(errors.ATTACHMENT_UPLOAD_NOT_OWNED);
  ensure(size).eq(fileSize, errors.ATTACHMENT_SIZE_MISMATCH);
}

/**
 * Spend the sender's pending-upload claim so a blob is attached only by its uploader (OS-1901),
 * and reject a `fileSize` that disagrees with the stored blob (OS-1676).
 */
async function claimPendingAttachmentUpload(
  ctx: MutationCtx,
  owner: { userId: Id<"users">; projectId: Id<"projects"> },
  { storageId, fileSize }: Pick<CliMessageAttachmentInput, "storageId" | "fileSize">
): Promise<void> {
  const pendingRows = await listPendingUploadsByStorageId(ctx, storageId);
  const owned = pendingRows.filter((row) => row.userId === owner.userId && row.projectId === owner.projectId);
  ensure(owned.length > 0).isTrue(errors.ATTACHMENT_UPLOAD_NOT_OWNED);
  await assertStoredAttachmentSize(ctx, { storageId, fileSize });
  await Promise.all(owned.map((row) => deletePendingUpload(ctx, row._id)));
}

/**
 * Files other agent replies hold, as attachments for a reply of `target`: the source's stored metadata, this call's
 * caption. A reference grants nothing by itself: the reply must hold the file, in the caller's own thread of the
 * same project. Spec: docs/specs/cli-message-attachments.md#reusing-a-reply-file-os-3466
 */
export async function resolveReusedAttachments(
  ctx: MutationCtx,
  principal: ProjectAccessPrincipal,
  target: Pick<Doc<"cliThreads">, "projectId">,
  reuse: CliMessageAttachmentReuse[]
): Promise<CliMessageAttachmentInput[]> {
  // Before the reads below, which cost three documents per reference.
  ensure(reuse.length <= MAX_MESSAGE_ATTACHMENTS).isTrue(`A message can include at most ${MAX_MESSAGE_ATTACHMENTS} attachments`);
  return Promise.all(
    reuse.map(async ({ ref, display, caption }) => {
      const messageId = normalizeMessageId(ctx, ref.split(":")[0] ?? "");
      const message = messageId ? await getMessageById(ctx, messageId) : null;
      const file = message?.role === "assistant" ? message.attachments?.find((attachment) => replyFileRef(message._id, attachment.storageId) === ref) : undefined;
      const thread = message && file ? await getAccessibleThread(ctx, principal, message.threadId) : null;
      if (!file || thread?.projectId !== target.projectId) throw new ConvexError(errors.attachmentRefNotFound(ref));
      ensure(await getStorageSize(ctx, file.storageId)).notNull(errors.attachmentRefNotFound(ref));
      return {
        storageId: file.storageId,
        fileName: file.fileName,
        fileSize: file.fileSize,
        contentType: file.contentType,
        dimensions: file.dimensions,
        display: display ?? file.display,
        caption,
      };
    })
  );
}

export async function createAttachmentRefs(
  ctx: MutationCtx,
  args: {
    messageId: Id<"cliMessages">;
    threadId: Id<"cliThreads">;
    role: CliMessageRole;
    owner: { userId: Id<"users">; projectId: Id<"projects"> };
    attachments: CliMessageAttachmentInput[];
    now: number;
    /** Blobs the message already references: neither claimed nor referenced again. */
    existingIds?: ReadonlySet<Id<"_storage">>;
  }
): Promise<void> {
  const { messageId, threadId, role, owner, attachments, now, existingIds } = args;
  const added = attachments.filter((attachment) => !existingIds?.has(attachment.storageId));
  const attachedIds = new Set(attachments.map((attachment) => attachment.storageId));
  // A ref keeps each original alive while the message exists, though it isn't sent.
  const originals = annotationOriginalIds(attachments).filter((id) => !attachedIds.has(id) && !existingIds?.has(id));

  await Promise.all([
    ...added.map(async (attachment) => {
      await claimPendingAttachmentUpload(ctx, owner, attachment);
      await insertAttachmentRef(ctx, { messageId, threadId, storageId: attachment.storageId, role }, now);
    }),
    ...originals.map(async (storageId) => {
      await claimAnnotationOriginal(ctx, owner, threadId, storageId);
      await insertAttachmentRef(ctx, { messageId, threadId, storageId, role }, now);
    }),
  ]);
}

/** Release a deleted message's refs; a blob another ref or family still holds survives. */
export async function deleteMessageAttachmentRefs(ctx: MutationCtx, messageId: Id<"cliMessages">): Promise<void> {
  for (const ref of await listAttachmentRefsByMessage(ctx, messageId)) {
    await deleteAttachmentRef(ctx, ref._id);
    await deleteStorageIfUnreferenced(ctx, ref.storageId);
  }
}
