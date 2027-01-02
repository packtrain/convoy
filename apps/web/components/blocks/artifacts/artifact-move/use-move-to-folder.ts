"use client";

import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { errors } from "@/convex/artifacts/errors";
import type { ArtifactBatchMoveItem, ArtifactBatchMoveResult } from "@/convex/artifacts/lib/validators";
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

// The item left the place it was seen in, so the same request fails for every destination.
const STALE: readonly string[] = [errors.ARTIFACT_MOVED, errors.ARTIFACT_FOLDER_MOVED];

/**
 * Moves files and folders within the project in one call (docs/specs/project-artifacts.md#moving-within-the-project).
 * Resolves to false when only the destination was refused, so another one may work. `onMoved` gets what went.
 */
export function useMoveToFolder(onMoved?: (ids: string[]) => void) {
  const move = useMutation(api.artifacts.batch.move);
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
        toast.success(`${isOne ? `"${only.name}"` : countItems(moved)} moved to ${place}${visibilityNote(moved, to)}`);
        return true;
      }
      if (isOne) toast.error(failed[0].error);
      else if (moved.length === 0) toast.error(`Nothing moved to ${place}`, { description: failureReasons(failed) });
      else toast.warning(`${moved.length} of ${leaving.length} moved to ${place}${visibilityNote(moved, to)}`, { description: failureReasons(failed) });
      return moved.length > 0 || failed.some((item) => STALE.includes(item.error));
    } catch (error) {
      showConvexErrorToast(error, isOne ? `Could not move the ${only.kind}` : "Could not move the selection");
      return false;
    }
  };
}
