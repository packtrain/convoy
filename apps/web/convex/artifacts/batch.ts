import { ConvexError, v } from "convex/values";
import { ProjectPermission } from "../../lib/authz/permissions";
import type { Id } from "../_generated/dataModel";
import { mutation, type MutationCtx } from "../_generated/server";
import { AGENT, getAuthenticatedAccess } from "../lib/access/auth";
import { hasProjectAccess } from "../lib/access/permissions";
import { attributionTokenArgs, verifyThreadContext } from "../lib/access/threadContext";
import { ARTIFACT_BATCH_MAX } from "../lib/constants";
import { ensure } from "../lib/shared/ensure";
import { errors } from "./errors";
import { getVisibleArtifactFolderById } from "./lib/artifactFoldersRepo";
import { getVisibleArtifactById } from "./lib/artifactsRepo";
import { moveArtifactTo, moveFolderTo, removeArtifact, removeFolder, type Caller, type FolderDestinationReads } from "./lib/lifecycle";
import {
  artifactBatchItemValidator,
  artifactBatchMoveItemValidator,
  artifactBatchMoveResultValidator,
  artifactBatchRemoveResultValidator,
  type ArtifactBatchItem,
  type ArtifactBatchMoveResult,
  type ArtifactBatchRemoveResult,
} from "./lib/validators";

// Several artifacts and folders in one call (docs/specs/project-artifacts.md#several-at-once). Each item gets the
// checks of its single mutation, in the order given; one that fails is reported and the rest go through.

/** Each item once, as in a selection. Folders have no agent access, so a batch with one signs in without it. */
function readBatch<T extends ArtifactBatchItem>(items: T[]) {
  ensure(items.length).between(1, ARTIFACT_BATCH_MAX, errors.artifactBatchSize(ARTIFACT_BATCH_MAX));
  return {
    items: [...new Map(items.map((item) => [item.id, item])).values()],
    access: items.some((item) => item.kind === "folder") ? undefined : AGENT,
  };
}

/** The message a failed check showed; anything else fails the whole batch. */
function failedCheck(error: unknown): string {
  if (error instanceof ConvexError && typeof error.data === "string") return error.data;
  throw error;
}

/** An item in a project closed to the caller, by membership or by the key's scope, reads as not there. One check per project. */
function projectGate(ctx: MutationCtx, { user, principal }: Caller) {
  const open = new Map<Id<"projects">, boolean>();
  return async (item: ArtifactBatchItem) => {
    const isFile = item.kind === "artifact";
    const found = isFile ? await getVisibleArtifactById(ctx, item.id, user._id) : await getVisibleArtifactFolderById(ctx, item.id, user._id);
    if (found && !open.has(found.projectId)) open.set(found.projectId, await hasProjectAccess(ctx, principal, found.projectId, ProjectPermission.TASK_VIEW));
    ensure(found !== null && open.get(found.projectId) === true).isTrue(isFile ? errors.ARTIFACT_NOT_FOUND : errors.ARTIFACT_FOLDER_NOT_FOUND);
  };
}

export const move = mutation({
  args: {
    items: v.array(artifactBatchMoveItemValidator),
    /** Null is the project. Folders never go on a task. */
    taskId: v.union(v.id("tasks"), v.null()),
    /** With `taskId: null`; null or absent is the root for a folder. Absent, a project artifact stays where it is. */
    folderId: v.optional(v.union(v.id("artifactFolders"), v.null())),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: artifactBatchMoveResultValidator,
  handler: async (ctx, args) => {
    const { items, access } = readBatch(args.items);
    const caller = await getAuthenticatedAccess(ctx, args.apiKey, access);
    const attribution = await verifyThreadContext(args.attributionToken, caller.principal);
    const requireReachable = projectGate(ctx, caller);
    const reads: FolderDestinationReads = { taken: new Map() };
    const result: ArtifactBatchMoveResult = { moved: [], failed: [] };
    // One at a time: two items can share a task's counter or a folder's last free place.
    for (const item of items) {
      try {
        await requireReachable(item);
        if (item.kind === "artifact") {
          const to = { taskId: args.taskId, folderId: args.folderId, expectedTaskId: item.expectedTaskId, expectedFolderId: item.expectedFolderId };
          result.moved.push({ kind: item.kind, id: item.id, ...(await moveArtifactTo(ctx, caller, item.id, to, attribution)) });
        } else {
          ensure(args.taskId).isNull(errors.ARTIFACT_FOLDER_PROJECT_ONLY);
          const to = { parentId: args.folderId ?? null, expectedParentId: item.expectedFolderId };
          result.moved.push({ kind: item.kind, id: item.id, ...(await moveFolderTo(ctx, caller, item.id, to, reads)) });
        }
      } catch (error) {
        result.failed.push({ kind: item.kind, id: item.id, error: failedCheck(error) } as ArtifactBatchMoveResult["failed"][number]);
      }
    }
    return result;
  },
});

export const remove = mutation({
  args: { items: v.array(artifactBatchItemValidator), apiKey: v.optional(v.string()), ...attributionTokenArgs },
  returns: artifactBatchRemoveResultValidator,
  handler: async (ctx, args) => {
    const { items, access } = readBatch(args.items);
    const caller = await getAuthenticatedAccess(ctx, args.apiKey, access);
    const attribution = await verifyThreadContext(args.attributionToken, caller.principal);
    const requireReachable = projectGate(ctx, caller);
    const result: ArtifactBatchRemoveResult = { removed: [], failed: [] };
    for (const item of items) {
      try {
        await requireReachable(item);
        if (item.kind === "artifact") await removeArtifact(ctx, caller, item.id, attribution);
        else await removeFolder(ctx, caller, item.id);
        result.removed.push(item);
      } catch (error) {
        result.failed.push({ ...item, error: failedCheck(error) });
      }
    }
    return result;
  },
});
