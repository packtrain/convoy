import { v, type Infer } from "convex/values";
import { attributionValidator } from "../../../lib/contracts/attribution";

/**
 * A comment's range anchor (roots only): the selected snippet plus surrounding
 * context, copied at creation. Offsets are search hints, not authoritative
 * (docs/specs/artifact-comments.md).
 */
export const artifactCommentAnchorValidator = v.object({
  text: v.string(),
  prefix: v.string(),
  suffix: v.string(),
  startOffset: v.number(),
  endOffset: v.number(),
});

export type ArtifactCommentAnchor = Infer<typeof artifactCommentAnchorValidator>;

export const artifactCommentStatusValidator = v.union(v.literal("open"), v.literal("resolved"));

export const artifactCommentListItemValidator = v.object({
  _id: v.id("artifactComments"),
  _creationTime: v.number(),
  artifactId: v.id("artifacts"),
  projectId: v.optional(v.id("projects")),
  taskId: v.optional(v.id("tasks")),
  parentId: v.optional(v.id("artifactComments")),
  authorId: v.id("users"),
  attribution: v.optional(attributionValidator),
  content: v.string(),
  anchor: v.optional(artifactCommentAnchorValidator),
  status: v.optional(artifactCommentStatusValidator),
  createdAt: v.number(),
  updatedAt: v.number(),
  isEdited: v.boolean(),
  authorName: v.string(),
  authorAvatarUrl: v.union(v.string(), v.null()),
  canEdit: v.boolean(),
  canDelete: v.boolean(),
});

export type ArtifactCommentListItem = Infer<typeof artifactCommentListItemValidator>;
