/**
 * @vitest-environment jsdom
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { SIDEBAR_VIEW_THREADS_PAGE_SIZE } from "@/lib/threads/constants";
import { useSidebarViewFromUrl, useSidebarViewThreads } from "./use-sidebar-view-threads";

const mocks = vi.hoisted(() => ({
  usePaginatedQuery: vi.fn<
    (query: unknown, args: unknown, options: unknown) => unknown
  >(),
  loadMore: vi.fn(),
  location: { pathname: "/o/acme/WEB/threads", search: "", hash: "" },
  replace: vi.fn(),
}));

vi.mock("@/lib/navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigation: () => ({ location: mocks.location, push: vi.fn(), replace: mocks.replace }),
}));

vi.mock("convex/react", () => ({
  usePaginatedQuery: (query: unknown, args: unknown, options: unknown) =>
    mocks.usePaginatedQuery(query, args, options),
}));

const projectId = "project_1" as Id<"projects">;

function paginated(
  status: string,
  results: { _id: string }[] = []
): { results: unknown[]; status: string; loadMore: () => void } {
  return { results, status, loadMore: mocks.loadMore };
}

/** Every subscribed query answers `page`; a skipped one reports LoadingFirstPage, as Convex does. */
function answer(page: ReturnType<typeof paginated>) {
  mocks.usePaginatedQuery.mockImplementation((_query, args) =>
    args === "skip" ? paginated("LoadingFirstPage") : page
  );
}

/** The args the hook passed per query, keyed by function name. */
function queryArgs() {
  return Object.fromEntries(
    mocks.usePaginatedQuery.mock.calls.map(([query, args]) => [
      getFunctionName(query as FunctionReference<"query">),
      args,
    ])
  );
}

describe("useSidebarViewThreads (OS-1576, OS-2513)", () => {
  afterEach(() => {
    cleanup();
    mocks.usePaginatedQuery.mockReset();
    mocks.loadMore.mockReset();
  });

  test("skips every subscription while no view is open", () => {
    answer(paginated("CanLoadMore", [{ _id: "a" }]));

    const { result } = renderHook(() => useSidebarViewThreads(projectId, null));

    expect(queryArgs()).toEqual({
      "cli/threads/lists:listSharedByProject": "skip",
      "cli/threads/lists:listByProject": "skip",
    });
    // Nothing was asked for, so nothing is pending — a closed view must not
    // leave a skeleton behind it.
    expect(result.current.isLoading).toBe(false);
  });

  test("the shared view subscribes to the user's shared threads only", () => {
    answer(paginated("CanLoadMore", [{ _id: "a" }]));

    const { result } = renderHook(() => useSidebarViewThreads(projectId, "shared"));

    expect(queryArgs()).toEqual({
      "cli/threads/lists:listSharedByProject": { projectId },
      "cli/threads/lists:listByProject": "skip",
    });
    expect(result.current.threads).toHaveLength(1);
    expect(result.current.hasMore).toBe(true);
    expect(result.current.isLoading).toBe(false);
  });

  test("the background view subscribes to the project's background threads only", () => {
    answer(paginated("Exhausted", [{ _id: "b" }]));

    const { result } = renderHook(() => useSidebarViewThreads(projectId, "background"));

    expect(queryArgs()).toEqual({
      "cli/threads/lists:listSharedByProject": "skip",
      "cli/threads/lists:listByProject": { projectId, background: true },
    });
    expect(result.current.threads).toEqual([{ _id: "b" }]);
    expect(result.current.hasMore).toBe(false);
  });

  test("reports the first page as loading", () => {
    answer(paginated("LoadingFirstPage"));

    const { result } = renderHook(() => useSidebarViewThreads(projectId, "background"));

    expect(result.current.isLoading).toBe(true);
  });

  test("Load more asks for another page of the configured size", () => {
    answer(paginated("CanLoadMore"));
    const { result } = renderHook(() => useSidebarViewThreads(projectId, "shared"));

    result.current.loadMore();

    expect(mocks.loadMore).toHaveBeenCalledWith(SIDEBAR_VIEW_THREADS_PAGE_SIZE);
  });

  test("a loading page counts as more to come, not as an exhausted list", () => {
    answer(paginated("LoadingMore"));

    const { result } = renderHook(() => useSidebarViewThreads(projectId, "shared"));

    expect(result.current.isLoadingMore).toBe(true);
    expect(result.current.hasMore).toBe(true);
  });

  test("skips the subscription without a project", () => {
    answer(paginated("CanLoadMore"));

    const { result } = renderHook(() => useSidebarViewThreads(undefined, "background"));

    expect(queryArgs()["cli/threads/lists:listByProject"]).toBe("skip");
    expect(result.current.isLoading).toBe(false);
  });
});

// New describe: the hooks above read threads; this one owns the view's `?sidebar=` link (OS-3010 follow-up).
describe("useSidebarViewFromUrl", () => {
  // Like the real router, replacing the URL changes what the next render reads.
  beforeEach(() => {
    mocks.replace.mockImplementation((target: { query: URLSearchParams }) => {
      mocks.location.search = target.query.size ? `?${target.query}` : "";
    });
  });
  afterEach(() => {
    mocks.replace.mockReset();
    mocks.location.search = "";
  });

  test("opens the linked view and drops ?sidebar= so closing it leaves a clean URL", () => {
    mocks.location.search = "?sidebar=background&task=WEB-1";
    const { result } = renderHook(() => useSidebarViewFromUrl());

    expect(result.current[0]).toBe("background");
    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(mocks.replace.mock.calls[0][0]).toMatchObject({ pathname: "/o/acme/WEB/threads" });
    expect(mocks.replace.mock.calls[0][0].query.toString()).toBe("task=WEB-1");

    act(() => result.current[1](null));
    expect(result.current[0]).toBeNull();
  });

  test("opens a view whose ?sidebar= arrives after the first render, as a client navigation does", () => {
    const { result, rerender } = renderHook(() => useSidebarViewFromUrl());
    expect(result.current[0]).toBeNull();

    mocks.location.search = "?sidebar=background";
    rerender();

    expect(result.current[0]).toBe("background");
    expect(mocks.replace).toHaveBeenCalledTimes(1);
  });

  test("leaves the URL alone without the parameter", () => {
    const { result } = renderHook(() => useSidebarViewFromUrl());

    expect(result.current[0]).toBeNull();
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});
