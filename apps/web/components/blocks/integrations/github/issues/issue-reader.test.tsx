/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { IssueReader } from "./issue-reader";

// Closest: pull-request-reader.test.tsx, which renders PullRequestReader; the issue reader is its own component.
let stored: unknown;
let linkedAccounts: unknown;
const readOverview = vi.fn();
const readPermission = vi.fn();
const createComment = vi.fn();
const updateIssue = vi.fn();
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const name = (fn: Parameters<typeof getFunctionName>[0]) => getFunctionName(fn);

vi.mock("convex/react", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    return { [name(api.integrations.github.issues.get)]: stored, [name(api.integrations.github.accounts.listMine)]: linkedAccounts }[name(fn)];
  },
  useMutation: () => vi.fn(),
  useAction: (fn: Parameters<typeof getFunctionName>[0]) =>
    ({
      [name(api.integrations.github.issues.readOverview)]: readOverview,
      [name(api.integrations.github.accounts.readRepositoryPermission)]: readPermission,
      [name(api.integrations.github.comments.create)]: createComment,
      [name(api.integrations.github.states.updateIssue)]: updateIssue,
    })[name(fn)] ?? vi.fn(),
}));
vi.mock("@/lib/navigation", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/navigation")>()),
  useNavigation: () => ({ location: { pathname: "/", search: "", hash: "" }, push: vi.fn() }),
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
  assigneeIds: [1],
  labels: [{ name: "bug", color: "d73a4a" }],
  assignees: [{ login: "maya", avatarUrl: null }],
  commentCount: 1,
  providerCreatedAt: Date.now() - 3 * 86_400_000,
  providerUpdatedAt: Date.now() - 3_600_000,
};
const issue = { _id: "issue_7", repositoryId: "repo_1", ...live };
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
  test("shows the breadcrumb, the description, Activity's comments and events, and the read-only sidebar", async () => {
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
    expect(within(sidebar).getByText("Open")).toBeTruthy();
    expect(within(sidebar).getByText("maya")).toBeTruthy();
    expect(within(sidebar).getByText("bug")).toBeTruthy();
    expect(within(sidebar).getByRole("link", { name: "v2" })).toBeTruthy();
    expect(readOverview).toHaveBeenCalledWith({ projectId: "project_1", repositoryId: "repo_1", number: 7 });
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
    // Comment mode only: threads on issues come later.
    expect(screen.queryByRole("button", { name: "Start a thread" })).toBeNull();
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

  test("a closed issue offers Reopen, which a read-only account can't run", async () => {
    linkedAccounts = account(3);
    stored = { issue: { ...issue, state: "completed" } };
    renderReader();
    await waitFor(() => expect(screen.getByRole("button", { name: "Reopen issue" }).hasAttribute("disabled")).toBe(true));
    expect(screen.queryByRole("button", { name: "Close as" })).toBeNull();
  });

  test("without a Linked GitHub account the composer offers Connect", async () => {
    linkedAccounts = { configured: true, organizations: [{ organizationId: "org_1", organizationSlug: "org", organizationName: "Org", account: null }] };
    renderReader();
    await screen.findByText("Steps to reproduce");
    expect(screen.getByRole("button", { name: "Connect GitHub to comment" })).toBeTruthy();
  });

  test("an issue Convoy never stored shows GitHub's live copy", async () => {
    stored = { issue: null };
    readOverview.mockResolvedValue({ ...overview, issue: { ...live, title: "Closed long ago", state: "completed" } });
    renderReader();
    expect(screen.getByLabelText("Loading issue")).toBeTruthy();
    expect(await screen.findByRole("heading", { name: /Closed long ago/ })).toBeTruthy();
    expect(within(screen.getByRole("complementary", { name: "Issue properties" })).getByText("Closed as completed")).toBeTruthy();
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
    readOverview.mockResolvedValue(overview);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Steps to reproduce")).toBeTruthy();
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
