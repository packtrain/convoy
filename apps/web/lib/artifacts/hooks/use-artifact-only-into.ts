"use client";

import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import type { ResourceDragPayload } from "@/lib/tasks/resource-drag";

/** What a move of this artifact carries: someone else's can't go into a private folder (docs/specs/project-artifacts.md#private-folders). */
export function useArtifactOnlyInto() {
  // The app's shared subscription to the viewer.
  const viewer = useQuery(api.users.core.current);
  return (artifact: Pick<Doc<"artifacts">, "createdBy">): Pick<ResourceDragPayload, "onlyInto"> => (artifact.createdBy === viewer?._id ? {} : { onlyInto: "team" });
}
