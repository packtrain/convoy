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
import { moveArtifactTo, moveFolderTo, removeArtifact, removeFolder, undoMove as undoItemMove, type Caller, type FolderDestinationReads } from "./lib/lifecycle";
import {
  artifactBatchItemValidator,
  artifactBatchMoveItemValidator,
  artifactBatchMoveResultValidator,
  artifactBatchRemoveResultValidator,
  artifactBatchUndoItemValidator,
  type ArtifactBatchItem,
  type ArtifactBatchMoveResult,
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

/** Runs `act` on each item, one at a time: two can share a task's counter or a folder's last free place. Returns what failed a check. */
async function eachItem<T extends ArtifactBatchItem>(ctx: MutationCtx, caller: Caller, items: T[], act: (item: T) => Promise<unknown>) {
  const requireReachable = projectGate(ctx, caller);
  const failed: ArtifactBatchMoveResult["failed"] = [];
  for (const item of items) {
    try {
      await requireReachable(item);
      await act(item);
    } catch (error) {
      failed.push({ kind: item.kind, id: item.id, error: failedCheck(error) } as (typeof failed)[number]);
    }
  }
  return failed;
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
    const reads: FolderDestinationReads = { taken: new Map() };
    const moved: ArtifactBatchMoveResult["moved"] = [];
    const failed = await eachItem(ctx, caller, items, async (item) => {
      if (item.kind === "artifact") {
        const to = { taskId: args.taskId, folderId: args.folderId, expectedTaskId: item.expectedTaskId, expectedFolderId: item.expectedFolderId };
        moved.push({ kind: item.kind, id: item.id, ...(await moveArtifactTo(ctx, caller, item.id, to, attribution)) });
      } else {
        ensure(args.taskId).isNull(errors.ARTIFACT_FOLDER_PROJECT_ONLY);
        const to = { parentId: args.folderId ?? null, expectedParentId: item.expectedFolderId };
        moved.push({ kind: item.kind, id: item.id, ...(await moveFolderTo(ctx, caller, item.id, to, reads)) });
      }
    });
    return { moved, failed };
  },
});

/** Undoes a `move` within the project, from what it answered (docs/specs/project-artifacts.md#undo). For the app's toast only, so it takes no API key. */
export const undoMove = mutation({
  args: {
    items: v.array(artifactBatchUndoItemValidator),
    /** Where the move put them (null: the root). One that is elsewhere by now stays there. */
    folderId: v.union(v.id("artifactFolders"), v.null()),
  },
  returns: artifactBatchMoveResultValidator,
  handler: async (ctx, args) => {
    const { items } = readBatch(args.items);
    const caller = await getAuthenticatedAccess(ctx);
    const movedTo = { folderId: args.folderId, isPrivate: args.folderId !== null && (await getVisibleArtifactFolderById(ctx, args.folderId, caller.user._id))?.visibility === "private" };
    const reads: FolderDestinationReads = { taken: new Map() };
    const moved: ArtifactBatchMoveResult["moved"] = [];
    const failed = await eachItem(ctx, caller, items, async (item) => {
      const back = await undoItemMove(ctx, caller, item, movedTo, reads);
      moved.push({ kind: item.kind, id: item.id, ...back } as (typeof moved)[number]);
    });
    return { moved, failed };
  },
});

export const remove = mutation({
  args: { items: v.array(artifactBatchItemValidator), apiKey: v.optional(v.string()), ...attributionTokenArgs },
  returns: artifactBatchRemoveResultValidator,
  handler: async (ctx, args) => {
    const { items, access } = readBatch(args.items);
    const caller = await getAuthenticatedAccess(ctx, args.apiKey, access);
    const attribution = await verifyThreadContext(args.attributionToken, caller.principal);
    const removed: ArtifactBatchItem[] = [];
    const failed = await eachItem(ctx, caller, items, async (item) => {
      if (item.kind === "artifact") await removeArtifact(ctx, caller, item.id, attribution);
      else await removeFolder(ctx, caller, item.id);
      removed.push(item);
    });
    return { removed, failed };
  },
});
