import { v, type Infer } from "convex/values";
import type { Doc } from "../../../_generated/dataModel";

const artifactSourceValidator = v.union(v.literal("user"), v.literal("agent"));

export const artifactContentTypeValidator = v.union(v.literal("markdown"), v.literal("html"));

export type TaskArtifactContentType = Infer<typeof artifactContentTypeValidator>;

/** Absent `contentType` means a legacy markdown artifact. */
export function resolveArtifactContentType(
  contentType: TaskArtifactContentType | undefined
): TaskArtifactContentType {
  return contentType ?? "markdown";
}

/** Only Markdown artifacts get a live doc (docs/specs/task-artifacts.md#live-editing); HTML never does. */
export function canHaveLiveDoc(artifact: Pick<Doc<"taskArtifacts">, "contentType">): boolean {
  return resolveArtifactContentType(artifact.contentType) === "markdown";
}

export const taskArtifactSummaryValidator = v.object({
  _id: v.id("taskArtifacts"),
  _creationTime: v.number(),
  taskId: v.id("tasks"),
  name: v.string(),
  fileName: v.string(),
  contentType: v.optional(artifactContentTypeValidator),
  source: artifactSourceValidator,
  runId: v.optional(v.string()),
  createdBy: v.id("users"),
  updatedBy: v.id("users"),
  createdAt: v.number(),
  updatedAt: v.number(),
});

export const taskArtifactValidator = v.object({
  _id: v.id("taskArtifacts"),
  _creationTime: v.number(),
  taskId: v.id("tasks"),
  name: v.string(),
  fileName: v.string(),
  content: v.string(),
  contentType: v.optional(artifactContentTypeValidator),
  source: artifactSourceValidator,
  runId: v.optional(v.string()),
  createdBy: v.id("users"),
  updatedBy: v.id("users"),
  createdAt: v.number(),
  updatedAt: v.number(),
});

/** The artifact as reads return it: attribution is recorded, not shown (docs/specs/agent-attribution.md). */
export function toTaskArtifact(artifact: Doc<"taskArtifacts">) {
  const { createdAttribution: _created, updatedAttribution: _updated, ...shown } = artifact;
  void _created;
  void _updated;
  return shown;
}

export function toTaskArtifactSummary(artifact: Doc<"taskArtifacts">) {
  const { content: _content, ...summary } = toTaskArtifact(artifact);
  void _content;
  return summary;
}

export type TaskArtifactSummary = Infer<typeof taskArtifactSummaryValidator>;
