import { v, type Infer } from "convex/values";
import type { Doc } from "../../../_generated/dataModel";

const artifactSourceValidator = v.union(v.literal("user"), v.literal("agent"));

export const artifactContentTypeValidator = v.union(v.literal("markdown"), v.literal("html"));

export type TaskArtifactContentType = Infer<typeof artifactContentTypeValidator>;

/** Only Markdown artifacts get a live doc (docs/specs/task-artifacts.md#live-editing); HTML never does. */
export function canHaveLiveDoc(artifact: Pick<Doc<"artifacts">, "contentType">): boolean {
  return artifact.contentType === "markdown";
}

export const taskArtifactSummaryValidator = v.object({
  _id: v.id("artifacts"),
  _creationTime: v.number(),
  taskId: v.id("tasks"),
  name: v.string(),
  fileName: v.string(),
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
  taskId: v.id("tasks"),
  name: v.string(),
  fileName: v.string(),
  content: v.string(),
  contentType: artifactContentTypeValidator,
  source: artifactSourceValidator,
  runId: v.optional(v.string()),
  createdBy: v.id("users"),
  updatedBy: v.id("users"),
  createdAt: v.number(),
  updatedAt: v.number(),
});

/** The artifact as list reads return it: attribution is recorded, not shown (docs/specs/agent-attribution.md). */
export function toTaskArtifactSummary(artifact: Doc<"artifacts">) {
  const { createdAttribution: _created, updatedAttribution: _updated, projectId: _projectId, ...summary } = artifact;
  void _created;
  void _updated;
  void _projectId;
  return summary;
}

export function toTaskArtifact(artifact: Doc<"artifacts">, content: string) {
  return { ...toTaskArtifactSummary(artifact), content };
}

export type TaskArtifactSummary = Infer<typeof taskArtifactSummaryValidator>;
