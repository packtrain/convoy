/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../../_generated/api";
import type { WithoutSystemFields } from "convex/server";
import {
  authorizedSetup,
  connectedProject,
  drain,
  fakeIssue,
  fakePullRequest,
  fakeUserId,
  issueJson,
  listIssueTitles,
  listTitles,
  signedWebhook,
  stubGithubAppEnv,
  type FakeGithub,
} from "../../../convex-testing/github";
import { errors } from "./errors";
import { RETENTION_MS } from "./lib/integrationRepositoryLinksRepo";

beforeEach(async () => {
  vi.useFakeTimers();
  await stubGithubAppEnv();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function editPull(github: FakeGithub, repositoryId: number, number: number, patch: Partial<ReturnType<typeof fakePullRequest>>) {
  const pr = github.state.pulls.get(repositoryId)!.find((candidate) => candidate.number === number)!;
  Object.assign(pr, { updatedAt: Date.now() }, patch);
}

/** A project with repositories 1 (PRs 1, 2) and 2 (PRs 3, 4 merged, 5 closed). */
async function twoRepositoryProject() {
  const setup = await connectedProject();
  setup.github.addRepository({ id: 2, name: "repo-2" }, [
    fakePullRequest(3),
    fakePullRequest(4, { state: "closed", merged: true }),
    fakePullRequest(5, { state: "closed" }),
  ]);
  const setupId = await authorizedSetup(setup.asUser, setup.project._id);
  const [secondLinkId] = await setup.asUser.action(api.integrations.github.setup.saveRepositories, { setupId, providerRepositoryIds: [2], removeRepositoryLinkIds: [] });
  await drain(setup.t);
  const second = await setup.t.run((run) => run.db.get("integrationRepositoryLinks", secondLinkId));
  return { ...setup, secondLinkId, secondRepositoryId: second!.repositoryId };
}

async function runReconciliation(t: Awaited<ReturnType<typeof connectedProject>>["t"]) {
  await t.mutation(internal.integrations.github.sync.reconcile, {});
  await drain(t);
}

describe("the pull request list", () => {
  test("merges repositories, splits Open from Closed, and filters by repository", async () => {
    const { project, asUser, github, t, secondRepositoryId } = await twoRepositoryProject();
    // The import never stores closed PRs; a webhook for a tracked PR that closed does.
    editPull(github, 2, 3, { state: "closed", merged: true });
    await signedWebhook(t, "pull_request", { installation: { id: 77 }, repository: { id: 2 }, pull_request: { number: 3 } });
    await drain(t);

    expect(await listTitles(asUser, project._id)).toEqual(["PR 2", "PR 1"]);
    // Closed lists nothing until its history is imported.
    expect(await listTitles(asUser, project._id, { tab: "closed" })).toEqual([]);
    await asUser.mutation(api.integrations.github.pullRequests.loadHistory, { projectId: project._id, more: false });
    await drain(t);
    expect(await listTitles(asUser, project._id, { tab: "closed" })).toEqual(["PR 3", "PR 5", "PR 4"]);
    expect(await listTitles(asUser, project._id, { sort: "created", order: "asc" })).toEqual(["PR 1", "PR 2"]);
    expect(await listTitles(asUser, project._id, { tab: "closed", repositoryId: secondRepositoryId })).toEqual(["PR 3", "PR 5", "PR 4"]);
    expect(await listTitles(asUser, project._id, { repositoryId: secondRepositoryId })).toEqual([]);
  });

  test("updated sort merges both repositories by update time", async () => {
    const { project, asUser, github, t } = await twoRepositoryProject();
    editPull(github, 1, 1, { title: "PR 1 edited" });
    await signedWebhook(t, "pull_request", { installation: { id: 77 }, repository: { id: 1 }, pull_request: { number: 1 } });
    await drain(t);
    expect(await listTitles(asUser, project._id)).toEqual(["PR 1 edited", "PR 3", "PR 2"]);
  });

  test("another project's repository id lists nothing", async () => {
    const { ctx, org, user, project, asUser, github, t } = await connectedProject();
    github.addRepository({ id: 2 }, [fakePullRequest(3)]);
    const other = await ctx.project(org._id, user._id);
    const setupId = await authorizedSetup(asUser, other._id);
    const [linkId] = await asUser.action(api.integrations.github.setup.saveRepositories, { setupId, providerRepositoryIds: [2], removeRepositoryLinkIds: [] });
    await drain(t);
    const link = await t.run((run) => run.db.get("integrationRepositoryLinks", linkId));
    expect(await listTitles(asUser, other._id)).toEqual(["PR 3"]);
    expect(await listTitles(asUser, project._id, { repositoryId: link!.repositoryId })).toEqual([]);
  });

  test("each repository counts its open and closed PRs", async () => {
    const { project, asUser, github, t } = await twoRepositoryProject();
    editPull(github, 1, 1, { state: "closed" });
    await signedWebhook(t, "pull_request", { installation: { id: 77 }, repository: { id: 1 }, pull_request: { number: 1 } });
    await drain(t);
    const status = await asUser.query(api.integrations.github.core.get, { projectId: project._id });
    expect(status?.connections.map(({ repository }) => [repository.name, repository.openCount, repository.closedCount])).toEqual(
      expect.arrayContaining([
        ["repo-1", 1, 1],
        ["repo-2", 1, 0],
      ])
    );
  });

  test("a repository from before the counters counts its rows on its next sync", async () => {
    const issues = [fakeIssue(10), fakeIssue(11), ...Array.from({ length: 101 }, (_, index) => fakeIssue(100 + index))];
    const { project, asUser, t, repositoryId } = await connectedProject(undefined, {}, issues);
    await t.run((run) =>
      run.db.patch("integrationRepositories", repositoryId, { openCount: undefined, closedCount: undefined, issueOpenCount: undefined, issueClosedCount: undefined })
    );
    await runReconciliation(t);
    const status = await asUser.query(api.integrations.github.core.get, { projectId: project._id });
    expect(status?.connections[0]?.repository).toMatchObject({ openCount: 2, closedCount: 0, issues: { openCount: 103, closedCount: 0, counting: false } });
  });
});

describe("reconciliation", () => {
  test("repairs a missed edit and a missed close, without importing closed history", async () => {
    const { project, asUser, github, t } = await connectedProject([fakePullRequest(1), fakePullRequest(2), fakePullRequest(3)]);
    vi.advanceTimersByTime(60_000);
    editPull(github, 1, 1, { title: "PR 1 edited" });
    editPull(github, 1, 2, { state: "closed" });
    github.state.pulls.get(1)!.push(fakePullRequest(9, { state: "closed", updatedAt: Date.now() }));

    await runReconciliation(t);
    expect(await listTitles(asUser, project._id)).toEqual(["PR 1 edited", "PR 3"]);
    const closed = await t.run(async (run) => (await run.db.query("integrationPullRequests").collect()).filter((row) => row.state !== "open"));
    expect(closed.map((row) => row.title)).toEqual(["PR 2"]);
  });

  test("finds an open PR the import skipped", async () => {
    const { project, asUser, t, repositoryId } = await connectedProject();
    await t.run(async (run) => {
      const row = await run.db
        .query("integrationPullRequests")
        .withIndex("by_repositoryId_and_number", (q) => q.eq("repositoryId", repositoryId).eq("number", 1))
        .unique();
      await run.db.delete("integrationPullRequests", row!._id);
    });
    await runReconciliation(t);
    expect(await listTitles(asUser, project._id)).toEqual(["PR 2", "PR 1"]);
    const repository = await t.run((run) => run.db.get("integrationRepositories", repositoryId));
    expect(repository?.syncStatus).toBe("synced");
    expect(repository?.reconcileStartedAt).toBeUndefined();
    expect(repository?.reconciledAt).toBeTypeOf("number");
  });

  test("resumes an import that failed for good", async () => {
    const pulls = Array.from({ length: 35 }, (_, index) => fakePullRequest(index + 1));
    const { project, asUser, t, repositoryId } = await connectedProject(pulls);
    await t.run((run) => run.db.patch("integrationRepositories", repositoryId, { syncStatus: "error", error: "boom", importPage: 2 }));
    await runReconciliation(t);
    const repository = await t.run((run) => run.db.get("integrationRepositories", repositoryId));
    expect(repository).toMatchObject({ syncStatus: "synced", importedCount: 35 });
    expect([repository?.importPage, repository?.error]).toEqual([undefined, undefined]);
    expect(await listTitles(asUser, project._id)).toHaveLength(35);
  });

  test("a duplicate import page dies instead of running a second chain", async () => {
    const pulls = Array.from({ length: 35 }, (_, index) => fakePullRequest(index + 1));
    const { github, t, repositoryId, repositoryLinkId } = await connectedProject(pulls);
    await t.run((run) => run.db.patch("integrationRepositories", repositoryId, { syncStatus: "importing", importPage: 1 }));
    const job = { repositoryId, repositoryLinkId, generation: 1, target: { kind: "import" as const, page: 1 } };
    github.state.requests.length = 0;
    await t.action(internal.integrations.github.sync.syncRepository, job);
    await t.action(internal.integrations.github.sync.syncRepository, job);
    await drain(t);
    // Page 1 once, page 2 once, then the pass the import ends with (Changed, two Open pages); the duplicate of page 1 claims nothing.
    expect(github.state.requests.filter((request) => request.startsWith("GET /repositories/1/pulls"))).toHaveLength(5);
    const repository = await t.run((run) => run.db.get("integrationRepositories", repositoryId));
    expect(repository).toMatchObject({ syncStatus: "synced", importedCount: 35 });
  });

  test("a running pass is left alone until it goes stale", async () => {
    const { t, repositoryId } = await connectedProject();
    const startedAt = Date.now();
    await t.run((run) => run.db.patch("integrationRepositories", repositoryId, { reconcileStartedAt: startedAt }));
    await t.mutation(internal.integrations.github.sync.reconcile, {});
    expect((await t.run((run) => run.db.get("integrationRepositories", repositoryId)))?.reconcileStartedAt).toBe(startedAt);

    vi.advanceTimersByTime(60 * 60 * 1000);
    await runReconciliation(t);
    const repository = await t.run((run) => run.db.get("integrationRepositories", repositoryId));
    expect(repository?.reconcileStartedAt).toBeUndefined();
    expect(repository?.reconciledAt).toBeGreaterThan(startedAt);
  });

  test("an uninstall without a webhook hides the PRs", async () => {
    const { project, asUser, github, t } = await connectedProject();
    github.state.installations.get(77)!.repositoryIds.delete(1);
    await runReconciliation(t);
    expect(await listTitles(asUser, project._id)).toEqual([]);
    const status = await asUser.query(api.integrations.github.core.get, { projectId: project._id });
    expect(status?.connections[0]).toMatchObject({ status: "disconnected" });
  });

  test("skips repositories with no active link", async () => {
    const { project, asUser, github, t, repositoryLinkId } = await connectedProject();
    await asUser.mutation(api.integrations.github.core.disconnect, { projectId: project._id, repositoryLinkId });
    github.state.requests.length = 0;
    await runReconciliation(t);
    expect(github.state.requests).toEqual([]);
  });
});

describe("two projects sharing a repository", () => {
  test("one disconnects and reconnects while the other keeps access throughout", async () => {
    const first = await connectedProject();
    const { ctx, org, t } = first;
    const second = await ctx.project(org._id, first.user._id);
    const setupId = await authorizedSetup(first.asUser, second._id);
    await first.asUser.action(api.integrations.github.setup.saveRepositories, { setupId, providerRepositoryIds: [1], removeRepositoryLinkIds: [] });
    await drain(t);

    await first.asUser.mutation(api.integrations.github.core.disconnect, { projectId: first.project._id, repositoryLinkId: first.repositoryLinkId });
    expect(await listTitles(first.asUser, first.project._id)).toEqual([]);
    expect(await listTitles(first.asUser, second._id)).toEqual(["PR 2", "PR 1"]);

    // The other project's link keeps the shared rows current meanwhile.
    editPull(first.github, 1, 2, { title: "PR 2 edited" });
    await runReconciliation(t);
    expect(await listTitles(first.asUser, second._id)).toEqual(["PR 2 edited", "PR 1"]);

    const again = await authorizedSetup(first.asUser, first.project._id);
    await first.asUser.action(api.integrations.github.setup.saveRepositories, { setupId: again, providerRepositoryIds: [1], removeRepositoryLinkIds: [] });
    await drain(t);
    expect(await listTitles(first.asUser, first.project._id)).toEqual(["PR 2 edited", "PR 1"]);
  });
});

describe("review round 1 regressions", () => {
  test("a lease from before claim times were stored is taken over, so its lost recovery cannot block sync", async () => {
    const { project, asUser, github, t, repositoryId } = await connectedProject();
    // A worker leased the repository before the deploy that removed its recovery's module.
    await t.run((run) => run.db.patch("integrationRepositories", repositoryId, { leaseToken: "orphaned" }));
    editPull(github, 1, 1, { title: "PR 1 edited" });
    await signedWebhook(t, "pull_request", { installation: { id: 77 }, repository: { id: 1 }, pull_request: { number: 1 } });
    await drain(t);
    expect(await listTitles(asUser, project._id)).toEqual(["PR 1 edited", "PR 2"]);
  });

  test("a lease abandoned for 10 minutes is taken over", async () => {
    const { project, asUser, github, t, repositoryId } = await connectedProject();
    await t.run((run) => run.db.patch("integrationRepositories", repositoryId, { leaseToken: "orphaned", leaseClaimedAt: Date.now() }));
    editPull(github, 1, 1, { title: "PR 1 edited" });
    await signedWebhook(t, "pull_request", { installation: { id: 77 }, repository: { id: 1 }, pull_request: { number: 1 } });
    await drain(t, 5 * 60_000);
    expect(await listTitles(asUser, project._id)).toEqual(["PR 2", "PR 1"]);
    await drain(t, 6 * 60_000);
    expect(await listTitles(asUser, project._id)).toEqual(["PR 1 edited", "PR 2"]);
  });

  test("a pre-counter repository larger than one transaction's read budget still syncs and counts", async () => {
    const pulls = Array.from({ length: 120 }, (_, index) => fakePullRequest(index + 1));
    const { project, asUser, t, repositoryId } = await connectedProject(pulls, { transactionLimits: { documentsRead: 100 } });
    await t.run((run) => run.db.patch("integrationRepositories", repositoryId, { openCount: undefined, closedCount: undefined }));
    await runReconciliation(t);
    const status = await asUser.query(api.integrations.github.core.get, { projectId: project._id });
    expect(status?.connections[0]?.repository).toMatchObject({ openCount: 120, closedCount: 0 });
  });

  test("a state change during the counter backfill is counted once, before or after the backfill passes it", async () => {
    const pulls = Array.from({ length: 40 }, (_, index) => fakePullRequest(index + 1));
    const issues = Array.from({ length: 40 }, (_, index) => fakeIssue(index + 1));
    const { project, asUser, github, t, repositoryId } = await connectedProject(pulls, {}, issues);
    // Both backfills have counted rows 1 to 30.
    await t.run((run) =>
      run.db.patch("integrationRepositories", repositoryId, {
        openCount: 30,
        closedCount: 0,
        countedThroughNumber: 30,
        issueOpenCount: 30,
        issueClosedCount: 0,
        issueCountedThroughNumber: 30,
      })
    );
    for (const number of [5, 35]) {
      editPull(github, 1, number, { state: "closed" });
      await signedWebhook(t, "pull_request", { installation: { id: 77 }, repository: { id: 1 }, pull_request: { number } });
      Object.assign(issues[number - 1], { state: "closed", updatedAt: Date.now() + number });
      await signedWebhook(t, "issues", { action: "closed", installation: { id: 77 }, repository: { id: 1 }, issue: issueJson(issues[number - 1]) });
    }
    await drain(t);
    await t.mutation(internal.integrations.github.sync.countPullRequests, { repositoryId });
    await t.mutation(internal.integrations.github.sync.countIssues, { repositoryId });
    const status = await asUser.query(api.integrations.github.core.get, { projectId: project._id });
    expect(status?.connections[0]?.repository).toMatchObject({ openCount: 38, closedCount: 2, issues: { openCount: 38, closedCount: 2, counting: false } });
    expect((await t.run((run) => run.db.get("integrationRepositories", repositoryId)))?.countedThroughNumber).toBeUndefined();
  });
});

describe("review round 2 regressions", () => {
  test("reconnecting between retention purge batches recounts the PRs instead of adding to stale counts", async () => {
    const pulls = Array.from({ length: 35 }, (_, index) => fakePullRequest(index + 1));
    const { project, asUser, t, repositoryId, repositoryLinkId } = await connectedProject(pulls);
    await asUser.mutation(api.integrations.github.core.disconnect, { projectId: project._id, repositoryLinkId });
    const link = await t.run((run) => run.db.get("integrationRepositoryLinks", repositoryLinkId));
    vi.setSystemTime(link!.deleteAfter!);
    // One batch of 30 goes; the purge's continuation loses to the reconnect.
    await t.mutation(internal.integrations.github.core.purge, { repositoryLinkId, generation: link!.generation });
    const setupId = await authorizedSetup(asUser, project._id);
    await asUser.action(api.integrations.github.setup.saveRepositories, { setupId, providerRepositoryIds: [1], removeRepositoryLinkIds: [] });
    await drain(t);
    expect(await listTitles(asUser, project._id)).toHaveLength(35);
    const repository = await t.run((run) => run.db.get("integrationRepositories", repositoryId));
    expect([repository?.openCount, repository?.closedCount]).toEqual([35, 0]);
  });

  test("a repository never reconciled repairs a close missed before a later PR refresh", async () => {
    const { project, asUser, github, t, repositoryId } = await connectedProject();
    // A slice 1 repository: synced, never reconciled.
    await t.run((run) => run.db.patch("integrationRepositories", repositoryId, { reconciledAt: undefined }));
    vi.advanceTimersByTime(60_000);
    editPull(github, 1, 1, { state: "closed" });
    vi.advanceTimersByTime(10 * 60_000);
    editPull(github, 1, 2, { title: "PR 2 edited" });
    await signedWebhook(t, "pull_request", { installation: { id: 77 }, repository: { id: 1 }, pull_request: { number: 2 } });
    await drain(t);
    await runReconciliation(t);
    expect(await listTitles(asUser, project._id)).toEqual(["PR 2 edited"]);
  });
});

describe("count repair", () => {
  test("a reconciliation pass that finds the stored open count off recounts the repository", async () => {
    const { project, asUser, t, repositoryId } = await connectedProject();
    // Counts drifted: two open PRs are stored, the counters say none.
    await t.run((run) => run.db.patch("integrationRepositories", repositoryId, { openCount: 0, closedCount: 0 }));
    await runReconciliation(t);
    const status = await asUser.query(api.integrations.github.core.get, { projectId: project._id });
    expect(status?.connections[0]?.repository).toMatchObject({ openCount: 2, closedCount: 0, counting: false });
  });
});

describe("issues", () => {
  test("connecting imports the open issues without PRs, and the list filters by repository", async () => {
    const issues = [
      fakeIssue(10, { labels: [{ name: "bug", color: "d73a4a" }], assignees: ["maya"], comments: 3 }),
      fakeIssue(11, { state: "closed" }),
      fakeIssue(12),
    ];
    const { project, asUser, github, t } = await connectedProject([fakePullRequest(1)], {}, issues);
    expect(await listIssueTitles(asUser, project._id)).toEqual(["Issue 12", "Issue 10"]);
    const [row] = await t.run((run) => run.db.query("integrationIssues").collect()).then((rows) => rows.filter((issue) => issue.number === 10));
    expect(row).toMatchObject({ state: "open", author: "octocat", labels: [{ name: "bug", color: "d73a4a" }], commentCount: 3 });
    expect(row.assignees.map((person) => person.login)).toEqual(["maya"]);
    // GitHub user IDs, for the Involves filter's match against a Linked GitHub account.
    expect(row).toMatchObject({ authorId: fakeUserId("octocat"), assigneeIds: [fakeUserId("maya")] });

    github.addRepository({ id: 2, name: "repo-2" }, [], [fakeIssue(20)]);
    const setupId = await authorizedSetup(asUser, project._id);
    const [secondLinkId] = await asUser.action(api.integrations.github.setup.saveRepositories, { setupId, providerRepositoryIds: [2], removeRepositoryLinkIds: [] });
    await drain(t);
    const second = await t.run((run) => run.db.get("integrationRepositoryLinks", secondLinkId));
    expect(await listIssueTitles(asUser, project._id)).toEqual(["Issue 20", "Issue 12", "Issue 10"]);
    expect(await listIssueTitles(asUser, project._id, second!.repositoryId)).toEqual(["Issue 20"]);
  });

  test("reconciliation repairs a missed close, edit, and new issue, and a repository from before issues imports them", async () => {
    const { project, asUser, github, t, repositoryId } = await connectedProject([fakePullRequest(1)], {}, [fakeIssue(10), fakeIssue(11)]);
    vi.advanceTimersByTime(60_000);
    const [ten, eleven] = github.state.issues.get(1)!;
    Object.assign(ten, { title: "Issue 10 edited", comments: 1, updatedAt: Date.now() });
    Object.assign(eleven, { state: "closed", stateReason: "not_planned", updatedAt: Date.now() });
    github.state.issues.get(1)!.push(fakeIssue(12, { updatedAt: Date.now() }));
    await runReconciliation(t);
    expect(await listIssueTitles(asUser, project._id)).toEqual(["Issue 12", "Issue 10 edited"]);
    const closed = await t.run(async (run) => (await run.db.query("integrationIssues").collect()).filter((row) => row.state !== "open"));
    expect(closed.map((row) => [row.number, row.state])).toEqual([[11, "not_planned"]]);
    const counts = (await asUser.query(api.integrations.github.core.get, { projectId: project._id }))?.connections[0]?.repository.issues;
    expect(counts).toMatchObject({ openCount: 2, closedCount: 1 });

    // Once the open issues were listed, a pass reads only the issues that changed.
    const issuesImported = async () => (await asUser.query(api.integrations.github.core.get, { projectId: project._id }))?.connections[0]?.repository.issuesImported;
    expect(await issuesImported()).toBe(true);
    vi.advanceTimersByTime(60 * 60_000);
    github.state.requests.length = 0;
    await runReconciliation(t);
    expect(github.state.requests.filter((request) => request === "GET /repositories/1/issues")).toHaveLength(1);

    // A repository connected before issues synced: the page says it is importing until a pass lists them.
    await t.run(async (run) => {
      for (const row of await run.db.query("integrationIssues").collect()) await run.db.delete("integrationIssues", row._id);
      await run.db.patch("integrationRepositories", repositoryId, { issuesImportedAt: undefined });
    });
    expect(await issuesImported()).toBe(false);
    vi.advanceTimersByTime(60 * 60_000);
    await runReconciliation(t);
    expect(await listIssueTitles(asUser, project._id)).toEqual(["Issue 12", "Issue 10 edited"]);
    expect(await issuesImported()).toBe(true);
    expect((await t.run((run) => run.db.get("integrationRepositories", repositoryId)))?.reconcileStartedAt).toBeUndefined();
  });

  test("an issue closing between pages of the first listing never hides an unchanged issue", async () => {
    const issues = Array.from({ length: 101 }, (_, index) => fakeIssue(index + 1));
    const { project, asUser, github, t, repositoryId } = await connectedProject([], {}, issues);
    await t.run(async (run) => {
      for (const row of await run.db.query("integrationIssues").collect()) await run.db.delete("integrationIssues", row._id);
      await run.db.patch("integrationRepositories", repositoryId, { issuesImportedAt: undefined });
    });
    // Issue 1 closes right after page 1 is served, so issue 101 moves onto page 1.
    github.state.onIssuesListed = (url) => {
      if (url.searchParams.get("state") !== "open") return;
      github.state.onIssuesListed = null;
      Object.assign(issues[0], { state: "closed", updatedAt: Date.now() });
    };
    vi.advanceTimersByTime(60 * 60_000);
    await runReconciliation(t);
    expect(await listIssueTitles(asUser, project._id)).toContain("Issue 101");
  });

  test("an issue phase that recovers on retry clears the sync error", async () => {
    const { t, github, repositoryId } = await connectedProject([], {}, [fakeIssue(1)]);
    github.state.failures.push({ match: /^GET \/repositories\/1\/issues$/, status: 502 });
    vi.advanceTimersByTime(60 * 60_000);
    await runReconciliation(t);
    await drain(t, 120_000);
    const repository = await t.run((run) => run.db.get("integrationRepositories", repositoryId));
    expect(repository?.reconcileStartedAt).toBeUndefined();
    expect(repository?.syncStatus).toBe("synced");
  });
});

// Closest: "reconciliation repairs a missed close, edit, and new issue" syncs issue rows; these link a PR onto one, which it never sets up.
describe("linked pull requests", () => {
  async function linkedProject() {
    const setup = await connectedProject([fakePullRequest(1)], {}, [fakeIssue(10), fakeIssue(11)]);
    const link = (pullRequestNumber: number, number = 10, as = setup.asUser, apiKey?: string) =>
      as.action(api.integrations.github.issues.linkPullRequest, { projectId: setup.project._id, issue: { owner: "acme", name: "repo-1", number }, pullRequestNumber, apiKey });
    const linked = async (number = 10) =>
      (await setup.asUser.query(api.integrations.github.issues.get, { projectId: setup.project._id, repositoryId: setup.repositoryId, number }))?.issue?.linkedPullRequests;
    const linkRows = () => setup.t.run((run) => run.db.query("integrationIssuePullRequests").collect());
    const seedLinks = (pairs: [pullRequestNumber: number, issueNumber: number][]) =>
      setup.t.run(async (run) => {
        for (const [pullRequestNumber, issueNumber] of pairs) await run.db.insert("integrationIssuePullRequests", { repositoryId: setup.repositoryId, pullRequestNumber, issueNumber });
      });
    return { ...setup, link, linked, linkRows, seedLinks };
  }

  test("a linked PR shows on its issue row and follows a merge and a rename, but not a push; a PR Convoy hasn't synced links from GitHub's copy", async () => {
    const { github, t, link, linked } = await linkedProject();
    // The stored PR wins over GitHub's copy.
    github.state.pulls.get(1)![0].title = "GitHub's newer title";
    expect(await link(1)).toEqual({ status: "linked", pullRequest: { number: 1, title: "PR 1", state: "open", draft: false } });
    expect((await link(1)).status).toBe("alreadyLinked");
    expect(await linked()).toEqual([{ number: 1, title: "PR 1", state: "open", draft: false }]);

    vi.advanceTimersByTime(60_000);
    editPull(github, 1, 1, { headSha: "head-pushed", title: "PR 1" });
    await runReconciliation(t);
    expect(await linked()).toEqual([{ number: 1, title: "PR 1", state: "open", draft: false }]);

    vi.advanceTimersByTime(60_000);
    editPull(github, 1, 1, { state: "closed", merged: true, title: "Fix the crash" });
    await runReconciliation(t);
    expect(await linked()).toEqual([{ number: 1, title: "Fix the crash", state: "merged", draft: false }]);

    // Opened a moment ago: the link reads GitHub's copy and stores the PR, so a merge with no webhook still shows.
    github.state.pulls.get(1)!.push(fakePullRequest(2, { draft: true, updatedAt: Date.now() }));
    expect((await link(2)).pullRequest).toMatchObject({ number: 2, draft: true });
    await drain(t);
    vi.advanceTimersByTime(60 * 60_000);
    editPull(github, 1, 2, { state: "closed", merged: true, draft: false });
    await runReconciliation(t);
    expect((await linked())?.map(({ number, state }) => [number, state])).toEqual([[1, "merged"], [2, "merged"]]);

    await expect(link(99)).rejects.toThrow(errors.PULL_REQUEST_NOT_FOUND);
    await expect(link(1.5)).rejects.toThrow(errors.PULL_REQUEST_NOT_FOUND);
  });

  test("the link table is the source of truth: it repairs the row, caps both sides, and goes with a deleted issue", async () => {
    const { t, github, link, linked, linkRows, seedLinks } = await linkedProject();
    await link(1);
    // A row that lost its snapshot gets it back, with no second link.
    await t.run(async (run) => {
      const row = (await run.db.query("integrationIssues").collect()).find((issue) => issue.number === 10)!;
      await run.db.patch("integrationIssues", row._id, { linkedPullRequests: undefined });
    });
    expect((await link(1)).status).toBe("alreadyLinked");
    expect(await linked()).toHaveLength(1);
    expect(await linkRows()).toHaveLength(1);
    // A link whose PR row is gone (a purge interrupted by a reconnect): linking again stores the PR, so its sync resumes.
    await t.run(async (run) => {
      for (const row of await run.db.query("integrationPullRequests").collect()) await run.db.delete("integrationPullRequests", row._id);
    });
    editPull(github, 1, 1, { state: "closed", merged: true });
    expect((await link(1)).status).toBe("alreadyLinked");
    await drain(t);
    vi.advanceTimersByTime(60 * 60_000);
    editPull(github, 1, 1, { title: "Renamed after merge" });
    await runReconciliation(t);
    expect(await linked()).toEqual([{ number: 1, title: "Renamed after merge", state: "merged", draft: false }]);

    await seedLinks(Array.from({ length: 9 }, (_, at): [number, number] => [100 + at, 10]));
    await expect(link(200)).rejects.toThrow(errors.LINK_PULL_REQUEST_ISSUE_FULL);
    await seedLinks(Array.from({ length: 49 }, (_, at): [number, number] => [1, 1000 + at]));
    await expect(link(1, 11)).rejects.toThrow(errors.LINK_PULL_REQUEST_PR_FULL);
    expect(await linked(11)).toBeUndefined();

    // Deleted on GitHub: the row's links go with it.
    github.state.issues.set(1, github.state.issues.get(1)!.filter((issue) => issue.number !== 10));
    await signedWebhook(t, "issues", { action: "deleted", installation: { id: 77 }, repository: { id: 1 }, issue: issueJson(fakeIssue(10)) });
    await drain(t);
    expect((await linkRows()).filter((row) => row.issueNumber === 10)).toEqual([]);
  });

  test("links an issue Convoy stores, by a member who can create tasks or the CLI's key; a purge drops the links", async () => {
    const { ctx, org, project: p, asUser, github, t, link, linked, linkRows, repositoryLinkId } = await linkedProject();
    // Not stored yet: it's refreshed for the retry.
    github.state.requests.length = 0;
    await expect(link(1, 77)).rejects.toThrow(errors.LINK_PULL_REQUEST_ISSUE_NOT_STORED);
    await drain(t);
    expect(github.state.requests).toContain("GET /repositories/1/issues/77");
    await expect(
      asUser.action(api.integrations.github.issues.linkPullRequest, { projectId: p._id, issue: { owner: "acme", name: "elsewhere", number: 10 }, pullRequestNumber: 1 })
    ).rejects.toThrow(errors.ISSUE_REPOSITORY_NOT_CONNECTED);
    const viewer = await ctx.user();
    await ctx.orgMember(org._id, viewer._id, "member");
    await ctx.projectMember(p._id, viewer._id, "viewer");
    await expect(link(1, 10, ctx.asUser(viewer))).rejects.toThrow(errors.LINK_PULL_REQUEST_NOT_ALLOWED);

    const { key } = await asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt: Date.now() + 60_000 });
    expect((await link(1, 10, t, key)).status).toBe("linked");
    expect(await linked()).toHaveLength(1);

    await asUser.mutation(api.integrations.github.core.disconnect, { projectId: p._id, repositoryLinkId });
    vi.setSystemTime(Date.now() + RETENTION_MS + 1);
    await t.mutation(internal.integrations.github.core.purge, { repositoryLinkId, generation: 2 });
    await drain(t, 5000);
    expect(await linkRows()).toEqual([]);
  });
});

// docs/specs/github-integration.md → Merge status in the sidebar.
describe("merge status invalidation", () => {
  // Closest: pullRequestWatches' check-event routing, which asserts watch evaluations, not stored rows.
  test("check events mark every open PR on the head stale once per burst, a fork's too; a review marks its PR, a comment doesn't", async () => {
    const { project, asUser, github, t, repositoryId, repositoryLinkId } = await connectedProject([fakePullRequest(1), fakePullRequest(2, { headRepositoryId: 5 })]);
    const rows = async () =>
      (await asUser.query(api.integrations.github.pullRequests.list, { projectId: project._id, tab: "open", sort: "created", order: "asc", paginationOpts: { numItems: 10, cursor: null } }))
        .page;
    const request = async () => {
      await asUser.mutation(api.integrations.github.mergeStatuses.request, { projectId: project._id, pullRequestIds: (await rows()).map((row) => row._id) });
      await drain(t, 3000);
    };
    const staleAt = (number: number) =>
      t.run(
        async (run) =>
          (await run.db
            .query("integrationPullRequests")
            .withIndex("by_repositoryId_and_number", (q) => q.eq("repositoryId", repositoryId).eq("number", number))
            .unique())!.mergeStatusStaleAt ?? null
      );
    const base = { installation: { id: 77 }, repository: { id: 1 } };
    await request();

    // A fork's check run names no PRs; its head finds the row.
    const forkCheck = () => signedWebhook(t, "check_run", { ...base, action: "completed", check_run: { head_sha: "head-2", pull_requests: [], status: "completed", conclusion: "success" } });
    await forkCheck();
    await drain(t, 1000);
    const first = await staleAt(2);
    expect(first).not.toBeNull();
    await forkCheck();
    await forkCheck();
    await drain(t, 1000);
    expect(await staleAt(2)).toBe(first);
    expect(await staleAt(1)).toBeNull();

    // Stale keeps the last answer on screen and reads again 10s after the last read: one request, for row 2 alone.
    const [, stale] = await rows();
    expect(stale.mergeStatus?.mergeable).toBe("clean");
    vi.setSystemTime(stale.mergeStatusDueAt!);
    github.state.requests.length = 0;
    await request();
    expect(github.state.requests.filter((request) => request === "POST /graphql")).toHaveLength(1);
    expect((await rows())[1].mergeStatusDueAt! - Date.now()).toBeGreaterThan(60_000);

    await signedWebhook(t, "issue_comment", { ...base, action: "created", issue: { number: 1, pull_request: { url: "x" } } });
    await drain(t, 1000);
    expect(await staleAt(1)).toBeNull();
    await signedWebhook(t, "pull_request_review", { ...base, action: "submitted", pull_request: { number: 1 } });
    await drain(t, 1000);
    expect(await staleAt(1)).not.toBeNull();

    // A dismissed approval can block the merge again; it marks the PR without a watch notification.
    await request();
    await signedWebhook(t, "pull_request_review", { ...base, action: "dismissed", pull_request: { number: 1 } });
    await drain(t, 1000);
    expect((await rows())[0].mergeStatusDueAt! - Date.now()).toBeLessThan(15_000);

    // From an already stale row: a refresh is claimed, then another event lands while it reads. The read's answer may
    // predate that event, so the row stays stale.
    await forkCheck();
    await drain(t, 10_000);
    await asUser.mutation(api.integrations.github.mergeStatuses.request, { projectId: project._id, pullRequestIds: [(await rows())[1]._id] });
    const claimedAt = Date.now();
    vi.setSystemTime(claimedAt + 1000);
    await t.mutation(internal.integrations.github.sync.fanOutWebhook, {
      event: { provider: "github", github: { kind: "checks", installationId: 77, repositoryId: 1, headSha: "head-2", numbers: [] } },
    });
    const { generation } = (await t.run((run) => run.db.get("integrationRepositoryLinks", repositoryLinkId)))!;
    const [, row] = await rows();
    const answer = { headSha: "head-2", mergeable: "clean" as const, mergeBlock: null, checks: null, review: null, draft: false };
    await t.mutation(internal.integrations.github.mergeStatuses.store, {
      results: [{ id: row._id, repositoryLinkId, generation, requestedHead: "head-2", requestedBase: "base", answer }],
      claimedAt,
    });
    expect((await rows())[1].mergeStatusDueAt).toBe(claimedAt + 10_000);

    // An event between the claim and the read's start counts too: the read is as old as its claim.
    vi.setSystemTime(claimedAt + 20_000);
    await asUser.mutation(api.integrations.github.mergeStatuses.request, { projectId: project._id, pullRequestIds: [row._id] });
    const secondClaim = Date.now();
    vi.setSystemTime(secondClaim + 500);
    await t.mutation(internal.integrations.github.sync.fanOutWebhook, {
      event: { provider: "github", github: { kind: "checks", installationId: 77, repositoryId: 1, headSha: "head-2", numbers: [] } },
    });
    await drain(t, 3000);
    expect((await rows())[1].mergeStatusDueAt).toBe(secondClaim + 10_000);
  });

  // Closest: the test above; its rows have distinct heads, so it can't show closed rows sharing one.
  test("a check event finds an open PR behind closed ones on the same head", async () => {
    const { t, repositoryId } = await connectedProject([fakePullRequest(1)]);
    await t.run(async (run) => {
      const row = (await run.db.query("integrationPullRequests").withIndex("by_repositoryId_and_number", (q) => q.eq("repositoryId", repositoryId).eq("number", 1)).unique())!;
      const fields: Partial<typeof row> = { ...row };
      delete fields._id;
      delete fields._creationTime;
      const copy = fields as WithoutSystemFields<typeof row>;
      for (let number = 100; number < 125; number++) await run.db.insert("integrationPullRequests", { ...copy, number, state: "closed" });
      // Newest in the index, so the closed rows come first.
      await run.db.delete("integrationPullRequests", row._id);
      await run.db.insert("integrationPullRequests", copy);
    });
    await signedWebhook(t, "check_run", { installation: { id: 77 }, repository: { id: 1 }, action: "completed", check_run: { head_sha: "head-1", pull_requests: [] } });
    await drain(t, 1000);
    const open = await t.run((run) => run.db.query("integrationPullRequests").withIndex("by_repositoryId_and_number", (q) => q.eq("repositoryId", repositoryId).eq("number", 1)).unique());
    expect(open!.mergeStatusStaleAt).toBeDefined();
  });
});
