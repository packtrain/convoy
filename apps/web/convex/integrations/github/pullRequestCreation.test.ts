/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../../_generated/api";
import { connectedProject, drain, fakePullRequest, linkGithubAccount, stubGithubAppEnv } from "../../../convex-testing/github";
import { errors } from "./errors";

// `convoy threads create-pr` (docs/specs/github-integration.md#creating-a-pr-from-convoy). Its own module, so not in
// pullRequestWatches.test.ts's rerun-checks block, whose setup this copies. A Space's agent: cli/environments.test.ts.

beforeEach(async () => {
  vi.useFakeTimers();
  await stubGithubAppEnv();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const MAYA = { id: 42, login: "maya" };

/** A thread of the owner's with no PR attached, the owner linked as MAYA, and the CLI's API key. */
async function setupCreate() {
  const setup = await connectedProject([]);
  const { ctx, user, project, asUser, github, org, t } = setup;
  const profile = await ctx.cliProfile(user._id, project._id, { paths: [{ id: "repo", path: "/repo", label: "repo" }] });
  const createThread = () => asUser.mutation(api.cli.threads.core.create, { profileId: profile._id, pathId: "repo", cliType: "codex", content: "Open a PR" });
  const threadId = await createThread();
  await linkGithubAccount(asUser, github, org._id, MAYA);
  const { key } = await asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt: Date.now() + 60 * 60_000 });
  const create = (args: { head?: string; title?: string; base?: string; body?: string; draft?: boolean; name?: string; apiKey?: string; thread?: typeof threadId } = {}) =>
    t.action(api.integrations.github.pullRequestCreation.create, {
      threadId: args.thread ?? threadId,
      owner: "acme",
      name: args.name ?? "repo-1",
      head: args.head ?? "topic",
      title: args.title ?? "Fix billing",
      ...(args.base ? { base: args.base } : {}),
      ...(args.body ? { body: args.body } : {}),
      ...(args.draft ? { draft: true } : {}),
      apiKey: args.apiKey ?? key,
    });
  return { ...setup, createThread, threadId, key, create };
}

describe("create-pr", () => {
  test("opens the PR as the owner's GitHub account against the default branch, attaches it to the thread, and syncs it", async () => {
    const { create, github, t, threadId, repositoryId } = await setupCreate();
    // Sent as written: a Markdown code block keeps its indentation (CR round 3 #5).
    const body = "    example()\n\nCloses #3\n";
    expect(await create({ body, draft: true })).toEqual({
      pullRequest: "acme/repo-1#1",
      number: 1,
      url: expect.stringMatching(/\/pull-requests\?repo=.*&pr=1$/),
      githubUrl: "https://github.com/pr/1",
      base: "main",
      draft: true,
      attached: true,
      watchable: true,
    });
    const [pr] = github.state.pulls.get(1)!;
    expect(pr).toMatchObject({ title: "Fix billing", body, headRef: "topic", baseRef: "main", draft: true, author: MAYA });
    expect((await t.run((run) => run.db.get("cliThreads", threadId)))?.attachedPullRequest?.ref).toBe("acme/repo-1#1");
    await drain(t, 5_000);
    const stored = await t.run((run) => run.db.query("integrationPullRequests").withIndex("by_repositoryId_and_number", (q) => q.eq("repositoryId", repositoryId).eq("number", 1)).unique());
    expect(stored).toMatchObject({ title: "Fix billing", author: "maya" });

    // The same branch and base again: the open PR's Convoy link, and nothing new on GitHub.
    await expect(create()).rejects.toThrow(/A pull request is already open for this branch and base: .*&pr=1 It's attached to this thread\.$/);
    expect(github.state.pulls.get(1)).toHaveLength(1);
    // Another base is another PR, which the thread, holding #1, doesn't attach (CR round 1 #3).
    expect(await create({ base: "release" })).toMatchObject({ number: 2, base: "release", attached: false });
    // With both open, the lookup names the one for this base (CR round 2 #7).
    await expect(create({ base: "release" })).rejects.toThrow(/&pr=2$/);
  });

  test("a named base is used as is; a thread with another PR attached keeps it; one opened by hand is attached on the next try", async () => {
    const { create, asUser, threadId, github, t, createThread, repositoryId } = await setupCreate();
    await asUser.mutation(api.cli.threads.core.attachPullRequest, { threadId, pullRequest: "acme/repo-1#9" });
    const before = github.state.requests.length;
    expect(await create({ base: "release" })).toMatchObject({ number: 1, base: "release", attached: false, watchable: false });
    expect(github.state.requests.slice(before)).toEqual(["POST /repositories/1/pulls"]);
    expect((await t.run((run) => run.db.get("cliThreads", threadId)))?.attachedPullRequest?.ref).toBe("acme/repo-1#9");

    // The member opened #5 on GitHub: the thread gets it, though the create is refused (CR round 1 #7).
    github.state.pulls.get(1)!.push(fakePullRequest(5, { headRef: "by-hand" }));
    const fresh = await createThread();
    await expect(create({ thread: fresh, head: "by-hand" })).rejects.toThrow(/&pr=5 It's attached to this thread\.$/);
    expect((await t.run((run) => run.db.get("cliThreads", fresh)))?.attachedPullRequest?.ref).toBe("acme/repo-1#5");
    // And synced, so the list shows it (CR round 2 #5); the sync waits for #1's to release the repository.
    await drain(t);
    expect(await t.run((run) => run.db.query("integrationPullRequests").withIndex("by_repositoryId_and_number", (q) => q.eq("repositoryId", repositoryId).eq("number", 5)).unique())).not.toBeNull();

    // A Done thread gets the PR attached but refuses a watch, so the CLI offers none (CR round 3 #4).
    const done = await createThread();
    await asUser.mutation(api.cli.threads.core.markDone, { threadId: done });
    expect(await create({ thread: done, head: "later" })).toMatchObject({ attached: true, watchable: false });
  });

  test("each refusal says what to change", async () => {
    const { create, github, asUser, ctx, org, project, createThread, user } = await setupCreate();
    await expect(create({ title: "  " })).rejects.toThrow(errors.CREATE_PR_TITLE_REQUIRED);
    await expect(create({ body: "x".repeat(65_537) })).rejects.toThrow(errors.CREATE_PR_BODY_TOO_LONG);
    // A fork's branch is not the linked repository's (CR round 1 #6).
    await expect(create({ head: "mallory:topic" })).rejects.toThrow(errors.CREATE_PR_HEAD_INVALID);
    await expect(create({ name: "elsewhere" })).rejects.toThrow(errors.createPullRequestNotConnected("acme/elsewhere"));
    // GitHub refuses a head it doesn't have; Convoy asks which branch is missing.
    github.state.failures.push({ match: /^POST \/repositories\/1\/pulls$/, status: 422, body: { message: "Validation Failed", errors: [{ resource: "PullRequest", field: "head", code: "invalid" }] } });
    github.state.failures.push({ match: /^GET \/repositories\/1\/branches\/topic$/, status: 404 });
    await expect(create()).rejects.toThrow(errors.createPullRequestBranchNotPushed("topic"));
    // Any other 422 passes GitHub's reason on.
    github.state.failures.push({ match: /^POST \/repositories\/1\/pulls$/, status: 422, body: { message: "Validation Failed", errors: [{ resource: "PullRequest", code: "custom", message: "No commits between main and topic" }] } });
    await expect(create()).rejects.toThrow(errors.createPullRequestFailed("No commits between main and topic"));
    // A base GitHub doesn't have, and entries of odd shapes, still say why (CR round 1 #4).
    github.state.failures.push({ match: /^POST \/repositories\/1\/pulls$/, status: 422, body: { message: "Validation Failed", errors: [{ resource: "PullRequest", field: "base", code: "invalid" }] } });
    github.state.failures.push({ match: /^GET \/repositories\/1\/branches\/nope$/, status: 404 });
    await expect(create({ base: "nope" })).rejects.toThrow(errors.createPullRequestBaseNotFound("nope"));
    github.state.failures.push({ match: /^POST \/repositories\/1\/pulls$/, status: 422, body: { message: "Validation Failed", errors: ["odd", 7, { field: "head", code: "invalid" }] } });
    await expect(create()).rejects.toThrow(errors.createPullRequestFailed("odd; head invalid"));
    github.state.failures.push({ match: /^POST \/repositories\/1\/pulls$/, status: 403 });
    await expect(create()).rejects.toThrow(errors.CREATE_PR_REFUSED);

    // Another member's thread is not found; without a Linked GitHub account the member is told to connect one.
    const bob = await ctx.user();
    await ctx.orgMember(org._id, bob._id, "member");
    await ctx.projectMember(project._id, bob._id, "member");
    const bobKey = (await ctx.asUser(bob).mutation(api.apiKeys.core.create, { name: "CLI" })).key;
    await expect(create({ apiKey: bobKey })).rejects.toThrow(errors.WATCH_THREAD_NOT_FOUND);
    // The owner's key scoped to another project can't use this thread (CR round 2 #6).
    const other = await ctx.project(org._id, user._id);
    const scoped = (await asUser.mutation(api.apiKeys.core.create, { name: "Other", expiresAt: Date.now() + 60_000, scope: { organizationId: org._id, projectIds: [other._id] } })).key;
    await expect(create({ apiKey: scoped })).rejects.toThrow("Permission denied: cli:thread");
    await asUser.action(api.integrations.github.accounts.disconnect, { organizationId: org._id });
    await expect(create({ thread: await createThread() })).rejects.toThrow(errors.CREATE_PR_ACCOUNT_REQUIRED);
  });
});
