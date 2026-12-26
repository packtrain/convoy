/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { setLastProjectAlias } from "./last-project-storage";
import { useCurrentProject } from "./use-current-project";

const mocks = vi.hoisted(() => ({ projects: undefined as unknown, params: {} as { projectAlias?: string } }));
vi.mock("convex/react", () => ({ useQuery: () => mocks.projects }));
vi.mock("@/lib/navigation", () => ({ useRouteParams: () => mocks.params }));

const current = () => renderHook(() => useCurrentProject("org_1" as Id<"organizations">, "acme")).result.current;
const project = (alias: string, isArchived = false) => ({ _id: alias, alias, isArchived });

afterEach(() => {
  window.localStorage.clear();
  mocks.params = {};
});

// docs/specs/app-sidebar.md#current-project
describe("useCurrentProject", () => {
  test("takes the page's project, else the last one opened, else the first", () => {
    mocks.projects = [project("WEB"), project("OPS"), project("LAB")];
    expect(current().project?.alias).toBe("WEB");
    setLastProjectAlias("acme", "OPS");
    expect(current().project?.alias).toBe("OPS");
    mocks.params = { projectAlias: "LAB" };
    expect(current().project?.alias).toBe("LAB");
  });

  // The backend uppercases aliases, so a lowercase link opens the same project.
  test("matches a lowercase link", () => {
    mocks.projects = [project("WEB"), project("OPS")];
    mocks.params = { projectAlias: "ops" };
    expect(current().project?.alias).toBe("OPS");
  });

  test("callers agree when another tab opens a project", () => {
    mocks.projects = [project("WEB"), project("OPS")];
    const { result } = renderHook(() => useCurrentProject("org_1" as Id<"organizations">, "acme"));
    expect(result.current.project?.alias).toBe("WEB");
    act(() => {
      setLastProjectAlias("acme", "OPS");
      window.dispatchEvent(new StorageEvent("storage"));
    });
    expect(result.current.project?.alias).toBe("OPS");
  });

  test("an archived project is current only on its own pages, and never listed", () => {
    mocks.projects = [project("OLD", true), project("WEB")];
    setLastProjectAlias("acme", "OLD");
    expect(current().project?.alias).toBe("WEB");
    mocks.params = { projectAlias: "OLD" };
    expect(current().project?.alias).toBe("OLD");
    expect(current().projects?.map(({ alias }) => alias)).toEqual(["WEB"]);
  });

  test("is undefined while loading and null without projects", () => {
    mocks.projects = undefined;
    expect(current().project).toBeUndefined();
    mocks.projects = [];
    expect(current().project).toBeNull();
  });
});
