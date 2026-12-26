"use client";

import type { Id } from "@/convex/_generated/dataModel";
import { useCurrentProject, type NavProject } from "@/lib/routing/use-current-project";

export type GettingStartedProject = NavProject;

/** The project setup applies to: the current one, unless it is archived. */
export function useGettingStartedProject(organizationId: Id<"organizations">, organizationSlug: string): GettingStartedProject | null {
  const { project } = useCurrentProject(organizationId, organizationSlug);
  return project && !project.isArchived ? project : null;
}
