/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { api } from "@/convex/_generated/api";
import { IssuesPage } from "./issues-page";

// Closest: pull-requests-page.test.tsx, which renders the PR page; this is a separate page.
let status: unknown;
let results: unknown[] = [];
const paginatedArgs = vi.fn();

vi.mock("convex/react", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (getFunctionName(fn) === getFunctionName(api.projects.core.getByAlias)) return { _id: "project_1" };
    return args === "skip" ? undefined : status;
  },
  usePaginatedQuery: (_fn: unknown, args: unknown) => {
    paginatedArgs(args);
    return { results, status: "Exhausted", loadMore: vi.fn() };
  },
}));
vi.mock("@/lib/auth/hooks", () => ({ useAppConvexAuth: () => ({ isAuthenticated: true }), useAppSignOut: () => vi.fn() }));
vi.mock("@/lib/routing/current-org-project-context", () => ({ useCurrentOrgProject: () => ({ organizationId: "org_1" }) }));
vi.mock("@/lib/navigation", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/navigation")>()),
  useRouteParams: () => ({ organizationSlug: "org", projectAlias: "WEB" }),
}));

afterEach(() => {
  cleanup();
  results = [];
  paginatedArgs.mockClear();
});

function link(id: number, name: string, repository: Record<string, unknown> = {}) {
  return {
    repositoryLinkId: `link_${id}`,
    repositoryId: `repo_${id}`,
    status: "active",
    accountLogin: "acme",
    connectedAt: 1,
    repository: { providerRepositoryId: id, owner: "acme", name, isPrivate: true, htmlUrl: "", syncStatus: "synced", openCount: 0, closedCount: 0, history: { started: true, complete: true, loading: false }, issuesImported: true, ...repository },
  };
}

const issue = (number: number, overrides: Record<string, unknown> = {}) => ({
  _id: `issue_${number}`,
  repositoryId: "repo_2",
  number,
  title: `Issue ${number}`,
  state: "open",
  author: "octocat",
  labels: [],
  assignees: [],
  commentCount: 0,
  providerCreatedAt: 0,
  providerUpdatedAt: Date.now() - 2 * 3600_000,
  ...overrides,
});

describe("IssuesPage", () => {
  test("lists open issues under an always-shown header, with their repository, labels, comments, and assignees", () => {
    status = { configured: true, installUrl: null, canManage: true, setup: null, connections: [link(1, "web"), link(2, "api")] };
    results = [
      issue(412, { labels: [{ name: "bug", color: "d73a4a" }, { name: "ui", color: "" }, { name: "p1", color: "000000" }, { name: "extra", color: "ffffff" }], commentCount: 3, assignees: [{ login: "maya", avatarUrl: null }] }),
      issue(7),
    ];
    render(<IssuesPage />);
    expect(screen.getByRole("heading", { name: "Issues" })).toBeTruthy();
    expect(screen.getByText("2 issues")).toBeTruthy();
    expect(screen.getByText("acme/api #412 · octocat · 2h")).toBeTruthy();
    expect(screen.getByText("· 3 comments")).toBeTruthy();
    // Up to three labels.
    expect(screen.getByText("p1")).toBeTruthy();
    expect(screen.queryByText("extra")).toBeNull();
    expect(screen.getByTitle("maya")).toBeTruthy();

    fireEvent.click(screen.getByRole("checkbox", { name: "Select all visible issues" }));
    expect(screen.getByText("2 of 2 selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByText("2 issues")).toBeTruthy();
  });

  test("the selection drops an issue that leaves the list", () => {
    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(2, "api")] };
    results = [issue(1), issue(2)];
    const view = render(<IssuesPage />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select issue #1" }));
    expect(screen.getByText("1 of 2 selected")).toBeTruthy();
    results = [issue(2)];
    view.rerender(<IssuesPage />);
    expect(screen.getByText("1 issue")).toBeTruthy();
  });

  test("before a pass lists a repository's issues, an empty list says they are importing; a failed one says why", () => {
    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(1, "web", { issuesImported: false })] };
    const view = render(<IssuesPage />);
    expect(screen.getByText("Importing issues…")).toBeTruthy();
    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(1, "web", { syncStatus: "error", error: "GitHub sync failed" })] };
    view.rerender(<IssuesPage />);
    expect(screen.getByText("Couldn't import issues")).toBeTruthy();
    expect(screen.queryByText(/Showing the last successful update/)).toBeNull();
  });

  test("no open issues says so, and the repository filter narrows the query", () => {
    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(1, "web"), link(2, "api")] };
    render(<IssuesPage />);
    expect(screen.getByText("No open issues")).toBeTruthy();
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", repositoryId: undefined });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Filter by repository" }), { button: 0, pointerType: "mouse" });
    fireEvent.click(screen.getByRole("menuitemradio", { name: "acme/api" }));
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", repositoryId: "repo_2" });
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeTruthy();
  });
});
