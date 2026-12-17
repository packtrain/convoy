import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { errors } from "../errors";
import { deleteDocPresence, deleteSyncedDoc, readSyncedDoc } from "../../lib/collaboration/sync";
import { artifactContentCodec } from "../../lib/contracts/taskDescription";
import type { Attribution } from "../../lib/contracts/attribution";
import { listAllArtifactCommentsByArtifact } from "./artifactComments/artifactCommentsRepo";
import { deleteArtifactPin, renameArtifactPin } from "./artifactPinsRepo";
import {
  canHaveLiveDoc,
  type ArtifactListSort,
  type ArtifactOwnerFilter,
  type ArtifactVisibility,
  type TaskArtifactContentType,
} from "./validators";
import { deriveMarkdownPreview } from "./normalize";
import type { PaginationOptions, PaginationResult } from "convex/server";
import { mergedStream, stream } from "convex-helpers/server/stream";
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

/** A private artifact exists only for its owner and the owner's agents (docs/specs/project-artifacts.md#permissions). */
export function isArtifactVisibleTo(artifact: Doc<"artifacts">, userId: Id<"users">): boolean {
  return artifact.visibility !== "private" || artifact.createdBy === userId;
}

/** `getArtifactById`, null for another member's private artifact, so other domains can't leak one. */
export async function getVisibleArtifactById(ctx: Ctx, artifactId: Id<"artifacts">, userId: Id<"users">): Promise<Doc<"artifacts"> | null> {
  const artifact = await getArtifactById(ctx, artifactId);
  return artifact && isArtifactVisibleTo(artifact, userId) ? artifact : null;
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

const OWNER_LIST_INDEX = {
  updatedAt: "by_project_and_createdBy_and_visibility_and_updatedAt",
  createdAt: "by_project_and_createdBy_and_visibility_and_createdAt",
  name: "by_project_and_createdBy_and_visibility_and_nameSortKey",
} as const satisfies Record<ArtifactListSort, string>;

const SORT_FIELD = { updatedAt: "updatedAt", createdAt: "createdAt", name: "nameSortKey" } as const satisfies Record<ArtifactListSort, string>;

/** One index range of the project list: a visibility, of the caller only, or of everyone but the caller. */
type ListRange = { visibility: ArtifactVisibility; owner?: "caller" | "others" };

// Private ranges are always the caller's own: nobody lists another member's. A search reads them in this order.
const OWNER_RANGES = {
  anyone: [{ visibility: "private", owner: "caller" }, { visibility: "team" }],
  you: [{ visibility: "private", owner: "caller" }, { visibility: "team", owner: "caller" }],
  sharedWithYou: [{ visibility: "team", owner: "others" }],
  sharedByYou: [{ visibility: "team", owner: "caller" }],
  private: [{ visibility: "private", owner: "caller" }],
  team: [{ visibility: "team" }],
} as const satisfies Record<ArtifactOwnerFilter, readonly ListRange[]>;

type ProjectListArgs = {
  projectId: Id<"projects">;
  userId: Id<"users">;
  owner: ArtifactOwnerFilter;
  sort: ArtifactListSort;
  contentType?: TaskArtifactContentType;
  search?: string;
};

/** A page of the project's artifacts the caller can see under `owner`; two ranges merge by the sort key. */
export async function paginateProjectArtifacts(
  ctx: Ctx,
  args: ProjectListArgs,
  paginationOpts: PaginationOptions
): Promise<PaginationResult<Doc<"artifacts">>> {
  const ranges: readonly ListRange[] = OWNER_RANGES[args.owner];
  if (args.search) return { page: await searchProjectArtifacts(ctx, { ...args, search: args.search }, ranges), isDone: true, continueCursor: "" };
  const { projectId, userId, sort, contentType } = args;
  const streams = ranges.map((range) => {
    const query = stream(ctx.db, schema).query("artifacts");
    const ranged =
      range.owner === "caller"
        ? query.withIndex(OWNER_LIST_INDEX[sort], (q) => q.eq("projectId", projectId).eq("createdBy", userId).eq("visibility", range.visibility))
        : query.withIndex(LIST_INDEX[sort], (q) => q.eq("projectId", projectId).eq("visibility", range.visibility));
    return ranged.order(sort === "name" ? "asc" : "desc");
  });
  const ordered = streams.length === 1 ? streams[0] : mergedStream(streams, [SORT_FIELD[sort], "_creationTime", "_id"]);
  const othersOnly = ranges.some((range) => range.owner === "others");
  if (!contentType && !othersOnly) return ordered.paginate(paginationOpts);
  // Stream filters with a read budget; a sparse match returns short pages, not a long scan.
  const result = await ordered
    .filterWith(async (artifact) => (!contentType || artifact.contentType === contentType) && (!othersOnly || artifact.createdBy !== userId))
    .paginate({ ...paginationOpts, maximumRowsRead: FILTERED_MAX_ROWS_READ });
  // A pinned page that runs out of budget ends where it stopped reading; its split must still reach the pinned end.
  return paginationOpts.endCursor ? { ...result, continueCursor: paginationOpts.endCursor } : result;
}

// ponytail: a name search is one page of each range's best matches; paginate it if 100 stops being enough.
const SEARCH_LIMIT_PER_RANGE = 100;

/** Each range's best name matches by relevance, range by range, so your private matches come first. */
async function searchProjectArtifacts(
  ctx: Ctx,
  { projectId, userId, contentType, search }: ProjectListArgs & { search: string },
  ranges: readonly ListRange[]
): Promise<Doc<"artifacts">[]> {
  const pages = await Promise.all(
    ranges.map(async (range) => {
      const matches = await ctx.db
        .query("artifacts")
        .withSearchIndex("search_name", (q) => {
          const scoped = q.search("name", search).eq("projectId", projectId).eq("visibility", range.visibility);
          const owned = range.owner === "caller" ? scoped.eq("createdBy", userId) : scoped;
          return contentType ? owned.eq("contentType", contentType) : owned;
        })
        .take(SEARCH_LIMIT_PER_RANGE);
      // The search index can't exclude an owner, so "others" drops the caller's own.
      return range.owner === "others" ? matches.filter((artifact) => artifact.createdBy !== userId) : matches;
    })
  );
  return pages.flat();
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
    visibility?: ArtifactVisibility;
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

/** A visibility switch only: who can see it changes, not what it says, so "Last updated" stays put. Private drops the pin. */
export async function setArtifactVisibility(ctx: MutationCtx, artifactId: Id<"artifacts">, visibility: ArtifactVisibility): Promise<void> {
  await ctx.db.patch("artifacts", artifactId, { visibility });
  if (visibility === "private") await deleteArtifactPin(ctx, artifactId);
}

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
  if (patch.name !== undefined) await renameArtifactPin(ctx, artifact._id, patch.name);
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

/** Delete an artifact, cascading its content, comments (roots and replies), pin and live doc. */
export async function deleteArtifact(ctx: MutationCtx, artifact: Doc<"artifacts">): Promise<void> {
  await deleteArtifactPin(ctx, artifact._id);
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
 * Moves an artifact to a task, or to its project with no task: project artifacts store `visibility` and a name
 * sort key. Comments' denormalized `taskId` follows (docs/specs/project-artifacts.md#artifactcomments-changed).
 */
export async function moveArtifact(
  ctx: MutationCtx,
  artifact: Doc<"artifacts">,
  taskId: Id<"tasks"> | undefined,
  fileName: string,
  userId: Id<"users">,
  attribution?: Attribution
): Promise<void> {
  await ctx.db.patch("artifacts", artifact._id, {
    taskId,
    visibility: taskId ? undefined : "team",
    // Task artifacts from before OS-2860 have none, and the project's Name sort reads it.
    nameSortKey: toArtifactNameSortKey(artifact.name),
    fileName,
    updatedBy: userId,
    updatedAttribution: attribution,
    updatedAt: Date.now(),
  });
  for (const comment of await listAllArtifactCommentsByArtifact(ctx, artifact._id)) {
    await ctx.db.patch("artifactComments", comment._id, { taskId });
  }
  // Only project artifacts are pinned (docs/specs/project-artifacts.md#pins).
  if (taskId) await deleteArtifactPin(ctx, artifact._id);
}
