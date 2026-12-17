import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { errors } from "../errors";
import { deleteDocPresence, deleteSyncedDoc, readSyncedDoc } from "../../lib/collaboration/sync";
import { artifactContentCodec } from "../../lib/contracts/taskDescription";
import type { Attribution } from "../../lib/contracts/attribution";
import { listAllArtifactCommentsByArtifact } from "./artifactComments/artifactCommentsRepo";
import { canHaveLiveDoc, type ArtifactListSort, type TaskArtifactContentType } from "./validators";
import { deriveMarkdownPreview } from "./normalize";
import type { PaginationOptions, PaginationResult } from "convex/server";
import { stream } from "convex-helpers/server/stream";
import schema from "../../schema";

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

const LIST_INDEX = {
  updatedAt: "by_project_and_visibility_and_updatedAt",
  createdAt: "by_project_and_visibility_and_createdAt",
  name: "by_project_and_visibility_and_nameSortKey",
} as const satisfies Record<ArtifactListSort, string>;

/** A page of the project's team artifacts; a search ranks by relevance and ignores `sort`. */
export async function paginateProjectArtifacts(
  ctx: Ctx,
  {
    projectId,
    sort,
    contentType,
    search,
  }: { projectId: Id<"projects">; sort: ArtifactListSort; contentType?: TaskArtifactContentType; search?: string },
  paginationOpts: PaginationOptions
): Promise<PaginationResult<Doc<"artifacts">>> {
  if (search) {
    return ctx.db
      .query("artifacts")
      .withSearchIndex("search_name", (q) => {
        const scoped = q.search("name", search).eq("projectId", projectId).eq("visibility", "team");
        return contentType ? scoped.eq("contentType", contentType) : scoped;
      })
      .paginate(paginationOpts);
  }
  const ordered = stream(ctx.db, schema)
    .query("artifacts")
    .withIndex(LIST_INDEX[sort], (q) => q.eq("projectId", projectId).eq("visibility", "team"))
    .order(sort === "name" ? "asc" : "desc");
  if (!contentType) return ordered.paginate(paginationOpts);
  // The Type filter is a stream filter with a read budget; a sparse type returns short pages, not a long scan.
  return ordered
    .filterWith(async (artifact) => artifact.contentType === contentType)
    .paginate({ ...paginationOpts, maximumRowsRead: FILTERED_MAX_ROWS_READ });
}

const FILTERED_MAX_ROWS_READ = 500;

/** fileName is unique within a task, or among the project's own artifacts when `taskId` is absent. */
async function findArtifactByFileName(
  ctx: Ctx,
  owner: ArtifactOwner,
  fileName: string
): Promise<Doc<"artifacts"> | null> {
  return ctx.db
    .query("artifacts")
    .withIndex("by_project_and_task_and_fileName", (q) =>
      q.eq("projectId", owner.projectId).eq("taskId", owner.taskId).eq("fileName", fileName)
    )
    .unique();
}

export type ArtifactOwner = { projectId: Id<"projects">; taskId?: Id<"tasks"> };

function getContentRow(ctx: Ctx, artifactId: Id<"artifacts">) {
  return ctx.db
    .query("artifactContents")
    .withIndex("by_artifact", (q) => q.eq("artifactId", artifactId))
    .unique();
}

export async function readArtifactContent(ctx: Ctx, artifact: Doc<"artifacts">): Promise<string> {
  return (await getContentRow(ctx, artifact._id))?.content ?? "";
}

/** A Markdown artifact's preview derived from its stored content, for a backfill. */
export async function readDerivedArtifactPreview(ctx: Ctx, artifact: Doc<"artifacts">): Promise<string> {
  return deriveMarkdownPreview(await readArtifactContent(ctx, artifact));
}

/**
 * Writes the read copy of the content, and a Markdown artifact's derived preview, without stamping an editor:
 * a snapshot the server caught up uses it directly.
 */
export async function patchArtifactContentCopy(ctx: MutationCtx, artifact: Doc<"artifacts">, content: string): Promise<void> {
  const row = await getContentRow(ctx, artifact._id);
  if (row) await ctx.db.patch("artifactContents", row._id, { content });
  else await ctx.db.insert("artifactContents", { artifactId: artifact._id, content });
  if (canHaveLiveDoc(artifact)) {
    const preview = deriveMarkdownPreview(content);
    if (preview !== artifact.preview) await ctx.db.patch("artifacts", artifact._id, { preview });
  }
}

const toArtifactNameSortKey = (name: string) => name.toLowerCase();

function toArtifactFileNameBase(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "artifact";
}

/**
 * Allocates the first free `<slug>.<ext>` / `<slug>-N.<ext>` filename within
 * the owner (extension follows the artifact's content type), optionally
 * treating one existing artifact (a rename) as free.
 */
export async function generateUniqueArtifactFileName(
  ctx: Ctx,
  owner: ArtifactOwner,
  name: string,
  contentType: TaskArtifactContentType,
  artifactIdToExclude?: Id<"artifacts">
): Promise<string> {
  const base = toArtifactFileNameBase(name);
  const extension = ARTIFACT_FILE_EXTENSIONS[contentType];

  for (let suffix = 1; suffix < 10_000; suffix += 1) {
    const candidate = suffix === 1 ? `${base}.${extension}` : `${base}-${suffix}.${extension}`;
    const existing = await findArtifactByFileName(ctx, owner, candidate);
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
  { content, preview, ...props }: {
    projectId: Id<"projects">;
    taskId?: Id<"tasks">;
    visibility?: "team";
    name: string;
    fileName: string;
    content: string;
    contentType: TaskArtifactContentType;
    preview?: string;
    source: "user" | "agent";
    runId?: string;
  },
  userId: Id<"users">,
  attribution?: Attribution
): Promise<Id<"artifacts">> {
  const now = Date.now();
  const artifactId = await ctx.db.insert("artifacts", {
    ...props,
    // Markdown derives its own (docs/specs/project-artifacts.md#artifacts).
    preview: props.contentType === "markdown" ? deriveMarkdownPreview(content) : preview,
    nameSortKey: toArtifactNameSortKey(props.name),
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
  /** Non-Markdown only; Markdown derives it from `content` in `patchArtifactContentCopy`. */
  preview?: string;
  // An explicitly `undefined` runId clears the field (Convex removes fields
  // patched to `undefined`).
  runId?: string;
};

/** Patch an artifact, stamping `updatedBy`/`updatedAt`. */
export async function updateArtifact(
  ctx: MutationCtx,
  artifact: Doc<"artifacts">,
  { content, preview, ...patch }: TaskArtifactPatch,
  userId: Id<"users">,
  attribution?: Attribution
): Promise<void> {
  // The copy write derives a Markdown preview; a non-Markdown one comes from the writer or stays.
  if (content !== undefined) await patchArtifactContentCopy(ctx, artifact, content);
  await ctx.db.patch("artifacts", artifact._id, {
    ...patch,
    ...(patch.name !== undefined && { nameSortKey: toArtifactNameSortKey(patch.name) }),
    ...(preview !== undefined && { preview }),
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
 * Re-owns an artifact, keeping its comments' denormalized `taskId` in step. Access resolves through the
 * artifact now; the copy stays true until it is dropped (docs/specs/project-artifacts.md#artifactcomments-changed).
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
