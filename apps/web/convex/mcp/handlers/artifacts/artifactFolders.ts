import { api } from "../../../_generated/api";
import type { Id } from "../../../_generated/dataModel";
import { errors } from "../../../artifacts/errors";
import { should, throwInvalidParams } from "../../lib/should";
import type { ToolHandler, ToolHandlerContext } from "../context";

/** An artifact's or a folder's `visibility` argument. */
export const VISIBILITIES = ["private", "team"] as const;

/** The list queries answer a missing folder with nothing, which an agent would read as an empty one. */
export async function requireListedFolder({ ctx, apiKey }: Pick<ToolHandlerContext, "ctx" | "apiKey">, projectId: Id<"projects">, folderId: Id<"artifactFolders">) {
  const path = await ctx.runQuery(api.artifacts.artifactFolders.getPath, { projectId, folderId, apiKey });
  if (!path) throwInvalidParams(errors.ARTIFACT_FOLDER_NOT_FOUND);
}

export const handleListArtifactFolders: ToolHandler = async ({ ctx, apiKey, args, getProjectId }) => {
  const parentId = should.beOptionalId<"artifactFolders">(args, "parentId");
  const projectId = await getProjectId();
  if (parentId !== undefined) await requireListedFolder({ ctx, apiKey }, projectId, parentId);
  const folders = await ctx.runQuery(api.artifacts.artifactFolders.list, { projectId, ...(parentId !== undefined && { parentId }), apiKey });
  return folders.map((folder) => ({ _id: folder._id, name: folder.name, parentId: folder.parentId, visibility: folder.visibility, color: folder.color }));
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

export const handleMoveArtifactFolder: ToolHandler = async ({ ctx, apiKey, args }) => {
  const folderId = should.beId<"artifactFolders">(args, "folderId");
  const parentId = should.beNullableId<"artifactFolders">(args, "parentId");
  // Null is the root, so a forgotten parentId must not mean it.
  if (parentId === undefined) throwInvalidParams("parentId is required: a folder ID, or null for the root");
  return ctx.runMutation(api.artifacts.artifactFolders.move, { folderId, parentId, apiKey });
};

export const handleDeleteArtifactFolder: ToolHandler = async ({ ctx, apiKey, args }) =>
  ctx.runMutation(api.artifacts.artifactFolders.remove, { folderId: should.beId<"artifactFolders">(args, "folderId"), apiKey });
