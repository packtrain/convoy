/**
 * @vitest-environment jsdom
 */
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { appRoute } from "@/lib/navigation";
import { PullRequestBrowser, type BrowserFilters } from "./pull-request-browser";
import type { IntegrationStatus } from "./use-integration-status";

const paginatedArgs = vi.fn();
let results: unknown[] = [];
let compact = false;
let status = "Exhausted";
const setPullRequestCompactLayout = vi.fn();

vi.mock("@/lib/preferences/use-user-preferences", () => ({
  useUserPreferences: () => ({ pullRequestCompactLayout: compact, setPullRequestCompactLayout }),
}));

vi.mock("convex/react", () => ({
  usePaginatedQuery: (_fn: unknown, args: unknown) => {
    paginatedArgs(args);
    return { results, status, loadMore: vi.fn() };
  },
  useMutation: (fn: FunctionReference<"mutation">) =>
    getFunctionName(fn) === getFunctionName(api.integrations.github.mergeStatuses.request) ? requestMergeStatus : loadHistory,
  useAction: () => search,
}));
// The tooltip measures its trigger.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

// The pane shows from md up; tests start on a wide screen.
let wide = true;
window.matchMedia = ((query: string) => ({ matches: wide, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;

const loadHistory = vi.fn(async () => null);
const requestMergeStatus = vi.fn(async () => null);
const search = vi.fn();

afterEach(() => {
  cleanup();
  paginatedArgs.mockClear();
  results = [];
  compact = false;
  status = "Exhausted";
  connection.repository.history = { started: true, complete: false, loading: false };
  loadHistory.mockClear();
  requestMergeStatus.mockClear();
  wide = true;
  search.mockReset();
  setPullRequestCompactLayout.mockClear();
  localStorage.clear();
});

const connection = {
  repositoryLinkId: "link_1",
  repositoryId: "repo_1",
  status: "active",
  accountLogin: "acme",
  connectedAt: 1,
  repository: { providerRepositoryId: 1, owner: "acme", name: "web", isPrivate: true, htmlUrl: "", syncStatus: "synced", openCount: 0, closedCount: 0, counting: false, history: { started: true, complete: false, loading: false } },
} as unknown as IntegrationStatus["connections"][number];

const openFilters = () => fireEvent.keyDown(screen.getByRole("button", { name: "Filter pull requests" }), { key: "Enter" });

/** Merges partial changes the way the PR page does. */
function Browser({ initial = {}, you }: { initial?: Partial<BrowserFilters>; you?: number }) {
  const [filters, setFilters] = useState<BrowserFilters>({ sort: "updated", order: "desc", query: "", repositoryId: "repo_1", ...initial });
  return (
    <PullRequestBrowser
      projectId={"project_1" as Id<"projects">}
      active={[connection]}
      you={you}
      filters={filters}
      onFiltersChange={(change) => setFilters((current) => ({ ...current, ...change }))}
      current={{ repositoryId: "repo_1", number: 1 }}
      hrefFor={(repositoryId, number) => appRoute.projectPullRequest("org", "WEB", repositoryId, number)}
      backHref={appRoute.projectPullRequests("org", "WEB")}
    />
  );
}

describe("PullRequestBrowser", () => {
  test("the filter menu has no Reset filters, and its Compact layout switch saves the preference", () => {
    render(<Browser />);
    openFilters();
    expect(screen.queryByRole("menuitem", { name: "Reset filters" })).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Compact layout" }));
    expect(setPullRequestCompactLayout).toHaveBeenCalledWith(true);
  });

  test("compact layout draws each PR on one line, like a compact thread row", () => {
    compact = true;
    results = [
      { _id: "pr_1", repositoryId: "repo_1", number: 1, title: "Open one", author: "sam", state: "open", draft: false, labels: [], headRef: "feat/search", baseRef: "main", providerUpdatedAt: Date.now() - 4 * 86_400_000, archived: false, conflicts: false },
    ];
    render(<Browser />);
    const row = screen.getByRole("link", { name: /Open one/ }).closest("[data-browser-row]") as HTMLElement;
    expect(row.textContent).toBe("#1Open one4d");
  });

  test.each([
    [false, "card"],
    [true, "compact"],
  ])("with compact %s, the first page's skeleton rows are %s rows", (layout, shape) => {
    compact = layout;
    status = "LoadingFirstPage";
    render(<Browser />);
    const rows = [...screen.getByLabelText("Loading pull requests").querySelectorAll("[data-browser-row-skeleton]")];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.getAttribute("data-browser-row-skeleton") === shape)).toBe(true);
  });

  test("Closed's skeleton rows are compact, like its rows, whatever the layout", () => {
    status = "LoadingFirstPage";
    render(<Browser />);
    fireEvent.click(screen.getByRole("button", { name: "Closed" }));
    const skeletons = screen.getAllByLabelText("Loading pull requests");
    const closed = [...skeletons.at(-1)!.querySelectorAll("[data-browser-row-skeleton]")];
    expect(closed.length).toBeGreaterThan(0);
    expect(closed.every((row) => row.getAttribute("data-browser-row-skeleton") === "compact")).toBe(true);
  });

  test("rows drop the state icon, since the Open and Drafts sections already say it", () => {
    results = [
      { _id: "pr_1", repositoryId: "repo_1", number: 1, title: "Open one", author: "sam", state: "open", draft: false, labels: [], headRef: "a", baseRef: "main", providerUpdatedAt: Date.now(), archived: false, conflicts: false },
      { _id: "pr_2", repositoryId: "repo_1", number: 2, title: "Draft one", author: "sam", state: "open", draft: true, labels: [], headRef: "b", baseRef: "main", providerUpdatedAt: Date.now(), archived: false, conflicts: false },
    ];
    render(<Browser />);
    expect(screen.getByText("Open one")).toBeTruthy();
    expect(screen.queryByRole("img", { name: /^(Open|Draft)$/ })).toBeNull();
  });

  test("the list is resizable and remembers its width", () => {
    render(<Browser />);
    const handle = screen.getByRole("separator", { name: "Resize pull request list" });
    const width = Number(handle.getAttribute("aria-valuenow"));
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(Number(handle.getAttribute("aria-valuenow"))).toBe(width + 16);
    expect(localStorage.getItem("github:pr-browser-width")).toBe(String(width + 16));
    expect(screen.getByRole("complementary", { name: "Pull request browser" }).style.getPropertyValue("--browser-width")).toBe(`${width + 16}px`);
  });

  test("rows are laid out like thread cards: number, title, and time, then the branch", () => {
    results = [
      { _id: "pr_1", repositoryId: "repo_1", number: 1, title: "Open one", author: "sam", state: "open", draft: false, labels: [], headRef: "feat/search", baseRef: "main", providerUpdatedAt: Date.now() - 4 * 86_400_000, archived: false, conflicts: false },
    ];
    render(<Browser />);
    const link = screen.getByRole("link", { name: /Open one/ });
    const row = link.closest("[data-browser-row]") as HTMLElement;
    const [top, bottom] = [...row.querySelectorAll(":scope > div > div")].map((line) => line.textContent);
    expect(top).toBe("#1Open one4d ago");
    expect(bottom).toBe("feat/search");
    // The open PR gets the thread list's active ring.
    expect(row.className).toMatch(/ring-primary\/20/);
  });

  // docs/specs/github-integration.md → Merge status in the sidebar.
  const mergeRow = (number: number, extra: Record<string, unknown> = {}) => ({
    _id: `pr_${number}`,
    repositoryId: "repo_1",
    number,
    title: `PR ${number}`,
    author: "sam",
    state: "open",
    draft: false,
    labels: [],
    headRef: `branch-${number}`,
    baseRef: "main",
    providerUpdatedAt: Date.now(),
    archived: false,
    conflicts: false,
    mergeStatusDueAt: 0,
    ...extra,
  });
  const clean = { mergeable: "clean", mergeBlock: null, checks: null, review: null };

  // Closest: "rows are laid out like thread cards", whose row has no merge status.
  test("open rows end the branch line with a merge status icon that hover and focus explain; conflicts show once", async () => {
    results = [
      mergeRow(1, { mergeStatus: clean, mergeStatusDueAt: Date.now() + 60_000 }),
      mergeRow(2, { mergeStatus: { ...clean, mergeable: "conflicting", checks: "failure" }, conflicts: true }),
      mergeRow(3, { mergeStatus: { ...clean, mergeBlock: "blocked", review: "review_required" } }),
      mergeRow(4, { mergeStatus: { ...clean, mergeBlock: "blocked", review: "approved" } }),
      mergeRow(5, { mergeStatus: { ...clean, mergeable: "unknown", checks: "pending" } }),
      // Changes requested without a branch rule requiring reviews doesn't block, as in the reader.
      mergeRow(6, { mergeStatus: { ...clean, review: "changes_requested" } }),
      mergeRow(7, { draft: true, mergeStatus: clean }),
      mergeRow(8),
      mergeRow(9, { conflicts: true }),
      mergeRow(10, { mergeStatus: { ...clean, mergeable: "unknown", failed: true } }),
      // The stored Conflicts mark stands in while GitHub recomputes; GitHub's draft flag beats a stored row behind it.
      mergeRow(11, { mergeStatus: { ...clean, mergeable: "unknown", checks: "failure" }, conflicts: true }),
      mergeRow(12, { mergeStatus: { ...clean, draft: true } }),
    ];
    render(<Browser />);
    const rowOf = (number: number) => screen.getByRole("link", { name: `PR ${number}` }).closest("[data-browser-row]") as HTMLElement;
    const icon = (number: number) => within(rowOf(number)).getByRole("img");
    expect(Array.from({ length: 12 }, (_, index) => icon(index + 1).getAttribute("aria-label"))).toEqual([
      "Ready to merge",
      "Conflicts with main · Checks failed",
      "Review required",
      "Blocked by branch rules",
      "Checking mergeability · Checks running",
      "Ready to merge",
      "Draft: mark it ready for review to merge",
      "Loading merge status",
      "Conflicts with main",
      "Couldn't read the merge status from GitHub",
      "Conflicts with main · Checks failed",
      "Draft: mark it ready for review to merge",
    ]);
    expect(icon(1).querySelector("svg")!.getAttribute("class")).toMatch(/text-success/);
    expect(icon(2).querySelector("svg")!.getAttribute("class")).toMatch(/text-destructive/);
    // At the right end of the branch line.
    expect(icon(1).parentElement!.lastElementChild).toBe(icon(1));
    expect(icon(1).parentElement!.textContent).toBe("branch-1");

    fireEvent.focus(icon(2));
    expect((await screen.findByRole("tooltip")).textContent).toBe("Conflicts with main · Checks failed");

    // Every row due asks in one request; the fresh one waits.
    expect(requestMergeStatus).toHaveBeenCalledTimes(1);
    // Open's rows, then Drafts'.
    expect(requestMergeStatus).toHaveBeenCalledWith({ projectId: "project_1", pullRequestIds: ["pr_2", "pr_3", "pr_4", "pr_5", "pr_6", "pr_8", "pr_9", "pr_10", "pr_11", "pr_12", "pr_7"] });
  });

  // Closest: the test above, whose rows render once and are asked for once.
  test("a row still due is asked for again once the lease runs out, and a closed row has no icon", () => {
    vi.useFakeTimers();
    try {
      results = [mergeRow(1)];
      const { rerender } = render(<Browser />);
      rerender(<Browser />);
      expect(requestMergeStatus).toHaveBeenCalledTimes(1);
      act(() => void vi.advanceTimersByTime(45_000));
      expect(requestMergeStatus).toHaveBeenCalledTimes(2);
      // A stored read moves the due time, so a stale row asks again without waiting out the lease.
      results = [mergeRow(1, { mergeStatus: clean, mergeStatusDueAt: Date.now() - 1 })];
      rerender(<Browser />);
      expect(requestMergeStatus).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
    cleanup();
    results = [mergeRow(1, { state: "merged", mergeStatusDueAt: undefined })];
    render(<Browser />);
    expect(within(screen.getByRole("link", { name: "PR 1" }).closest("[data-browser-row]") as HTMLElement).queryByRole("img")).toBeNull();
  });

  // Closest: the icon test above, which renders on a wide screen with every group open.
  test("a hidden pane or a collapsed group asks for nothing; opening the group asks once", () => {
    results = [mergeRow(1), mergeRow(2, { draft: true })];
    wide = false;
    const { unmount } = render(<Browser />);
    expect(requestMergeStatus).not.toHaveBeenCalled();
    unmount();

    wide = true;
    localStorage.setItem("github:pr-browser-section:Open", "1");
    localStorage.setItem("github:pr-browser-section:Drafts", "1");
    render(<Browser />);
    expect(requestMergeStatus).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Drafts" }));
    expect(requestMergeStatus).toHaveBeenCalledTimes(1);
    expect(requestMergeStatus).toHaveBeenCalledWith({ projectId: "project_1", pullRequestIds: ["pr_2"] });
  });

  test("the filter menu is the thread list's dropdown: checked Sort by and Order radio items", () => {
    render(<Browser />);
    openFilters();
    const item = (name: string) => screen.getByRole("menuitemradio", { name });
    expect(item("Last updated").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(item("Created on"));
    expect(paginatedArgs.mock.lastCall?.[0].sort).toBe("created");
    openFilters();
    fireEvent.click(item("Oldest"));
    expect(paginatedArgs.mock.lastCall?.[0].order).toBe("asc");
    // One connected repository leaves nothing to pick.
    expect(screen.queryByText("All repositories")).toBeNull();
  });

  test("with a Linked GitHub account, Author and Assignee offer You to the lists and search (OS-2435)", () => {
    const { unmount } = render(<Browser />);
    openFilters();
    expect(screen.queryByText("All authors")).toBeNull();
    unmount();

    render(<Browser you={42} />);
    openFilters();
    const [authorYou, assigneeYou] = screen.getAllByRole("menuitemradio", { name: "You" });
    fireEvent.click(authorYou);
    expect(paginatedArgs.mock.lastCall?.[0]).toMatchObject({ author: "me", assignee: undefined });
    openFilters();
    fireEvent.click(screen.getAllByRole("menuitemradio", { name: "You" })[1] ?? assigneeYou);
    expect(paginatedArgs.mock.lastCall?.[0]).toMatchObject({ author: "me", assignee: "me" });
    expect(screen.getByText("Filters active")).toBeTruthy();
  });

  test("search is a bar under the header whose border lines up with the reader's tab row, and searches GitHub across states", async () => {
    results = [
      { _id: "pr_1", repositoryId: "repo_1", number: 1, title: "Open one", author: "sam", state: "open", draft: false, labels: [], headRef: "a", baseRef: "main", providerUpdatedAt: Date.now(), archived: false, conflicts: false },
    ];
    search.mockResolvedValue({
      pullRequests: [{ repositoryId: "repo_1", number: 40, title: "Old fix", author: "sam", state: "merged", draft: false, labels: [], providerCreatedAt: 1, providerUpdatedAt: Date.now() }],
      hasMore: false,
      incomplete: true,
      omittedRepositories: 0,
      failures: [],
    });
    render(<Browser />);
    const input = screen.getByRole("searchbox", { name: "Search pull requests" });
    const bar = input.closest("[data-search-bar]") as HTMLElement;
    // The reader's tab row is h-[41px] with a bottom border under the h-14 header.
    expect(bar.className).toMatch(/h-\[41px\].*border-b|border-b.*h-\[41px\]/);
    expect(bar.compareDocumentPosition(screen.getByText("Open")) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(4);
    fireEvent.change(input, { target: { value: "old fix" } });
    const hit = await screen.findByRole("link", { name: "Old fix" });
    expect(hit.getAttribute("href")).toBe("/o/org/WEB/pull-requests?repo=repo_1&pr=40");
    expect(screen.getByRole("img", { name: "Merged" })).toBeTruthy();
    expect(screen.queryByText("Open one")).toBeNull();
    expect(screen.getByText(/GitHub returned partial results/)).toBeTruthy();
    expect(search).toHaveBeenCalledWith({ projectId: "project_1", query: "old fix", repositoryId: "repo_1", sort: "updated", order: "desc", page: 1 });
  });

  test("Closed is a collapsed section that reads and imports nothing until opened", () => {
    render(<Browser />);
    expect(paginatedArgs.mock.calls.map(([args]) => args.tab)).not.toContain("closed");
    expect(loadHistory).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Closed" }));
    expect(paginatedArgs).toHaveBeenLastCalledWith(expect.objectContaining({ tab: "closed" }));
    expect(loadHistory).toHaveBeenCalledWith({ projectId: "project_1", repositoryId: "repo_1", more: false });
    // Every stored row is in, but GitHub has older pages, so Load more imports the next.
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(loadHistory).toHaveBeenLastCalledWith({ projectId: "project_1", repositoryId: "repo_1", more: true });
  });

  test("Closed sorted any other way than newest updated says how far back the imported history reaches", () => {
    connection.repository.history = { started: true, complete: false, loading: false, coveredThrough: Date.parse("2026-10-03T12:00:00Z") };
    render(<Browser initial={{ order: "asc" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Closed" }));
    expect(screen.getByText("Showing closed pull requests updated since Oct 3, 2026. Load more to go further back.")).toBeTruthy();
  });

  test("a failed search offers Retry, which asks for the same page again", async () => {
    search.mockRejectedValueOnce(new Error("GitHub could not be reached. Try again in a moment.")).mockResolvedValueOnce({
      pullRequests: [],
      hasMore: false,
      incomplete: false,
      omittedRepositories: 0,
      failures: [],
    });
    render(<Browser />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search pull requests" }), { target: { value: "fix" } });
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No matching pull requests")).toBeTruthy();
    expect(search.mock.calls.map(([args]) => args.page)).toEqual([1, 1]);
  });

  test("closed rows are compact with their state icon, and finished history has no Load more", () => {
    connection.repository.history = { started: true, complete: true, loading: false };
    results = [
      { _id: "pr_3", repositoryId: "repo_1", number: 3, title: "Shipped", author: "sam", state: "merged", draft: false, labels: [], headRef: "s", baseRef: "main", providerUpdatedAt: Date.now() - 86_400_000, archived: false, conflicts: false },
    ];
    render(<Browser />);
    fireEvent.click(screen.getByRole("button", { name: "Closed" }));
    const row = screen.getAllByRole("link", { name: "Shipped" }).at(-1)!.closest("[data-browser-row]") as HTMLElement;
    expect(row.querySelector('[aria-label="Merged"]')).toBeTruthy();
    expect(row.textContent).toBe("#3Shipped1d");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });
});
