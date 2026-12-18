/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { useConditionOptions, useRepositoryNames } from "./use-condition-options";

// New file: the page and list tests mock `api` with stable strings, which hides how the real proxy behaves.
const client = vi.hoisted(() => ({ query: vi.fn() }));
const toastMock = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({ useConvex: () => client }));
vi.mock("@/lib/errors", () => ({ showConvexErrorToast: toastMock }));

describe("useRepositoryNames", () => {
  afterEach(() => {
    cleanup();
    client.query.mockReset();
    toastMock.mockReset();
  });

  test("reads once however often the form renders, though each api lookup is a new reference", async () => {
    client.query.mockResolvedValue([{ id: "repo_1", name: "acme/web" }]);
    const { result, rerender } = renderHook(() => useRepositoryNames("project_1" as never));
    await waitFor(() => expect(result.current?.get("repo_1")).toBe("acme/web"));
    for (let index = 0; index < 5; index++) rerender();
    expect(client.query).toHaveBeenCalledTimes(1);
  });

  test("a read that throws at once or rejects is null, not an empty list, and shows a toast", async () => {
    client.query.mockImplementation(() => {
      throw new Error("cached error");
    });
    const thrown = renderHook(() => useRepositoryNames("project_1" as never));
    await waitFor(() => expect(thrown.result.current).toBeNull());
    client.query.mockRejectedValue(new Error("Too many bytes read"));
    const rejected = renderHook(() => useRepositoryNames("project_2" as never));
    await waitFor(() => expect(rejected.result.current).toBeNull());
    expect(toastMock).toHaveBeenCalledTimes(2);
  });
});

// Closest: the tests above, which read one query per project; here one project switches between two.
describe("useConditionOptions", () => {
  afterEach(() => {
    cleanup();
    client.query.mockReset();
  });

  test("switching from pull requests to issues offers none of the pull requests' values while the issues load", async () => {
    let finishIssues: (value: unknown) => void = () => {};
    client.query.mockImplementation((query: never) =>
      getFunctionName(query).endsWith("issueConditionOptions")
        ? new Promise((resolve) => (finishIssues = resolve))
        : Promise.resolve({ targetBranches: ["main"], labels: ["from-prs"], authors: [] })
    );
    const { result, rerender } = renderHook(({ fromIssues }) => useConditionOptions("project_1" as never, fromIssues), { initialProps: { fromIssues: false } });
    await waitFor(() => expect(result.current.labels).toEqual(["from-prs"]));
    rerender({ fromIssues: true });
    expect(result.current.labels).toEqual([]);
    finishIssues({ targetBranches: [], labels: ["needs-triage"], authors: [] });
    await waitFor(() => expect(result.current.labels).toEqual(["needs-triage"]));
  });
});
