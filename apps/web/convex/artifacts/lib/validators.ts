import { v, type Infer } from "convex/values";
import type { Doc } from "../../_generated/dataModel";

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

export const taskArtifactSummaryValidator = v.object({
  _id: v.id("artifacts"),
  _creationTime: v.number(),
  projectId: v.id("projects"),
  taskId: v.optional(v.id("tasks")),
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
  visibility: v.optional(artifactVisibilityValidator),
  name: v.string(),
  fileName: v.string(),
  preview: v.optional(v.string()),
  content: v.string(),
  contentType: artifactContentTypeValidator,
  source: artifactSourceValidator,
  runId: v.optional(v.string()),
  createdBy: v.id("users"),
  updatedBy: v.id("users"),
  createdAt: v.number(),
  updatedAt: v.number(),
});

/** The artifact as list reads return it: attribution is recorded, not shown (docs/specs/agent-attribution.md); the sort key is internal. */
export function toTaskArtifactSummary(artifact: Doc<"artifacts">) {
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

/** A project's pinned artifacts, for the sidebar (docs/specs/project-artifacts.md#pins). */
export const pinnedArtifactsEntryValidator = v.object({
  projectId: v.id("projects"),
  artifacts: v.array(v.object({ _id: v.id("artifacts"), name: v.string(), contentType: artifactContentTypeValidator })),
});

export function toPinnedArtifact({ artifactId, name, contentType }: Doc<"artifactPins">) {
  return { _id: artifactId, name, contentType };
}
