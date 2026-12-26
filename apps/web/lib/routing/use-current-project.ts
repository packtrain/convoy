"use client";

import { useMemo } from "react";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useRouteParams } from "@/lib/navigation";
import { useLastProjectAlias } from "./use-last-project";

export type NavProject = FunctionReturnType<typeof api.projects.core.listByOrganization>[number];

/**
 * The one project the sidebar, the mobile menu and notifications are about: the
 * page's, else the last one opened, else the first (docs/specs/app-sidebar.md#current-project).
 * `project` is undefined while loading and null without projects; `projects` leaves out archived ones.
 */
export function useCurrentProject(organizationId: Id<"organizations">, organizationSlug: string) {
  const { projectAlias } = useRouteParams<{ projectAlias?: string }>();
  const lastAlias = useLastProjectAlias(organizationSlug);
  // Every caller shares this subscription; Convex dedupes it.
  const allProjects = useQuery(api.projects.core.listByOrganization, { organizationId });
  const projects = useMemo(() => allProjects?.filter((project) => !project.isArchived), [allProjects]);
  if (!allProjects || !projects) return { project: undefined, projects: undefined };

  // An archived project is current only on its own pages.
  const onPage = allProjects.find((project) => project.alias === projectAlias?.toUpperCase());
  return {
    project: onPage ?? projects.find((project) => project.alias === lastAlias) ?? projects[0] ?? null,
    projects,
  };
}
