/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { useRepositoryNames } from "./use-condition-options";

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
