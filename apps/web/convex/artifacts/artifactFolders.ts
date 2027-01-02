import { v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { getAuthenticatedAccess, getOptionalAuthenticatedAccess } from "../lib/access/auth";
import { hasProjectAccess, requireAuthorizedProject } from "../lib/access/permissions";
import { ensure } from "../lib/shared/ensure";
import { buildPatch, clearable, mapDefined } from "../lib/shared/patch";
import { ProjectPermission } from "../../lib/authz/permissions";
import { errors } from "./errors";
import {
  getVisibleArtifactFolderById,
  insertArtifactFolder,
  listArtifactFolderPath,
  listVisibleArtifactFolders,
  normalizeArtifactFolderId,
  searchArtifactFolders,
  updateArtifactFolder,
  type ArtifactFolderPatch,
} from "./lib/artifactFoldersRepo";
import { MAX_FOLDERS_PER_PARENT, moveFolderTo, removeFolder, requireRoomForFolder } from "./lib/lifecycle";
import { normalizeArtifactFolderName, normalizeArtifactSearch, validateArtifactFolderColor } from "./lib/normalize";
import { requireArtifactFolderIn, requireWritableArtifactFolder } from "./lib/permissions";
import {
  artifactFolderRefValidator,
  artifactFolderValidator,
  artifactVisibilityValidator,
  foundArtifactFolderValidator,
  toArtifactFolder,
  toArtifactFolderRef,
} from "./lib/validators";

// Folders of project artifacts (docs/specs/project-artifacts.md#folders).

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

/** The folders in the whole project whose name matches, for the page, the move picker, the CLI and MCP. Matches words as the file search does. */
export const search = query({
  args: { projectId: v.id("projects"), search: v.string(), apiKey: v.optional(v.string()) },
  returns: v.array(foundArtifactFolderValidator),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    if (!auth || !(await hasProjectAccess(ctx, auth.principal, args.projectId, ProjectPermission.TASK_VIEW))) return [];
    const terms = normalizeArtifactSearch(args.search);
    if (!terms) return [];
    const found = await searchArtifactFolders(ctx, args.projectId, terms, auth.user._id);
    return found.map(({ folder, above }) => ({ ...toArtifactFolder(folder), path: above.map(toArtifactFolderRef) }));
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
    const caller = await getAuthenticatedAccess(ctx, args.apiKey);
    await moveFolderTo(ctx, caller, args.folderId, args);
    return null;
  },
});

/** Deletes an empty folder. A member's hidden private artifact counts; a departed member's moves to the root instead. */
export const remove = mutation({
  args: { folderId: v.id("artifactFolders"), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await removeFolder(ctx, await getAuthenticatedAccess(ctx, args.apiKey), args.folderId);
    return null;
  },
});
