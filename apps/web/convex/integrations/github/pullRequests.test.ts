/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FunctionArgs } from "convex/server";
import { api, internal } from "../../_generated/api";
import type { Doc } from "../../_generated/dataModel";
import {
  authorizedSetup,
  connectedProject,
  drain,
  fakeIssue,
  fakePullRequest,
  fakeUserId,
  linkGithubAccount,
  listIssueTitles,
  listTitles,
  signedWebhook,
  stubGithubAppEnv,
  type FakeGithub,
} from "../../../convex-testing/github";
import { errors } from "./errors";

beforeEach(async () => {
  vi.useFakeTimers();
  await stubGithubAppEnv();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function pull(github: FakeGithub, number: number) {
  return github.state.pulls.get(1)!.find((candidate) => candidate.number === number)!;
}

function edit(github: FakeGithub, number: number, patch: Partial<ReturnType<typeof fakePullRequest>>) {
  const pr = pull(github, number);
  Object.assign(pr, { updatedAt: pr.updatedAt + 60_000 }, patch);
}

const refresh = (t: Parameters<typeof signedWebhook>[0], number: number) =>
  signedWebhook(t, "pull_request", { action: "edited", installation: { id: 77 }, repository: { id: 1 }, pull_request: { number } });

describe("stored PR metadata", () => {
  test("stacks and archives come from every read; conflicts only from single-PR reads", async () => {
    const stack = (position: number) => ({ id: 9, number: 12, size: 2, position });
    const { project, asUser, repositoryId, github, t } = await connectedProject([
      fakePullRequest(1, { stack: stack(1) }),
      fakePullRequest(2, { stack: stack(2), archived: true }),
      fakePullRequest(3),
    ]);
    const list = async () =>
      (
        await asUser.query(api.integrations.github.pullRequests.list, {
          projectId: project._id,
          tab: "open",
          sort: "created",
          order: "asc",
          paginationOpts: { numItems: 10, cursor: null },
        })
      ).page.map(({ number, stack, archived, conflicts }) => ({ number, position: stack?.position, archived, conflicts }));
    // The import reads list pages, which carry no mergeability.
    expect(await list()).toEqual([
      { number: 1, position: 1, archived: false, conflicts: false },
      { number: 2, position: 2, archived: true, conflicts: false },
      { number: 3, position: undefined, archived: false, conflicts: false },
    ]);

    edit(github, 3, { mergeable: false });
    await refresh(t, 3);
    await drain(t, 5000);
    expect((await list())[2].conflicts).toBe(true);

    // GitHub still computing after a push keeps the last answer; leaving the stack clears it.
    edit(github, 3, { mergeable: null, title: "Pushed" });
    edit(github, 1, { stack: undefined });
    await refresh(t, 3);
    await refresh(t, 1);
    // The second refresh waits for the first one's lease.
    await drain(t, 20_000);
    const rows = await list();
    expect(rows[2].conflicts).toBe(true);
    expect(rows[0].position).toBeUndefined();

    expect(
      (await asUser.query(api.integrations.github.pullRequests.stack, { projectId: project._id, repositoryId, stackId: 9 })).map(
        (layer) => layer.number
      )
    ).toEqual([2]);
  });

  test("the stack map lists Layers bottom first, and another project sees none", async () => {
    const stack = (position: number) => ({ id: 9, number: 12, size: 3, position });
    const { ctx, org, user, project, asUser, repositoryId } = await connectedProject([
      fakePullRequest(5, { stack: stack(3) }),
      fakePullRequest(6, { stack: stack(1) }),
      fakePullRequest(7, { stack: stack(2) }),
      fakePullRequest(8),
    ]);
    const layers = await asUser.query(api.integrations.github.pullRequests.stack, { projectId: project._id, repositoryId, stackId: 9 });
    expect(layers.map((layer) => layer.number)).toEqual([6, 7, 5]);
    const other = await ctx.project(org._id, user._id);
    expect(await asUser.query(api.integrations.github.pullRequests.stack, { projectId: other._id, repositoryId, stackId: 9 })).toEqual([]);
  });
});

// docs/specs/github-integration.md → You filters.
describe("You filters", () => {
  const maya = { id: fakeUserId("maya"), login: "maya" };
  const pulls = () => [
    fakePullRequest(1, { author: maya }),
    fakePullRequest(2, { assignees: ["maya", "sam"] }),
    fakePullRequest(3, { assignees: ["sam"] }),
  ];

  test("match the Linked GitHub account by user ID, and match nothing without one", async () => {
    const { org, project, asUser, github } = await connectedProject(pulls());
    expect(await listTitles(asUser, project._id, { author: "me" })).toEqual([]);
    expect(await listTitles(asUser, project._id, { assignee: "me" })).toEqual([]);

    // Renamed on GitHub since the PRs synced: the ID still matches.
    await linkGithubAccount(asUser, github, org._id, { id: maya.id, login: "maya-renamed" });
    expect(await listTitles(asUser, project._id, { author: "me" })).toEqual(["PR 1"]);
    expect(await listTitles(asUser, project._id, { assignee: "me" })).toEqual(["PR 2"]);
    expect(await listTitles(asUser, project._id, { author: "me", assignee: "me" })).toEqual([]);
  });

  test("a row synced before IDs were stored matches by login until its next sync stores them", async () => {
    const { org, project, asUser, github, t } = await connectedProject(pulls());
    await linkGithubAccount(asUser, github, org._id, maya);
    const rows = await t.run((run) => run.db.query("integrationPullRequests").collect());
    for (const row of rows) {
      await t.run((run) => run.db.patch("integrationPullRequests", row._id, { authorId: undefined, assigneeIds: undefined }));
    }
    expect(await listTitles(asUser, project._id, { author: "me" })).toEqual(["PR 1"]);
    expect(await listTitles(asUser, project._id, { assignee: "me" })).toEqual(["PR 2"]);

    await refresh(t, 2);
    await drain(t, 5000);
    const synced = await t.run((run) => run.db.query("integrationPullRequests").collect());
    expect(synced.find((row) => row.number === 2)).toMatchObject({ authorId: fakeUserId("octocat"), assigneeIds: [maya.id, fakeUserId("sam")] });
  });
});

// docs/specs/github-issues.md#page. Closest: "You filters" above, which reads the PR table and list.
describe("issue list filters and sort", () => {
  const bug = { name: "Bug", color: "d73a4a" };
  const ui = { name: "ui", color: "000000" };
  const issues = () => [
    fakeIssue(1, { author: "maya", labels: [bug], createdAt: Date.parse("2026-10-03T00:00:00Z") }),
    fakeIssue(2, { assignees: ["maya", "sam"], labels: [bug, ui], createdAt: Date.parse("2026-10-01T00:00:00Z") }),
    fakeIssue(3, { assignees: ["sam"], labels: [ui], createdAt: Date.parse("2026-10-02T00:00:00Z") }),
  ];

  test("Involves matches the Linked GitHub account by user ID, and matches nothing without one", async () => {
    const { org, project, asUser, github } = await connectedProject([], {}, issues());
    const titles = (involves: "author" | "assignee") => listIssueTitles(asUser, project._id, undefined, "open", { involves });
    expect(await titles("author")).toEqual([]);

    await linkGithubAccount(asUser, github, org._id, { id: fakeUserId("maya"), login: "maya-renamed" });
    expect(await titles("author")).toEqual(["Issue 1"]);
    expect(await titles("assignee")).toEqual(["Issue 2"]);
  });

  test("labels must all match, ignoring case; the sort reads created or updated time in either order", async () => {
    const { project, asUser } = await connectedProject([], {}, issues());
    const titles = (filters: Parameters<typeof listIssueTitles>[4]) => listIssueTitles(asUser, project._id, undefined, "open", filters);
    expect(await titles({ labels: ["bug"] })).toEqual(["Issue 2", "Issue 1"]);
    expect(await titles({ labels: ["bug", "UI"] })).toEqual(["Issue 2"]);
    expect(await titles({ sort: "created", order: "desc" })).toEqual(["Issue 1", "Issue 3", "Issue 2"]);
    expect(await titles({ sort: "created", order: "asc" })).toEqual(["Issue 2", "Issue 3", "Issue 1"]);
    expect(await titles({ sort: "updated", order: "asc" })).toEqual(["Issue 1", "Issue 2", "Issue 3"]);
    // More than ten labels is refused rather than half applied.
    const eleven = Array.from({ length: 11 }, (_, index) => `label-${index}`);
    await expect(titles({ labels: eleven })).rejects.toThrow(errors.TOO_MANY_LABELS);
    await expect(
      asUser.action(api.integrations.github.issues.search, { projectId: project._id, query: "x", sort: "updated", order: "desc", labels: eleven, page: 1 })
    ).rejects.toThrow(errors.TOO_MANY_LABELS);
  });
});

// A filtered page stops after 500 rows read, so a long run of misses ends it short rather than reading the table.
describe("issue list row cap", () => {
  const row = (number: number, overrides: Partial<Doc<"integrationIssues">> = {}) => ({
    number,
    title: `Issue ${number}`,
    state: "open" as const,
    author: "octocat",
    assigneeIds: [],
    labels: [],
    assignees: [],
    commentCount: 0,
    providerCreatedAt: number,
    providerUpdatedAt: number,
    syncedAt: 0,
    ...overrides,
  });
  const page = (asUser: Awaited<ReturnType<typeof connectedProject>>["asUser"], args: Omit<FunctionArgs<typeof api.integrations.github.issues.list>, "paginationOpts">, cursor: string | null = null) =>
    asUser.query(api.integrations.github.issues.list, { ...args, paginationOpts: { numItems: 30, cursor } });

  test("a label filter ends the page short past 500 misses; Load more reaches the matches", async () => {
    const { project, asUser, t, repositoryId } = await connectedProject([], {}, []);
    await t.run(async (run) => {
      for (let n = 1; n <= 5; n++) await run.db.insert("integrationIssues", { repositoryId, ...row(n, { labels: [{ name: "rare", color: "" }] }) });
      for (let n = 6; n <= 525; n++) await run.db.insert("integrationIssues", { repositoryId, ...row(n) });
    });
    const first = await page(asUser, { projectId: project._id, tab: "open", sort: "updated", order: "desc", labels: ["rare"] });
    expect(first).toMatchObject({ page: [], isDone: false });
    const second = await page(asUser, { projectId: project._id, tab: "open", sort: "updated", order: "desc", labels: ["rare"] }, first.continueCursor);
    expect(second.page.map((issue) => issue.number)).toEqual([5, 4, 3, 2, 1]);
  });

  test("Closed by created time skips rows below the history floor 500 at a time", async () => {
    const { project, asUser, t, repositoryId } = await connectedProject([], {}, []);
    await t.run(async (run) => {
      await run.db.patch("integrationRepositories", repositoryId, { issueHistory: { nextPage: 2, coveredThrough: 10_000, complete: false } });
      // Oldest created, but updated within the covered window.
      await run.db.insert("integrationIssues", { repositoryId, ...row(1, { state: "completed", providerCreatedAt: 1, providerUpdatedAt: 20_000 }) });
      for (let n = 2; n <= 521; n++) await run.db.insert("integrationIssues", { repositoryId, ...row(n, { state: "completed" }) });
    });
    const args = { projectId: project._id, tab: "closed", sort: "created", order: "desc" } as const;
    const first = await page(asUser, args);
    expect(first).toMatchObject({ page: [], isDone: false });
    expect((await page(asUser, args, first.continueCursor)).page.map((issue) => issue.number)).toEqual([1]);
  });
});

describe("referenced tasks", () => {
  test("refs in the title, branch, and labels match across the organization; the description never does", async () => {
    const { ctx, org, user, project, asUser, repositoryId, github, t } = await connectedProject();
    const [first, second, third, described] = await ctx.tasks(project._id, user._id, 4);
    const sibling = await ctx.project(org._id, user._id);
    const siblingTask = await ctx.task(sibling._id, user._id);
    const alias = project.alias.toLowerCase();
    edit(github, 1, {
      title: `Fix ${project.alias}-${first.refNumber}: reader`,
      headRef: `feature/${alias}-${second.refNumber}-tabs`,
      labels: [`${project.alias}-${third.refNumber}`, `${sibling.alias}-${siblingTask.refNumber}`],
      body: `Also ${project.alias}-${described.refNumber}`,
    });
    await refresh(t, 1);
    await drain(t, 5000);
    const tasks = await asUser.query(api.integrations.github.pullRequests.referencedTasks, { projectId: project._id, repositoryId, number: 1 });
    expect(tasks.map((task) => task._id)).toEqual([first._id, second._id, third._id, siblingTask._id]);
  });

  test("a task in a project the member can't open stays hidden, and longer words don't match", async () => {
    const { ctx, org, user, project, asUser, repositoryId, github, t } = await connectedProject();
    const outsider = await ctx.user();
    const hidden = await ctx.project(org._id, outsider._id);
    const hiddenTask = await ctx.task(hidden._id, outsider._id);
    const task = await ctx.task(project._id, user._id);
    edit(github, 1, {
      title: `${hidden.alias}-${hiddenTask.refNumber} and X${project.alias}-${task.refNumber} and ${project.alias}-${task.refNumber}0`,
    });
    await refresh(t, 1);
    await drain(t, 5000);
    expect(await asUser.query(api.integrations.github.pullRequests.referencedTasks, { projectId: project._id, repositoryId, number: 1 })).toEqual([]);
  });
});

const HUNK = "@@ -1,2 +1,3 @@\n line one\n-old two\n+new two\n+new three";

describe("reading the overview", () => {
  test("returns commits, checks under GitHub's rollup states, reviews, comments, and how far behind the base is", async () => {
    const { project, asUser, repositoryId } = await connectedProject([
      fakePullRequest(1, {
        behindBy: 2,
        requestedReviewers: ["maya"],
        commits: [{ sha: "c1", message: "Add reader\n\nLong body", login: null, name: "Robin", date: "2026-11-01T10:00:00Z" }],
        reviews: [
          { id: 1, login: "alex", state: "APPROVED", submitted_at: "2026-11-01T11:00:00Z" },
          { id: 2, login: "sam", state: "PENDING", submitted_at: "2026-11-01T11:00:00Z" },
        ],
        comments: [{ id: 3, login: "maya", body: "Looks good", created_at: "2026-11-01T12:00:00Z" }],
        assignees: ["robin"],
        milestone: { title: "v1", number: 3 },
        reviewComments: [
          { id: 6, login: "sam", body: "Rename this", path: "src/a.ts", line: 3, created_at: "2026-11-01T12:30:00Z", diff_hunk: HUNK },
          {
            id: 7,
            login: "sam",
            body: "Outdated",
            path: "src/b.ts",
            line: null,
            original_line: 9,
            side: "LEFT",
            created_at: "2026-11-01T12:31:00Z",
            diff_hunk: "@@ -8,2 +8,1 @@\n kept\n-gone",
          },
          { id: 8, login: "sam", body: "These two", path: "src/a.ts", start_line: 2, line: 3, created_at: "2026-11-01T12:32:00Z", diff_hunk: HUNK },
        ],
        checkRuns: [
          { id: 1, name: "test", status: "completed", conclusion: "success", title: "All green" },
          { id: 2, name: "lint", status: "completed", conclusion: "failure" },
          { id: 3, name: "skip", status: "completed", conclusion: "skipped" },
          { id: 4, name: "e2e", status: "in_progress", conclusion: null },
        ],
        statuses: [{ id: 5, context: "deploy", state: "error", description: "Build failed" }],
      }),
    ]);
    const overview = await asUser.action(api.integrations.github.pullRequests.readOverview, { projectId: project._id, repositoryId, number: 1, baseSha: "base", headSha: "head-1" });
    expect(overview).toMatchObject({ headSha: "head-1", baseRef: "main", mergeable: "clean", behindBy: 2, commitCount: 1, requestedReviewers: ["maya"] });
    expect(overview.commits).toEqual([expect.objectContaining({ sha: "c1", message: "Add reader", author: "Robin" })]);
    expect(overview.checks.map((check) => [check.name, check.state, check.summary])).toEqual([
      ["test", "success", "All green"],
      ["lint", "failure", "Failure"],
      ["skip", "success", "Skipped"],
      ["e2e", "pending", "In Progress"],
      ["deploy", "failure", "Build failed"],
    ]);
    expect(overview.reviews.map((review) => [review.author, review.state, review.authorAvatarUrl])).toEqual([
      ["alex", "approved", "https://avatars.githubusercontent.com/alex"],
    ]);
    expect(overview.comments).toEqual([
      expect.objectContaining({ author: "maya", authorAvatarUrl: "https://avatars.githubusercontent.com/maya", body: "Looks good" }),
    ]);
    expect(overview.assignees).toEqual([{ login: "robin", avatarUrl: "https://avatars.githubusercontent.com/robin" }]);
    expect(overview.milestone).toEqual({ title: "v1", url: "https://github.com/milestone/3" });
    // An outdated comment keeps the line it was left on.
    expect(overview.reviewComments.map(({ author, body, path, line, url }) => ({ author, body, path, line, url }))).toEqual([
      { author: "sam", body: "Rename this", path: "src/a.ts", line: 3, url: "https://github.com/rc/6" },
      { author: "sam", body: "Outdated", path: "src/b.ts", line: 9, url: "https://github.com/rc/7" },
      { author: "sam", body: "These two", path: "src/a.ts", line: 3, url: "https://github.com/rc/8" },
    ]);
    // The quote is the commented lines, cut from the end of GitHub's diff hunk and numbered on the commented side.
    expect(overview.reviewComments.map((comment) => comment.quote)).toEqual([
      [{ kind: "add", number: 3, text: "new three" }],
      [{ kind: "del", number: 9, text: "gone" }],
      [
        { kind: "add", number: 2, text: "new two" },
        { kind: "add", number: 3, text: "new three" },
      ],
    ]);
  });

  test("a PR pushed before or during the read asks for a refresh instead of mixing revisions", async () => {
    const { project, asUser, repositoryId, github } = await connectedProject();
    const read = (headSha: string) =>
      asUser.action(api.integrations.github.pullRequests.readOverview, { projectId: project._id, repositoryId, number: 1, baseSha: "base", headSha });
    await expect(read("head-0")).rejects.toThrow(errors.PULL_REQUEST_CHANGED);
    // The push lands while the commits are read.
    const pr = github.state.pulls.get(1)![0];
    let pushed = false;
    pr.commits = [];
    Object.defineProperty(pr, "commits", {
      get: () => {
        if (!pushed) {
          pushed = true;
          pr.headSha = "head-2";
        }
        return [];
      },
    });
    await expect(read("head-1")).rejects.toThrow(errors.PULL_REQUEST_CHANGED);
  });

  test("a base that moved before or during the read asks for a refresh too, and behind-by compares the displayed base", async () => {
    const { project, asUser, repositoryId, github } = await connectedProject([fakePullRequest(1, { behindBy: 3 })]);
    const read = (baseSha: string) =>
      asUser.action(api.integrations.github.pullRequests.readOverview, { projectId: project._id, repositoryId, number: 1, baseSha, headSha: "head-1" });
    await expect(read("base-0")).rejects.toThrow(errors.PULL_REQUEST_CHANGED);
    expect((await read("base")).behindBy).toBe(3);
    expect(github.state.requests).toContain("GET /repositories/1/compare/base...head-1");
    const pr = github.state.pulls.get(1)![0];
    let moved = false;
    Object.defineProperty(pr, "commits", {
      get: () => {
        if (!moved) {
          moved = true;
          pr.baseSha = "base-2";
        }
        return [];
      },
    });
    await expect(read("base")).rejects.toThrow(errors.PULL_REQUEST_CHANGED);
  });

  test("a deleted base branch leaves behind-by unknown", async () => {
    const { project, asUser, repositoryId, github } = await connectedProject();
    github.state.failures.push({ match: /compare/, status: 404 });
    const overview = await asUser.action(api.integrations.github.pullRequests.readOverview, { projectId: project._id, repositoryId, number: 1, baseSha: "base", headSha: "head-1" });
    expect(overview.behindBy).toBeNull();
    expect(overview).toMatchObject({ assignees: [], milestone: null, reviewComments: [] });
  });

  test("live mergeability that differs from the stored mark schedules a refresh", async () => {
    const { project, asUser, repositoryId, github, t } = await connectedProject();
    github.state.pulls.get(1)![0].mergeable = false;
    const overview = await asUser.action(api.integrations.github.pullRequests.readOverview, { projectId: project._id, repositoryId, number: 1, baseSha: "base", headSha: "head-1" });
    expect(overview.mergeable).toBe("conflicting");
    await drain(t, 5000);
    const pr = await asUser.query(api.integrations.github.pullRequests.list, {
      projectId: project._id,
      tab: "open",
      sort: "created",
      order: "asc",
      paginationOpts: { numItems: 10, cursor: null },
    });
    expect(pr.page[0].conflicts).toBe(true);
  });

  test("readMergeStatus re-reads the PR and the head's checks, and answers null once the revision moved", async () => {
    const { project, asUser, repositoryId, github } = await connectedProject();
    const read = (headSha: string) =>
      asUser.action(api.integrations.github.pullRequests.readMergeStatus, { projectId: project._id, repositoryId, number: 1, baseSha: "base", headSha });
    const pr = github.state.pulls.get(1)![0];
    Object.assign(pr, { mergeable: null, checkRuns: [{ id: 4, name: "e2e", status: "in_progress", conclusion: null }] });
    expect(await read("head-1")).toMatchObject({ mergeable: "unknown", mergeBlock: null, rebaseConflicts: false, checks: [{ name: "e2e", state: "pending" }] });
    Object.assign(pr, { mergeable: true, mergeableState: "behind", rebaseable: false, checkRuns: [{ id: 4, name: "e2e", status: "completed", conclusion: "success" }] });
    const before = github.state.requests.length;
    // A merge commit applies cleanly while replaying the commits conflicts.
    expect(await read("head-1")).toMatchObject({ mergeable: "clean", mergeBlock: "behind", rebaseConflicts: true, checks: [{ name: "e2e", state: "success" }] });
    expect(github.state.requests.slice(before).filter((request) => request.includes("/repositories/")).sort()).toEqual([
      "GET /repositories/1/commits/head-1/check-runs",
      "GET /repositories/1/commits/head-1/status",
      "GET /repositories/1/pulls/1",
    ]);
    expect(await read("head-0")).toBeNull();
  });

  test("another project cannot read it", async () => {
    const { ctx, org, user, repositoryId, asUser } = await connectedProject();
    const other = await ctx.project(org._id, user._id);
    await expect(
      asUser.action(api.integrations.github.pullRequests.readOverview, { projectId: other._id, repositoryId, number: 1, baseSha: "base", headSha: "head-1" })
    ).rejects.toThrow(errors.NOT_CONNECTED);
  });
});

// docs/specs/github-integration.md → Merge status in the sidebar.
describe("sidebar merge status", () => {
  type Setup = Awaited<ReturnType<typeof connectedProject>>;
  const openRows = async ({ asUser, project }: Pick<Setup, "asUser" | "project">, projectId = project._id) =>
    (
      await asUser.query(api.integrations.github.pullRequests.list, {
        projectId,
        tab: "open",
        sort: "created",
        order: "asc",
        paginationOpts: { numItems: 100, cursor: null },
      })
    ).page;
  const request = (setup: Pick<Setup, "asUser" | "project">, rows: { _id: Doc<"integrationPullRequests">["_id"] }[], projectId = setup.project._id) =>
    setup.asUser.mutation(api.integrations.github.mergeStatuses.request, { projectId, pullRequestIds: rows.map((row) => row._id) });
  const graphqlReads = (github: FakeGithub) => github.state.requests.filter((request) => request === "POST /graphql").length;
  const statusOf = async (setup: Setup, number: number) => (await openRows(setup)).find((row) => row.number === number)!;

  // Closest: readMergeStatus's test, which reads one PR over REST and can't show batching.
  test("30 open PRs read in one GraphQL request; a second viewer and a fresh cache read none; an expired one reads again", async () => {
    const pulls = Array.from({ length: 30 }, (_, index) => fakePullRequest(index + 1));
    Object.assign(pulls[0], { mergeable: false });
    Object.assign(pulls[1], { checkRuns: [{ id: 1, name: "ci", status: "completed", conclusion: "failure" }] });
    Object.assign(pulls[2], { draft: true });
    Object.assign(pulls[3], { mergeableState: "blocked", reviewDecision: "REVIEW_REQUIRED" });
    Object.assign(pulls[4], { mergeable: null });
    Object.assign(pulls[5], { checkRuns: [{ id: 2, name: "ci", status: "in_progress", conclusion: null }] });
    const setup = await connectedProject(pulls);
    const { github, t } = setup;
    const rows = await openRows(setup);
    expect(rows.every((row) => row.mergeStatusDueAt === 0 && row.mergeStatus === undefined)).toBe(true);

    github.state.requests.length = 0;
    await request(setup, rows);
    await request(setup, rows);
    await drain(t, 3000);
    expect(graphqlReads(github)).toBe(1);
    const read = new Map((await openRows(setup)).map((row) => [row.number, { ...row.mergeStatus, conflicts: row.conflicts }]));
    const clean = { mergeable: "clean", mergeBlock: null, checks: null, review: null, conflicts: false };
    expect(read.get(1)).toEqual({ ...clean, mergeable: "conflicting", conflicts: true });
    expect(read.get(2)).toEqual({ ...clean, checks: "failure" });
    expect(read.get(3)).toEqual({ ...clean, draft: true });
    expect(read.get(4)).toEqual({ ...clean, mergeBlock: "blocked", review: "review_required" });
    expect(read.get(5)).toEqual({ ...clean, mergeable: "unknown" });
    expect(read.get(6)).toEqual({ ...clean, checks: "pending" });
    expect(read.get(30)).toEqual(clean);

    await request(setup, rows);
    await drain(t, 3000);
    expect(graphqlReads(github)).toBe(1);

    // Recomputing mergeability retries after 10s, then 20s; a settled read waits out the 5-minute expiry.
    const unknown = await statusOf(setup, 5);
    expect(unknown.mergeStatusDueAt).toBeGreaterThan(Date.now());
    vi.setSystemTime(unknown.mergeStatusDueAt!);
    await request(setup, rows);
    await drain(t, 3000);
    expect(graphqlReads(github)).toBe(2);
    expect((await statusOf(setup, 5)).mergeStatusDueAt! - unknown.mergeStatusDueAt!).toBeGreaterThanOrEqual(20_000);

    vi.setSystemTime(Date.now() + 5 * 60_000);
    Object.assign(pull(github, 2), { checkRuns: [{ id: 1, name: "ci", status: "completed", conclusion: "success" }] });
    await request(setup, rows);
    await drain(t, 3000);
    expect(graphqlReads(github)).toBe(3);
    expect((await statusOf(setup, 2)).mergeStatus?.checks).toBe("success");
  });

  // Closest: the 30-PR test, whose fixture has one repository.
  test("repositories of one installation share a request; another installation gets its own", async () => {
    const setup = await connectedProject([fakePullRequest(1)]);
    const { github, t, asUser, project } = setup;
    github.addRepository({ id: 2, name: "repo-2" }, [fakePullRequest(7)]);
    github.addRepository({ id: 3, name: "repo-3" }, [fakePullRequest(8)]);
    const setupId = await authorizedSetup(asUser, project._id);
    const [, thirdLinkId] = await asUser.action(api.integrations.github.setup.saveRepositories, { setupId, providerRepositoryIds: [2, 3], removeRepositoryLinkIds: [] });
    await drain(t);
    // Repository 3 moves to installation 88.
    await t.run(async (run) => {
      const link = (await run.db.get("integrationRepositoryLinks", thirdLinkId))!;
      await run.db.patch("integrationRepositoryLinks", thirdLinkId, { github: { ...link.github, installationId: 88 } });
    });
    github.state.installations.get(77)!.repositoryIds.delete(3);
    github.state.installations.set(88, { login: "acme", repositoryIds: new Set([3]), suspended: false });

    github.state.requests.length = 0;
    await request(setup, await openRows(setup));
    await drain(t, 3000);
    expect(graphqlReads(github)).toBe(2);
    expect(github.state.requests.filter((request) => request.endsWith("/access_tokens")).sort()).toEqual([
      "POST /app/installations/77/access_tokens",
      "POST /app/installations/88/access_tokens",
    ]);
    expect((await openRows(setup)).map((row) => row.mergeStatus?.mergeable)).toEqual(["clean", "clean", "clean"]);
  });

  // Closest: the 30-PR test, which only has answers GitHub gave in full.
  test("a missed push, a PR GitHub no longer answers, and a rate limit read unknown, never green", async () => {
    const setup = await connectedProject();
    const { github, t } = setup;
    const rows = await openRows(setup);
    pull(github, 1).headSha = "head-1b";
    github.state.pulls.get(1)!.splice(1, 1);
    await request(setup, rows);
    await drain(t, 3000);
    // The row synced to GitHub's head, so the old revision's answer is no answer.
    const [first, second] = await openRows(setup);
    expect(first.mergeStatus).toBeUndefined();
    expect(second.mergeStatus).toEqual({ mergeable: "unknown", mergeBlock: null, checks: null, review: null, failed: true });

    // A changed revision is read again 10s after the last read.
    vi.setSystemTime(first.mergeStatusDueAt!);
    await request(setup, rows);
    await drain(t, 3000);
    expect((await statusOf(setup, 1)).mergeStatus).toEqual({ mergeable: "clean", mergeBlock: null, checks: null, review: null });

    vi.setSystemTime(Date.now() + 5 * 60_000);
    github.state.failures.push({ match: /^POST \/graphql$/, status: 403, headers: { "x-ratelimit-remaining": "0" } });
    await request(setup, rows);
    await drain(t, 3000);
    expect((await statusOf(setup, 1)).mergeStatus).toEqual({ mergeable: "unknown", mergeBlock: null, checks: null, review: null, failed: true });
  });

  // Closest: "a missed push, … never green" reads whole-PR failures; these are field-level gaps in an otherwise good answer.
  test("a field error, a missing head commit, or an unresolved merge state never reads green; the batch's healthy PRs still do", async () => {
    const setup = await connectedProject([1, 2, 3, 4, 5, 6, 7, 8].map((number) => fakePullRequest(number)));
    setup.github.state.editMergeStatusAnswer = ({ data, errors }) => {
      data.r0.p1.commits.nodes[0].commit.statusCheckRollup = null;
      errors.push({ type: "FORBIDDEN", path: ["r0", "p1", "commits", "nodes", 0, "commit", "statusCheckRollup"] });
      data.r0.p2.commits.nodes = [];
      data.r0.p3.mergeStateStatus = "UNKNOWN";
      // A non-passing status GitHub's rollup doesn't explain, a state it never sent, and one Convoy doesn't know.
      data.r0.p5.mergeStateStatus = "UNSTABLE";
      delete data.r0.p6.mergeStateStatus;
      data.r0.p7.mergeStateStatus = "SOMETHING_NEW";
      // A known conflict outlasts GitHub recomputing the branch rules.
      Object.assign(data.r0.p8, { mergeable: "CONFLICTING", mergeStateStatus: "UNKNOWN" });
    };
    await request(setup, await openRows(setup));
    await drain(setup.t, 3000);
    expect((await openRows(setup)).map(({ mergeStatus: status }) => (status?.failed ? "failed" : `${status?.mergeable}/${status?.checks}`))).toEqual([
      "failed",
      "failed",
      "unknown/null",
      "clean/null",
      "clean/pending",
      "unknown/null",
      "unknown/null",
      "conflicting/null",
    ]);
  });

  // Closest: the test above, whose rows' stored draft flags match GitHub's.
  test("a PR GitHub reports as a draft reads as one before the stored row catches up", async () => {
    const setup = await connectedProject([fakePullRequest(1)]);
    pull(setup.github, 1).draft = true;
    await request(setup, await openRows(setup));
    await drain(setup.t, 3000);
    const [row] = await openRows(setup);
    expect(row.draft).toBe(false);
    expect(row.mergeStatus?.draft).toBe(true);
  });

  // Closest: the 30-PR test; 51 rows need a second GraphQL request, which that fixture can't show.
  test("51 PRs on one installation mint one token and send two GraphQL requests", async () => {
    const setup = await connectedProject(Array.from({ length: 51 }, (_, index) => fakePullRequest(index + 1)));
    setup.github.state.requests.length = 0;
    await request(setup, await openRows(setup));
    await drain(setup.t, 3000);
    expect(graphqlReads(setup.github)).toBe(2);
    expect(setup.github.state.requests.filter((request) => request.endsWith("/access_tokens"))).toHaveLength(1);
  });

  // Closest: "a missed push, …"; that one has a single missed push, which costs one repair at most anyway.
  test("missed pushes repair at most 3 rows per repository per read; the rest stay unknown for reconciliation", async () => {
    const setup = await connectedProject(Array.from({ length: 5 }, (_, index) => fakePullRequest(index + 1)));
    for (let number = 1; number <= 5; number++) pull(setup.github, number).headSha = `moved-${number}`;
    setup.github.state.requests.length = 0;
    await request(setup, await openRows(setup));
    // Each repair waits for the repository lease in turn.
    await drain(setup.t, 60_000);
    expect(graphqlReads(setup.github)).toBe(1);
    expect(setup.github.state.requests.filter((request) => /^GET \/repositories\/1\/pulls\/\d+$/.test(request))).toHaveLength(3);
    expect((await openRows(setup)).filter((row) => row.mergeStatus === undefined)).toHaveLength(3);
  });

  // Closest: "a missed push, …"; this one needs GitHub's wait on the 429, which its rate limit doesn't send.
  test("a rate limit's Retry-After holds the repository's reads until then: other rows, stale events, and pushes too", async () => {
    const setup = await connectedProject([fakePullRequest(1), fakePullRequest(2)]);
    const [first, second] = await openRows(setup);
    setup.github.state.failures.push({ match: /^POST \/graphql$/, status: 429, headers: { "retry-after": "120" } });
    await request(setup, [first]);
    await drain(setup.t, 3000);
    expect((await openRows(setup))[0].mergeStatus?.failed).toBe(true);
    pull(setup.github, 1).headSha = "head-1b";
    await refresh(setup.t, 1);
    await drain(setup.t, 20_000);
    setup.github.state.requests.length = 0;
    await request(setup, await openRows(setup));
    await drain(setup.t, 3000);
    expect(graphqlReads(setup.github)).toBe(0);
    vi.setSystemTime(Date.now() + 120_000);
    await request(setup, await openRows(setup));
    await drain(setup.t, 3000);
    expect(graphqlReads(setup.github)).toBe(1);
    expect((await openRows(setup)).map((row) => row.mergeStatus?.mergeable)).toEqual(["clean", "clean"]);
    void second;
  });

  // Closest: the test above; GraphQL's own rate limit answers 200 with no wait to read, so a default one applies.
  test("GraphQL's RATE_LIMITED answer waits a minute", async () => {
    const setup = await connectedProject([fakePullRequest(1)]);
    setup.github.state.failures.push({ match: /^POST \/graphql$/, status: 200, body: { data: null, errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] } });
    await request(setup, await openRows(setup));
    await drain(setup.t, 3000);
    vi.setSystemTime(Date.now() + 50_000);
    setup.github.state.requests.length = 0;
    await request(setup, await openRows(setup));
    await drain(setup.t, 3000);
    expect(graphqlReads(setup.github)).toBe(0);
    vi.setSystemTime(Date.now() + 10_000);
    await request(setup, await openRows(setup));
    await drain(setup.t, 3000);
    expect(graphqlReads(setup.github)).toBe(1);
  });

  // Closest: "a missed push, …"; these orderings can't be reached through drain, so they call `store` directly.
  test("an answer for a base or claim the row has moved past is dropped", async () => {
    const setup = await connectedProject([fakePullRequest(1)]);
    const { t, repositoryLinkId } = setup;
    const { generation } = (await t.run((run) => run.db.get("integrationRepositoryLinks", repositoryLinkId)))!;
    const store = async (claimedAt: number, requestedBase: string) => {
      const [row] = await openRows(setup);
      const answer = { headSha: "head-1", mergeable: "clean" as const, mergeBlock: null, checks: null, review: null, draft: false };
      await t.mutation(internal.integrations.github.mergeStatuses.store, {
        results: [{ id: row._id, repositoryLinkId, generation, requestedHead: "head-1", requestedBase, answer }],
        claimedAt,
      });
      return (await openRows(setup))[0].mergeStatus;
    };
    const first = Date.now();
    await request(setup, await openRows(setup));
    // The lease ran out mid-read and a second claim took the row.
    vi.setSystemTime(first + 46_000);
    await request(setup, await openRows(setup));
    expect(await store(first, "base")).toBeUndefined();
    expect(await store(first + 46_000, "old-base")).toBeUndefined();
    expect(await store(first + 46_000, "base")).toMatchObject({ mergeable: "clean" });
    // The first claim's job finds the row taken and reads nothing; only the second claim's job reads.
    setup.github.state.requests.length = 0;
    await drain(t, 3000);
    expect(graphqlReads(setup.github)).toBe(1);
  });

  // Closest: the reader's "another project cannot read it", which covers the live reads, not this mutation.
  test("another project's request reads nothing", async () => {
    const setup = await connectedProject();
    const other = await setup.ctx.project(setup.org._id, setup.user._id);
    setup.github.state.requests.length = 0;
    await request(setup, await openRows(setup), other._id);
    await drain(setup.t, 3000);
    expect(graphqlReads(setup.github)).toBe(0);
  });
});

describe("reading a whole file", () => {
  test("text, binary, too large, and missing files", async () => {
    const { project, asUser, repositoryId, github } = await connectedProject();
    const read = (path: string) =>
      asUser.action(api.integrations.github.pullRequests.readFile, { projectId: project._id, repositoryId, number: 1, path, ref: "head-1" });
    github.state.contents.set("1:head-1:src/a b.ts", "export const b = 1;\n");
    github.state.contents.set("1:head-1:logo.png", "PNG\u0000data");
    github.state.contents.set("1:head-1:big.txt", "x".repeat(1024 * 1024 + 1));
    expect(await read("src/a b.ts")).toEqual({ kind: "text", contents: "export const b = 1;\n" });
    expect(await read("logo.png")).toEqual({ kind: "binary" });
    expect(await read("big.txt")).toEqual({ kind: "tooLarge" });
    await expect(read("missing.ts")).rejects.toThrow(errors.FILE_NOT_FOUND);
  });

  test("another project cannot read it", async () => {
    const { ctx, org, user, repositoryId, asUser, github } = await connectedProject();
    github.state.contents.set("1:head-1:a.ts", "secret");
    const other = await ctx.project(org._id, user._id);
    await expect(
      asUser.action(api.integrations.github.pullRequests.readFile, { projectId: other._id, repositoryId, number: 1, path: "a.ts", ref: "head-1" })
    ).rejects.toThrow(errors.NOT_CONNECTED);
  });
});

describe("reading one commit", () => {
  test("the full message and changed files; an unknown SHA is not found", async () => {
    const { project, asUser, repositoryId, github } = await connectedProject();
    github.state.commits.set("1:c1", {
      message: "feat: one\n\nThe body.",
      files: [{ filename: "src/b.ts", previous_filename: "src/a.ts", status: "renamed", additions: 2, deletions: 0, patch: "@@ -1 +1,3 @@\n a\n+b\n+c" }],
    });
    const read = (sha: string) => asUser.action(api.integrations.github.pullRequests.readCommit, { projectId: project._id, repositoryId, number: 1, sha });
    expect(await read("c1")).toEqual({
      sha: "c1",
      message: "feat: one\n\nThe body.",
      htmlUrl: "https://github.com/commit/c1",
      partial: false,
      files: [{ path: "src/b.ts", previousPath: "src/a.ts", status: "renamed", additions: 2, deletions: 0, patch: "@@ -1 +1,3 @@\n a\n+b\n+c" }],
    });
    await expect(read("missing")).rejects.toThrow(errors.COMMIT_NOT_FOUND);
  });

  test("a commit with the file limit or more reads as partial", async () => {
    const { project, asUser, repositoryId, github } = await connectedProject();
    const files = Array.from({ length: 100 }, (_, index) => ({ filename: `f${index}.ts`, status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+x" }));
    github.state.commits.set("1:big", { message: "big", files });
    const commit = await asUser.action(api.integrations.github.pullRequests.readCommit, { projectId: project._id, repositoryId, number: 1, sha: "big" });
    expect(commit.partial).toBe(true);
  });

  test("another project cannot read it", async () => {
    const { ctx, org, user, repositoryId, asUser, github } = await connectedProject();
    github.state.commits.set("1:c1", { message: "secret", files: [] });
    const other = await ctx.project(org._id, user._id);
    await expect(
      asUser.action(api.integrations.github.pullRequests.readCommit, { projectId: other._id, repositoryId, number: 1, sha: "c1" })
    ).rejects.toThrow(errors.NOT_CONNECTED);
  });
});

describe("attached pull requests", () => {
  test("getAttached matches the project's connected repository by name, case-insensitively", async () => {
    const { project, asUser } = await connectedProject([fakePullRequest(1, { title: "Fix billing" })]);
    const get = (owner: string, name: string, number: number) =>
      asUser.query(api.integrations.github.pullRequests.getAttached, { projectId: project._id, owner, name, number });

    expect((await get("ACME", "Repo-1", 1))?.title).toBe("Fix billing");
    expect(await get("acme", "repo-1", 2)).toBeNull();
    expect(await get("contoso", "repo-1", 1)).toBeNull();
  });
});

// Beside the PR one: issues have no test file of their own for stored-row reads.
describe("attached issues (docs/specs/github-issues.md#attached-issues)", () => {
  test("issues.getAttached matches the project's connected repository by name, case-insensitively", async () => {
    const { project, asUser, repositoryId } = await connectedProject([], {}, [fakeIssue(4, { title: "Billing breaks" })]);
    const get = (owner: string, name: string, number: number) =>
      asUser.query(api.integrations.github.issues.getAttached, { projectId: project._id, owner, name, number });

    expect(await get("ACME", "Repo-1", 4)).toEqual({ repositoryId, title: "Billing breaks", state: "open" });
    expect(await get("acme", "repo-1", 5)).toBeNull();
    expect(await get("contoso", "repo-1", 4)).toBeNull();
  });
});
