"use client";

import { useMemo } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { showConvexErrorToast } from "@/lib/errors";
import { toast } from "@/lib/toast";
import { useOptionalCurrentOrgProject } from "@/lib/routing/current-org-project-context";

export type PinnableArtifact = Pick<Doc<"artifacts">, "_id" | "taskId" | "visibility">;

export type ArtifactPin = { isPinned: boolean; label: string; toggle: () => void };

// Pins are team-wide, so the toast says who sees the change (docs/specs/project-artifacts.md#pins).
export const ARTIFACT_PINNED_TOAST = "Pinned to the sidebar for everyone in the workspace";
export const ARTIFACT_UNPINNED_TOAST = "Unpinned from the sidebar for everyone in the workspace";

/**
 * A project's pin toggles (docs/specs/project-artifacts.md#pins): pass an artifact, get its toggle, or null when it's
 * on a task or private. Null outright when the caller can't edit, pins are loading, or the project is archived.
 */
export function useProjectArtifactPins(projectId: Id<"projects"> | undefined, { canEdit }: { canEdit: boolean }) {
  const organizationId = useOptionalCurrentOrgProject()?.organizationId;
  // The sidebar's subscription: the same args share it, so this adds none.
  const entries = useQuery(
    api.artifacts.artifacts.listPinnedArtifactsForOrganization,
    canEdit && projectId && organizationId ? { organizationId } : "skip"
  );
  const pin = useMutation(api.artifacts.artifacts.pinArtifact);
  const unpin = useMutation(api.artifacts.artifacts.unpinArtifact);
  return useMemo(() => {
    // An archived project has no entry: it's out of the sidebar, so a pin would show nowhere.
    const entry = entries?.find((candidate) => candidate.projectId === projectId);
    if (!entry) return null;
    const pinnedIds = new Set<string>(entry.artifacts.map((artifact) => artifact._id));
    return (artifact: PinnableArtifact): ArtifactPin | null => {
      if (artifact.taskId !== undefined || artifact.visibility === "private") return null;
      const isPinned = pinnedIds.has(artifact._id);
      return {
        isPinned,
        label: isPinned ? "Unpin from sidebar" : "Pin to sidebar",
        toggle: () => {
          (isPinned ? unpin : pin)({ artifactId: artifact._id })
            .then(() => toast.success(isPinned ? ARTIFACT_UNPINNED_TOAST : ARTIFACT_PINNED_TOAST))
            .catch((error) => showConvexErrorToast(error, isPinned ? "Could not unpin the artifact" : "Could not pin the artifact"));
        },
      };
    };
  }, [entries, projectId, pin, unpin]);
}
