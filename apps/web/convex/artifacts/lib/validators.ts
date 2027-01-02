import { v, type Infer, type ObjectType } from "convex/values";
import type { Doc } from "../../_generated/dataModel";
import { attributionValidator } from "../../lib/contracts/attribution";

const artifactSourceValidator = v.union(v.literal("user"), v.literal("agent"));

export const artifactContentTypeValidator = v.union(v.literal("markdown"), v.literal("html"));

export type TaskArtifactContentType = Infer<typeof artifactContentTypeValidator>;

export const artifactVisibilityValidator = v.union(v.literal("private"), v.literal("team"));

export type ArtifactVisibility = Infer<typeof artifactVisibilityValidator>;

/** The page's owner filter (docs/specs/project-artifacts.md#artifacts-page); `team` is every member's team artifacts, for the CLI. */
export const artifactOwnerFilterValidator = v.union(
  v.literal("anyone"),
  v.literal("you"),
  v.literal("sharedWithYou"),
  v.literal("sharedByYou"),
  v.literal("private"),
  v.literal("team")
);
export type ArtifactOwnerFilter = Infer<typeof artifactOwnerFilterValidator>;

export const artifactListSortValidator = v.union(v.literal("updatedAt"), v.literal("createdAt"), v.literal("name"));
export type ArtifactListSort = Infer<typeof artifactListSortValidator>;

/** Only Markdown artifacts get a live doc (docs/specs/task-artifacts.md#live-editing); HTML never does. */
export function canHaveLiveDoc(artifact: Pick<Doc<"artifacts">, "contentType">): boolean {
  return artifact.contentType === "markdown";
}

/** Why a version exists: a person's editing session, an agent write, or a restore (docs/specs/project-artifacts.md#versions). */
export const artifactVersionReasonValidator = v.union(v.literal("edit"), v.literal("agent"), v.literal("restore"));
export type ArtifactVersionReason = Infer<typeof artifactVersionReasonValidator>;

/** A version as the rail, the CLI and MCP list it: no content, with its author's name and avatar. */
export const artifactVersionValidator = v.object({
  _id: v.id("artifactVersions"),
  artifactId: v.id("artifacts"),
  name: v.string(),
  createdBy: v.id("users"),
  attribution: v.optional(attributionValidator),
  reason: artifactVersionReasonValidator,
  createdAt: v.number(),
  authorName: v.string(),
  authorAvatarUrl: v.union(v.string(), v.null()),
});
export type ArtifactVersion = Infer<typeof artifactVersionValidator>;

export function toArtifactVersion(
  { _creationTime: _created, ...version }: Doc<"artifactVersions">,
  author: Pick<Doc<"users">, "name" | "avatarUrl"> | null
): ArtifactVersion {
  void _created;
  return { ...version, authorName: author?.name ?? "Unknown", authorAvatarUrl: author?.avatarUrl ?? null };
}

export const taskArtifactSummaryValidator = v.object({
  _id: v.id("artifacts"),
  _creationTime: v.number(),
  projectId: v.id("projects"),
  taskId: v.optional(v.id("tasks")),
  folderId: v.optional(v.id("artifactFolders")),
  /** Search results only: they come from every folder. Absent at the root. */
  folderName: v.optional(v.string()),
  folderColor: v.optional(v.string()),
  visibility: v.optional(artifactVisibilityValidator),
  name: v.string(),
  fileName: v.string(),
  preview: v.optional(v.string()),
  contentType: artifactContentTypeValidator,
  source: artifactSourceValidator,
  runId: v.optional(v.string()),
  createdBy: v.id("users"),
  updatedBy: v.id("users"),
  createdAt: v.number(),
  updatedAt: v.number(),
});

export const taskArtifactValidator = v.object({
  _id: v.id("artifacts"),
  _creationTime: v.number(),
  projectId: v.id("projects"),
  taskId: v.optional(v.id("tasks")),
  folderId: v.optional(v.id("artifactFolders")),
  visibility: v.optional(artifactVisibilityValidator),
  name: v.string(),
  fileName: v.string(),
  preview: v.optional(v.string()),
  content: v.string(),
  /** With a `versionId` read: the version whose content and name this is. */
  version: v.optional(artifactVersionValidator),
  contentType: artifactContentTypeValidator,
  source: artifactSourceValidator,
  runId: v.optional(v.string()),
  createdBy: v.id("users"),
  updatedBy: v.id("users"),
  createdAt: v.number(),
  updatedAt: v.number(),
});

/** The artifact as list reads return it: attribution is recorded, not shown (docs/specs/agent-attribution.md); the sort key is internal. */
export function toTaskArtifactSummary(artifact: Doc<"artifacts">): TaskArtifactSummary {
  const { createdAttribution: _created, updatedAttribution: _updated, nameSortKey: _sortKey, ...summary } = artifact;
  void _created;
  void _updated;
  void _sortKey;
  return summary;
}

export function toTaskArtifact(artifact: Doc<"artifacts">, content: string) {
  return { ...toTaskArtifactSummary(artifact), content };
}

export type TaskArtifactSummary = Infer<typeof taskArtifactSummaryValidator>;

/** A folder as lists return it (docs/specs/project-artifacts.md#folders). */
export const artifactFolderValidator = v.object({
  _id: v.id("artifactFolders"),
  _creationTime: v.number(),
  projectId: v.id("projects"),
  parentId: v.optional(v.id("artifactFolders")),
  visibility: artifactVisibilityValidator,
  name: v.string(),
  color: v.optional(v.string()),
  createdBy: v.id("users"),
  updatedBy: v.id("users"),
  createdAt: v.number(),
  updatedAt: v.number(),
});
export type ArtifactFolder = Infer<typeof artifactFolderValidator>;

export function toArtifactFolder({ nameSortKey: _sortKey, ...folder }: Doc<"artifactFolders">): ArtifactFolder {
  void _sortKey;
  return folder;
}

/** A folder as breadcrumbs show it. */
export const artifactFolderRefValidator = v.object({
  _id: v.id("artifactFolders"),
  name: v.string(),
  visibility: artifactVisibilityValidator,
  color: v.optional(v.string()),
});

export function toArtifactFolderRef({ _id, name, visibility, color }: Doc<"artifactFolders">): Infer<typeof artifactFolderRefValidator> {
  return { _id, name, visibility, color };
}

/** A folder a search found, with the ones above it from the root down. */
export const foundArtifactFolderValidator = artifactFolderValidator.extend({ path: v.array(artifactFolderRefValidator) });

/** A project's pinned artifacts, for the sidebar (docs/specs/project-artifacts.md#pins). */
export const pinnedArtifactsEntryValidator = v.object({
  projectId: v.id("projects"),
  artifacts: v.array(v.object({ _id: v.id("artifacts"), name: v.string(), contentType: artifactContentTypeValidator })),
});

export function toPinnedArtifact({ artifactId, name, contentType }: Doc<"artifactPins">) {
  return { _id: artifactId, name, contentType };
}

/** What a move changed, enough to put the item back: its old place, and whether it lost its pin. */
const artifactMovedFields = {
  from: v.object({
    taskId: v.union(v.id("tasks"), v.null()),
    folderId: v.union(v.id("artifactFolders"), v.null()),
    visibility: artifactVisibilityValidator,
  }),
  unpinned: v.boolean(),
};
export type ArtifactMoved = ObjectType<typeof artifactMovedFields>;

const artifactKind = { kind: v.literal("artifact"), id: v.id("artifacts") };
const folderKind = { kind: v.literal("folder"), id: v.id("artifactFolders") };
/** The folder (null: the root) the caller saw it in; a move since then is rejected. */
const expectedPlace = { expectedFolderId: v.optional(v.union(v.id("artifactFolders"), v.null())) };

/** One item of a batch (docs/specs/project-artifacts.md#several-at-once). */
export const artifactBatchItemValidator = v.union(v.object(artifactKind), v.object(folderKind));
export type ArtifactBatchItem = Infer<typeof artifactBatchItemValidator>;
export const artifactBatchMoveItemValidator = v.union(
  v.object({ ...artifactKind, ...expectedPlace, expectedTaskId: v.optional(v.union(v.id("tasks"), v.null())) }),
  v.object({ ...folderKind, ...expectedPlace })
);
export type ArtifactBatchMoveItem = Infer<typeof artifactBatchMoveItemValidator>;

/** An item a batch left as it was, with the message its single call would have thrown. */
const artifactBatchFailedValidator = v.array(v.union(v.object({ ...artifactKind, error: v.string() }), v.object({ ...folderKind, error: v.string() })));

/** One item to put back, from what a move answered: where it was, who saw it, and whether the move took its pin. */
const undoFields = { from: v.object({ folderId: artifactMovedFields.from.fields.folderId, visibility: artifactVisibilityValidator }), unpinned: v.boolean() };
export const artifactBatchUndoItemValidator = v.union(v.object({ ...artifactKind, ...undoFields }), v.object({ ...folderKind, ...undoFields }));
export type ArtifactBatchUndoItem = Infer<typeof artifactBatchUndoItemValidator>;

export const artifactBatchMoveResultValidator = v.object({
  moved: v.array(v.union(v.object({ ...artifactKind, ...artifactMovedFields }), v.object({ ...folderKind, ...artifactMovedFields }))),
  failed: artifactBatchFailedValidator,
});
export type ArtifactBatchMoveResult = Infer<typeof artifactBatchMoveResultValidator>;

export const artifactBatchRemoveResultValidator = v.object({ removed: v.array(artifactBatchItemValidator), failed: artifactBatchFailedValidator });
export type ArtifactBatchRemoveResult = Infer<typeof artifactBatchRemoveResultValidator>;
