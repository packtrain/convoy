import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { errors } from "../errors";
import { deleteDocPresence, deleteSyncedDoc, readSyncedDoc } from "../../lib/collaboration/sync";
import { artifactContentCodec } from "../../lib/contracts/taskDescription";
import type { Attribution } from "../../lib/contracts/attribution";
import { listAllArtifactCommentsByArtifact } from "./artifactComments/artifactCommentsRepo";
import { canHaveLiveDoc, type TaskArtifactContentType } from "./validators";

const ARTIFACT_FILE_EXTENSIONS: Record<TaskArtifactContentType, string> = {
  markdown: "md",
  html: "html",
};

type Ctx = QueryCtx | MutationCtx;

export function normalizeArtifactId(ctx: Ctx, id: string): Id<"artifacts"> | null {
  return ctx.db.normalizeId("artifacts", id);
}

export async function getArtifactById(ctx: Ctx, artifactId: Id<"artifacts">): Promise<Doc<"artifacts"> | null> {
  return ctx.db.get("artifacts", artifactId);
}

export async function listArtifactsByTaskNewestFirst(ctx: Ctx, taskId: Id<"tasks">): Promise<Doc<"artifacts">[]> {
  return ctx.db
    .query("artifacts")
    .withIndex("by_task_and_updatedAt", (q) => q.eq("taskId", taskId))
    .order("desc")
    .collect();
}

async function findArtifactByFileName(
  ctx: Ctx,
  taskId: Id<"tasks">,
  fileName: string
): Promise<Doc<"artifacts"> | null> {
  return ctx.db
    .query("artifacts")
    .withIndex("by_task_and_fileName", (q) => q.eq("taskId", taskId).eq("fileName", fileName))
    .unique();
}

function getContentRow(ctx: Ctx, artifactId: Id<"artifacts">) {
  return ctx.db
    .query("artifactContents")
    .withIndex("by_artifact", (q) => q.eq("artifactId", artifactId))
    .unique();
}

export async function readArtifactContent(ctx: Ctx, artifact: Doc<"artifacts">): Promise<string> {
  return (await getContentRow(ctx, artifact._id))?.content ?? "";
}

/** Writes the read copy of a live doc's content without stamping an editor, for a snapshot the server caught up. */
export async function patchArtifactContentCopy(ctx: MutationCtx, artifact: Doc<"artifacts">, content: string): Promise<void> {
  const row = await getContentRow(ctx, artifact._id);
  if (row) await ctx.db.patch("artifactContents", row._id, { content });
  else await ctx.db.insert("artifactContents", { artifactId: artifact._id, content });
}

function toArtifactFileNameBase(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "artifact";
}

/**
 * Allocates the first free `<slug>.<ext>` / `<slug>-N.<ext>` filename within
 * the task (extension follows the artifact's content type), optionally
 * treating one existing artifact (a rename) as free.
 */
export async function generateUniqueArtifactFileName(
  ctx: Ctx,
  taskId: Id<"tasks">,
  name: string,
  contentType: TaskArtifactContentType,
  artifactIdToExclude?: Id<"artifacts">
): Promise<string> {
  const base = toArtifactFileNameBase(name);
  const extension = ARTIFACT_FILE_EXTENSIONS[contentType];

  for (let suffix = 1; suffix < 10_000; suffix += 1) {
    const candidate = suffix === 1 ? `${base}.${extension}` : `${base}-${suffix}.${extension}`;
    const existing = await findArtifactByFileName(ctx, taskId, candidate);
    if (!existing || existing._id === artifactIdToExclude) {
      return candidate;
    }
  }

  // Unconditional failure after exhausting suffixes — not a value guard.
  throw new ConvexError(errors.ARTIFACT_FILENAME_ALLOCATION_FAILED);
}

/** Insert an artifact, stamping `createdBy`/`updatedBy`/`createdAt`/`updatedAt`. */
export async function insertArtifact(
  ctx: MutationCtx,
  { content, ...props }: {
    projectId: Id<"projects">;
    taskId: Id<"tasks">;
    name: string;
    fileName: string;
    content: string;
    contentType: TaskArtifactContentType;
    source: "user" | "agent";
    runId?: string;
  },
  userId: Id<"users">,
  attribution?: Attribution
): Promise<Id<"artifacts">> {
  const now = Date.now();
  const artifactId = await ctx.db.insert("artifacts", {
    ...props,
    createdBy: userId,
    updatedBy: userId,
    createdAttribution: attribution,
    updatedAttribution: attribution,
    createdAt: now,
    updatedAt: now,
  });
  await ctx.db.insert("artifactContents", { artifactId, content });
  return artifactId;
}

export type TaskArtifactPatch = {
  name?: string;
  fileName?: string;
  content?: string;
  // An explicitly `undefined` runId clears the field (Convex removes fields
  // patched to `undefined`).
  runId?: string;
};

/** Patch an artifact, stamping `updatedBy`/`updatedAt`. */
export async function updateArtifact(
  ctx: MutationCtx,
  artifact: Doc<"artifacts">,
  { content, ...patch }: TaskArtifactPatch,
  userId: Id<"users">,
  attribution?: Attribution
): Promise<void> {
  if (content !== undefined) await patchArtifactContentCopy(ctx, artifact, content);
  await ctx.db.patch("artifacts", artifact._id, {
    ...patch,
    updatedBy: userId,
    // Undefined clears it: the member made this change themselves.
    updatedAttribution: attribution,
    updatedAt: Date.now(),
  });
}

/** The Markdown agents read: the live doc when there is one, since the read copy trails it until the next snapshot. */
export async function readArtifactMarkdown(ctx: Ctx, artifact: Doc<"artifacts">): Promise<string> {
  if (!canHaveLiveDoc(artifact)) return readArtifactContent(ctx, artifact);
  const codec = artifactContentCodec();
  const doc = await readSyncedDoc(ctx, artifact._id, codec.schema);
  return doc ? codec.serialize(doc) : readArtifactContent(ctx, artifact);
}

/** Delete an artifact, cascading its content, comments (roots and replies) and live doc. */
export async function deleteArtifact(ctx: MutationCtx, artifact: Doc<"artifacts">): Promise<void> {
  for (const comment of await listAllArtifactCommentsByArtifact(ctx, artifact._id)) {
    await ctx.db.delete("artifactComments", comment._id);
  }
  if (canHaveLiveDoc(artifact)) await deleteSyncedDoc(ctx, artifact._id);
  else await deleteDocPresence(ctx, artifact._id);
  const content = await getContentRow(ctx, artifact._id);
  if (content) await ctx.db.delete("artifactContents", content._id);
  await ctx.db.delete("artifacts", artifact._id);
}

/**
 * Re-owns an artifact, re-anchoring its comments' denormalized `taskId` (the
 * permission anchor — a stale copy resolves against the old task).
 */
export async function moveArtifactToTask(
  ctx: MutationCtx,
  artifactId: Id<"artifacts">,
  taskId: Id<"tasks">,
  fileName: string,
  userId: Id<"users">,
  attribution?: Attribution
): Promise<void> {
  await ctx.db.patch("artifacts", artifactId, {
    taskId,
    fileName,
    updatedBy: userId,
    updatedAttribution: attribution,
    updatedAt: Date.now(),
  });
  for (const comment of await listAllArtifactCommentsByArtifact(ctx, artifactId)) {
    await ctx.db.patch("artifactComments", comment._id, { taskId });
  }
}
