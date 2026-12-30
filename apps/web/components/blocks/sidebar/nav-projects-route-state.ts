import { hasProjectPermission, ProjectPermission } from "@/lib/authz/permissions";
import { appRoute, href, projectEntryTarget, type DefaultViewSettings, type RouteTarget } from "@/lib/navigation";
import type { NavProject } from "@/lib/routing/use-current-project";
import { deriveProjectSettingsSidebarState } from "./app-sidebar-route-state";

export type ProjectRouteSection =
  | "list"
  | "kanban"
  | "threads"
  | "watch-tower"
  | "pull-requests"
  | "issues"
  | "artifacts"
  | "tasks"
  | "other"
  | null;

export interface ProjectRouteState {
  activeProjectAlias: string | null;
  activeSection: ProjectRouteSection;
  /** The artifact open on its full page, so a pinned sidebar row can show as current. */
  activeArtifactId?: string;
}

function normalizePathname(pathname: string): string {
  if (!pathname) {
    return "/";
  }

  if (pathname === "/") {
    return pathname;
  }

  return pathname.replace(/\/+$/, "");
}

export function deriveProjectRouteState(
  pathname: string,
  organizationSlug: string
): ProjectRouteState {
  const normalizedPathname = normalizePathname(pathname);
  const segments = normalizedPathname.split("/").filter(Boolean);

  if (
    segments[0] !== "o" ||
    segments[1] !== organizationSlug ||
    segments.length < 3
  ) {
    return {
      activeProjectAlias: null,
      activeSection: null,
    };
  }

  const activeProjectAlias = segments[2].toUpperCase();
  const section = segments[3];

  if (!section) {
    return {
      activeProjectAlias,
      activeSection: "list",
    };
  }

  if (
    section === "kanban" ||
    section === "threads" ||
    section === "artifacts" ||
    section === "tasks" ||
    section === "watch-tower" ||
    section === "pull-requests" ||
    section === "issues"
  ) {
    return {
      activeProjectAlias,
      activeSection: section,
      ...(section === "artifacts" && segments[4] && { activeArtifactId: segments[4] }),
    };
  }

  return {
    activeProjectAlias,
    activeSection: "other",
  };
}

/** The project's tasks in its default view list and view. */
export function projectTasksTarget(organizationSlug: string, project: DefaultViewSettings & Pick<NavProject, "alias" | "defaultListView">): RouteTarget {
  // No `list` param means the default view list, so that List's own view override wins (OS-1566).
  return projectEntryTarget(href(appRoute.project(organizationSlug, project.alias)), project, { list: project.defaultListView });
}

/**
 * Where picking `project` in the project switcher goes: the page open now, in that
 * project, or its tasks when the page has no counterpart there
 * (docs/specs/app-sidebar.md#switching-projects).
 */
export function projectSwitchTarget(
  current: { pathname: string; organizationSlug: string },
  organizationSlug: string,
  project: NavProject
): RouteTarget {
  const settings = deriveProjectSettingsSidebarState(current.pathname, current.organizationSlug);
  // A section the caller may not open there falls back to General on its own.
  if (settings.section) return appRoute.projectSettings(organizationSlug, project.alias, settings.section);

  const canUseThreads = hasProjectPermission(project.myRole, ProjectPermission.CLI_THREAD);
  const { activeSection } = deriveProjectRouteState(current.pathname, current.organizationSlug);
  if (activeSection === "threads" && canUseThreads) return appRoute.projectThreads(organizationSlug, project.alias);
  if (activeSection === "watch-tower" && canUseThreads) return appRoute.projectWatchTower(organizationSlug, project.alias);
  if (activeSection === "artifacts") return appRoute.projectArtifacts(organizationSlug, project.alias);
  if (activeSection === "pull-requests" && project.hasActiveRepository) return appRoute.projectPullRequests(organizationSlug, project.alias);
  if (activeSection === "issues" && project.showIssues) return appRoute.projectIssues(organizationSlug, project.alias);
  return projectTasksTarget(organizationSlug, project);
}
