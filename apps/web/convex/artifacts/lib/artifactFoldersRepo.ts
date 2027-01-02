import { mergedStream, stream } from "convex-helpers/server/stream";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import schema from "../../schema";
import { isArtifactVisibleTo, toArtifactNameSortKey } from "./artifactsRepo";
import type { ArtifactVisibility } from "./validators";

type Ctx = QueryCtx | MutationCtx;

/** Null for a string that is no folder ID, so a bad link reads as not found. */
export function normalizeArtifactFolderId(ctx: Ctx, id: string): Id<"artifactFolders"> | null {
  return ctx.db.normalizeId("artifactFolders", id);
}

/** Null for a missing folder and for another member's private one. */
export async function getVisibleArtifactFolderById(ctx: Ctx, folderId: Id<"artifactFolders">, userId: Id<"users">): Promise<Doc<"artifactFolders"> | null> {
  const folder = await ctx.db.get("artifactFolders", folderId);
  return folder && isArtifactVisibleTo(folder, userId) ? folder : null;
}

export async function getArtifactFoldersByIds(ctx: Ctx, folderIds: Id<"artifactFolders">[]): Promise<(Doc<"artifactFolders"> | null)[]> {
  return Promise.all(folderIds.map((folderId) => ctx.db.get("artifactFolders", folderId)));
}

/** The team folders directly in `parentId` (the root without one), by name. */
export async function listTeamArtifactFolders(
  ctx: Ctx,
  projectId: Id<"projects">,
  parentId: Id<"artifactFolders"> | undefined,
  limit: number
): Promise<Doc<"artifactFolders">[]> {
  return ctx.db
    .query("artifactFolders")
    .withIndex("by_project_parent_visibility_nameSortKey", (q) => q.eq("projectId", projectId).eq("parentId", parentId).eq("visibility", "team"))
    .take(limit);
}

/** The user's own private folders directly in `parentId` (the root without one), by name. */
export async function listPrivateArtifactFolders(
  ctx: Ctx,
  projectId: Id<"projects">,
  parentId: Id<"artifactFolders"> | undefined,
  userId: Id<"users">,
  limit: number
): Promise<Doc<"artifactFolders">[]> {
  return ctx.db
    .query("artifactFolders")
    .withIndex("by_project_parent_createdBy_visibility_nameSortKey", (q) =>
      q.eq("projectId", projectId).eq("parentId", parentId).eq("createdBy", userId).eq("visibility", "private")
    )
    .take(limit);
}

/** What both lists above hold, as one list by name. */
export async function listVisibleArtifactFolders(
  ctx: Ctx,
  projectId: Id<"projects">,
  parentId: Id<"artifactFolders"> | undefined,
  userId: Id<"users">,
  limit: number
): Promise<Doc<"artifactFolders">[]> {
  const folders = () => stream(ctx.db, schema).query("artifactFolders");
  return mergedStream(
    [
      folders().withIndex("by_project_parent_visibility_nameSortKey", (q) => q.eq("projectId", projectId).eq("parentId", parentId).eq("visibility", "team")),
      folders().withIndex("by_project_parent_createdBy_visibility_nameSortKey", (q) =>
        q.eq("projectId", projectId).eq("parentId", parentId).eq("createdBy", userId).eq("visibility", "private")
      ),
    ],
    ["nameSortKey", "_creationTime", "_id"]
  ).take(limit);
}

type FolderReader = (folderId: Id<"artifactFolders">) => Promise<Doc<"artifactFolders"> | null>;
export type FolderReads = Map<Id<"artifactFolders">, Promise<Doc<"artifactFolders"> | null>>;

/** Reads each folder once. Whoever moves one in between puts its new row in `reads`. */
export function cachedFolderReader(ctx: Ctx, reads: FolderReads): FolderReader {
  return (folderId) => {
    const known = reads.get(folderId) ?? ctx.db.get("artifactFolders", folderId);
    reads.set(folderId, known);
    return known;
  };
}

/** The folder and the ones above it, from the root down: one read per level. */
export async function listArtifactFolderPath(
  ctx: Ctx,
  folder: Doc<"artifactFolders">,
  read: FolderReader = (folderId) => ctx.db.get("artifactFolders", folderId)
): Promise<Doc<"artifactFolders">[]> {
  const path = [folder];
  for (let parentId = folder.parentId; parentId; parentId = path[0].parentId) {
    const parent = await read(parentId);
    if (!parent) break;
    path.unshift(parent);
  }
  return path;
}

const SEARCH_LIMIT_PER_VISIBILITY = 25;

/**
 * The best name matches anywhere in the project, the user's private folders first, each with the folders above it from the root down.
 * A folder above several of them is read once (docs/specs/project-artifacts.md#searching-folders).
 */
export async function searchArtifactFolders(
  ctx: Ctx,
  projectId: Id<"projects">,
  search: string,
  userId: Id<"users">
): Promise<{ folder: Doc<"artifactFolders">; above: Doc<"artifactFolders">[] }[]> {
  const matching = (visibility: ArtifactVisibility) =>
    ctx.db
      .query("artifactFolders")
      .withSearchIndex("search_name", (q) => {
        const scoped = q.search("name", search).eq("projectId", projectId).eq("visibility", visibility);
        return visibility === "private" ? scoped.eq("createdBy", userId) : scoped;
      })
      .take(SEARCH_LIMIT_PER_VISIBILITY);
  const folders = (await Promise.all([matching("private"), matching("team")])).flat();
  const read = cachedFolderReader(ctx, new Map(folders.map((folder) => [folder._id, Promise.resolve(folder)])));
  return Promise.all(folders.map(async (folder) => ({ folder, above: (await listArtifactFolderPath(ctx, folder, read)).slice(0, -1) })));
}

/** The private artifacts in a folder that holds nothing else. Null when it holds a folder, a team artifact, or more than `limit`. */
export async function listPrivateArtifactsOnlyIn(ctx: Ctx, { _id, projectId }: Doc<"artifactFolders">, limit: number): Promise<Doc<"artifacts">[] | null> {
  const inFolder = () => ctx.db.query("artifacts").withIndex("by_project_folder_visibility_updatedAt", (q) => q.eq("projectId", projectId).eq("folderId", _id));
  // "team" sorts last, so one row settles the usual full folder without reading the rest.
  const [folder, last] = await Promise.all([
    ctx.db
      .query("artifactFolders")
      .withIndex("by_project_parent_visibility_nameSortKey", (q) => q.eq("projectId", projectId).eq("parentId", _id))
      .first(),
    inFolder().order("desc").first(),
  ]);
  if (folder || (last && last.visibility !== "private")) return null;
  const artifacts = last ? await inFolder().take(limit + 1) : [];
  return artifacts.length > limit ? null : artifacts;
}

export async function insertArtifactFolder(
  ctx: MutationCtx,
  folder: { projectId: Id<"projects">; parentId?: Id<"artifactFolders">; visibility: ArtifactVisibility; name: string; color?: string },
  userId: Id<"users">
): Promise<Id<"artifactFolders">> {
  const now = Date.now();
  return ctx.db.insert("artifactFolders", {
    ...folder,
    nameSortKey: toArtifactNameSortKey(folder.name),
    createdBy: userId,
    updatedBy: userId,
    createdAt: now,
    updatedAt: now,
  });
}

export type ArtifactFolderPatch = { name?: string; color?: string };

export async function updateArtifactFolder(ctx: MutationCtx, folderId: Id<"artifactFolders">, patch: ArtifactFolderPatch, userId: Id<"users">): Promise<void> {
  await ctx.db.patch("artifactFolders", folderId, {
    ...patch,
    ...(patch.name !== undefined && { nameSortKey: toArtifactNameSortKey(patch.name) }),
    updatedBy: userId,
    updatedAt: Date.now(),
  });
}

/** Only its parent changes: what it holds points at the folder itself. */
export async function moveArtifactFolder(ctx: MutationCtx, folderId: Id<"artifactFolders">, parentId: Id<"artifactFolders"> | undefined, userId: Id<"users">): Promise<void> {
  await ctx.db.patch("artifactFolders", folderId, { parentId, updatedBy: userId, updatedAt: Date.now() });
}

/** Deletes the folder and moves the `artifacts` left in it to the root. */
export async function deleteArtifactFolder(ctx: MutationCtx, folderId: Id<"artifactFolders">, artifacts: Doc<"artifacts">[]): Promise<void> {
  for (const artifact of artifacts) await ctx.db.patch("artifacts", artifact._id, { folderId: undefined });
  await ctx.db.delete("artifactFolders", folderId);
}
