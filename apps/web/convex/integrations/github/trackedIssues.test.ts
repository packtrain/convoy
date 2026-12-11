/// <reference types="vite/client" />
// Closest: states.test.ts covers issue writes to GitHub; import writes only Convoy rows, so it gets its module's own file.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { authorizedSetup, connectedProject, drain, fakeIssue, stubGithubAppEnv } from "../../../convex-testing/github";
import { RETENTION_MS } from "./lib/integrationRepositoryLinksRepo";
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

async function project() {
  const setup = await connectedProject(undefined, {}, [
    fakeIssue(10, { title: "Crash on save", body: "<!-- Describe the bug -->\nSteps to reproduce\n\nThe tag `<!-- inline -->` renders\n\n```html\n<!-- fenced example -->\n```", labels: [{ name: "ui", color: "000000" }, { name: "Bug", color: "d73a4a" }] }),
    fakeIssue(11),
    fakeIssue(12),
    fakeIssue(13, { state: "closed", stateReason: "completed" }),
  ]);
  const importIssues = (numbers: number[], listId?: string) =>
    setup.asUser.action(api.integrations.github.trackedIssues.importAsTasks, {
      projectId: setup.project._id,
      issues: numbers.map((number) => ({ repositoryId: setup.repositoryId, number })),
      ...(listId ? { listId } : {}),
    });
  const row = async (number: number) =>
    (await setup.asUser.query(api.integrations.github.issues.get, { projectId: setup.project._id, repositoryId: setup.repositoryId, number }))!;
  const task = (taskId: Id<"tasks">) => setup.t.run((run) => run.db.get("tasks", taskId));
  const linkIssue = (taskId: Id<"tasks">, number: number) =>
    setup.asUser.action(api.integrations.github.trackedIssues.link, { taskId, issue: { repositoryId: setup.repositoryId, number } });
  const unlinkIssue = (taskId: Id<"tasks">, number: number) =>
    setup.asUser.mutation(api.integrations.github.trackedIssues.unlink, { projectId: setup.project._id, repositoryId: setup.repositoryId, number, taskId });
  const issueOnGithub = (number: number) => setup.github.state.issues.get(1)!.find((issue) => issue.number === number)!;
  const backLinks = (number: number) => (issueOnGithub(number).conversation ?? []).filter((comment) => comment.login === "convoy[bot]").map((comment) => comment.body);
  const taskUrl = (refId: string) => `https://app.convoy.localhost/o/${setup.org.slug}/${setup.project.alias}/tasks/${refId}`;
  return { ...setup, importIssues, row, task, linkIssue, unlinkIssue, issueOnGithub, backLinks, taskUrl };
}

/** The `convoy` label as Convoy creates it (docs/specs/github-issues.md#back-link-on-github). */
const CONVOY_LABEL = { name: "convoy", color: "6e56cf", description: "Tracked in Convoy" };

describe("integrations.github.trackedIssues", () => {
  test("imports an issue into the default List: title, body under a link back, type from a label, every label as a tag", async () => {
    const { importIssues, task, row, asUser, t, project: p, github, issueOnGithub, backLinks, taskUrl } = await project();
    const { imported, tracked } = await importIssues([10]);
    expect(tracked).toEqual([]);
    expect(imported).toEqual([expect.objectContaining({ number: 10, refId: `${p.alias}-1` })]);
    // The back-link goes up in the background, as convoy[bot]: the shared label, created first, and one comment linking the task.
    expect(backLinks(10)).toEqual([]);
    await drain(t, 2000);
    expect(github.state.repositoryLabels).toContainEqual(CONVOY_LABEL);
    expect(issueOnGithub(10).labels.map((label) => label.name)).toEqual(["ui", "Bug", "convoy"]);
    expect(backLinks(10)).toEqual([`Tracked in Convoy as [${p.alias}-1](${taskUrl(`${p.alias}-1`)})`]);

    const created = (await task(imported[0].taskId))!;
    expect(created).toMatchObject({ name: "Crash on save", taskTypeKey: "bug", tags: ["ui", "Bug"], status: "To Do", listKey: `list:${p.defaultListId}` });
    const description = created.description!;
    expect(description.indexOf("https://github.com/acme/issues/10")).toBeGreaterThan(-1);
    expect(description.indexOf("https://github.com/acme/issues/10")).toBeLessThan(description.indexOf("Steps to reproduce"));
    // An issue template's comments are GitHub's hidden text, not the description's.
    expect(description).not.toContain("Describe the bug");
    // Inside code, GitHub shows a comment as text, so it stays.
    expect(description).toContain("<!-- inline -->");
    expect(description).toContain("<!-- fenced example -->");

    // The list row and the reader carry the ref with no extra read; task detail lists the issue.
    expect((await row(10)).trackedTask).toEqual({ taskId: imported[0].taskId, refNumber: 1 });
    expect((await row(10)).issue?.trackedTask).toEqual({ taskId: imported[0].taskId, refNumber: 1 });
    expect(await asUser.query(api.integrations.github.trackedIssues.listForTask, { taskId: imported[0].taskId })).toEqual([
      expect.objectContaining({ number: 10, title: "Crash on save", repository: "acme/repo-1" }),
    ]);
  });

  test("an issue gets one task per project: importing it again skips it and names the task", async () => {
    const { importIssues, t } = await project();
    const first = await importIssues([10]);
    const again = await importIssues([10, 11]);
    expect(again.tracked).toEqual([expect.objectContaining({ number: 10, taskId: first.imported[0].taskId, refId: first.imported[0].refId })]);
    expect(again.imported.map((issue) => issue.number)).toEqual([11]);
    expect(await t.run((run) => run.db.query("integrationTrackedIssues").collect())).toHaveLength(2);
  });

  test("the convoy label is created on first use, reused while it exists, and created again after someone deletes it", async () => {
    const { importIssues, github, issueOnGithub, backLinks, t } = await project();
    const creates = () => github.state.requests.filter((request) => request === "POST /repositories/1/labels").length;
    await importIssues([11]);
    await drain(t, 2000);
    expect(creates()).toBe(1);
    await importIssues([12]);
    await drain(t, 2000);
    expect(creates()).toBe(1);
    expect(issueOnGithub(12).labels.map((label) => label.name)).toEqual(["convoy"]);
    expect(backLinks(12)).toHaveLength(1);

    // Another back-link created it between this one's check and its create: GitHub's 422 then means it's there.
    github.state.failures.push({ match: /^GET \/repositories\/1\/labels\/convoy$/, status: 404 });
    await importIssues([13]);
    await drain(t, 2000);
    expect(backLinks(13)).toHaveLength(1);

    github.state.repositoryLabels = github.state.repositoryLabels.filter((label) => label.name !== "convoy");
    await importIssues([10]);
    await drain(t, 2000);
    expect(github.state.repositoryLabels).toContainEqual(CONVOY_LABEL);
  });

  test("back-links go one a second, each scheduled with its task, so a later failure strands none", async () => {
    const { importIssues, backLinks, t, asUser, project: p, repositoryId } = await project();
    await importIssues([10, 11]);
    vi.advanceTimersByTime(500);
    await t.finishInProgressScheduledFunctions();
    expect([10, 11].map((number) => backLinks(number).length)).toEqual([1, 0]);
    await drain(t, 2000);
    expect([10, 11].map((number) => backLinks(number).length)).toEqual([1, 1]);

    // The job commits with the task and its link, so a task committed on its own, as before a later issue fails, still gets one.
    await asUser.mutation(internal.integrations.github.trackedIssues.createTrackedTask, {
      projectId: p._id,
      repositoryId,
      number: 12,
      title: "Issue 12",
      url: "https://github.com/acme/issues/12",
      description: "",
      tags: [],
      backLinkAfterMs: 0,
    });
    await drain(t, 2000);
    expect(backLinks(12)).toHaveLength(1);
  });

  test("a back-link GitHub refuses is skipped: the task and the link stay, and the other issues still get theirs", async () => {
    const { importIssues, row, task, github, backLinks, issueOnGithub, t } = await project();
    github.state.failures.push({ match: /^POST \/repositories\/1\/issues\/10\/comments$/, status: 403 });
    const { imported } = await importIssues([10, 11]);
    await drain(t, 3000);
    expect(await task(imported[0].taskId)).not.toBeNull();
    expect((await row(10)).trackedTask?.taskId).toBe(imported[0].taskId);
    // The label went up before GitHub refused the comment.
    expect(issueOnGithub(10).labels.map((label) => label.name)).toContain("convoy");
    expect(backLinks(10)).toEqual([]);
    expect(backLinks(11)).toHaveLength(1);

    // An App granted Issues read only can't mint a write token; a label create GitHub rejects skips too.
    github.state.issuesReadOnly = true;
    const readOnly = await importIssues([12]);
    await drain(t, 2000);
    expect(backLinks(12)).toEqual([]);
    expect((await row(12)).trackedTask?.taskId).toBe(readOnly.imported[0].taskId);
    github.state.issuesReadOnly = false;
    github.state.repositoryLabels = github.state.repositoryLabels.filter((label) => label.name !== "convoy");
    github.state.failures.push({ match: /^POST \/repositories\/1\/labels$/, status: 422, message: "Validation Failed" });
    await importIssues([13]);
    await drain(t, 2000);
    expect(backLinks(13)).toEqual([]);
    expect(github.state.repositoryLabels.map((label) => label.name)).not.toContain("convoy");
  });

  test("a rate-limited back-link waits GitHub's Retry-After, then posts", async () => {
    const { importIssues, github, backLinks, t } = await project();
    github.state.failures.push({ match: /^POST \/repositories\/1\/issues\/10\/labels$/, status: 429, headers: { "retry-after": "30" } });
    await importIssues([10]);
    await drain(t, 20_000);
    expect(backLinks(10)).toEqual([]);
    await drain(t, 15_000);
    expect(backLinks(10)).toHaveLength(1);
  });

  test("bulk import puts every issue in the picked List, in order", async () => {
    const { importIssues, task, asUser, project: p } = await project();
    const listId = await asUser.mutation(api.tasks.lists.create, { projectId: p._id, name: "Next", ref: "NEXT" });
    const { imported } = await importIssues([10, 11, 12], "NEXT");
    const tasks = await Promise.all(imported.map((issue) => task(issue.taskId)));
    expect(tasks.map((created) => created?.listKey)).toEqual([`list:${listId}`, `list:${listId}`, `list:${listId}`]);
    expect(tasks.map((created) => created?.name)).toEqual(["Crash on save", "Issue 11", "Issue 12"]);
    const ranks = tasks.map((created) => created!.rank);
    expect([...ranks].sort()).toEqual(ranks);
  });

  test("a closed issue imported before Convoy stored it shows its task once Closed history stores it", async () => {
    const { importIssues, row, asUser, t, project: p, repositoryId } = await project();
    expect((await row(13)).issue).toBeNull();
    const { imported } = await importIssues([13]);
    expect((await row(13)).trackedTask).toEqual({ taskId: imported[0].taskId, refNumber: 1 });

    await asUser.mutation(api.integrations.github.issues.loadHistory, { projectId: p._id, repositoryId, more: false });
    await drain(t);
    expect((await row(13)).issue?.trackedTask).toEqual({ taskId: imported[0].taskId, refNumber: 1 });
  });

  test("trashing the task keeps the link; permanently deleting it removes the link; deleting the issue keeps it", async () => {
    const { importIssues, row, asUser, t } = await project();
    const { imported } = await importIssues([10, 11]);
    await asUser.mutation(api.tasks.core.remove, { id: imported[0].taskId });
    expect((await row(10)).trackedTask).toEqual({ taskId: imported[0].taskId, refNumber: 1 });
    // Issue 11 leaves GitHub (deleted or transferred): its row goes, the link stays.
    const stored11 = (await row(11)).issue!;
    await t.run((run) => run.db.delete("integrationIssues", stored11._id));
    await t.mutation(internal.tasks.core.permanentlyDelete, { taskId: imported[0].taskId });
    expect((await row(10)).trackedTask).toBeNull();
    expect((await row(10)).issue?.trackedTask).toBeUndefined();
    expect(await t.run((run) => run.db.query("integrationTrackedIssues").collect())).toHaveLength(1);
    expect((await row(11)).trackedTask).toEqual({ taskId: imported[1].taskId, refNumber: 2 });
    expect(await asUser.query(api.integrations.github.trackedIssues.listForTask, { taskId: imported[1].taskId })).toEqual([
      expect.objectContaining({ number: 11, title: "Issue 11" }),
    ]);
  });

  test("the CLI's API key imports an issue named by owner/name; a key without access to the project can't", async () => {
    const { asUser, t, ctx, project: p, task } = await project();
    const { key } = await asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt: Date.now() + 60_000 });
    const { imported } = await t.action(api.integrations.github.trackedIssues.importAsTasks, {
      projectId: p._id,
      issues: [{ owner: "acme", name: "repo-1", number: 11 }],
      apiKey: key,
    });
    expect((await task(imported[0].taskId))?.name).toBe("Issue 11");

    const stranger = await ctx.setupProject();
    const { key: theirs } = await stranger.asUser.mutation(api.apiKeys.core.create, { name: "Theirs", expiresAt: Date.now() + 60_000 });
    await expect(
      t.action(api.integrations.github.trackedIssues.importAsTasks, { projectId: p._id, issues: [{ owner: "acme", name: "repo-1", number: 12 }], apiKey: theirs })
    ).rejects.toThrow(errors.IMPORT_NOT_ALLOWED);
    await expect(
      t.action(api.integrations.github.trackedIssues.importAsTasks, { projectId: p._id, issues: [{ owner: "acme", name: "other", number: 12 }], apiKey: key })
    ).rejects.toThrow(errors.ISSUE_REPOSITORY_NOT_CONNECTED);
  });

  test("a viewer can't import", async () => {
    const { ctx, org, project: p, repositoryId, t } = await project();
    const viewer = await ctx.user();
    await ctx.orgMember(org._id, viewer._id, "member");
    await ctx.projectMember(p._id, viewer._id, "viewer");
    await expect(
      ctx.asUser(viewer).action(api.integrations.github.trackedIssues.importAsTasks, { projectId: p._id, issues: [{ repositoryId, number: 10 }] })
    ).rejects.toThrow(errors.IMPORT_NOT_ALLOWED);
    expect(await t.run((run) => run.db.query("integrationTrackedIssues").take(1))).toEqual([]);
  });

  test("a repository connected in two projects tracks the issue once in each, and each sees its own task", async () => {
    const { ctx, org, user, asUser, t, repositoryId, importIssues, row } = await project();
    const other = await ctx.project(org._id, user._id);
    const setupId = await authorizedSetup(asUser, other._id);
    await asUser.action(api.integrations.github.setup.saveRepositories, { setupId, providerRepositoryIds: [1], removeRepositoryLinkIds: [] });
    await drain(t, 5000);

    const first = await importIssues([10]);
    const second = await asUser.action(api.integrations.github.trackedIssues.importAsTasks, { projectId: other._id, issues: [{ repositoryId, number: 10 }] });
    expect(second.tracked).toEqual([]);
    expect(second.imported[0].refId).toBe(`${other.alias}-1`);
    expect((await row(10)).issue?.trackedTask?.taskId).toBe(first.imported[0].taskId);
    const otherRow = await asUser.query(api.integrations.github.issues.get, { projectId: other._id, repositoryId, number: 10 });
    expect(otherRow?.issue?.trackedTask?.taskId).toBe(second.imported[0].taskId);
  });

  test("a missing issue or a PR's number creates no task, and an import takes 1 to 10 issues", async () => {
    const { importIssues, t } = await project();
    await expect(importIssues([10, 404])).rejects.toThrow(errors.ISSUE_NOT_FOUND);
    await expect(importIssues([10, 1])).rejects.toThrow(errors.ISSUE_NOT_FOUND);
    await expect(importIssues([])).rejects.toThrow(errors.IMPORT_COUNT);
    await expect(importIssues(Array.from({ length: 11 }, (_, at) => at + 10))).rejects.toThrow(errors.IMPORT_COUNT);
    expect(await t.run((run) => run.db.query("tasks").take(1))).toEqual([]);
  });

  test("a purge and a reconnect keep the link: the issue shows its task again and isn't imported twice", async () => {
    const { importIssues, asUser, t, ctx, project: p, repositoryLinkId } = await project();
    // Another tenant's rows for the same public issue, created first so they sort ahead within the index.
    const stranger = await ctx.setupProject();
    const strangerTask = await ctx.task(stranger.project._id, stranger.user._id);
    await t.run(async (run) => {
      for (let at = 0; at < 101; at++) {
        await run.db.insert("integrationTrackedIssues", {
          organizationId: stranger.org._id,
          projectId: p._id,
          provider: "github",
          host: "github.com",
          providerRepositoryId: 1,
          number: 10,
          taskId: strangerTask._id,
          repository: "acme/repo-1",
          title: "Theirs",
          url: "",
          createdAt: 0,
        });
      }
    });
    const { imported } = await importIssues([10]);
    await asUser.mutation(api.integrations.github.core.disconnect, { projectId: p._id, repositoryLinkId });
    vi.setSystemTime(Date.now() + RETENTION_MS + 1);
    await t.mutation(internal.integrations.github.core.purge, { repositoryLinkId, generation: 2 });
    await drain(t, 5000);

    const setupId = await authorizedSetup(asUser, p._id);
    const [linkId] = await asUser.action(api.integrations.github.setup.saveRepositories, { setupId, providerRepositoryIds: [1], removeRepositoryLinkIds: [] });
    await drain(t);
    const repositoryId = (await t.run((run) => run.db.get("integrationRepositoryLinks", linkId)))!.repositoryId;
    const target = { projectId: p._id, repositoryId, number: 10 };
    expect((await asUser.query(api.integrations.github.issues.get, target))?.issue?.trackedTask).toEqual({ taskId: imported[0].taskId, refNumber: 1 });
    const again = await asUser.action(api.integrations.github.trackedIssues.importAsTasks, { projectId: p._id, issues: [{ repositoryId, number: 10 }] });
    expect(again.tracked.map((issue) => issue.taskId)).toEqual([imported[0].taskId]);
    // Task detail opens the issue by name, which a reconnect keeps.
    expect(await asUser.query(api.integrations.github.trackedIssues.listForTask, { taskId: imported[0].taskId })).toEqual([
      expect.objectContaining({ repository: "acme/repo-1", number: 10 }),
    ]);
  });

  test("links two issues to an existing task without touching its tags, unlinks one, and a permanent delete removes the rest", async () => {
    const { ctx, linkIssue, unlinkIssue, row, task, asUser, t, project: p, user, issueOnGithub, backLinks, taskUrl } = await project();
    const existing = await ctx.task(p._id, user._id, { tags: ["kept"] });
    const ref = `${p.alias}-${existing.refNumber}`;
    expect(await linkIssue(existing._id, 10)).toEqual(expect.objectContaining({ status: "linked", number: 10, taskId: existing._id, refId: ref }));
    await drain(t, 2000);
    expect(backLinks(10)).toEqual([`Tracked in Convoy as [${ref}](${taskUrl(ref)})`]);
    expect((await linkIssue(existing._id, 13)).status).toBe("linked");
    expect((await task(existing._id))?.tags).toEqual(["kept"]);
    expect((await row(10)).issue?.trackedTask).toEqual({ taskId: existing._id, refNumber: existing.refNumber });
    // Never stored: the link carries the title and URL GitHub answered.
    expect(await asUser.query(api.integrations.github.trackedIssues.listForTask, { taskId: existing._id })).toEqual([
      expect.objectContaining({ number: 10, title: "Crash on save" }),
      expect.objectContaining({ number: 13, url: "https://github.com/acme/issues/13" }),
    ]);

    await unlinkIssue(existing._id, 10);
    // Unlinking leaves the back-link on GitHub.
    expect(backLinks(10)).toHaveLength(1);
    expect(issueOnGithub(10).labels.map((label) => label.name)).toContain("convoy");
    expect((await row(10)).trackedTask).toBeNull();
    expect((await row(10)).issue?.trackedTask).toBeUndefined();
    expect((await asUser.query(api.integrations.github.trackedIssues.listForTask, { taskId: existing._id })).map((issue) => issue.number)).toEqual([13]);
    // Unlinking frees the issue for an import.
    const reimported = await asUser.action(api.integrations.github.trackedIssues.importAsTasks, { projectId: p._id, issues: [{ owner: "acme", name: "repo-1", number: 10 }] });
    expect(reimported.imported).toHaveLength(1);

    // A stale Unlink, naming the task the issue left, keeps the issue's current link.
    await expect(unlinkIssue(existing._id, 10)).rejects.toThrow(errors.UNLINK_STALE);
    expect((await row(10)).trackedTask?.taskId).toBe(reimported.imported[0].taskId);

    await linkIssue(existing._id, 11);
    await t.mutation(internal.tasks.core.permanentlyDelete, { taskId: existing._id });
    expect((await t.run((run) => run.db.query("integrationTrackedIssues").collect())).map((tracked) => tracked.number)).toEqual([10]);
    expect((await row(11)).trackedTask).toBeNull();
  });

  test("a task tracks at most 50 issues, so a permanent delete reaches every link", async () => {
    const { ctx, linkIssue, t, org, project: p, user } = await project();
    const existing = await ctx.task(p._id, user._id);
    await t.run(async (run) => {
      for (let number = 100; number < 150; number++) {
        await run.db.insert("integrationTrackedIssues", {
          organizationId: org._id,
          projectId: p._id,
          provider: "github",
          host: "github.com",
          providerRepositoryId: 1,
          number,
          taskId: existing._id,
          repository: "acme/repo-1",
          title: `Issue ${number}`,
          url: "",
          createdAt: 0,
        });
      }
    });
    await expect(linkIssue(existing._id, 10)).rejects.toThrow(errors.LINK_TASK_FULL);
  });

  test("an issue the project tracks isn't linked again: the answer names its task", async () => {
    const { ctx, importIssues, linkIssue, row, project: p, user, backLinks, t } = await project();
    const { imported } = await importIssues([10]);
    const other = await ctx.task(p._id, user._id);
    expect(await linkIssue(other._id, 10)).toEqual(expect.objectContaining({ status: "tracked", taskId: imported[0].taskId, refId: imported[0].refId }));
    // The back-link is written by the import alone.
    await drain(t, 2000);
    expect(backLinks(10)).toHaveLength(1);
    expect((await row(10)).trackedTask?.taskId).toBe(imported[0].taskId);
  });

  test("links only to a task outside the trash, an issue GitHub has, and by a member who can create tasks", async () => {
    const { ctx, linkIssue, t, org, project: p, user, repositoryId } = await project();
    const trashed = await ctx.task(p._id, user._id, { isDeleted: true });
    await expect(linkIssue(trashed._id, 10)).rejects.toThrow(errors.LINK_TASK_NOT_FOUND);
    const existing = await ctx.task(p._id, user._id);
    await expect(linkIssue(existing._id, 404)).rejects.toThrow(errors.ISSUE_NOT_FOUND);
    await expect(linkIssue(existing._id, 1)).rejects.toThrow(errors.ISSUE_NOT_FOUND);

    const viewer = await ctx.user();
    await ctx.orgMember(org._id, viewer._id, "member");
    await ctx.projectMember(p._id, viewer._id, "viewer");
    const issue = { repositoryId, number: 10 };
    await expect(ctx.asUser(viewer).action(api.integrations.github.trackedIssues.link, { taskId: existing._id, issue })).rejects.toThrow(errors.IMPORT_NOT_ALLOWED);
    await linkIssue(existing._id, 10);
    await expect(ctx.asUser(viewer).mutation(api.integrations.github.trackedIssues.unlink, { projectId: p._id, ...issue, taskId: existing._id })).rejects.toThrow(errors.IMPORT_NOT_ALLOWED);
    expect(await t.run((run) => run.db.query("integrationTrackedIssues").collect())).toHaveLength(1);
  });

  test("the CLI's API key links an issue named by owner/name", async () => {
    const { ctx, asUser, t, row, project: p, user } = await project();
    const existing = await ctx.task(p._id, user._id);
    const { key } = await asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt: Date.now() + 60_000 });
    const result = await t.action(api.integrations.github.trackedIssues.link, { taskId: existing._id, issue: { owner: "acme", name: "repo-1", number: 11 }, apiKey: key });
    expect(result.status).toBe("linked");
    expect((await row(11)).trackedTask?.taskId).toBe(existing._id);
  });
});
