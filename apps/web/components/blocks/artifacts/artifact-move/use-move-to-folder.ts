"use client";

import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { errors } from "@/convex/artifacts/errors";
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
  /** For the toast: what a file is before the move. */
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
function visibilityNote(item: FolderMoveItem, to: FolderDestination): string {
  if (item.kind === "folder") return "";
  if (to.isPrivate) return item.isPrivate ? "" : `. Now Private${item.isPinned ? " and unpinned" : ""}: only you and your agents can see it`;
  return item.isPrivate ? " and stays private" : "";
}

// The item left the place it was seen in, so the same request fails for every destination.
const STALE: readonly string[] = [errors.ARTIFACT_MOVED, errors.ARTIFACT_FOLDER_MOVED];

/**
 * Moves a file or a folder within the project (docs/specs/project-artifacts.md#moving-within-the-project).
 * Resolves to false when only the destination was refused, so another one may work.
 */
export function useMoveToFolder() {
  const moveArtifact = useMutation(api.artifacts.artifacts.moveTaskArtifact);
  const moveFolder = useMutation(api.artifacts.artifactFolders.move);
  return async (item: FolderMoveItem, to: FolderDestination): Promise<boolean> => {
    if (item.folderId === to.folderId) return true;
    // Where it was seen: the server rejects the move if it moved since.
    const seenIn = item.folderId as Id<"artifactFolders"> | null | undefined;
    try {
      if (item.kind === "folder") {
        await moveFolder({ folderId: item.id as Id<"artifactFolders">, parentId: to.folderId, ...(seenIn !== undefined && { expectedParentId: seenIn }) });
      } else {
        await moveArtifact({
          artifactId: item.id as Id<"artifacts">,
          taskId: null,
          folderId: to.folderId,
          expectedTaskId: null,
          ...(seenIn !== undefined && { expectedFolderId: seenIn }),
        });
      }
      toast.success(`"${item.name}" moved to ${to.folderId ? folderLabel(to) : to.folderName}${visibilityNote(item, to)}`);
      return true;
    } catch (error) {
      return STALE.includes(showConvexErrorToast(error, `Could not move the ${item.kind}`));
    }
  };
}
