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

  const activeProjectAlias = segments[2];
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
