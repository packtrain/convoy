import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { deleteSyncedDoc, readSyncedDoc } from "../../lib/collaboration/sync";
import { artifactContentCodec } from "../../lib/contracts/taskDescription";
import type { Attribution } from "../../lib/contracts/attribution";
import { listAllArtifactCommentsByArtifact, listArtifactCommentsByArtifact } from "./artifactComments/artifactCommentsRepo";
import { deleteArtifactPin, renameArtifactPin } from "./artifactPinsRepo";
import {
  deleteArtifactVersionsBatch,
  getLatestArtifactVersion,
  insertArtifactVersion,
  readClosedVersionContent,
  recordArtifactVersion,
} from "./artifactVersionsRepo";
import {
  canHaveLiveDoc,
  type ArtifactListSort,
  type ArtifactOwnerFilter,
  type ArtifactVersionReason,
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

/** A private artifact or folder exists only for its owner and the owner's agents (docs/specs/project-artifacts.md#permissions). */
export function isArtifactVisibleTo(item: Pick<Doc<"artifacts">, "visibility" | "createdBy">, userId: Id<"users">): boolean {
  return item.visibility !== "private" || item.createdBy === userId;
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

// The whole project sorts by `updatedAt` only; the other sorts need a folder.
const LIST_INDEX = "by_project_and_visibility_and_updatedAt";
const OWNER_LIST_INDEX = "by_project_and_createdBy_and_visibility_and_updatedAt";

const FOLDER_LIST_INDEX = {
  updatedAt: "by_project_folder_visibility_updatedAt",
  createdAt: "by_project_folder_visibility_createdAt",
  name: "by_project_folder_visibility_nameSortKey",
} as const satisfies Record<ArtifactListSort, string>;

const FOLDER_OWNER_LIST_INDEX = {
  updatedAt: "by_project_folder_createdBy_visibility_updatedAt",
  createdAt: "by_project_folder_createdBy_visibility_createdAt",
  name: "by_project_folder_createdBy_visibility_nameSortKey",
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
  /** Only the folder's own artifacts; null is the root, undefined the whole project. A search ignores it. */
  folderId?: Id<"artifactFolders"> | null;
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
  const { projectId, userId, contentType } = args;
  // Pages opened before folders shipped still ask for the other sorts without one.
  const sort = args.folderId === undefined ? "updatedAt" : args.sort;
  const order = sort === "name" ? "asc" : "desc";
  const streams = ranges.map(({ owner, visibility }) => {
    const query = stream(ctx.db, schema).query("artifacts");
    if (args.folderId === undefined) {
      return owner === "caller"
        ? query.withIndex(OWNER_LIST_INDEX, (q) => q.eq("projectId", projectId).eq("createdBy", userId).eq("visibility", visibility)).order(order)
        : query.withIndex(LIST_INDEX, (q) => q.eq("projectId", projectId).eq("visibility", visibility)).order(order);
    }
    // The root's artifacts store no folder.
    const folderId = args.folderId ?? undefined;
    return owner === "caller"
      ? query
          .withIndex(FOLDER_OWNER_LIST_INDEX[sort], (q) =>
            q.eq("projectId", projectId).eq("folderId", folderId).eq("createdBy", userId).eq("visibility", visibility)
          )
          .order(order)
      : query
          .withIndex(FOLDER_LIST_INDEX[sort], (q) => q.eq("projectId", projectId).eq("folderId", folderId).eq("visibility", visibility))
          .order(order);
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
 * Whether a stored body and the live doc's Markdown are the same doc. The live doc spells Markdown its own way
 * (`* a` reads back as `- a`), so on a match the stored spelling stays.
 */
export function sameArtifactMarkdown(artifact: Doc<"artifacts">, stored: string, live: string): boolean {
  if (stored === live) return true;
  if (!canHaveLiveDoc(artifact)) return false;
  const codec = artifactContentCodec();
  return codec.serialize(codec.parse(stored)) === live;
}

/**
 * Writes the read copy of the content, and a Markdown artifact's derived preview, without stamping an editor.
 * Returns the read copy it replaced.
 */
async function patchArtifactContentCopy(ctx: MutationCtx, artifact: Doc<"artifacts">, content: string): Promise<string> {
  const row = await getContentRow(ctx, artifact._id);
  if (row) await ctx.db.patch("artifactContents", row._id, { content });
  else await ctx.db.insert("artifactContents", { artifactId: artifact._id, content });
  if (canHaveLiveDoc(artifact)) {
    const preview = deriveMarkdownPreview(content);
    if (preview !== artifact.preview) await ctx.db.patch("artifacts", artifact._id, { preview });
  }
  return row?.content ?? "";
}

/**
 * A snapshot the server caught up on `open`: typing whose own snapshot never came. Stamps no editor, but versions
 * like a person's save, so a later write can't fold it into the version before it.
 */
export async function catchUpArtifactContent(ctx: MutationCtx, artifact: Doc<"artifacts">, content: string, userId: Id<"users">): Promise<void> {
  if (sameArtifactMarkdown(artifact, await readArtifactContent(ctx, artifact), content)) return;
  const readCopy = await patchArtifactContentCopy(ctx, artifact, content);
  const names = { previousName: artifact.name, name: artifact.name };
  await recordArtifactVersion(ctx, artifact, { userId, reason: "edit", previousContent: readCopy, readCopy, ...names });
}

export const toArtifactNameSortKey = (name: string) => name.toLowerCase();

/** `<slug>.<ext>` from the name; not unique (docs/specs/task-artifacts.md#naming-rules). */
export function toArtifactFileName(name: string, contentType: TaskArtifactContentType): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${slug || "artifact"}.${ARTIFACT_FILE_EXTENSIONS[contentType]}`;
}

/** Insert an artifact, stamping `createdBy`/`updatedBy`/`createdAt`/`updatedAt`. */
export async function insertArtifact(
  ctx: MutationCtx,
  { content, preview, ...props }: {
    projectId: Id<"projects">;
    taskId?: Id<"tasks">;
    folderId?: Id<"artifactFolders">;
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
  attribution: Attribution | undefined,
  reason: ArtifactVersionReason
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
  await insertArtifactVersion(ctx, { artifactId, name: props.name, createdBy: userId, attribution, reason, createdAt: now });
  return artifactId;
}

export type TaskArtifactPatch = {
  name?: string;
  fileName?: string;
  /** Non-Markdown only; Markdown derives it from the content in `patchArtifactContentCopy`. */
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


/** A content write: the new content, the content it replaces (the live doc's, when there is one), and why. */
export type ArtifactContentChange = { content: string; previousContent: string; reason: ArtifactVersionReason };

/** Patch an artifact, stamping `updatedBy`/`updatedAt`. A content change records a version; one that changes nothing doesn't. */
export async function updateArtifact(
  ctx: MutationCtx,
  artifact: Doc<"artifacts">,
  { preview, ...patch }: TaskArtifactPatch,
  userId: Id<"users">,
  attribution: Attribution | undefined,
  change?: ArtifactContentChange
): Promise<void> {
  // The copy write derives a Markdown preview; a non-Markdown one comes from the writer or stays.
  // An unchanged write leaves the read copy alone too: pending typing reaches it with its own save.
  if (change && change.content !== change.previousContent) {
    const readCopy = await patchArtifactContentCopy(ctx, artifact, change.content);
    const typed = !sameArtifactMarkdown(artifact, readCopy, change.previousContent);
    const previousContent = typed ? change.previousContent : readCopy;
    const names = { previousName: artifact.name, name: patch.name ?? artifact.name };
    await recordArtifactVersion(ctx, artifact, { userId, attribution, reason: change.reason, previousContent, readCopy, ...names });
  }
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

/** A version's name and content: the artifact's own for the newest, the stored ones for any other. Null without a body. */
export async function readArtifactVersion(ctx: Ctx, artifact: Doc<"artifacts">, version: Doc<"artifactVersions">) {
  const latest = await getLatestArtifactVersion(ctx, artifact._id);
  if (latest?._id === version._id) return { name: artifact.name, content: await readArtifactMarkdown(ctx, artifact) };
  const content = await readClosedVersionContent(ctx, version._id);
  return content === null ? null : { name: version.name, content };
}

/** Deletes an artifact and its pin. The rest follows in scheduled runs: together with other artifacts' it can't fit one transaction's reads. */
export async function deleteArtifact(ctx: MutationCtx, artifact: Doc<"artifacts">): Promise<void> {
  await deleteArtifactPin(ctx, artifact._id);
  await ctx.db.delete("artifacts", artifact._id);
  await scheduleArtifactRestDelete(ctx, artifact._id);
}

export async function scheduleArtifactRestDelete(ctx: MutationCtx, artifactId: Id<"artifacts">): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.artifacts.artifacts.deleteArtifactVersions, { artifactId });
}

// Comments and version bodies can each be near 1 MB, and a delete may count as a read too: 4 stay well under the 16 MiB limit.
const REST_DELETE_BATCH_SIZE = 4;

/** Deletes one kind of what a deleted artifact left per run: comments, then versions, then its live doc and content. True when nothing is left. */
export async function deleteArtifactRestBatch(ctx: MutationCtx, artifactId: Id<"artifacts">): Promise<boolean> {
  const comments = await listArtifactCommentsByArtifact(ctx, artifactId, REST_DELETE_BATCH_SIZE);
  for (const comment of comments) await ctx.db.delete("artifactComments", comment._id);
  if (comments.length > 0 || (await deleteArtifactVersionsBatch(ctx, artifactId, REST_DELETE_BATCH_SIZE)) > 0) return false;
  // An artifact that never had a live doc can still have a presence room.
  await deleteSyncedDoc(ctx, artifactId);
  const content = await getContentRow(ctx, artifactId);
  if (content) await ctx.db.delete("artifactContents", content._id);
  return true;
}

/**
 * Files a project artifact in a folder, or at the root. Not an edit, so its time and editor stay
 * (docs/specs/project-artifacts.md#moving-within-the-project). A private folder makes it private; no other place changes that.
 */
export async function setArtifactFolder(ctx: MutationCtx, artifactId: Id<"artifacts">, folder: Doc<"artifactFolders"> | null): Promise<void> {
  await ctx.db.patch("artifacts", artifactId, { folderId: folder?._id });
  if (folder?.visibility === "private") await setArtifactVisibility(ctx, artifactId, "private");
}

/**
 * Moves an artifact to a task, or to its project (in `folder`, or at the root) with no task: project artifacts store `visibility`, the
 * folder's or Team, and a name sort key. Comments' denormalized `taskId` follows (docs/specs/project-artifacts.md#artifactcomments-changed).
 */
export async function moveArtifact(
  ctx: MutationCtx,
  artifact: Doc<"artifacts">,
  { taskId, folder }: { taskId?: Id<"tasks">; folder: Doc<"artifactFolders"> | null },
  userId: Id<"users">,
  attribution?: Attribution
): Promise<void> {
  await ctx.db.patch("artifacts", artifact._id, {
    taskId,
    folderId: folder?._id,
    visibility: taskId ? undefined : (folder?.visibility ?? "team"),
    // Task artifacts from before OS-2860 have none, and the project's Name sort reads it.
    nameSortKey: toArtifactNameSortKey(artifact.name),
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
