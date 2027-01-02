import { v } from "convex/values";
import { mutation, query, type MutationCtx } from "../_generated/server";
import { AGENT, getAuthenticatedAccess, getAuthenticatedUser, getOptionalAuthenticatedAccess } from "../lib/access/auth";
import { hasAuthorizedProjectPermission } from "../lib/access/permissions";
import { ProjectPermission } from "../../lib/authz/permissions";
import { ensure } from "../lib/shared/ensure";
import { join } from "../lib/shared/join";
import { getUsersByIds } from "../users/lib/usersRepo";
import { emitEvent } from "../lib/events";
import type { Doc, Id } from "../_generated/dataModel";
import type { Attribution } from "../lib/contracts/attribution";
import { errors } from "./errors";
import { errors as taskErrors } from "../tasks/errors";
import { attributionTokenArgs, verifyThreadContext } from "../lib/access/threadContext";
import { deriveArtifactCommentAnchor } from "./lib/artifactComments/anchor";
import {
  artifactCommentAnchorValidator,
  artifactCommentListItemValidator,
  artifactCommentStatusValidator,
} from "./lib/artifactComments/validators";
import { getArtifactById, readArtifactMarkdown } from "./lib/artifactsRepo";
import { getReadableArtifact, requireArtifactAccess, requireArtifactAccessAs } from "./lib/permissions";
import {
  deleteArtifactComment,
  getArtifactCommentById,
  insertArtifactComment,
  listArtifactCommentRepliesByParent,
  listArtifactCommentsByArtifact,
  updateArtifactCommentContent,
  setArtifactCommentStatus,
} from "./lib/artifactComments/artifactCommentsRepo";

// ponytail: hard cap instead of pagination — highlights need every anchor at
// once and artifacts hold dozens of comments, not thousands. Paginate if a
// real artifact ever approaches this.
const MAX_COMMENTS_PER_ARTIFACT = 1000;

/**
 * Team project artifacts only: a task artifact's comments notify nobody yet, and a private one's only its owner writes
 * (docs/specs/notifications.md#artifact-comments).
 */
async function emitArtifactCommented(
  ctx: MutationCtx,
  artifact: Doc<"artifacts">,
  commentId: Id<"artifactComments">,
  actorUserId: Id<"users">,
  attribution: Attribution | undefined
) {
  if (artifact.taskId || artifact.visibility === "private") return;
  await emitEvent(ctx, {
    type: "artifact.commented",
    actorUserId,
    attribution,
    projectId: artifact.projectId,
    subject: { kind: "artifact", id: artifact._id },
    payload: { commentId },
  });
}

/**
 * All comments for an artifact (roots and replies, oldest first), enriched
 * with author info and permission flags. Not paginated: the highlight overlay
 * needs every root's anchor, and the client groups replies under roots.
 * Resolve/un-resolve needs no flag — anyone who can view can resolve.
 */
export const listByArtifact = query({
  args: {
    artifactId: v.id("artifacts"),
    /** Filter threads by root status; replies follow their root. */
    status: v.optional(artifactCommentStatusValidator),
    apiKey: v.optional(v.string()),
  },
  returns: v.array(artifactCommentListItemValidator),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey, AGENT);
    if (!auth) {
      return [];
    }
    const { user, principal } = auth;

    const readable = await getReadableArtifact(ctx, principal, await getArtifactById(ctx, args.artifactId));
    if (!readable) {
      return [];
    }
    const { access } = readable;

    const canDeleteAny = hasAuthorizedProjectPermission(access, ProjectPermission.COMMENT_DELETE_ANY);

    const all = await listArtifactCommentsByArtifact(ctx, args.artifactId, MAX_COMMENTS_PER_ARTIFACT);

    let comments = all;
    if (args.status) {
      const matchingRoots = new Set(
        all
          .filter((c) => !c.parentId && (c.status ?? "open") === args.status)
          .map((c) => c._id)
      );
      comments = all.filter((c) => matchingRoots.has(c.parentId ?? c._id));
    }

    return join(comments)
      .on((comment) => comment.authorId)
      .with((ids) => getUsersByIds(ctx, ids))
      .selectAll((comment, author) => {
        const isAuthor = comment.authorId === user._id;
        return {
          ...comment,
          authorName: author?.name ?? "Unknown",
          authorAvatarUrl: author?.avatarUrl ?? null,
          canEdit: isAuthor,
          canDelete: isAuthor || canDeleteAny,
        };
      });
  },
});

/**
 * Create a root comment, optionally anchored to a text range. The web client
 * sends a full `anchor` captured from the rendered document; agents send a
 * bare `anchorText` (+ optional occurrence) and the anchor is derived here
 * from the artifact's markdown source. At most one of the two may be
 * provided; omitting both creates a general (non-anchored) comment.
 */
export const create = mutation({
  args: {
    artifactId: v.id("artifacts"),
    content: v.string(),
    anchor: v.optional(artifactCommentAnchorValidator),
    anchorText: v.optional(v.string()),
    /** Which match of anchorText to anchor to (1-based, default 1). */
    anchorOccurrence: v.optional(v.number()),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: v.id("artifactComments"),
  handler: async (ctx, args) => {
    const { user, principal, artifact } = await requireArtifactAccess(ctx, args.artifactId, ProjectPermission.COMMENT_CREATE, args.apiKey);
    ensure(artifact.contentType).eq("markdown", errors.ARTIFACT_COMMENT_MARKDOWN_ONLY);

    const content = args.content.trim();
    ensure(content.length).gte(1, errors.ARTIFACT_COMMENT_CONTENT_REQUIRED);

    ensure(args.anchor === undefined || args.anchorText === undefined).isTrue(
      errors.ARTIFACT_COMMENT_ANCHOR_AMBIGUOUS
    );

    let anchor = args.anchor;
    if (args.anchorText !== undefined) {
      anchor = await ensure(
        deriveArtifactCommentAnchor(await readArtifactMarkdown(ctx, artifact), args.anchorText, args.anchorOccurrence ?? 1)
      ).notNull(errors.ARTIFACT_COMMENT_ANCHOR_TEXT_NOT_FOUND);
    }
    // Anchor is optional (a general artifact comment); a provided anchor must
    // still carry non-blank text.
    if (anchor !== undefined) {
      ensure(anchor.text.trim().length).gte(1, errors.ARTIFACT_COMMENT_ANCHOR_REQUIRED);
    }

    const attribution = await verifyThreadContext(args.attributionToken, principal);
    const commentId = await insertArtifactComment(
      ctx,
      { artifactId: args.artifactId, projectId: artifact.projectId, taskId: artifact.taskId, content, anchor, attribution },
      user._id
    );
    await emitArtifactCommented(ctx, artifact, commentId, user._id, attribution);
    return commentId;
  },
});

/**
 * Reply to a root comment. Replies live on the parent's artifact, carry no
 * anchor and no status, and cannot be replied to.
 */
export const reply = mutation({
  args: {
    parentId: v.id("artifactComments"),
    content: v.string(),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: v.id("artifactComments"),
  handler: async (ctx, args) => {
    const parent = await ensure(getArtifactCommentById(ctx, args.parentId)).notNull(taskErrors.COMMENT_NOT_FOUND);
    ensure(parent.parentId).isNull(errors.ARTIFACT_COMMENT_REPLY_TO_REPLY);

    const { user, principal, artifact } = await requireArtifactAccess(ctx, parent.artifactId, ProjectPermission.COMMENT_CREATE, args.apiKey);

    const content = args.content.trim();
    ensure(content.length).gte(1, errors.ARTIFACT_COMMENT_CONTENT_REQUIRED);

    const attribution = await verifyThreadContext(args.attributionToken, principal);
    const commentId = await insertArtifactComment(
      ctx,
      { artifactId: parent.artifactId, projectId: artifact.projectId, taskId: artifact.taskId, content, parentId: args.parentId, attribution },
      user._id
    );
    await emitArtifactCommented(ctx, artifact, commentId, user._id, attribution);
    return commentId;
  },
});

/**
 * Update a comment's content. Only the author can edit.
 */
export const update = mutation({
  args: {
    commentId: v.id("artifactComments"),
    content: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const comment = await ensure(getArtifactCommentById(ctx, args.commentId)).notNull(taskErrors.COMMENT_NOT_FOUND);
    // Access first, so a non-member learns nothing about the comment.
    const { user } = await requireArtifactAccess(ctx, comment.artifactId, ProjectPermission.COMMENT_UPDATE_OWN);
    ensure(comment.authorId).eq(user._id, taskErrors.COMMENT_EDIT_AUTHOR_ONLY);

    const content = args.content.trim();
    ensure(content.length).gte(1, errors.ARTIFACT_COMMENT_CONTENT_REQUIRED);

    await updateArtifactCommentContent(ctx, args.commentId, content);

    return null;
  },
});

/**
 * Delete a comment. Author can delete own, admins any. Deleting a root
 * cascades to its replies. Idempotent.
 */
export const remove = mutation({
  args: {
    commentId: v.id("artifactComments"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);

    const comment = await getArtifactCommentById(ctx, args.commentId);
    if (!comment) {
      return null; // Idempotent
    }
    // A deleted artifact's comments go right after it.
    if (!(await getArtifactById(ctx, comment.artifactId))) return null;

    const isAuthor = comment.authorId === user._id;

    await requireArtifactAccess(
      ctx,
      comment.artifactId,
      isAuthor ? ProjectPermission.COMMENT_DELETE_OWN : ProjectPermission.COMMENT_DELETE_ANY
    );

    if (!comment.parentId) {
      const replies = await listArtifactCommentRepliesByParent(ctx, args.commentId);
      for (const reply of replies) {
        await deleteArtifactComment(ctx, reply._id);
      }
    }

    await deleteArtifactComment(ctx, args.commentId);

    return null;
  },
});

const MAX_STATUS_BATCH = 100;

/**
 * Resolve or un-resolve root comments (each covers its replies). Any project
 * member who can view the artifact can change status. Atomic: the whole batch
 * fails if any id is missing or not a root comment.
 */
export const setStatus = mutation({
  args: {
    commentIds: v.array(v.id("artifactComments")),
    status: artifactCommentStatusValidator,
    apiKey: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    ensure(args.commentIds.length).between(1, MAX_STATUS_BATCH, errors.ARTIFACT_COMMENT_STATUS_BATCH_SIZE);

    const { principal } = await getAuthenticatedAccess(ctx, args.apiKey, AGENT);
    const authorizedArtifacts = new Set<string>();
    for (const commentId of args.commentIds) {
      const comment = await ensure(getArtifactCommentById(ctx, commentId)).notNull(taskErrors.COMMENT_NOT_FOUND);
      ensure(comment.parentId).isNull(errors.ARTIFACT_COMMENT_RESOLVE_ROOT_ONLY);

      // A batch is usually one artifact's comments, so one check covers it.
      if (!authorizedArtifacts.has(comment.artifactId)) {
        await requireArtifactAccessAs(ctx, principal, comment.artifactId, ProjectPermission.TASK_VIEW);
        authorizedArtifacts.add(comment.artifactId);
      }

      await setArtifactCommentStatus(ctx, commentId, args.status);
    }

    return null;
  },
});
