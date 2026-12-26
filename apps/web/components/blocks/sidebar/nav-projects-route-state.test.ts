import { describe, expect, test } from "vitest";
import { href } from "@/lib/navigation";
import type { NavProject } from "@/lib/routing/use-current-project";
import { deriveProjectRouteState, projectSwitchTarget } from "./nav-projects-route-state";

describe("deriveProjectRouteState", () => {
  test("returns null state for unrelated paths", () => {
    expect(deriveProjectRouteState("/", "org")).toEqual({
      activeProjectAlias: null,
      activeSection: null,
    });
    expect(deriveProjectRouteState("", "org")).toEqual({
      activeProjectAlias: null,
      activeSection: null,
    });
    expect(deriveProjectRouteState("/o/other-org/ABC", "org")).toEqual({
      activeProjectAlias: null,
      activeSection: null,
    });
  });

  test("returns null state when no project alias segment is present", () => {
    expect(deriveProjectRouteState("/o/org", "org")).toEqual({
      activeProjectAlias: null,
      activeSection: null,
    });
    expect(deriveProjectRouteState("/o/org/", "org")).toEqual({
      activeProjectAlias: null,
      activeSection: null,
    });
  });

  test("reads a lowercase alias as the project stores it", () => {
    expect(deriveProjectRouteState("/o/org/abc/threads", "org").activeProjectAlias).toBe("ABC");
  });

  test("derives list section for project root route", () => {
    expect(deriveProjectRouteState("/o/org/ABC", "org")).toEqual({
      activeProjectAlias: "ABC",
      activeSection: "list",
    });
  });

  test("derives list section for project root route with trailing slash", () => {
    expect(deriveProjectRouteState("/o/org/ABC/", "org")).toEqual({
      activeProjectAlias: "ABC",
      activeSection: "list",
    });
  });

  test("derives kanban section for kanban route", () => {
    expect(deriveProjectRouteState("/o/org/ABC/kanban", "org")).toEqual({
      activeProjectAlias: "ABC",
      activeSection: "kanban",
    });
  });

  test("derives threads section for thread list route", () => {
    expect(deriveProjectRouteState("/o/org/ABC/threads", "org")).toEqual({
      activeProjectAlias: "ABC",
      activeSection: "threads",
    });
  });

  test("keeps threads section for thread detail route", () => {
    expect(deriveProjectRouteState("/o/org/ABC/threads/thread_123", "org")).toEqual(
      {
        activeProjectAlias: "ABC",
        activeSection: "threads",
      }
    );
  });

  test("derives artifacts section for artifact full-page route", () => {
    expect(
      deriveProjectRouteState("/o/org/ABC/artifacts/artifact_123", "org")
    ).toEqual({
      activeProjectAlias: "ABC",
      activeSection: "artifacts",
      // A pinned sidebar row is current on its own page.
      activeArtifactId: "artifact_123",
    });
  });

  test("derives tasks section for the task page", () => {
    expect(deriveProjectRouteState("/o/org/ABC/tasks/ABC-12", "org")).toEqual({
      activeProjectAlias: "ABC",
      activeSection: "tasks",
    });
  });

  test("derives other section for non-list project sub-routes", () => {
    expect(deriveProjectRouteState("/o/org/ABC/settings", "org")).toEqual({
      activeProjectAlias: "ABC",
      activeSection: "other",
    });
  });
  test("recognizes project pull requests", () => {
    expect(deriveProjectRouteState("/o/org/ABC/pull-requests", "org")).toEqual({
      activeProjectAlias: "ABC", activeSection: "pull-requests",
    });
  });

  test("recognizes project issues", () => {
    expect(deriveProjectRouteState("/o/org/ABC/issues", "org")).toEqual({ activeProjectAlias: "ABC", activeSection: "issues" });
  });

  test("recognizes project Watch Tower", () => {
    expect(deriveProjectRouteState("/o/org/ABC/watch-tower", "org")).toEqual({
      activeProjectAlias: "ABC", activeSection: "watch-tower",
    });
  });
});

// docs/specs/app-sidebar.md#switching-projects
describe("projectSwitchTarget", () => {
  const full = { alias: "OPS", myRole: "member", hasActiveRepository: true, showIssues: true, defaultViewMode: "list" } as unknown as NavProject;
  const bare = { ...full, myRole: "viewer", hasActiveRepository: false, showIssues: false } as NavProject;

  test.each([
    ["/o/org/ABC", "/o/org/OPS", "/o/org/OPS"],
    ["/o/org/ABC/tasks/ABC-1", "/o/org/OPS", "/o/org/OPS"],
    ["/o/org/ABC/threads/thread_1", "/o/org/OPS/threads", "/o/org/OPS"],
    ["/o/org/ABC/watch-tower", "/o/org/OPS/watch-tower", "/o/org/OPS"],
    ["/o/org/ABC/artifacts/artifact_1", "/o/org/OPS/artifacts", "/o/org/OPS/artifacts"],
    ["/o/org/ABC/pull-requests", "/o/org/OPS/pull-requests", "/o/org/OPS"],
    ["/o/org/ABC/issues", "/o/org/OPS/issues", "/o/org/OPS"],
    ["/o/org/ABC/settings/labels", "/o/org/OPS/settings/labels", "/o/org/OPS/settings/labels"],
    ["/o/org/settings/general", "/o/org/OPS", "/o/org/OPS"],
  ])("from %s goes to %s, or %s where the project has no such page", (pathname, target, fallback) => {
    const current = { pathname, organizationSlug: "org" };
    expect(href(projectSwitchTarget(current, "org", full))).toBe(target);
    expect(href(projectSwitchTarget(current, "org", bare))).toBe(fallback);
  });
});
