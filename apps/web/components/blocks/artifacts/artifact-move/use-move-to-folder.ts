"use client";

import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { errors } from "@/convex/artifacts/errors";
import type { ArtifactBatchMoveItem, ArtifactBatchMoveResult, ArtifactBatchUndoItem } from "@/convex/artifacts/lib/validators";
import { countItems, failureReasons } from "@/lib/artifacts/naming";
import { showConvexErrorToast } from "@/lib/errors";
import type { ResourceDragPayload } from "@/lib/tasks/resource-drag";

/** A project artifact or a folder, and the folder it was seen in: null is the root, absent when unknown. */
export interface FolderMoveItem {
  kind: "artifact" | "folder";
  id: string;
  name: string;
  folderId?: string | null;
  /** The one kind of folder that takes it; absent when both do. */
  onlyInto?: ResourceDragPayload["onlyInto"];
  /** What a file is before the move, for the picker's note. */
  isPrivate?: boolean;
  isPinned?: boolean;
}

/** A folder, or the root (null), which the app calls Artifacts. */
export interface FolderDestination {
  folderId: Id<"artifactFolders"> | null;
  folderName: string;
  /** What tells it from a folder of the same name beside it (lib/artifacts/naming.ts). */
  distinction?: string;
  isPrivate?: boolean;
  /** The IDs of the folders above it, which can't go into it. For the note on a drag of several. */
  above?: string[];
}

export const folderLabel = ({ folderName, distinction }: FolderDestination) => `"${folderName}"${distinction ? ` (${distinction})` : ""}`;

/** Who sees a file changes only on the way into a private folder; a private one coming out might look shared. */
function visibilityNote(moved: ArtifactBatchMoveResult["moved"], to: FolderDestination): string {
  const files = moved.filter((item) => item.kind === "artifact");
  const affected = files.filter((item) => item.from.visibility === (to.isPrivate ? "team" : "private"));
  if (affected.length === 0) return "";
  const isOne = moved.length === 1;
  if (!to.isPrivate) return isOne ? " and stays private" : `. ${countItems(affected)} ${affected.length === 1 ? "stays" : "stay"} private`;
  const unpinned = affected.filter((item) => item.unpinned).length;
  return isOne
    ? `. Now Private${unpinned ? " and unpinned" : ""}: only you and your agents can see it`
    : `. ${countItems(affected)} now Private${unpinned ? `, ${unpinned} unpinned` : ""}: only you and your agents can see ${affected.length === 1 ? "it" : "them"}`;
}

/** Where it was seen: the server rejects the move of one that moved since. */
function toBatchItem({ kind, id, folderId }: FolderMoveItem): ArtifactBatchMoveItem {
  const seenIn = folderId === undefined ? {} : { expectedFolderId: folderId as Id<"artifactFolders"> | null };
  return kind === "folder"
    ? { kind, id: id as Id<"artifactFolders">, ...seenIn }
    : { kind, id: id as Id<"artifacts">, expectedTaskId: null, ...seenIn };
}

// Longer than a plain toast: it says what changed and who sees it, and there is a choice to make.
const UNDO_TOAST_MS = 10_000;

/** What Undo did, from the server's answer: a move out of a private folder can't say on its own that the team sees the file again. */
function showUndone({ moved, failed }: ArtifactBatchMoveResult, undone: ArtifactBatchUndoItem[]) {
  const isOne = undone.length === 1;
  if (moved.length === 0) return isOne ? toast.error(failed[0].error) : toast.error("Nothing moved back", { description: failureReasons(failed) });
  const wasTeam = new Set<string>(undone.filter((item) => item.from.visibility === "team").map((item) => item.id));
  const shared = moved.filter((item) => item.kind === "artifact" && item.from.visibility === "private" && wasTeam.has(item.id));
  const unpinned = moved.filter((item) => item.unpinned).length;
  const title = `${failed.length === 0 ? "Move undone" : `${moved.length} of ${undone.length} moved back`}${shared.length === 0 ? "" : `. The team sees ${isOne ? "it" : countItems(shared)} again`}`;
  const left = [
    failed.length > 0 && failureReasons(failed),
    unpinned > 0 && `The sidebar is full, so ${isOne ? "it isn't pinned" : `${unpinned} ${unpinned === 1 ? "isn't" : "aren't"} pinned`} again`,
  ].filter((line) => line !== false);
  if (left.length > 0) toast.warning(title, { description: left.join("\n") });
  else toast.success(title);
}

/** Per item, the last move in this tab whose toast is up. An older toast's Undo leaves the item out: back in the same place, the server can't tell. */
const lastMove = new Map<string, symbol>();

// The item left the place it was seen in, so the same request fails for every destination.
const STALE: readonly string[] = [errors.ARTIFACT_MOVED, errors.ARTIFACT_FOLDER_MOVED];

/**
 * Moves files and folders within the project in one call (docs/specs/project-artifacts.md#moving-within-the-project).
 * Resolves to false when only the destination was refused, so another one may work. `onMoved` gets what went.
 * The toast offers Undo for what went (docs/specs/project-artifacts.md#undo).
 */
export function useMoveToFolder(onMoved?: (ids: string[]) => void) {
  const move = useMutation(api.artifacts.batch.move);
  const undoMove = useMutation(api.artifacts.batch.undoMove);
  /** Undo for what changed place; an item dropped where it was has nothing to undo. */
  const undoOptions = (moved: ArtifactBatchMoveResult["moved"], { folderId }: FolderDestination) => {
    const items = moved
      .filter((item) => item.from.folderId !== folderId)
      .map(({ from, ...item }): ArtifactBatchUndoItem => ({ ...item, from: { folderId: from.folderId, visibility: from.visibility } }));
    if (items.length === 0) return {};
    const thisMove = Symbol();
    for (const { id } of items) lastMove.set(id, thisMove);
    const forget = () => {
      for (const { id } of items) if (lastMove.get(id) === thisMove) lastMove.delete(id);
    };
    const undo = async () => {
      const [last, movedAgain] = [true, false].map((isLast) => items.filter(({ id }) => (lastMove.get(id) === thisMove) === isLast));
      forget();
      const stale = movedAgain.map(({ kind, id }) => ({ kind, id, error: errors.ARTIFACT_MOVED }) as ArtifactBatchMoveResult["failed"][number]);
      try {
        const result = last.length > 0 ? await undoMove({ items: last, folderId }) : { moved: [], failed: [] };
        showUndone({ moved: result.moved, failed: [...result.failed, ...stale] }, items);
      } catch (error) {
        showConvexErrorToast(error, "Could not undo the move");
      }
    };
    return { duration: UNDO_TOAST_MS, action: { label: "Undo", onClick: () => void undo() }, onDismiss: forget, onAutoClose: forget };
  };
  return async (items: FolderMoveItem[], to: FolderDestination): Promise<boolean> => {
    const leaving = items.filter((item) => item.folderId !== to.folderId);
    if (leaving.length === 0) return true;
    const [only] = leaving;
    const isOne = leaving.length === 1;
    const place = to.folderId ? folderLabel(to) : to.folderName;
    try {
      const { moved, failed } = await move({ items: leaving.map(toBatchItem), taskId: null, folderId: to.folderId });
      onMoved?.(moved.map((item) => item.id));
      if (failed.length === 0) {
        // A sidebar pin doesn't know its folder, so it can be dropped where it is.
        if (moved.every((item) => item.from.folderId === to.folderId)) return true;
        toast.success(`${isOne ? `"${only.name}"` : countItems(moved)} moved to ${place}${visibilityNote(moved, to)}`, undoOptions(moved, to));
        return true;
      }
      if (isOne) toast.error(failed[0].error);
      else if (moved.length === 0) toast.error(`Nothing moved to ${place}`, { description: failureReasons(failed) });
      else toast.warning(`${moved.length} of ${leaving.length} moved to ${place}${visibilityNote(moved, to)}`, { description: failureReasons(failed), ...undoOptions(moved, to) });
      return moved.length > 0 || failed.some((item) => STALE.includes(item.error));
    } catch (error) {
      showConvexErrorToast(error, isOne ? `Could not move the ${only.kind}` : "Could not move the selection");
      return false;
    }
  };
}
