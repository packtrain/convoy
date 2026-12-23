"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useRouteParams } from "@/lib/navigation";
import { getLastProjectAlias } from "@/lib/routing/last-project-storage";

export type GettingStartedProject = FunctionReturnType<typeof api.projects.core.listByOrganization>[number];

/** The project setup applies to: the one on screen, or outside a project the last one opened. Never an archived one. */
export function useGettingStartedProject(organizationId: Id<"organizations">, organizationSlug: string): GettingStartedProject | null {
  const { projectAlias } = useRouteParams<{ projectAlias?: string }>();
  // Already subscribed by the sidebar's project list, so Convex dedupes this.
  const projects = useQuery(api.projects.core.listByOrganization, { organizationId })?.filter((project) => !project.isArchived);
  if (!projects) return null;
  const alias = projectAlias ?? getLastProjectAlias(organizationSlug);
  return projects.find((project) => project.alias === alias) ?? (projectAlias ? null : (projects[0] ?? null));
}
