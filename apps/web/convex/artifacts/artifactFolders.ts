import { v } from "convex/values";
import { mutation, query, type MutationCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { getAuthenticatedAccess, getOptionalAuthenticatedAccess } from "../lib/access/auth";
import { hasProjectAccess, requireAuthorizedProject } from "../lib/access/permissions";
import { ensure } from "../lib/shared/ensure";
import { buildPatch, clearable, mapDefined } from "../lib/shared/patch";
import { ProjectPermission } from "../../lib/authz/permissions";
import { errors } from "./errors";
import {
  deleteArtifactFolder,
  getVisibleArtifactFolderById,
  insertArtifactFolder,
  listArtifactFolderPath,
  listPrivateArtifactFolders,
  listPrivateArtifactsOnlyIn,
  listTeamArtifactFolders,
  listVisibleArtifactFolders,
  moveArtifactFolder,
  normalizeArtifactFolderId,
  updateArtifactFolder,
  type ArtifactFolderPatch,
} from "./lib/artifactFoldersRepo";
import { normalizeArtifactFolderName, validateArtifactFolderColor } from "./lib/normalize";
import { requireArtifactFolderIn, requireWritableArtifactFolder } from "./lib/permissions";
import {
  artifactFolderRefValidator,
  artifactFolderValidator,
  artifactVisibilityValidator,
  toArtifactFolder,
  toArtifactFolderRef,
  type ArtifactVisibility,
} from "./lib/validators";

// Folders of project artifacts (docs/specs/project-artifacts.md#folders).

// Per visibility and owner, so a teammate's hidden private folders never count against anyone else.
const MAX_FOLDERS_PER_PARENT = 200;
// ponytail: a folder with more files of departed members stays undeletable; batch the move if that happens.
const MAX_ABANDONED_ARTIFACTS = 200;

/** The team's folders and the caller's private ones directly in `parentId` (the root without one), by name. Empty without access or for a bad ID. */
export const list = query({
  args: { projectId: v.id("projects"), parentId: v.optional(v.string()), apiKey: v.optional(v.string()) },
  returns: v.array(artifactFolderValidator),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    if (!auth || !(await hasProjectAccess(ctx, auth.principal, args.projectId, ProjectPermission.TASK_VIEW))) return [];
    const parentId = args.parentId === undefined ? undefined : normalizeArtifactFolderId(ctx, args.parentId);
    if (parentId === null) return [];
    // The limit is per visibility, so a full place holds twice that.
    return (await listVisibleArtifactFolders(ctx, args.projectId, parentId, auth.user._id, 2 * MAX_FOLDERS_PER_PARENT)).map(toArtifactFolder);
  },
});

/** The folder's breadcrumb, from the root down to itself. Null when the project has no such folder the caller can see. */
export const getPath = query({
  args: { projectId: v.id("projects"), folderId: v.string(), apiKey: v.optional(v.string()) },
  returns: v.union(v.array(artifactFolderRefValidator), v.null()),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    if (!auth || !(await hasProjectAccess(ctx, auth.principal, args.projectId, ProjectPermission.TASK_VIEW))) return null;
    const folderId = normalizeArtifactFolderId(ctx, args.folderId);
    const folder = folderId && (await getVisibleArtifactFolderById(ctx, folderId, auth.user._id));
    if (!folder || folder.projectId !== args.projectId) return null;
    return (await listArtifactFolderPath(ctx, folder)).map(toArtifactFolderRef);
  },
});

async function requireRoomForFolder(
  ctx: MutationCtx,
  { projectId, parentId, visibility, userId }: { projectId: Id<"projects">; parentId?: Id<"artifactFolders">; visibility: ArtifactVisibility; userId: Id<"users"> }
): Promise<void> {
  const siblings =
    visibility === "team"
      ? await listTeamArtifactFolders(ctx, projectId, parentId, MAX_FOLDERS_PER_PARENT)
      : await listPrivateArtifactFolders(ctx, projectId, parentId, userId, MAX_FOLDERS_PER_PARENT);
  ensure(siblings.length < MAX_FOLDERS_PER_PARENT).isTrue(errors.artifactFolderLimit(MAX_FOLDERS_PER_PARENT));
}

/** Creates a folder in `parentId`, or at the root. Names can repeat. */
export const create = mutation({
  args: {
    projectId: v.id("projects"),
    parentId: v.optional(v.id("artifactFolders")),
    name: v.string(),
    color: v.optional(v.string()),
    /** Default: the parent's, or `team` at the root. Another one than the parent's is rejected. */
    visibility: v.optional(artifactVisibilityValidator),
    apiKey: v.optional(v.string()),
  },
  returns: v.id("artifactFolders"),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    await requireAuthorizedProject(ctx, principal, args.projectId, ProjectPermission.TASK_UPDATE);
    const parent = args.parentId ? await requireArtifactFolderIn(ctx, args.projectId, args.parentId, user._id) : null;
    const name = normalizeArtifactFolderName(args.name);
    const color = mapDefined(args.color, validateArtifactFolderColor);
    const visibility = args.visibility ?? parent?.visibility ?? "team";
    if (parent) ensure(visibility).eq(parent.visibility, errors.ARTIFACT_FOLDER_VISIBILITY);
    const place = { projectId: args.projectId, parentId: args.parentId, visibility };
    await requireRoomForFolder(ctx, { ...place, userId: user._id });
    return insertArtifactFolder(ctx, { ...place, name, color }, user._id);
  },
});

/** Renames and/or recolors a folder; `color: null` clears it. */
export const update = mutation({
  args: {
    folderId: v.id("artifactFolders"),
    name: v.optional(v.string()),
    color: v.optional(v.union(v.string(), v.null())),
    apiKey: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, folder } = await requireWritableArtifactFolder(ctx, args.folderId, args.apiKey);
    const patch = buildPatch<ArtifactFolderPatch>({
      name: mapDefined(args.name, normalizeArtifactFolderName),
      color: clearable(args.color, validateArtifactFolderColor),
    });
    if (Object.keys(patch).length > 0) await updateArtifactFolder(ctx, folder._id, patch, user._id);
    return null;
  },
});

/** Moves a folder, with everything in it, into `parentId` of the same visibility or to the root (null) (docs/specs/project-artifacts.md#moving-within-the-project). */
export const move = mutation({
  args: {
    folderId: v.id("artifactFolders"),
    parentId: v.union(v.id("artifactFolders"), v.null()),
    /** The parent (null: the root) the caller saw it in; a move since then is rejected. */
    expectedParentId: v.optional(v.union(v.id("artifactFolders"), v.null())),
    apiKey: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, folder } = await requireWritableArtifactFolder(ctx, args.folderId, args.apiKey);
    const from = folder.parentId ?? null;
    if (args.expectedParentId !== undefined) ensure(from).eq(args.expectedParentId, errors.ARTIFACT_FOLDER_MOVED);
    if (from === args.parentId) return null;
    const parent = args.parentId ? await requireArtifactFolderIn(ctx, folder.projectId, args.parentId, user._id) : null;
    if (parent) ensure(parent.visibility).eq(folder.visibility, errors.ARTIFACT_FOLDER_VISIBILITY);
    const path = parent ? await listArtifactFolderPath(ctx, parent) : [];
    ensure(path.some((above) => above._id === folder._id)).isFalse(errors.ARTIFACT_FOLDER_INTO_ITSELF);
    await requireRoomForFolder(ctx, { projectId: folder.projectId, parentId: parent?._id, visibility: folder.visibility, userId: user._id });
    await moveArtifactFolder(ctx, folder._id, parent?._id, user._id);
    return null;
  },
});

/** Deletes an empty folder. A member's hidden private artifact counts; a departed member's moves to the root instead. */
export const remove = mutation({
  args: { folderId: v.id("artifactFolders"), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { folder, project } = await requireWritableArtifactFolder(ctx, args.folderId, args.apiKey);
    const artifacts = await ensure(listPrivateArtifactsOnlyIn(ctx, folder, MAX_ABANDONED_ARTIFACTS)).notNull(errors.ARTIFACT_FOLDER_NOT_EMPTY);
    const owners = [...new Set(artifacts.map((artifact) => artifact.createdBy))];
    const stillHere = await Promise.all(owners.map((owner) => hasProjectAccess(ctx, owner, project, ProjectPermission.TASK_VIEW)));
    ensure(stillHere.includes(true)).isFalse(errors.ARTIFACT_FOLDER_NOT_EMPTY);
    await deleteArtifactFolder(ctx, folder._id, artifacts);
    return null;
  },
});
