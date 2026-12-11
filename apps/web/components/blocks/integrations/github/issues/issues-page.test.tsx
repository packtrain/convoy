/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { api } from "@/convex/_generated/api";
import { IssuesPage } from "./issues-page";

// Closest: pull-requests-page.test.tsx, which renders the PR page; this is a separate page.
let status: unknown;
let results: unknown[] = [];
const paginatedArgs = vi.fn();
const loadHistory = vi.fn();
const updateIssue = vi.fn();
const readPermission = vi.fn();
const searchIssues = vi.fn();
const importIssues = vi.fn();
const linkIssue = vi.fn();
let projectRole = "member";
const taskLists = [
  { _id: "list_now", name: "Now", ref: "NOW", isDefault: false },
  { _id: "list_inbox", name: "Inbox", ref: "INBOX", isDefault: true },
];
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), loading: vi.fn(() => "toast_1") }));
vi.mock("sonner", () => ({ toast }));
let pageStatus = "Exhausted";
const linkedAccounts = {
  configured: true,
  organizations: [{ organizationId: "org_1", organizationSlug: "org", organizationName: "Org", account: { avatarUrl: null, login: "maya", githubUserId: 3, status: "active" } }],
};

/** Runs badges: two threads on acme/api#412, none elsewhere; `issueThreadRows` overrides them. */
type IssueThreadRow = { threadId: string; threadTitle: string; userName: string; cliType: string; status: string; updatedAt: number };
let issueThreadRows: IssueThreadRow[] | undefined;
const run = (threadId: string, status: string, overrides: Partial<IssueThreadRow> = {}): IssueThreadRow =>
  ({ threadId, threadTitle: `Run ${threadId}`, userName: "Maya", cliType: "codex", status, updatedAt: 1, ...overrides });
const issueThreads = vi.hoisted(() =>
  vi.fn((args: { projectId: string; owner: string; name: string; number: number }) =>
    args.projectId === "project_1" && args.owner === "acme" && args.name === "api" && args.number === 412
      ? (issueThreadRows ?? [run("thread_1", "streaming"), run("thread_2", "completed", { cliType: "claude-code" })])
      : []
  )
);
vi.mock("convex/react", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (getFunctionName(fn) === getFunctionName(api.projects.core.getByAlias)) return { _id: "project_1" };
    if (getFunctionName(fn) === getFunctionName(api.integrations.github.accounts.listMine)) return linkedAccounts;
    if (getFunctionName(fn) === getFunctionName(api.projects.members.getMyRole)) return projectRole;
    if (getFunctionName(fn) === getFunctionName(api.cli.threads.lists.listByAttachedIssue)) return [];
    if (getFunctionName(fn) === getFunctionName(api.integrations.github.issues.threads)) return issueThreads(args as Parameters<typeof issueThreads>[0]);
    return args === "skip" ? undefined : status;
  },
  usePaginatedQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (getFunctionName(fn) === getFunctionName(api.tasks.lists.list)) return { results: taskLists, status: "Exhausted", loadMore: vi.fn() };
    paginatedArgs(args);
    return { results, status: pageStatus, loadMore: vi.fn() };
  },
  useMutation: () => loadHistory,
  useAction: (fn: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(fn) === getFunctionName(api.integrations.github.trackedIssues.importAsTasks)
      ? importIssues
      : getFunctionName(fn) === getFunctionName(api.integrations.github.trackedIssues.link)
      ? linkIssue
      : getFunctionName(fn) === getFunctionName(api.integrations.github.states.updateIssue)
      ? updateIssue
      : getFunctionName(fn) === getFunctionName(api.integrations.github.issues.search)
        ? searchIssues
        : readPermission,
}));
vi.mock("@/lib/auth/hooks", () => ({ useAppConvexAuth: () => ({ isAuthenticated: true }), useAppSignOut: () => vi.fn() }));
vi.mock("@/lib/routing/current-org-project-context", () => ({ useCurrentOrgProject: () => ({ organizationId: "org_1" }) }));
let search = "";
vi.mock("@/lib/navigation", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/navigation")>()),
  useRouteParams: () => ({ organizationSlug: "org", projectAlias: "WEB" }),
  useNavigation: () => ({ location: { pathname: "/o/org/WEB/issues", search, hash: "" } }),
}));
vi.mock("@/components/blocks/thread/thread-task-selector-dialog", () => ({
  ThreadTaskSelectorDialog: ({ open, title, onSelectTask }: { open: boolean; title: string; onSelectTask: (task: { _id: string; refId: string }) => void }) =>
    open ? (
      <div role="dialog" aria-label={title}>
        <button onClick={() => onSelectTask({ _id: "task_5", refId: "WEB-5" })}>WEB-5</button>
      </div>
    ) : null,
}));
vi.mock("@/components/blocks/tasks/task-thread-composer", () => ({
  TaskThreadComposer: ({ issue }: { issue?: { ref: string } }) => <div>{`Composer for ${issue?.ref}`}</div>,
}));
vi.mock("./issue-reader", () => ({
  IssueReader: ({ repositoryId, number }: { repositoryId: string; number: number }) => <div aria-label="Issue reader">{`${repositoryId}#${number}`}</div>,
}));

beforeEach(() => {
  localStorage.clear();
  readPermission.mockResolvedValue(null);
  loadHistory.mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  search = "";
  results = [];
  pageStatus = "Exhausted";
  projectRole = "member";
  issueThreadRows = undefined;
  vi.clearAllMocks();
});

function link(id: number, name: string, repository: Record<string, unknown> = {}) {
  return {
    repositoryLinkId: `link_${id}`,
    repositoryId: `repo_${id}`,
    status: "active",
    accountLogin: "acme",
    connectedAt: 1,
    repository: { providerRepositoryId: id, owner: "acme", name, isPrivate: true, htmlUrl: "", syncStatus: "synced", openCount: 0, closedCount: 0, history: { started: true, complete: true, loading: false }, issuesImported: true, issues: { openCount: 2, closedCount: 0, counting: false, history: { started: true, complete: true, loading: false } }, ...repository },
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
      issue(7, {
        linkedPullRequests: [
          { number: 40, title: "First try", state: "closed", draft: false },
          { number: 45, title: "Fix the crash", state: "open", draft: false },
          { number: 46, title: "Later try", state: "merged", draft: false },
        ],
      }),
    ];
    render(<IssuesPage />);
    expect(screen.getByRole("heading", { name: "Issues" })).toBeTruthy();
    expect(screen.getByText("2 issues")).toBeTruthy();
    // The number and the time hold their place; the repository and author truncate.
    expect(screen.getByText("#412").parentElement?.textContent).toBe("acme/api#412· updated 2h ago· octocat· 3 comments");
    expect(screen.getByText("· 3 comments")).toBeTruthy();
    // Up to three labels, then a count naming the rest.
    expect(screen.getByText("p1")).toBeTruthy();
    expect(screen.queryByText("extra")).toBeNull();
    expect(screen.getByText("+1").getAttribute("title")).toBe("extra");
    // Each row's state, as on the PR list; the third glyph is the PR chip's.
    expect(screen.getAllByRole("img", { name: "Open" })).toHaveLength(3);
    expect(screen.getByTitle("maya")).toBeTruthy();
    // The runs badges of the threads on each issue.
    expect(screen.getByRole("button", { name: "2 threads: Working, Done" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /threads?:/ })).toHaveLength(1);
    // The newest open linked PR, with its state; it opens the PR reader.
    const pullRequest = screen.getByTitle("#45 Fix the crash");
    expect(pullRequest.getAttribute("href")).toBe("/o/org/WEB/pull-requests?repo=repo_2&pr=45");
    expect(within(pullRequest).getByRole("img", { name: "Open" })).toBeTruthy();
    expect(screen.queryByTitle(/#4[06] /)).toBeNull();
    // The title opens the reader.
    expect(screen.getByRole("link", { name: "Issue 412" }).getAttribute("href")).toBe("/o/org/WEB/issues?repo=repo_2&issue=412");
    // Start thread opens the new-thread composer with the issue attached.
    expect(screen.getAllByRole("link", { name: "Start thread" })[0].getAttribute("href")).toBe("/o/org/WEB/threads?attachedIssue=acme%2Fapi%23412");

    fireEvent.click(screen.getByRole("checkbox", { name: "Select all visible issues" }));
    expect(screen.getByText("2 of 2 selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByText("2 issues")).toBeTruthy();
  });

  // Closest: the test above, whose fixture has two threads; this one needs the 100-row cap.
  test("runs badges at the read cap say there may be more", () => {
    status = { configured: true, installUrl: null, canManage: true, setup: null, connections: [link(2, "api")] };
    results = [issue(412)];
    issueThreadRows = Array.from({ length: 100 }, (_, index) => run(`thread_${index}`, "failed"));
    render(<IssuesPage />);
    expect(screen.getByRole("button", { name: "100+ threads: Failed" })).toBeTruthy();
  });

  // Closest: the first test, which only checks the badges are there; this one opens them.
  test("runs badges open the Runs popover, a teammate's thread info-only; a viewer's only show", () => {
    status = { configured: true, installUrl: null, canManage: true, setup: null, connections: [link(2, "api")] };
    results = [issue(412)];
    issueThreadRows = [run("thread_1", "streaming", { threadTitle: "Fix the crash", userName: "Teammate" })];
    render(<IssuesPage />);
    fireEvent.click(screen.getByRole("button", { name: "1 thread: Working" }));
    // No own thread: the composer for this issue, under the teammate's info row.
    expect(screen.getByText("Fix the crash")).toBeTruthy();
    expect(screen.getByText("Composer for acme/api#412")).toBeTruthy();
    cleanup();

    projectRole = "viewer";
    render(<IssuesPage />);
    expect(screen.queryByRole("button", { name: "1 thread: Working" })).toBeNull();
    expect(screen.getByRole("img", { name: "1 thread: Working" })).toBeTruthy();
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
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", tab: "open", sort: "updated", order: "desc", repositoryId: undefined });
    fireEvent.pointerDown(screen.getByRole("button", { name: /^Filter by repository/ }), { button: 0, pointerType: "mouse" });
    fireEvent.click(screen.getByRole("menuitemradio", { name: "acme/api" }));
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", tab: "open", sort: "updated", order: "desc", repositoryId: "repo_2" });
    // A filtered empty list blames the filters, not the repositories.
    expect(screen.getByText("No open issues match these filters")).toBeTruthy();
    // Clearing unmounts the button, so focus moves to the search box, as the box's × does.
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Search issues" }));
  });

  test("Involves, labels and the sort narrow and order the query; the counts hide while Involves or a label filters", () => {
    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(2, "api")] };
    results = [issue(1, { labels: [{ name: "bug", color: "d73a4a" }] }), issue(2, { labels: [{ name: "ui", color: "000000" }] })];
    const view = render(<IssuesPage />);
    const openMenu = (name: string) => fireEvent.pointerDown(screen.getByRole("button", { name: new RegExp(`^${name}`) }), { button: 0, pointerType: "mouse" });
    expect(screen.getByRole("button", { name: "Open2" })).toBeTruthy();
    openMenu("Filter by involvement");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Assigned to you" }));
    expect(screen.getByRole("button", { name: /^Filter by involvement/ }).textContent).toBe("Involves: Assigned to you");
    expect(screen.getByRole("button", { name: "Open" })).toBeTruthy();
    // The menu offers the shown rows' labels.
    openMenu("Filter by label");
    expect(screen.getAllByRole("menuitemcheckbox").map((item) => item.textContent)).toEqual(["bug", "ui"]);
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "bug" }));
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", tab: "open", sort: "updated", order: "desc", involves: "assignee", labels: ["bug"], repositoryId: undefined });
    // The open menu keeps its items while the narrowed list loads.
    results = [];
    view.rerender(<IssuesPage />);
    expect(screen.getAllByRole("menuitemcheckbox").map((item) => item.textContent)).toEqual(["bug", "ui"]);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    openMenu("Sort issues");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Created on" }));
    expect(paginatedArgs).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "created", order: "desc" }));
    // The buttons name what they hold.
    expect(screen.getByRole("button", { name: "Sort issues, created on, newest first" }).textContent).toBe("Created · Newest");
    expect(screen.getByRole("button", { name: "Filter by label, Label: bug" })).toBeTruthy();
  });

  test("a page cut short by the row cap says so and offers Load more, on Open as in the pane", () => {
    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(2, "api")] };
    pageStatus = "CanLoadMore";
    const view = render(<IssuesPage />);
    expect(screen.getByText("No matches in the newest issues")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Load more" })).toBeTruthy();
    pageStatus = "LoadingMore";
    view.rerender(<IssuesPage />);
    expect(screen.queryByText("Importing closed issues…")).toBeNull();
    expect(screen.getByText("No matches in the newest issues")).toBeTruthy();

    pageStatus = "CanLoadMore";
    search = "?repo=repo_2&issue=1";
    view.rerender(<IssuesPage />);
    const browser = screen.getByRole("complementary", { name: "Issue browser" });
    expect(within(browser).getByText("No matches in the newest issues")).toBeTruthy();
  });

  test("the labels menu stops at ten picks and says why", () => {
    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(2, "api")] };
    results = [issue(1, { labels: Array.from({ length: 11 }, (_, index) => ({ name: `l${String(index).padStart(2, "0")}`, color: "" })) })];
    render(<IssuesPage />);
    fireEvent.pointerDown(screen.getByRole("button", { name: /^Filter by label/ }), { button: 0, pointerType: "mouse" });
    for (let index = 0; index < 10; index++) fireEvent.click(screen.getByRole("menuitemcheckbox", { name: `l0${index}`.slice(-3) }));
    expect(screen.getByRole("menuitemcheckbox", { name: "l10" }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Up to 10 labels")).toBeTruthy();
  });

  test("a search lists GitHub's hits in every state, unselectable, opening the reader; a tab clears it", async () => {
    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(2, "api")] };
    results = [issue(1, { labels: [{ name: 'say "hi"', color: "" }] })];
    const { _id, ...hit } = issue(9, { title: "Old crash", state: "not_planned" });
    void _id;
    searchIssues.mockResolvedValue({ issues: [hit], hasMore: false, incomplete: false, omittedRepositories: 0, failures: [] });
    const view = render(<IssuesPage />);
    // A label search can't quote: the list and the pane both say it's left out.
    fireEvent.pointerDown(screen.getByRole("button", { name: /^Filter by label/ }), { button: 0, pointerType: "mouse" });
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: 'say "hi"' }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search issues" }), { target: { value: "crash" } });
    await waitFor(() => expect(screen.getByRole("link", { name: "Old crash" })).toBeTruthy());
    expect(searchIssues).toHaveBeenLastCalledWith({ projectId: "project_1", query: "crash", sort: "updated", order: "desc", labels: ['say "hi"'], page: 1 });
    const leftOut = `Search can't filter by the label say "hi", so it's left out.`;
    expect(screen.getByText(leftOut)).toBeTruthy();
    expect(screen.getByRole("img", { name: "Closed as not planned" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Old crash" }).getAttribute("href")).toBe("/o/org/WEB/issues?repo=repo_2&issue=9");
    expect(screen.queryByRole("checkbox", { name: "Select issue #9" })).toBeNull();
    expect(screen.getByRole("button", { name: /^Open/ }).getAttribute("aria-pressed")).toBe("false");

    // The reader's pane keeps the search, and highlights the hit it opened.
    search = "?repo=repo_2&issue=9";
    view.rerender(<IssuesPage />);
    const browser = screen.getByRole("complementary", { name: "Issue browser" });
    await waitFor(() => expect(within(browser).getByRole("link", { name: "Old crash" }).getAttribute("aria-current")).toBe("page"));
    expect(within(browser).getByRole("img", { name: "Closed as not planned" })).toBeTruthy();
    expect(within(browser).getByText(leftOut)).toBeTruthy();
    search = "";
    view.rerender(<IssuesPage />);

    // Clearing hands focus back to the box, for the next query.
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Search issues" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search issues" }), { target: { value: "crash" } });
    fireEvent.click(screen.getByRole("button", { name: /^Open/ }));
    expect(screen.getByRole("link", { name: "Issue 1" })).toBeTruthy();
    expect((screen.getByRole("searchbox", { name: "Search issues" }) as HTMLInputElement).value).toBe("");
  });

  test("the tabs count each state; Closed lists closed issues with their glyphs and imports history, and its count waits for the whole history", () => {
    const issues = { openCount: 3, closedCount: 5, counting: false, history: { started: true, complete: false, loading: false, coveredThrough: 1 } };
    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(2, "api", { issues })] };
    results = [issue(1)];
    const view = render(<IssuesPage />);
    expect(screen.getByRole("button", { name: "Open3" }).getAttribute("aria-pressed")).toBe("true");
    // Every row shows its state, as PR rows do.
    expect(screen.getByRole("img", { name: "Open" })).toBeTruthy();
    expect(loadHistory).not.toHaveBeenCalled();

    results = [issue(1, { state: "completed" }), issue(2, { state: "not_planned" })];
    fireEvent.click(screen.getByRole("button", { name: /^Closed/ }));
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", tab: "closed", sort: "updated", order: "desc", repositoryId: undefined });
    expect(loadHistory).toHaveBeenCalledWith({ projectId: "project_1", repositoryId: undefined, more: false });
    expect(screen.getByRole("img", { name: "Closed as completed" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Closed as not planned" })).toBeTruthy();
    // Closed history isn't complete, so there's a Load more past the stored rows.
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(loadHistory).toHaveBeenLastCalledWith({ projectId: "project_1", repositoryId: undefined, more: true });

    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(2, "api", { issues: { ...issues, history: { started: true, complete: true, loading: false } } })] };
    view.rerender(<IssuesPage />);
    expect(screen.getByRole("button", { name: "Closed5" })).toBeTruthy();
  });

  test("Close on the selection asks first, closes each issue as the member, keeps the failed ones selected, and offers Reopen for the rest", async () => {
    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(2, "api")] };
    results = [issue(1), issue(2), issue(3)];
    readPermission.mockResolvedValue("triage");
    let finish: () => void = () => undefined;
    updateIssue.mockReturnValueOnce(new Promise((resolve) => (finish = () => resolve(null)))).mockRejectedValueOnce(new Error("Locked"));
    render(<IssuesPage />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select issue #1" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select issue #3" }));
    expect(screen.getByText("2 of 3 selected")).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Close" }), { button: 0, pointerType: "mouse" });
    fireEvent.click(screen.getByRole("menuitem", { name: /not planned/ }));
    expect(screen.getByRole("alertdialog", { name: "Close 2 issues as not planned?" })).toBeTruthy();
    expect(updateIssue).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close issues" }));
    await waitFor(() => expect(updateIssue).toHaveBeenCalledTimes(1));
    // While the batch runs, the selection can't change under it.
    expect(screen.getByRole("button", { name: "Clear" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("checkbox", { name: "Select issue #2" }).hasAttribute("disabled")).toBe(true);
    finish();
    await waitFor(() => expect(updateIssue).toHaveBeenCalledTimes(2));
    expect(updateIssue.mock.calls.map(([args]) => args)).toEqual([
      { projectId: "project_1", repositoryId: "repo_2", number: 1, state: "not_planned" },
      { projectId: "project_1", repositoryId: "repo_2", number: 3, state: "not_planned" },
    ]);
    await waitFor(() => expect(screen.getByText("1 of 3 selected")).toBeTruthy());
    expect(toast.error).toHaveBeenCalledWith("1 of 2 issues failed", { description: "#3: Locked" });
    const [message, options] = toast.mock.calls[0] as [string, { action: { label: string; onClick: () => void } }];
    expect(message).toBe("Closed as not planned: 1 issue");

    // A second batch on the failed issue, then the first toast's Reopen: it waits, and the selection stays locked until both finish.
    let finishRetry: () => void = () => undefined;
    updateIssue.mockReturnValueOnce(new Promise((resolve) => (finishRetry = () => resolve(null)))).mockResolvedValue(null);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Close" }), { button: 0, pointerType: "mouse" });
    fireEvent.click(screen.getByRole("menuitem", { name: /completed/ }));
    fireEvent.click(screen.getByRole("button", { name: "Close issue" }));
    await waitFor(() => expect(updateIssue).toHaveBeenCalledTimes(3));
    options.action.onClick();
    await Promise.resolve();
    expect(updateIssue).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("button", { name: "Clear" }).hasAttribute("disabled")).toBe(true);
    finishRetry();
    await waitFor(() => expect(updateIssue).toHaveBeenLastCalledWith({ projectId: "project_1", repositoryId: "repo_2", number: 1, state: "open" }));
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "Select issue #2" }).hasAttribute("disabled")).toBe(false));
  });

  test("a tracked issue's row shows its task ref after the title; its Tasks menu offers Import only while untracked", async () => {
    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(2, "api")] };
    results = [issue(1, { trackedTask: { taskId: "task_1", refNumber: 12 } }), issue(2)];
    render(<IssuesPage />);
    expect(screen.getByRole("link", { name: "WEB-12" }).getAttribute("href")).toBe("/o/org/WEB/tasks/WEB-12");

    const menus = screen.getAllByRole("button", { name: "Tasks" });
    fireEvent.pointerDown(menus[0], { button: 0, pointerType: "mouse" });
    // The tracked task opens from the menu.
    expect(screen.getByRole("menuitem", { name: /Open WEB-12/ }).getAttribute("href")).toBe("/o/org/WEB/tasks/WEB-12");
    expect(screen.queryByRole("menuitem", { name: /Import as task/ })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    const trigger = screen.getAllByRole("button", { name: "Tasks" })[1];
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
    fireEvent.click(screen.getByRole("menuitem", { name: /Import as task/ }));
    // It names the issue, with no description under the title.
    const dialog = await screen.findByRole("dialog", { name: "Import #2 as a task" });
    expect(within(dialog).queryByText(/Tracked in Convoy/)).toBeNull();
    // Closing hands focus back to the menu's button.
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  test("Link existing task on a row links the picked task and says when another task tracks the issue", async () => {
    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(2, "api")] };
    results = [issue(1)];
    linkIssue
      .mockResolvedValueOnce({ status: "linked", repositoryId: "repo_2", number: 1, taskId: "task_5", refId: "WEB-5" })
      .mockResolvedValueOnce({ status: "tracked", repositoryId: "repo_2", number: 1, taskId: "task_9", refId: "WEB-9" });
    render(<IssuesPage />);
    const pick = async () => {
      fireEvent.pointerDown(screen.getByRole("button", { name: "Tasks" }), { button: 0, pointerType: "mouse" });
      fireEvent.click(screen.getByRole("menuitem", { name: /Link existing task/ }));
      fireEvent.click(within(await screen.findByRole("dialog", { name: "Link #1 to a task" })).getByRole("button", { name: "WEB-5" }));
    };
    await pick();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Linked #1 to WEB-5", { id: "toast_1" }));
    await pick();
    await waitFor(() => expect(toast).toHaveBeenCalledWith("#1 is already tracked as WEB-9", { id: "toast_1" }));
    expect(linkIssue).toHaveBeenCalledWith({ taskId: "task_5", issue: { repositoryId: "repo_2", number: 1 } });
  });

  test("a member who can't create tasks gets no Tasks menu and no Import as tasks", () => {
    projectRole = "viewer";
    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(2, "api")] };
    results = [issue(1)];
    render(<IssuesPage />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all visible issues" }));
    expect(screen.queryByRole("button", { name: "Tasks" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Import as tasks" })).toBeNull();
  });

  test("Import as tasks on the selection imports into the default List, says what was skipped, and clears the selection", async () => {
    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(2, "api")] };
    results = [issue(1), issue(2), issue(3)];
    importIssues.mockResolvedValue({
      imported: [{ repositoryId: "repo_2", number: 1, taskId: "t1", refId: "WEB-1" }, { repositoryId: "repo_2", number: 2, taskId: "t2", refId: "WEB-2" }],
      tracked: [{ repositoryId: "repo_2", number: 3, taskId: "t0", refId: "WEB-9" }],
    });
    render(<IssuesPage />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all visible issues" }));
    fireEvent.click(screen.getByRole("button", { name: "Import as tasks" }));
    const dialog = screen.getByRole("dialog", { name: "Import 3 issues as tasks" });
    expect(within(dialog).getByRole("combobox", { name: "List" }).textContent).toContain("Inbox");
    fireEvent.click(within(dialog).getByRole("button", { name: "Import" }));
    await waitFor(() =>
      expect(importIssues).toHaveBeenCalledWith({
        projectId: "project_1",
        listId: "list_inbox",
        issues: [1, 2, 3].map((number) => ({ repositoryId: "repo_2", number })),
      })
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Imported 2 issues into Inbox", { description: "#3 is already tracked as WEB-9" }));
    expect(screen.getByText("3 issues")).toBeTruthy();
  });

  test("Import as tasks takes up to 10 issues at a time", () => {
    // Closest: the selection import above, whose three issues sit under the cap.
    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(2, "api")] };
    results = Array.from({ length: 11 }, (_, at) => issue(at + 1));
    render(<IssuesPage />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all visible issues" }));
    const button = screen.getByRole("button", { name: "Import as tasks" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe("Import up to 10 issues at a time");
  });

  test("the reader's browser pane lists Open, and a collapsed Closed that pages history when opened", () => {
    const issues = { openCount: 3, closedCount: 0, counting: false, history: { started: true, complete: false, loading: false, coveredThrough: 1 } };
    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(2, "api", { issues })] };
    results = Array.from({ length: 30 }, (_, index) => issue(index + 1, { state: "completed" }));
    search = "?repo=repo_2&issue=1";
    render(<IssuesPage />);
    const browser = screen.getByRole("complementary", { name: "Issue browser" });
    // Closed stays unread until it's opened.
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", tab: "open", sort: "updated", order: "desc", repositoryId: undefined });
    loadHistory.mockClear();
    fireEvent.click(within(browser).getByRole("button", { name: "Closed" }));
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", tab: "closed", sort: "updated", order: "desc", repositoryId: undefined });
    fireEvent.click(within(browser).getAllByRole("button", { name: "Load more" }).at(-1)!);
    expect(loadHistory).toHaveBeenLastCalledWith({ projectId: "project_1", repositoryId: undefined, more: true });
    // Its filter button carries the page's filters.
    fireEvent.keyDown(within(browser).getByRole("button", { name: "Filter issues" }), { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Created on" }));
    expect(paginatedArgs).toHaveBeenLastCalledWith(expect.objectContaining({ tab: "closed", sort: "created" }));
    expect(within(browser).getByRole("button", { name: /Filter issues/ }).textContent).toContain("Filters active");
  });

  test("?repo=&issue= opens the reader beside the browser pane, by repository id or owner/name", () => {
    status = { configured: true, installUrl: null, canManage: false, setup: null, connections: [link(1, "web"), link(2, "api")] };
    results = [issue(412), issue(7)];
    search = "?repo=acme%2Fapi&issue=412";
    const view = render(<IssuesPage />);
    expect(screen.getByLabelText("Issue reader").textContent).toBe("repo_2#412");
    const browser = screen.getByRole("complementary", { name: "Issue browser" });
    expect(within(browser).getByRole("link", { name: "Issue 412" }).getAttribute("aria-current")).toBe("page");
    expect(within(browser).getByRole("link", { name: "Issue 7" }).getAttribute("href")).toBe("/o/org/WEB/issues?repo=repo_2&issue=7");
    expect(within(browser).getByRole("link", { name: "Back to issues" }).getAttribute("href")).toBe("/o/org/WEB/issues");

    search = "?repo=repo_1&issue=nope";
    view.rerender(<IssuesPage />);
    expect(screen.queryByLabelText("Issue reader")).toBeNull();
    expect(screen.getByRole("heading", { name: "Issues" })).toBeTruthy();
  });
});
