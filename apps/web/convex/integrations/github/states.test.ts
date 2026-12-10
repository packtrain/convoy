/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../../_generated/api";
import { connectedProject, drain, fakeIssue, fakePullRequest, linkGithubAccount, listIssueTitles, stubGithubAppEnv, type FakeGithubUser } from "../../../convex-testing/github";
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

const MAYA: FakeGithubUser = { id: 42, login: "maya" };

/** A connected project whose member linked MAYA, with `role` on the repository. */
async function linkedProject(role: Record<string, boolean> = { pull: true, triage: true, push: true }) {
  const setup = await connectedProject([fakePullRequest(1), fakePullRequest(2, { state: "closed", merged: true })], {}, [fakeIssue(10), fakeIssue(11)]);
  await linkGithubAccount(setup.asUser, setup.github, setup.org._id, MAYA);
  setup.github.state.userPermissions.set(MAYA.id, role);
  const pr = (number: number) => setup.github.state.pulls.get(1)!.find((candidate) => candidate.number === number)!;
  const stored = async (number: number) =>
    (await setup.asUser.query(api.integrations.github.pullRequests.get, { projectId: setup.project._id, repositoryId: setup.repositoryId, number }))
      ?.pullRequest;
  const target = (number: number) => ({ projectId: setup.project._id, repositoryId: setup.repositoryId, number });
  return { ...setup, pr, stored, target };
}

describe("integrations.github.states", () => {
  test("closes, reopens, converts to draft, and marks ready as the member, and the stored row follows", async () => {
    const { asUser, t, pr, stored, target, github } = await linkedProject();
    await asUser.action(api.integrations.github.states.update, { ...target(1), change: "close" });
    expect(pr(1).state).toBe("closed");
    await drain(t, 15_000);
    expect(await stored(1)).toMatchObject({ state: "closed" });

    await asUser.action(api.integrations.github.states.update, { ...target(1), change: "reopen" });
    await asUser.action(api.integrations.github.states.update, { ...target(1), change: "draft" });
    await drain(t, 15_000);
    expect(await stored(1)).toMatchObject({ state: "open", draft: true });
    await asUser.action(api.integrations.github.states.update, { ...target(1), change: "ready" });
    await drain(t, 15_000);
    expect(await stored(1)).toMatchObject({ draft: false });
    // Every write used the member's own token, never the installation's.
    expect(github.state.requests.filter((request) => request === "POST /graphql")).toHaveLength(2);
  });

  test("archiving closes an open PR and keeps a merged one merged; unarchiving leaves it closed", async () => {
    const { asUser, t, stored, target } = await linkedProject();
    await asUser.action(api.integrations.github.states.update, { ...target(1), change: "archive" });
    await asUser.action(api.integrations.github.states.update, { ...target(2), change: "archive" });
    await drain(t, 15_000);
    expect(await stored(1)).toMatchObject({ state: "closed", archived: true });
    expect(await stored(2)).toMatchObject({ state: "merged", archived: true });

    await asUser.action(api.integrations.github.states.update, { ...target(1), change: "unarchive" });
    await drain(t, 15_000);
    expect(await stored(1)).toMatchObject({ state: "closed", archived: false });
  });

  test("GitHub's role decides: triage closes but can't convert to draft, read-only can't close", async () => {
    const triage = await linkedProject({ pull: true, triage: true });
    await triage.asUser.action(api.integrations.github.states.update, { ...triage.target(1), change: "close" });
    await expect(triage.asUser.action(api.integrations.github.states.update, { ...triage.target(1), change: "draft" })).rejects.toThrow(
      errors.PULL_REQUEST_WRITE_REFUSED
    );
    vi.unstubAllGlobals();

    const reader = await linkedProject({ pull: true });
    await expect(reader.asUser.action(api.integrations.github.states.update, { ...reader.target(1), change: "close" })).rejects.toThrow(
      errors.PULL_REQUEST_WRITE_REFUSED
    );
    expect(reader.pr(1).state).toBe("open");
  });

  test("a merged PR can't be closed, and a member without a Linked GitHub account can't write", async () => {
    const { asUser, target, ctx, org, project } = await linkedProject();
    await expect(asUser.action(api.integrations.github.states.update, { ...target(2), change: "close" })).rejects.toThrow(errors.PULL_REQUEST_WRITE_REFUSED);

    const other = await ctx.user();
    await ctx.orgMember(org._id, other._id, "member");
    await ctx.projectMember(project._id, other._id, "member");
    await expect(ctx.asUser(other).action(api.integrations.github.states.update, { ...target(1), change: "close" })).rejects.toThrow(errors.GITHUB_ACCOUNT_REQUIRED);
  });
});

describe("issue states", () => {
  test("closes as not planned or completed and reopens as the member; the stored row, tabs, and counts follow", async () => {
    const { asUser, t, target, github, project } = await linkedProject();
    const issue = (number: number) => github.state.issues.get(1)!.find((candidate) => candidate.number === number)!;
    const counts = async () => {
      const repository = (await asUser.query(api.integrations.github.core.get, { projectId: project._id }))?.connections[0]?.repository;
      return [repository?.issues.openCount, repository?.issues.closedCount];
    };
    expect(await counts()).toEqual([2, 0]);

    await asUser.action(api.integrations.github.states.updateIssue, { ...target(10), state: "not_planned" });
    expect(issue(10)).toMatchObject({ state: "closed", stateReason: "not_planned" });
    await drain(t, 15_000);
    expect(await listIssueTitles(asUser, project._id)).toEqual(["Issue 11"]);
    expect(await counts()).toEqual([1, 1]);

    await asUser.action(api.integrations.github.states.updateIssue, { ...target(11), state: "completed" });
    await asUser.action(api.integrations.github.states.updateIssue, { ...target(10), state: "open" });
    expect(issue(10)).toMatchObject({ state: "open", stateReason: "reopened" });
    await drain(t, 15_000);
    expect(await listIssueTitles(asUser, project._id)).toEqual(["Issue 10"]);
    expect(await counts()).toEqual([1, 1]);
    const stored = await asUser.query(api.integrations.github.issues.get, target(11));
    expect(stored?.issue).toMatchObject({ state: "completed" });
  });

  test("a read-only account can't close an issue", async () => {
    const { asUser, target, github } = await linkedProject({ pull: true });
    await expect(asUser.action(api.integrations.github.states.updateIssue, { ...target(10), state: "completed" })).rejects.toThrow(
      errors.PULL_REQUEST_WRITE_REFUSED
    );
    expect(github.state.issues.get(1)![0].state).toBe("open");
  });
});

describe("integrations.github.assignees", () => {
  test("searches GitHub's assignable people, 20 at a time", async () => {
    const { asUser, target, github } = await linkedProject();
    github.state.assignable = Array.from({ length: 30 }, (_, index) => `dev${index}`);
    const list = (query?: string) => asUser.action(api.integrations.github.assignees.list, { ...target(1), query });
    expect((await list()).map((person) => person.login)).toEqual(Array.from({ length: 20 }, (_, index) => `dev${index}`));
    // Past the first 20: GitHub searches them all.
    expect((await list("dev29")).map((person) => person.login)).toEqual(["dev29"]);
  });

  test("lists assignable people, assigns and unassigns one at a time, and assigns to nobody", async () => {
    const { asUser, t, pr, stored, target } = await linkedProject();
    expect((await asUser.action(api.integrations.github.assignees.list, target(1))).map((person) => person.login)).toEqual(["octocat", "maya", "sam"]);

    await asUser.action(api.integrations.github.assignees.update, { ...target(1), login: "maya", assigned: true });
    const after = await asUser.action(api.integrations.github.assignees.update, { ...target(1), login: "sam", assigned: true });
    expect(after.map((person) => person.login)).toEqual(["maya", "sam"]);
    await drain(t, 15_000);
    expect(await stored(1)).toMatchObject({ assignees: ["maya", "sam"] });

    expect((await asUser.action(api.integrations.github.assignees.update, { ...target(1), login: "maya", assigned: false })).map((person) => person.login)).toEqual([
      "sam",
    ]);
    await asUser.action(api.integrations.github.assignees.clear, target(1));
    expect(pr(1).assignees).toEqual([]);
    await drain(t, 15_000);
    expect(await stored(1)).toMatchObject({ assignees: [] });
  });

  test("a write GitHub answers but quietly drops reads as refused", async () => {
    const { asUser, github, pr, target } = await linkedProject();
    pr(1).assignees = ["maya"];
    github.state.dropAssigneeWrites = true;
    await expect(asUser.action(api.integrations.github.assignees.update, { ...target(1), login: "sam", assigned: true })).rejects.toThrow(
      errors.PULL_REQUEST_WRITE_REFUSED
    );
    await expect(asUser.action(api.integrations.github.assignees.update, { ...target(1), login: "maya", assigned: false })).rejects.toThrow(
      errors.PULL_REQUEST_WRITE_REFUSED
    );
    await expect(asUser.action(api.integrations.github.assignees.clear, target(1))).rejects.toThrow(errors.PULL_REQUEST_WRITE_REFUSED);
  });

  test("a read-only account can't assign", async () => {
    const { asUser, target } = await linkedProject({ pull: true });
    await expect(asUser.action(api.integrations.github.assignees.update, { ...target(1), login: "sam", assigned: true })).rejects.toThrow(
      errors.PULL_REQUEST_WRITE_REFUSED
    );
  });
});

describe("issue edits", () => {
  // Closest: "closes as not planned or completed..." above, which waits for the sync; these check the row follows before it runs.
  const storedIssue = async (setup: Awaited<ReturnType<typeof linkedProject>>, number: number) =>
    (await setup.asUser.query(api.integrations.github.issues.get, setup.target(number)))?.issue;

  test("edits the title and body as the member; the stored row and the list follow before any sync", async () => {
    const setup = await linkedProject();
    const answer = await setup.asUser.action(api.integrations.github.issues.update, { ...setup.target(10), title: "Renamed", body: "New body" });
    expect(answer).toEqual({ title: "Renamed", body: "New body" });
    expect(setup.github.state.issues.get(1)![0]).toMatchObject({ title: "Renamed", body: "New body" });
    expect(await storedIssue(setup, 10)).toMatchObject({ title: "Renamed" });
    expect(await listIssueTitles(setup.asUser, setup.project._id)).toContain("Renamed");
  });

  test("a write GitHub accepted succeeds and still refreshes the row when its answer can't be stored", async () => {
    const setup = await linkedProject();
    setup.github.state.issueAnswerOverrides = { number: null };
    expect(await setup.asUser.action(api.integrations.github.issues.update, { ...setup.target(10), title: "Renamed" })).toMatchObject({ title: "Renamed" });
    setup.github.state.issueAnswerOverrides = undefined;
    await drain(setup.t, 15_000);
    expect(await storedIssue(setup, 10)).toMatchObject({ title: "Renamed" });
  });

  test("an answer older than the stored row leaves it alone", async () => {
    const setup = await linkedProject();
    const future = Date.parse("2030-01-01T00:00:00Z");
    await setup.t.run(async (ctx) => {
      const row = (await ctx.db.query("integrationIssues").collect()).find((candidate) => candidate.number === 10)!;
      await ctx.db.patch("integrationIssues", row._id, { title: "Newer", providerUpdatedAt: future });
    });
    await setup.asUser.action(api.integrations.github.issues.update, { ...setup.target(10), title: "Renamed" });
    expect(await storedIssue(setup, 10)).toMatchObject({ title: "Newer" });
  });

  test("an edit naming neither the title nor the body is refused before GitHub", async () => {
    const setup = await linkedProject();
    const before = setup.github.state.requests.length;
    await expect(setup.asUser.action(api.integrations.github.issues.update, setup.target(10))).rejects.toThrow(errors.ISSUE_EDIT_EMPTY);
    expect(setup.github.state.requests.slice(before).some((request) => request.startsWith("PATCH"))).toBe(false);
  });

  test("a non-author without write access can't edit the title", async () => {
    const setup = await linkedProject({ pull: true, triage: true });
    await expect(setup.asUser.action(api.integrations.github.issues.update, { ...setup.target(10), title: "Renamed" })).rejects.toThrow(
      errors.PULL_REQUEST_WRITE_REFUSED
    );
    expect(await storedIssue(setup, 10)).toMatchObject({ title: "Issue 10" });
  });

  test("assigns and unassigns on an issue; the stored row follows before any sync", async () => {
    const setup = await linkedProject();
    const issue = { ...setup.target(10), kind: "issue" as const };
    const after = await setup.asUser.action(api.integrations.github.assignees.update, { ...issue, login: "maya", assigned: true });
    expect(after.map((person) => person.login)).toEqual(["maya"]);
    expect(await storedIssue(setup, 10)).toMatchObject({ assignees: [expect.objectContaining({ login: "maya" })], assigneeIds: [expect.any(Number)] });
    await setup.asUser.action(api.integrations.github.assignees.clear, issue);
    expect(await storedIssue(setup, 10)).toMatchObject({ assignees: [], assigneeIds: [] });
  });

  test("lists the repository's labels, adds and removes one; the stored row follows before any sync", async () => {
    const setup = await linkedProject({ pull: true, triage: true });
    expect(await setup.asUser.action(api.integrations.github.labels.list, setup.target(10))).toEqual([
      { name: "bug", color: "d73a4a" },
      { name: "docs", color: "0075ca" },
    ]);
    const added = await setup.asUser.action(api.integrations.github.labels.update, { ...setup.target(10), name: "bug", applied: true });
    expect(added).toEqual([{ name: "bug", color: "d73a4a" }]);
    expect(await storedIssue(setup, 10)).toMatchObject({ labels: [{ name: "bug", color: "d73a4a" }] });
    expect(await setup.asUser.action(api.integrations.github.labels.update, { ...setup.target(10), name: "bug", applied: false })).toEqual([]);
    expect(await storedIssue(setup, 10)).toMatchObject({ labels: [] });
  });

  test("a read-only account can't change labels", async () => {
    const setup = await linkedProject({ pull: true });
    await expect(setup.asUser.action(api.integrations.github.labels.update, { ...setup.target(10), name: "bug", applied: true })).rejects.toThrow(
      errors.PULL_REQUEST_WRITE_REFUSED
    );
  });
});
