/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { errors } from "@/convex/integrations/github/errors";
import { appRoute, href } from "@/lib/navigation";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { IssueReader } from "./issue-reader";

// Closest: pull-request-reader.test.tsx, which renders PullRequestReader; the issue reader is its own component.
let stored: unknown;
let taskSummaries: unknown;
const summaryReads: unknown[] = [];
let linkedAccounts: unknown;
const readOverview = vi.fn();
const readPermission = vi.fn();
const createComment = vi.fn();
const updateIssue = vi.fn();
const editIssue = vi.fn();
const listLabels = vi.fn();
const updateLabels = vi.fn();
const listAssignable = vi.fn();
const updateAssignees = vi.fn();
const linkIssue = vi.fn();
const importIssues = vi.fn();
const replace = vi.fn();
const unlinkIssue = vi.fn();
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), loading: vi.fn(() => "toast_1") }));
vi.mock("sonner", () => ({ toast }));
const name = (fn: Parameters<typeof getFunctionName>[0]) => getFunctionName(fn);

let backlogIsDefault = false;
vi.mock("convex/react", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (name(fn) === name(api.tasks.core.getSummariesByIds)) summaryReads.push(args);
    if (args === "skip") return undefined;
    return {
      [name(api.tasks.core.getSummariesByIds)]: taskSummaries,
      [name(api.integrations.github.issues.get)]: stored,
      [name(api.integrations.github.accounts.listMine)]: linkedAccounts,
      [name(api.projects.members.getMyRole)]: "member",
      [name(api.cli.threads.lists.listByAttachedIssue)]:
        (args as { number?: number } | undefined)?.number === 7 ? [issueThread] : [],
      // Every member's threads: the viewer's own, plus a teammate's the reader can't open.
      [name(api.integrations.github.issues.threads)]: (args as { number?: number } | undefined)?.number === 7 ? [{ threadId: "thread_1" }, { threadId: "thread_9" }] : [],
    }[name(fn)];
  },
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (name(fn) === name(api.integrations.github.trackedIssues.unlink) ? unlinkIssue : vi.fn()),
  usePaginatedQuery: () => ({
    results: [
      { _id: "list_inbox", type: "list", name: "Inbox", ref: "INBOX", isDefault: !backlogIsDefault },
      { _id: "list_sprint", type: "list", name: "Sprint 1", ref: "SPRINT", isDefault: false },
    ],
    status: "Exhausted",
    loadMore: vi.fn(),
  }),
  useAction: (fn: Parameters<typeof getFunctionName>[0]) =>
    ({
      [name(api.integrations.github.issues.readOverview)]: readOverview,
      [name(api.integrations.github.accounts.readRepositoryPermission)]: readPermission,
      [name(api.integrations.github.comments.create)]: createComment,
      [name(api.integrations.github.states.updateIssue)]: updateIssue,
      [name(api.integrations.github.issues.update)]: editIssue,
      [name(api.integrations.github.labels.list)]: listLabels,
      [name(api.integrations.github.labels.update)]: updateLabels,
      [name(api.integrations.github.assignees.list)]: listAssignable,
      [name(api.integrations.github.assignees.update)]: updateAssignees,
      [name(api.integrations.github.trackedIssues.link)]: linkIssue,
      [name(api.integrations.github.trackedIssues.importAsTasks)]: importIssues,
    })[name(fn)] ?? vi.fn(),
}));
vi.mock("@/lib/navigation", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/navigation")>()),
  useNavigation: () => ({ location: { pathname: "/", search: "", hash: "" }, push: vi.fn(), replace }),
}));
vi.mock("@/components/blocks/thread/thread-task-selector-dialog", () => ({
  ThreadTaskSelectorDialog: ({ open, title, onSelectTask }: { open: boolean; title: string; onSelectTask: (task: { _id: string; refId: string }) => void }) =>
    open ? (
      <div role="dialog" aria-label={title}>
        <button onClick={() => onSelectTask({ _id: "task_5", refId: "WEB-5" })}>WEB-5</button>
      </div>
    ) : null,
}));
const threadComposers: { issue: { ref: string } }[] = [];
vi.mock("@/components/blocks/tasks/task-thread-composer", () => ({
  TaskThreadComposer: (props: { issue: { ref: string } }) => {
    threadComposers.push(props);
    return <textarea aria-label="Thread composer" />;
  },
}));
vi.mock("@/components/blocks/thread/thread-list-item", () => ({
  ThreadListItem: ({ chat }: { chat: { title: string } }) => <span>{chat.title}</span>,
}));
vi.mock("@/components/ai-elements/message", () => ({ MessageResponse: ({ children }: { children: string }) => <div>{children}</div> }));
vi.mock("@/components/ui/avatar", () => ({
  Avatar: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  AvatarImage: () => null,
  AvatarFallback: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

const live = {
  number: 7,
  title: "Login fails on Safari",
  state: "open",
  author: "octocat",
  authorId: 1,
  assigneeIds: [1],
  labels: [{ name: "bug", color: "d73a4a" }],
  assignees: [{ login: "maya", avatarUrl: null }],
  commentCount: 1,
  providerCreatedAt: Date.now() - 3 * 86_400_000,
  providerUpdatedAt: Date.now() - 3_600_000,
};
const issue = { _id: "issue_7", repositoryId: "repo_1", ...live };
const issueThread = { _id: "thread_1", title: "Fix Safari login", status: "completed", cliType: "codex", createdAt: Date.now() - 60_000, lastActivityAt: Date.now() - 60_000, hasUnread: false, isDone: false };
const overview = {
  issue: live,
  body: "Steps to reproduce",
  milestone: { title: "v2", url: "https://github.com/acme/web/milestone/1" },
  comments: [{ id: 91, author: "sam", authorId: 3, authorAvatarUrl: null, body: "Same here", createdAt: Date.now() - 7_200_000, url: "https://github.com/c/91" }],
  events: [
    { id: "1", kind: "labeled", actor: "maya", at: Date.now() - 2 * 86_400_000, subject: "bug", url: null },
    { id: "2", kind: "assigned", actor: "maya", at: Date.now() - 2 * 86_400_000 + 1, subject: "maya", url: null },
    { id: "3", kind: "closed", actor: "sam", at: Date.now() - 86_400_000, subject: "", url: null, reason: "not_planned" },
    { id: "4", kind: "reopened", actor: "sam", at: Date.now() - 86_400_000 + 1, subject: "", url: null },
  ],
};
const status = {
  configured: true,
  installUrl: null,
  canManage: false,
  setup: null,
  connections: [{ repositoryLinkId: "link_1", repositoryId: "repo_1", status: "active", accountLogin: "acme", connectedAt: 1, repository: { owner: "acme", name: "web", htmlUrl: "https://github.com/acme/web" } }],
};
const account = (githubUserId: number) => ({
  configured: true,
  organizations: [{ organizationId: "org_1", organizationSlug: "org", organizationName: "Org", account: { avatarUrl: null, login: "maya", githubUserId, status: "active" } }],
});

function renderReader(number = 7) {
  return render(
    <IssueReader
      projectId={"project_1" as Id<"projects">}
      repositoryId="repo_1"
      number={number}
      status={status as never}
      organizationSlug="org"
      projectAlias="WEB"
      listHref={appRoute.projectIssues("org", "WEB")}
    />
  );
}

beforeEach(() => {
  localStorage.clear();
  stored = { issue };
  linkedAccounts = { configured: true, organizations: [] };
  readOverview.mockResolvedValue(overview);
  readPermission.mockResolvedValue("read");
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("IssueReader", () => {
  test("shows the breadcrumb, the description, Activity's comments and events, and the sidebar", async () => {
    stored = {
      issue: {
        ...issue,
        linkedPullRequests: [
          { number: 45, title: "Patch the Safari check", state: "merged", draft: false },
          { number: 52, title: "Retry the cookie", state: "open", draft: true },
        ],
      },
    };
    renderReader();
    const breadcrumb = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(breadcrumb).getByRole("link", { name: "Issues" }).getAttribute("href")).toBe("/o/org/WEB/issues");
    expect(within(breadcrumb).getByText("#7")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open on GitHub" }).getAttribute("href")).toBe("https://github.com/acme/web/issues/7");
    expect(screen.getByRole("heading", { name: /Login fails on Safari/ })).toBeTruthy();

    expect(await screen.findByText("Steps to reproduce")).toBeTruthy();
    expect(screen.getByText("Same here")).toBeTruthy();
    expect(screen.getByText("octocat opened this issue")).toBeTruthy();
    expect(screen.getByText("maya added the bug label")).toBeTruthy();
    expect(screen.getByText("maya self-assigned this")).toBeTruthy();
    expect(screen.getByText("sam closed this as not planned")).toBeTruthy();
    expect(screen.getByText("sam reopened this")).toBeTruthy();

    const sidebar = screen.getByRole("complementary", { name: "Issue properties" });
    // The state first, so a narrow page shows it right under the title; then GitHub's order, then Convoy's own rows.
    expect(within(sidebar).getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual(["State", "Assignees", "Labels", "Milestone", "Task", "Threads", "Pull requests"]);
    expect(within(sidebar).getByText("Open")).toBeTruthy();
    expect(screen.getAllByText("Open")).toHaveLength(1);
    expect(within(sidebar).getByText("maya")).toBeTruthy();
    expect(within(sidebar).getByText("bug")).toBeTruthy();
    expect(within(sidebar).getByRole("link", { name: "v2" })).toBeTruthy();
    // The Pull requests row lists every linked PR, newest first, with its state; each opens the PR reader.
    const pullRequests = within(sidebar).getAllByTitle(/^#\d+ /);
    expect(pullRequests.map((link) => [link.getAttribute("href"), link.textContent])).toEqual([
      ["/o/org/WEB/pull-requests?repo=repo_1&pr=52", "#52Retry the cookie"],
      ["/o/org/WEB/pull-requests?repo=repo_1&pr=45", "#45Patch the Safari check"],
    ]);
    expect(within(pullRequests[0]).getByRole("img", { name: "Draft" })).toBeTruthy();
    expect(within(pullRequests[1]).getByRole("img", { name: "Merged" })).toBeTruthy();
    expect(readOverview).toHaveBeenCalledWith({ projectId: "project_1", repositoryId: "repo_1", number: 7 });
    // The Threads row lists the issue's threads; Activity lists them too.
    expect(within(sidebar).getByText("Fix Safari login")).toBeTruthy();
    expect(within(sidebar).getByRole("button", { name: "Start a thread" }).closest("h3")?.textContent).toBe("Threads");
    // A teammate's thread the row's runs badge counts is named, not missing.
    expect(within(sidebar).getByText("+1 thread by a teammate")).toBeTruthy();
    // One properties list at every width: no second summary row.
    expect(screen.queryByRole("region", { name: "Issue summary" })).toBeNull();
  });

  test("Refresh and the Activity sort keep the composer and its draft mounted", async () => {
    linkedAccounts = account(3);
    renderReader();
    await screen.findByText("Steps to reproduce");
    const input = screen.getByPlaceholderText("Leave a comment on GitHub...");
    readOverview.mockResolvedValue({ ...overview, body: "Updated steps" });
    fireEvent.click(screen.getByRole("button", { name: "Refresh from GitHub" }));
    // Unmounting the draft would discard its unsent files.
    expect(screen.getByPlaceholderText("Leave a comment on GitHub...")).toBe(input);
    expect(await screen.findByText("Updated steps")).toBeTruthy();
    expect(screen.getByPlaceholderText("Leave a comment on GitHub...")).toBe(input);
    expect(readOverview).toHaveBeenCalledTimes(2);

    // Oldest first moves the composer below the stream, without remounting it.
    fireEvent.pointerDown(screen.getByRole("button", { name: /^Filter timeline/ }), { button: 0, pointerType: "mouse" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Oldest first" }));
    expect(screen.getByPlaceholderText("Leave a comment on GitHub...")).toBe(input);
  });

  test("a comment posted while a read is on its way stays in Activity when the older answer lands", async () => {
    linkedAccounts = account(3);
    let answer: (value: unknown) => void = () => {};
    readOverview.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    createComment.mockResolvedValue({ id: 92, author: "maya", authorId: 3, authorAvatarUrl: null, body: "On it", createdAt: Date.now(), url: "https://github.com/c/92" });
    renderReader();
    fireEvent.change(screen.getByPlaceholderText("Leave a comment on GitHub..."), { target: { value: "On it" } });
    fireEvent.click(screen.getByRole("button", { name: "Send comment" }));
    await waitFor(() => expect(createComment).toHaveBeenCalled());
    // GitHub read the comments before the post landed.
    answer(overview);
    expect(await screen.findByText("Steps to reproduce")).toBeTruthy();
    expect(screen.getByText("On it")).toBeTruthy();
    expect(screen.getAllByText("Same here")).toHaveLength(1);
  });

  test("with a Linked GitHub account the composer adds a comment, and the member's own comments can be edited", async () => {
    linkedAccounts = account(3);
    createComment.mockResolvedValue({ id: 92, author: "maya", authorId: 3, authorAvatarUrl: null, body: "On it", createdAt: Date.now(), url: "https://github.com/c/92" });
    renderReader();
    await screen.findByText("Steps to reproduce");
    // Threads first, as on a PR; the thread composer starts threads with the issue attached.
    const modes = screen.getAllByRole("button", { name: "Start a thread" });
    expect(modes.some((button) => button.getAttribute("aria-pressed") === "true")).toBe(true);
    expect(threadComposers.at(-1)?.issue).toEqual({ owner: "acme", name: "web", number: 7, ref: "acme/web#7" });
    fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
    expect(screen.getByRole("button", { name: "Add comment" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Comment actions" })).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText("Leave a comment on GitHub..."), { target: { value: "On it" } });
    fireEvent.click(screen.getByRole("button", { name: "Send comment" }));
    await waitFor(() => expect(createComment).toHaveBeenCalledWith({ projectId: "project_1", repositoryId: "repo_1", number: 7, body: "On it", files: [] }));
    expect(await screen.findByText("On it")).toBeTruthy();
  });

  test("Close issue's menu closes as not planned as the member, and the toast's Reopen reopens it", async () => {
    linkedAccounts = account(3);
    readPermission.mockResolvedValue("triage");
    updateIssue.mockResolvedValue(null);
    renderReader();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Close as" }), { button: 0, pointerType: "mouse" });
    fireEvent.click(screen.getByRole("menuitem", { name: /not planned/ }));
    await waitFor(() => expect(updateIssue).toHaveBeenCalledWith({ projectId: "project_1", repositoryId: "repo_1", number: 7, state: "not_planned" }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const [message, options] = toast.mock.calls[0] as [string, { action: { label: string; onClick: () => void } }];
    expect(message).toBe("Closed as not planned: #7");
    expect(options.action.label).toBe("Reopen");
    // A header write still on its way: the earlier toast's Reopen waits for it, and the header stays disabled.
    let finish: () => void = () => undefined;
    updateIssue.mockReturnValueOnce(new Promise((resolve) => (finish = () => resolve(null))));
    fireEvent.click(screen.getByRole("button", { name: "Close as completed" }));
    await waitFor(() => expect(updateIssue).toHaveBeenCalledTimes(2));
    options.action.onClick();
    await Promise.resolve();
    expect(updateIssue).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Close as completed" }).hasAttribute("disabled")).toBe(true);
    finish();
    await waitFor(() => expect(updateIssue).toHaveBeenLastCalledWith({ projectId: "project_1", repositoryId: "repo_1", number: 7, state: "open" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Close as completed" }).hasAttribute("disabled")).toBe(false));
  });

  // Closest: the comment test above, which writes comments; these write the issue itself.
  test("the author renames the issue and edits its description as the member", async () => {
    linkedAccounts = account(1);
    stored = { issue: null };
    editIssue.mockImplementation(async ({ title, body }: { title?: string; body?: string }) => ({ title: title ?? "Login fails on Safari", body: body ?? "Steps to reproduce" }));
    renderReader();
    await screen.findByText("Steps to reproduce");
    const title = screen.getByRole("textbox", { name: "Issue title" });
    fireEvent.focus(title);
    fireEvent.change(title, { target: { value: "Login fails on Safari 18" } });
    fireEvent.blur(title);
    await waitFor(() => expect(editIssue).toHaveBeenCalledWith({ projectId: "project_1", repositoryId: "repo_1", number: 7, title: "Login fails on Safari 18" }));
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Issue title" }) as HTMLTextAreaElement).value).toBe("Login fails on Safari 18"));

    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Edit description" }), { target: { value: "Open Safari, sign in" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(editIssue).toHaveBeenLastCalledWith({ projectId: "project_1", repositoryId: "repo_1", number: 7, body: "Open Safari, sign in" }));
    expect(await screen.findByText("Open Safari, sign in")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Edit description" })).toBeNull();

    // Leading spaces are markdown (an indented code block), so they count as a change.
    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Edit description" }), { target: { value: "    Open Safari, sign in" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(editIssue).toHaveBeenLastCalledWith({ projectId: "project_1", repositoryId: "repo_1", number: 7, body: "    Open Safari, sign in" }));
  });

  test("an unsaved description survives a Refresh, and one that fails", async () => {
    linkedAccounts = account(1);
    renderReader();
    await screen.findByText("Steps to reproduce");
    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Edit description" }), { target: { value: "Half typed" } });
    readOverview.mockResolvedValueOnce({ ...overview, body: "Changed on GitHub" });
    fireEvent.click(screen.getByRole("button", { name: "Refresh from GitHub" }));
    await waitFor(() => expect(readOverview).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh from GitHub" }).hasAttribute("disabled")).toBe(false));
    expect((screen.getByRole("textbox", { name: "Edit description" }) as HTMLTextAreaElement).value).toBe("Half typed");
    readOverview.mockRejectedValueOnce(new Error("GitHub could not be reached. Try again in a moment."));
    fireEvent.click(screen.getByRole("button", { name: "Refresh from GitHub" }));
    expect(await screen.findByText("GitHub could not be reached. Try again in a moment.")).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Edit description" }) as HTMLTextAreaElement).value).toBe("Half typed");
  });

  test("a title answer landing after a body save keeps the new body, and the title is read-only while it saves", async () => {
    linkedAccounts = account(1);
    stored = { issue: null };
    let answerTitle: (value: unknown) => void = () => {};
    editIssue.mockReturnValueOnce(new Promise((resolve) => (answerTitle = resolve)));
    editIssue.mockResolvedValueOnce({ title: "Login fails on Safari", body: "New body" });
    renderReader();
    await screen.findByText("Steps to reproduce");
    const title = screen.getByRole("textbox", { name: "Issue title" });
    fireEvent.focus(title);
    fireEvent.change(title, { target: { value: "Renamed" } });
    fireEvent.blur(title);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Issue title" }).hasAttribute("readonly")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Edit description" }), { target: { value: "New body" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("New body")).toBeTruthy();
    // GitHub read the body before the body save landed.
    answerTitle({ title: "Renamed", body: "Steps to reproduce" });
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Issue title" }) as HTMLTextAreaElement).value).toBe("Renamed"));
    expect(screen.getByText("New body")).toBeTruthy();
    expect(screen.queryByText("Steps to reproduce")).toBeNull();
  });

  test("⌘Enter while a description save runs sends it once", async () => {
    linkedAccounts = account(1);
    editIssue.mockReturnValue(new Promise(() => undefined));
    renderReader();
    await screen.findByText("Steps to reproduce");
    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    const editor = screen.getByRole("textbox", { name: "Edit description" });
    fireEvent.change(editor, { target: { value: "New body" } });
    fireEvent.keyDown(editor, { key: "Enter", metaKey: true });
    fireEvent.keyDown(editor, { key: "Enter", metaKey: true });
    fireEvent.keyDown(editor, { key: "Escape" });
    await waitFor(() => expect(editIssue).toHaveBeenCalledTimes(1));
    // Text typed now would be lost when the save lands.
    expect(screen.getByRole("textbox", { name: "Edit description" }).hasAttribute("readonly")).toBe(true);
  });

  test("with triage access, Edit assignees assigns on the issue", async () => {
    linkedAccounts = account(3);
    readPermission.mockResolvedValue("triage");
    listAssignable.mockResolvedValue([{ login: "sam", avatarUrl: null }]);
    updateAssignees.mockResolvedValue([{ login: "sam", avatarUrl: null }]);
    renderReader();
    const sidebar = screen.getByRole("complementary", { name: "Issue properties" });
    await waitFor(() => expect(within(sidebar).getByRole("button", { name: "Edit assignees" }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(within(sidebar).getByRole("button", { name: "Edit assignees" }));
    fireEvent.click(await screen.findByRole("button", { name: "sam, not assigned" }));
    await waitFor(() =>
      expect(updateAssignees).toHaveBeenCalledWith({ projectId: "project_1", repositoryId: "repo_1", number: 7, kind: "issue", login: "sam", assigned: true })
    );
    expect(listAssignable).toHaveBeenCalledWith(expect.objectContaining({ kind: "issue" }));
  });

  test("with triage access, Edit labels adds one of the repository's labels and the sidebar follows", async () => {
    linkedAccounts = account(3);
    readPermission.mockResolvedValue("triage");
    stored = { issue: null };
    listLabels.mockResolvedValue([
      { name: "bug", color: "d73a4a" },
      { name: "docs", color: "0075ca" },
    ]);
    updateLabels.mockResolvedValue([
      { name: "bug", color: "d73a4a" },
      { name: "docs", color: "0075ca" },
    ]);
    renderReader();
    await screen.findByText("Steps to reproduce");
    const sidebar = screen.getByRole("complementary", { name: "Issue properties" });
    await waitFor(() => expect(within(sidebar).getByRole("button", { name: "Edit labels" }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(within(sidebar).getByRole("button", { name: "Edit labels" }));
    expect(await screen.findByRole("button", { name: "bug, applied" })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("Search labels..."), { target: { value: "do" } });
    fireEvent.click(screen.getByRole("button", { name: "docs, not applied" }));
    await waitFor(() => expect(updateLabels).toHaveBeenCalledWith({ projectId: "project_1", repositoryId: "repo_1", number: 7, name: "docs", applied: true }));
    expect(await within(sidebar).findByText("docs")).toBeTruthy();

    // The next open starts with an empty search.
    fireEvent.click(within(sidebar).getByRole("button", { name: "Edit labels" }));
    expect(((await screen.findByPlaceholderText("Search labels...")) as HTMLInputElement).value).toBe("");

    // After a failed Refresh the held copy still takes GitHub's answer.
    fireEvent.keyDown(screen.getByPlaceholderText("Search labels..."), { key: "Escape" });
    readOverview.mockRejectedValueOnce(new Error("GitHub could not be reached. Try again in a moment."));
    fireEvent.click(screen.getByRole("button", { name: "Refresh from GitHub" }));
    expect(await screen.findByText("GitHub could not be reached. Try again in a moment.")).toBeTruthy();
    updateLabels.mockResolvedValue([{ name: "bug", color: "d73a4a" }]);
    fireEvent.click(within(sidebar).getByRole("button", { name: "Edit labels" }));
    fireEvent.click(await screen.findByRole("button", { name: "docs, applied" }));
    await waitFor(() => expect(within(sidebar).queryByText("docs")).toBeNull());
  });

  test("a read-only account that didn't open the issue can't edit its title, description, labels or assignees", async () => {
    linkedAccounts = account(3);
    renderReader();
    await screen.findByText("Steps to reproduce");
    await waitFor(() => expect(readPermission).toHaveBeenCalled());
    const sidebar = screen.getByRole("complementary", { name: "Issue properties" });
    // A disabled button takes no pointer events, so the reason sits on a wrapper that does.
    const reason = (button: HTMLElement) => button.parentElement?.getAttribute("title");
    await waitFor(() => expect(reason(within(sidebar).getByRole("button", { name: "Edit labels" }))).toBe("Needs triage access"));
    expect(within(sidebar).getByRole("button", { name: "Edit labels" }).hasAttribute("disabled")).toBe(true);
    expect(within(sidebar).getByRole("button", { name: "Edit assignees" }).hasAttribute("disabled")).toBe(true);
    expect(reason(within(sidebar).getByRole("button", { name: "Edit assignees" }))).toBe("Needs triage access");
    expect(reason(screen.getByRole("button", { name: "Edit description" }))).toBe("Needs write access");
    expect(screen.getByRole("textbox", { name: "Issue title" }).hasAttribute("readonly")).toBe(true);
  });

  test("a closed issue offers Reopen, which a read-only account can't run", async () => {
    linkedAccounts = account(3);
    stored = { issue: { ...issue, state: "completed" } };
    renderReader();
    await waitFor(() => expect(screen.getByRole("button", { name: "Reopen issue" }).hasAttribute("disabled")).toBe(true));
    expect(screen.queryByRole("button", { name: "Close as" })).toBeNull();
  });

  test("without a Linked GitHub account the composer offers Connect, and so does every edit", async () => {
    linkedAccounts = { configured: true, organizations: [{ organizationId: "org_1", organizationSlug: "org", organizationName: "Org", account: null }] };
    renderReader();
    await screen.findByText("Steps to reproduce");
    expect(screen.getByRole("button", { name: "Connect GitHub to comment" })).toBeTruthy();
    // One recovery path, as Close issue has: each edit opens the Connect popup.
    const sidebar = screen.getByRole("complementary", { name: "Issue properties" });
    for (const button of [within(sidebar).getByRole("button", { name: "Edit labels" }), within(sidebar).getByRole("button", { name: "Edit assignees" }), screen.getByRole("button", { name: "Edit description" })]) {
      expect(button.hasAttribute("disabled")).toBe(false);
      button.focus();
      fireEvent.click(button);
      const dialog = await screen.findByRole("dialog", { name: "Connect your GitHub account" });
      // It closes with focus back on the button that opened it.
      fireEvent.keyDown(dialog, { key: "Escape" });
      await waitFor(() => expect(document.activeElement).toBe(button));
    }
    expect(listLabels).not.toHaveBeenCalled();
  });

  test("the sidebar's Task row links the tracked task with Unlink, also for an issue Convoy never stored, or offers Import and Link", async () => {
    stored = { issue: { ...issue, trackedTask: { taskId: "task_1", refNumber: 12 } }, trackedTask: { taskId: "task_1", refNumber: 12 } };
    let finish = () => {};
    unlinkIssue.mockReturnValue(new Promise((resolve) => (finish = () => resolve(null))));
    taskSummaries = [{ _id: "task_1", refId: "WEB-12", name: "Fix the reader", taskType: { key: "bug", name: "Bug", icon: "bug", color: "red", isSystem: true }, isArchived: false }];
    summaryReads.length = 0;
    renderReader();
    const sidebar = screen.getByRole("complementary", { name: "Issue properties" });
    // One read of the tracked task, as the PR reader's Tasks row: type icon, ref and name.
    expect(summaryReads.every((args) => JSON.stringify(args) === JSON.stringify({ taskIds: ["task_1"] }))).toBe(true);
    const taskLink = within(sidebar).getByRole("link", { name: /WEB-12/ });
    expect(taskLink.getAttribute("href")).toBe("/o/org/WEB/tasks/WEB-12");
    expect(taskLink.getAttribute("title")).toBe("WEB-12 Fix the reader");
    expect(within(taskLink).getByText("Fix the reader")).toBeTruthy();
    expect(within(sidebar).queryByRole("button", { name: "Add task" })).toBeNull();
    const unlink = within(sidebar).getByRole("button", { name: "Unlink WEB-12" });
    fireEvent.click(unlink);
    expect(unlinkIssue).toHaveBeenCalledWith({ projectId: "project_1", repositoryId: "repo_1", number: 7, taskId: "task_1" });
    // Names the task it showed, and one call at a time.
    expect(unlink.hasAttribute("disabled")).toBe(true);
    finish();
    // The bot's comment on GitHub isn't removed, and the toast says so.
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Unlinked #7 from WEB-12", { description: "The “Tracked in Convoy” comment stays on GitHub." }));
    expect(unlink.hasAttribute("disabled")).toBe(false);
    cleanup();

    stored = { issue: null, trackedTask: { taskId: "task_1", refNumber: 12 } };
    renderReader();
    expect(await within(await screen.findByRole("complementary", { name: "Issue properties" })).findByRole("link", { name: /WEB-12/ })).toBeTruthy();
    cleanup();

    // A trashed or hidden task drops out, as on the PR row; the link stays, so Unlink does too.
    taskSummaries = [];
    stored = { issue: { ...issue, trackedTask: { taskId: "task_1", refNumber: 12 } }, trackedTask: { taskId: "task_1", refNumber: 12 } };
    renderReader();
    const trashed = screen.getByRole("complementary", { name: "Issue properties" });
    expect(within(trashed).queryByRole("link", { name: /WEB-12/ })).toBeNull();
    expect(within(trashed).getByRole("button", { name: "Unlink WEB-12" })).toBeTruthy();
    cleanup();

    summaryReads.length = 0;
    stored = { issue, trackedTask: null };
    renderReader();
    // No tracked task, no read.
    expect(summaryReads.every((args) => args === "skip")).toBe(true);
    fireEvent.pointerDown(within(screen.getByRole("complementary", { name: "Issue properties" })).getByRole("button", { name: "Add task" }), { button: 0, pointerType: "mouse" });
    fireEvent.click(screen.getByRole("menuitem", { name: /Import as task/ }));
    const dialog = await screen.findByRole("dialog", { name: "Import #7 as a task" });
    // The List picker is the task's: default first, Backlog, then the rest; no Archived.
    const listTrigger = within(dialog).getByRole("button", { name: /List: Inbox/ });
    fireEvent.pointerDown(listTrigger, { button: 0, pointerType: "mouse" });
    expect(screen.getByPlaceholderText("Search lists...")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Backlog" })).toBeTruthy();
    expect(screen.queryByText("Archived")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sprint 1" }));
    expect(within(dialog).getByRole("button", { name: /List: Sprint 1/ })).toBeTruthy();
    importIssues.mockResolvedValue({ imported: [{ repositoryId: "repo_1", number: 7, taskId: "task_8", refId: "WEB-8" }], tracked: [] });
    fireEvent.click(within(dialog).getByRole("button", { name: "Import" }));
    await waitFor(() => expect(importIssues).toHaveBeenCalledWith({ projectId: "project_1", listId: "SPRINT", issues: [{ repositoryId: "repo_1", number: 7 }] }));
    cleanup();

    linkIssue.mockResolvedValue({ status: "linked", repositoryId: "repo_1", number: 7, taskId: "task_5", refId: "WEB-5" });
    renderReader();
    fireEvent.pointerDown(within(screen.getByRole("complementary", { name: "Issue properties" })).getByRole("button", { name: "Add task" }), { button: 0, pointerType: "mouse" });
    fireEvent.click(screen.getByRole("menuitem", { name: /Link existing task/ }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Link #7 to a task" })).getByRole("button", { name: "WEB-5" }));
    expect(linkIssue).toHaveBeenCalledWith({ taskId: "task_5", issue: { repositoryId: "repo_1", number: 7 } });
    expect(toast.loading).toHaveBeenCalledWith("Linking #7…");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Linked #7 to WEB-5", { id: "toast_1" }));
  });

  // Closest: the test above, whose Lists include the default one.
  test("import preselects Backlog when it is the default task list", async () => {
    backlogIsDefault = true;
    try {
      stored = { issue, trackedTask: null };
      renderReader();
      fireEvent.pointerDown(within(screen.getByRole("complementary", { name: "Issue properties" })).getByRole("button", { name: "Add task" }), { button: 0, pointerType: "mouse" });
      fireEvent.click(screen.getByRole("menuitem", { name: /Import as task/ }));
      expect(within(await screen.findByRole("dialog", { name: "Import #7 as a task" })).getByRole("button", { name: "List: Backlog" })).toBeTruthy();
    } finally {
      backlogIsDefault = false;
    }
  });

  test("an issue Convoy never stored shows GitHub's live copy", async () => {
    stored = { issue: null };
    readOverview.mockResolvedValue({ ...overview, issue: { ...live, title: "Closed long ago", state: "completed" } });
    renderReader();
    expect(screen.getByLabelText("Loading issue")).toBeTruthy();
    expect(await screen.findByRole("heading", { name: /Closed long ago/ })).toBeTruthy();
    expect(within(screen.getByRole("complementary", { name: "Issue properties" })).getByText("Closed as completed")).toBeTruthy();
    expect(screen.getAllByText("Closed as completed")).toHaveLength(1);
  });

  test("a failed Refresh of an issue Convoy never stored keeps its copy and offers Retry inline", async () => {
    stored = { issue: null };
    renderReader();
    await screen.findByText("Steps to reproduce");
    readOverview.mockRejectedValue(new Error("GitHub is limiting requests from Convoy. Try again in a few minutes."));
    fireEvent.click(screen.getByRole("button", { name: "Refresh from GitHub" }));
    expect(await screen.findByText("GitHub is limiting requests from Convoy. Try again in a few minutes.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: /Login fails on Safari/ })).toBeTruthy();
    expect(screen.queryByText("This issue isn't available")).toBeNull();
  });

  test("a number GitHub has no issue for shows the unavailable state with Retry", async () => {
    stored = { issue: null };
    readOverview.mockRejectedValue(new Error("GitHub has no issue with this number in the connected repository"));
    renderReader(404);
    expect(await screen.findByText("This issue isn't available")).toBeTruthy();
    expect(screen.getByText("GitHub has no issue with this number in the connected repository")).toBeTruthy();
    // The header keeps its place: where you are, and a way back.
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByText("#404")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open on GitHub" }).getAttribute("href")).toBe("https://github.com/acme/web/issues/404");
    expect(screen.getByRole("link", { name: "Back to issues" }).getAttribute("href")).toBe("/o/org/WEB/issues");
    readOverview.mockResolvedValue(overview);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Steps to reproduce")).toBeTruthy();
  });

  test("a number that is a PR opens the PR reader in its place", async () => {
    stored = { issue: null };
    readOverview.mockRejectedValue(new ConvexError(errors.ISSUE_IS_PULL_REQUEST));
    renderReader(12);
    await waitFor(() => expect(replace).toHaveBeenCalledOnce());
    expect(href(replace.mock.calls[0][0])).toBe("/o/org/WEB/pull-requests?repo=repo_1&pr=12");
  });

  test("a stored issue whose GitHub read fails keeps its header and offers Retry inline", async () => {
    readOverview.mockRejectedValue(new Error("GitHub could not be reached. Try again in a moment."));
    renderReader();
    expect(await screen.findByText("GitHub could not be reached. Try again in a moment.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: /Login fails on Safari/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  test("a removed connection shows the unavailable state", () => {
    stored = null;
    renderReader();
    expect(screen.getByText("This issue isn't available")).toBeTruthy();
    expect(readOverview).not.toHaveBeenCalled();
  });
});
