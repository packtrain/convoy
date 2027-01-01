"use client";

import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { errors } from "@/convex/artifacts/errors";
import { showConvexErrorToast } from "@/lib/errors";

/** A project artifact or a folder, and the folder it was seen in: null is the root, absent when unknown. */
export interface FolderMoveItem {
  kind: "artifact" | "folder";
  id: string;
  name: string;
  folderId?: string | null;
}

/** A folder, or the root (null), which the app calls Artifacts. */
export interface FolderDestination {
  folderId: Id<"artifactFolders"> | null;
  folderName: string;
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
      toast.success(`"${item.name}" moved to ${to.folderId ? `"${to.folderName}"` : to.folderName}`);
      return true;
    } catch (error) {
      return STALE.includes(showConvexErrorToast(error, `Could not move the ${item.kind}`));
    }
  };
}
