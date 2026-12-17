/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { ProjectRole } from "@/lib/authz/roles";
import { withProjectRole } from "@/test-utils/project-role";
import { artifactNameFromFile, useArtifactOwningTask } from "./use-task-artifacts";

const useQueryMock = vi.hoisted(() => vi.fn());

vi.mock("convex/react", () => ({
  useQuery: useQueryMock,
  useMutation: vi.fn(),
}));

const taskId = "task_1" as Id<"tasks">;

function renderOwningTask(role: ProjectRole | null | undefined, isArchived = false) {
  const task = { _id: taskId, projectId: "project_1", isArchived };
  useQueryMock.mockImplementation(withProjectRole(role, () => task));
  return renderHook(() => useArtifactOwningTask({ taskId, projectId: "project_1" as Id<"projects"> })).result.current;
}

// A project artifact has no task: the project role alone decides (docs/specs/project-artifacts.md#permissions).
function renderProjectArtifact(role: ProjectRole | null | undefined) {
  useQueryMock.mockImplementation(withProjectRole(role, () => undefined));
  return renderHook(() => useArtifactOwningTask({ projectId: "project_1" as Id<"projects"> })).result.current;
}

afterEach(() => {
  useQueryMock.mockReset();
});

describe("useArtifactOwningTask", () => {
  test("a member edits artifacts on an active task", () => {
    expect(renderOwningTask("member").isReadOnly).toBe(false);
  });

  test("an archived task stays read-only for a member", () => {
    expect(renderOwningTask("member", true).isReadOnly).toBe(true);
  });

  test("a viewer is read-only on an active task", () => {
    expect(renderOwningTask("viewer").isReadOnly).toBe(true);
  });

  test("is unresolved while the role loads", () => {
    expect(renderOwningTask(undefined).isReadOnly).toBeUndefined();
  });

  test("a project artifact has no task; members edit it, viewers read it", () => {
    expect(renderProjectArtifact("member")).toEqual({ task: null, isReadOnly: false });
    expect(renderProjectArtifact("viewer").isReadOnly).toBe(true);
    expect(renderProjectArtifact(undefined).isReadOnly).toBeUndefined();
  });
});

// No test covered the upload name; the hooks above don't touch it.
describe("artifactNameFromFile", () => {
  test("drops the extension, and cuts a long name to the 120-character limit instead of failing the upload", () => {
    expect(artifactNameFromFile(new File([""], "Plan.md"))).toBe("Plan");
    expect(artifactNameFromFile(new File([""], ".md"))).toBe("Untitled");
    expect(artifactNameFromFile(new File([""], `${"a".repeat(130)}.md`))).toBe("a".repeat(120));
    // An emoji across the cap is dropped whole, never cut to a lone surrogate.
    expect(artifactNameFromFile(new File([""], `${"a".repeat(119)}😀.md`))).toBe("a".repeat(119));
    expect(artifactNameFromFile(new File([""], `${"a".repeat(118)}😀.md`))).toBe(`${"a".repeat(118)}😀`);
  });
});
