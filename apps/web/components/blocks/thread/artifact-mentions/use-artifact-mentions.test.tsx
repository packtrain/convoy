/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { buildArtifactMentionItems, MAX_ARTIFACT_MENTION_ROWS, useArtifactMentions } from "./use-artifact-mentions";

// Each query answers from `data`; `calls` records the args of the project list.
const convex = vi.hoisted(() => ({ data: {} as Record<string, unknown>, projectArgs: [] as unknown[] }));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
      const name = getFunctionName(ref).split(":").at(-1)!;
      if (name === "listProjectArtifacts") convex.projectArgs.push(args);
      if (args === "skip") return undefined;
      const taskId = (args as { taskId?: string }).taskId;
      return (taskId && convex.data[`${name}:${taskId}`]) || convex.data[name];
    },
  };
});
// `held` stands for a debounce that hasn't fired: the hook still sees the last value.
const debounce = vi.hoisted(() => ({ held: false, last: undefined as unknown }));
vi.mock("@/hooks/react/use-debounce", () => ({
  useDebounce: <T,>(value: T) => {
    if (!debounce.held) debounce.last = value;
    return debounce.last as T;
  },
}));

const row = (id: string, name: string, visibility?: "private" | "team") => ({
  _id: id as Id<"artifacts">,
  name,
  contentType: "markdown" as const,
  ...(visibility && { visibility }),
});

describe("buildArtifactMentionItems", () => {
  test("orders task, pinned, then project rows, each once, filtering task and pinned rows by name", () => {
    const items = buildArtifactMentionItems(" ONB ", {
      task: [row("t1", "Onboarding notes"), row("t2", "Release plan")],
      pinned: [row("p1", "Onboarding guide", "team"), row("p2", "Roadmap", "team")],
      // The pinned one comes back from the project list too.
      project: [row("p1", "Onboarding guide", "team"), row("x1", "Onboarding draft", "private")],
    });
    expect(items.map(({ artifactId, source, isPrivate }) => [artifactId, source, isPrivate])).toEqual([
      ["t1", "task", false],
      ["p1", "pinned", false],
      ["x1", "project", true],
    ]);
  });

  // A previous search's page still shows while the next one loads; a token with no letters searches nothing.
  test("drops project rows that don't contain every query word", () => {
    const project = [row("x1", "Budget"), row("x2", "Opus release notes")];
    expect(buildArtifactMentionItems("opus", { project }).map((item) => item.name)).toEqual(["Opus release notes"]);
    expect(buildArtifactMentionItems("./", { project })).toEqual([]);
    // CR round 1: a query with nothing to search lists nothing, even a name that contains it.
    expect(buildArtifactMentionItems("./", { task: [row("t1", "./setup")] })).toEqual([]);
    expect(buildArtifactMentionItems("notes opus", { project }).map((item) => item.name)).toEqual(["Opus release notes"]);
    expect(buildArtifactMentionItems("", { project })).toHaveLength(2);
  });

  test("stops at the row cap", () => {
    const task = Array.from({ length: MAX_ARTIFACT_MENTION_ROWS + 3 }, (_, index) => row(`t${index}`, `Doc ${index}`));
    expect(buildArtifactMentionItems("", { task, project: [row("x1", "Doc x")] })).toHaveLength(MAX_ARTIFACT_MENTION_ROWS);
    // CR round 1: attached rows yield their slots to rows Enter can still attach.
    const attached = new Set(task.slice(0, MAX_ARTIFACT_MENTION_ROWS).map((item) => item._id));
    const items = buildArtifactMentionItems("", { task }, attached);
    expect(items).toHaveLength(MAX_ARTIFACT_MENTION_ROWS);
    expect(items.slice(0, 3).map((item) => [item.name, item.isAttached])).toEqual([["Doc 8", false], ["Doc 9", false], ["Doc 10", false]]);
    expect(items.at(-1)?.isAttached).toBe(true);
  });
});

describe("useArtifactMentions", () => {
  test("skips the project search once task and pinned matches fill the section", () => {
    const projectId = "project_1" as Id<"projects">;
    convex.data = {
      listTaskArtifactsByTask: Array.from({ length: MAX_ARTIFACT_MENTION_ROWS }, (_, index) => row(`t${index}`, `Spec ${index}`)),
      listPinnedArtifactsForOrganization: [{ projectId, artifacts: [] }],
      listProjectArtifacts: { page: [row("x1", "Spec x", "team")], isDone: true, continueCursor: "" },
    };
    const { result } = renderHook(() =>
      useArtifactMentions({ projectId, organizationId: "org_1" as Id<"organizations">, taskIds: ["task_1" as Id<"tasks">], onSelect: vi.fn() })
    );
    act(() => result.current?.setQuery("spec"));
    expect(result.current?.items.map((item) => item.source)).toEqual(Array(MAX_ARTIFACT_MENTION_ROWS).fill("task"));
    expect(convex.projectArgs.at(-1)).toBe("skip");

    act(() => result.current?.setQuery("spec 1"));
    expect(result.current?.items.map((item) => item.name)).toEqual(["Spec 1"]);
    expect(convex.projectArgs.at(-1)).toMatchObject({ projectId, search: "spec 1" });
  });
});

// OS-3439. Closest: the test above, which has one task and never changes it.
test("lists the draft task's artifacts, then the thread task's, and follows the draft task", () => {
  const projectId = "project_3" as Id<"projects">;
  const [draft, thread] = ["task_d", "task_t"] as Id<"tasks">[];
  convex.data = {
    "listTaskArtifactsByTask:task_d": [row("d1", "Draft plan"), row("s1", "Shared plan")],
    "listTaskArtifactsByTask:task_t": [row("t1", "Thread plan"), row("s1", "Shared plan")],
    listPinnedArtifactsForOrganization: [{ projectId, artifacts: [row("s1", "Shared plan")] }],
    listProjectArtifacts: { page: [row("x1", "Project plan", "team")], isDone: true, continueCursor: "" },
  };
  const onSelect = vi.fn();
  const { result, rerender } = renderHook(
    ({ taskIds }: { taskIds: readonly [Id<"tasks">?, Id<"tasks">?] }) =>
      useArtifactMentions({ projectId, organizationId: "org_1" as Id<"organizations">, taskIds, onSelect }),
    { initialProps: { taskIds: [draft, thread] } }
  );
  const names = () => result.current?.items.map((item) => item.name);
  act(() => result.current?.setQuery("plan"));
  expect(names()).toEqual(["Draft plan", "Shared plan", "Thread plan", "Project plan"]);
  // The same task on both is one list; removing the draft's task leaves the thread's.
  rerender({ taskIds: [thread, thread] });
  expect(names()).toEqual(["Thread plan", "Shared plan", "Project plan"]);
  rerender({ taskIds: [undefined, thread] });
  expect(names()).toEqual(["Thread plan", "Shared plan", "Project plan"]);
  // A second list still loading keeps the section searching.
  delete convex.data["listTaskArtifactsByTask:task_t"];
  rerender({ taskIds: [draft, thread] });
  expect(result.current?.status).toBe("searching");
});

describe("useArtifactMentions while a search is pending", () => {
  test("hides the last page's rows that don't match, and never lists recent artifacts for `@./`", () => {
    const projectId = "project_2" as Id<"projects">;
    convex.data = {
      listPinnedArtifactsForOrganization: [],
      listProjectArtifacts: { page: [row("x1", "Budget", "team"), row("x2", "Opus spec", "team")], isDone: true, continueCursor: "" },
    };
    const { result } = renderHook(() =>
      useArtifactMentions({ projectId, organizationId: "org_1" as Id<"organizations">, taskIds: [], onSelect: vi.fn(), attachedIds: ["x1"] })
    );
    act(() => result.current?.setQuery(""));
    // Attached rows go last, so the highlight starts on one Enter can attach.
    expect(result.current?.items.map((item) => [item.name, item.isAttached])).toEqual([["Opus spec", false], ["Budget", true]]);
    expect(result.current?.status).toBe("done");

    debounce.held = true;
    act(() => result.current?.setQuery("opus"));
    // Still the unsearched page: the filter goes by what was typed, not by the debounced search.
    expect(convex.projectArgs.at(-1)).not.toHaveProperty("search");
    expect(result.current?.items.map((item) => item.name)).toEqual(["Opus spec"]);
    // UX round 1: the composer holds Enter while a search is pending.
    act(() => result.current?.setQuery("zzz"));
    expect(result.current?.items).toEqual([]);
    expect(result.current?.status).toBe("searching");

    debounce.held = false;
    convex.data.listProjectArtifacts = { page: [], isDone: true, continueCursor: "" };
    act(() => result.current?.setQuery("zzzz"));
    expect(result.current?.status).toBe("done");

    act(() => result.current?.setQuery("./"));
    expect(convex.projectArgs.at(-1)).toBe("skip");
    expect(result.current?.items).toEqual([]);
    expect(result.current?.status).toBeNull();
  });
});
