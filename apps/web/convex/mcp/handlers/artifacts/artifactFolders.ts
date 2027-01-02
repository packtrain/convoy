import { api } from "../../../_generated/api";
import type { Id } from "../../../_generated/dataModel";
import { errors } from "../../../artifacts/errors";
import type { ArtifactFolder } from "../../../artifacts/lib/validators";
import { ARTIFACT_BATCH_MAX } from "../../../lib/constants";
import { should, throwInvalidParams } from "../../lib/should";
import type { ToolHandler, ToolHandlerContext } from "../context";

/** An artifact's or a folder's `visibility` argument. */
export const VISIBILITIES = ["private", "team"] as const;

/** The list queries answer a missing folder with nothing, which an agent would read as an empty one. */
export async function requireListedFolder({ ctx, apiKey }: Pick<ToolHandlerContext, "ctx" | "apiKey">, projectId: Id<"projects">, folderId: Id<"artifactFolders">) {
  const path = await ctx.runQuery(api.artifacts.artifactFolders.getPath, { projectId, folderId, apiKey });
  if (!path) throwInvalidParams(errors.ARTIFACT_FOLDER_NOT_FOUND);
}

/** Only what an agent acts on. */
const toListedFolder = ({ _id, name, parentId, visibility, color }: ArtifactFolder) => ({ _id, name, parentId, visibility, color });

export const handleListArtifactFolders: ToolHandler = async ({ ctx, apiKey, args, getProjectId }) => {
  const parentId = should.beOptionalId<"artifactFolders">(args, "parentId");
  // Blank is no search.
  const search = should.beOptionalString(args, "search")?.trim() || undefined;
  if (search !== undefined && parentId !== undefined) throwInvalidParams("Pass parentId or search, not both: a search covers every folder");
  const projectId = await getProjectId();
  if (search !== undefined) {
    const found = await ctx.runQuery(api.artifacts.artifactFolders.search, { projectId, search, apiKey });
    return found.map((folder) => ({ ...toListedFolder(folder), path: folder.path.map(({ name }) => name) }));
  }
  if (parentId !== undefined) await requireListedFolder({ ctx, apiKey }, projectId, parentId);
  const folders = await ctx.runQuery(api.artifacts.artifactFolders.list, { projectId, ...(parentId !== undefined && { parentId }), apiKey });
  return folders.map(toListedFolder);
};

export const handleCreateArtifactFolder: ToolHandler = async ({ ctx, apiKey, args, getProjectId }) => {
  const name = should.beTrimmedString(args, "name");
  const parentId = should.beOptionalId<"artifactFolders">(args, "parentId");
  const visibility = should.beOptionalEnum(args, "visibility", VISIBILITIES);
  const color = should.beOptionalString(args, "color");
  const folderId = await ctx.runMutation(api.artifacts.artifactFolders.create, {
    projectId: await getProjectId(),
    name,
    ...(parentId !== undefined && { parentId }),
    ...(visibility !== undefined && { visibility }),
    ...(color !== undefined && { color }),
    apiKey,
  });
  return { folderId };
};

export const handleUpdateArtifactFolder: ToolHandler = async ({ ctx, apiKey, args }) => {
  const folderId = should.beId<"artifactFolders">(args, "folderId");
  const name = should.beOptionalString(args, "name");
  const color = should.beNullableString(args, "color");
  if (name === undefined && color === undefined) throwInvalidParams("Pass name or color");
  return ctx.runMutation(api.artifacts.artifactFolders.update, {
    folderId,
    ...(name !== undefined && { name }),
    ...(color !== undefined && { color }),
    apiKey,
  });
};

const beFolders = (args: Record<string, unknown>) => should.beIdOrIds<"artifactFolders">(args, "folderId", "folderIds", ARTIFACT_BATCH_MAX);
const toItems = (ids: Id<"artifactFolders">[]) => ids.map((id) => ({ kind: "folder" as const, id }));

export const handleMoveArtifactFolder: ToolHandler = async ({ ctx, apiKey, args }) => {
  const folders = beFolders(args);
  const parentId = should.beNullableId<"artifactFolders">(args, "parentId");
  // Null is the root, so a forgotten parentId must not mean it.
  if (parentId === undefined) throwInvalidParams("parentId is required: a folder ID, or null for the root");
  if ("id" in folders) return ctx.runMutation(api.artifacts.artifactFolders.move, { folderId: folders.id, parentId, apiKey });
  return ctx.runMutation(api.artifacts.batch.move, { items: toItems(folders.ids), taskId: null, folderId: parentId, apiKey });
};

export const handleDeleteArtifactFolder: ToolHandler = async ({ ctx, apiKey, args }) => {
  const folders = beFolders(args);
  if ("id" in folders) return ctx.runMutation(api.artifacts.artifactFolders.remove, { folderId: folders.id, apiKey });
  return ctx.runMutation(api.artifacts.batch.remove, { items: toItems(folders.ids), apiKey });
};
