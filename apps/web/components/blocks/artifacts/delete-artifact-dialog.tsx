"use client";

import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { showConvexErrorToast } from "@/lib/errors";
import { toast } from "@/lib/toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/** Confirms, then deletes an artifact with its versions and comments (docs/specs/project-artifacts.md#artifacts-page). */
export function DeleteArtifactDialog({
  artifact,
  onOpenChange,
  onDelete,
}: {
  /** Null keeps the dialog closed. */
  artifact: { _id: Id<"artifacts">; name: string } | null;
  onOpenChange: (open: boolean) => void;
  /** Runs before the delete is sent, so a page showing the artifact can leave first. */
  onDelete?: () => void;
}) {
  const deleteArtifact = useMutation(api.artifacts.artifacts.deleteTaskArtifact);
  const confirm = () => {
    if (!artifact) return;
    onDelete?.();
    deleteArtifact({ artifactId: artifact._id })
      .then(() => toast.success("Artifact deleted"))
      .catch((error) => showConvexErrorToast(error, "Could not delete the artifact"));
  };
  return (
    <AlertDialog open={artifact !== null} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete artifact?</AlertDialogTitle>
          <AlertDialogDescription>
            &quot;{artifact?.name}&quot; will be permanently deleted with its version history and comments. This can&apos;t be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={confirm}>
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
