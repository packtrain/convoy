import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import { artifactContentCodec } from "./lib/contracts/taskDescription";
import { migrations } from "./migrations";
import { createTestContext } from "../convex-testing/context";

describe("migrations.runAll", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // Every deploy calls it with no arguments (docs/specs/automatic-migrations.md).
  test("runs every migration to completion, and a second deploy changes nothing", async () => {
    const ctx = createTestContext();
    const { t } = ctx;
    // OS-2624: one thread with only legacy stream fields, one whose row is newer than them.
    const { user, project } = await ctx.setupProject();
    const profile = await ctx.cliProfile(user._id, project._id);
    const cli = { lastUsedModel: "opus" };
    const legacyPlan = { steps: [{ text: "Legacy", status: "pending" as const }] };
    const legacy = await ctx.cliThread(user._id, project._id, profile._id, {
      metadata: { cli, plan: legacyPlan, contextWindow: { usedTokens: 1, maxTokens: 2 } }, withoutStreamMetadataRow: true,
    });
    const folded = await ctx.cliThread(user._id, project._id, profile._id, {
      metadata: { plan: legacyPlan }, withoutStreamMetadataRow: true,
    });
    const newerPlan = { steps: [{ text: "Newer", status: "completed" as const }] };
    await t.run((c) => c.db.insert("cliThreadStreamMetadata", { threadId: folded._id, plan: newerPlan }));
    const readState = () => t.run(async (c) => Promise.all([legacy._id, folded._id].map(async (threadId) => ({
      metadata: (await c.db.get("cliThreads", threadId))?.metadata ?? null,
      row: await c.db.query("cliThreadStreamMetadata").withIndex("by_threadId", (q) => q.eq("threadId", threadId)).unique(),
    }))));

    const deploy = async () => {
      await t.mutation(internal.migrations.runAll, {});
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      return await t.run((ctx) => migrations.getStatus(ctx, {}));
    };

    const first = await deploy();
    expect(first.length).toBeGreaterThan(0);
    expect(first.filter((m) => !m.isDone || m.error)).toEqual([]);
    const moved = await readState();
    expect(moved[0]).toMatchObject({ metadata: { cli }, row: { plan: legacyPlan, contextWindow: { usedTokens: 1, maxTokens: 2 } } });
    expect(moved[0].metadata).toEqual({ cli });
    expect(moved[1]).toMatchObject({ metadata: null, row: { plan: newerPlan } });

    expect(await deploy()).toEqual(first);
    expect(await readState()).toEqual(moved);
  });

  // self-hosted/start.sh waits on this; a migration runAll hasn't reached yet must count as pending.
  test("runAllStatus reports every runAll migration, started or not", async () => {
    const { t } = createTestContext();
    const before = await t.query(internal.migrations.runAllStatus, {});
    expect(before.length).toBeGreaterThan(0);
    expect(before.every((m) => !m.isDone && m.state === "unknown")).toBe(true);

    await t.mutation(internal.migrations.runAll, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const after = await t.query(internal.migrations.runAllStatus, {});
    expect(after.map((m) => m.name)).toEqual(before.map((m) => m.name));
    expect(after.every((m) => m.isDone && m.state === "success")).toBe(true);
  });
});

describe("migrations.moveTaskArtifacts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // OS-2991: the task keeps its artifacts, under new IDs, with bodies, comments and check results.
  test("copies each taskArtifacts row into artifacts with its body, comments and check results", async () => {
    const ctx = createTestContext();
    const { t, project, user, asUser } = await ctx.setupProject();
    const task = await ctx.task(project._id, user._id);
    const thread = await ctx.cliThread(user._id, project._id, (await ctx.cliProfile(user._id, project._id))._id);
    const message = await ctx.cliMessage(thread._id, thread.profileId, { role: "assistant" });
    const row = { taskId: task._id, source: "user" as const, createdBy: user._id, updatedBy: user._id, createdAt: 1, updatedAt: 2 };
    const old = await t.run(async (run) => {
      const plan = await run.db.insert("taskArtifacts", { ...row, name: "Plan", fileName: "plan.md", content: "# Stale", updatedAt: 3 });
      const page = await run.db.insert("taskArtifacts", { ...row, name: "Page", fileName: "page.html", content: "<p>Hi</p>", contentType: "html" });
      // The live doc is ahead of the read copy.
      const codec = artifactContentCodec();
      await run.runMutation(components.prosemirrorSync.lib.submitSnapshot, { id: plan, version: 1, content: JSON.stringify(codec.parse("# Live")) });
      const comment = { artifactId: plan, taskId: task._id, authorId: user._id, content: "Root", createdAt: 1, updatedAt: 1, isEdited: false };
      const root = await run.db.insert("artifactComments", { ...comment, status: "open" });
      await run.db.insert("artifactComments", { ...comment, content: "Reply", parentId: root });
      await run.db.insert("checkResults", {
        projectId: project._id,
        taskId: task._id,
        threadId: thread._id,
        messageId: message._id,
        checkKey: "plan",
        label: "Plan",
        status: "passed",
        files: [],
        artifactId: plan,
        artifactName: "Plan",
        threadTitle: thread.title,
        threadOwnerId: user._id,
        reportedAt: 1,
      });
      return { plan, page };
    });

    await t.mutation(internal.migrations.runAll, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const artifacts = await asUser.query(api.artifacts.artifacts.listTaskArtifactsByTask, { taskId: task._id });
    expect(artifacts.map(({ name, fileName, contentType, createdAt, updatedAt }) => ({ name, fileName, contentType, createdAt, updatedAt }))).toEqual([
      { name: "Plan", fileName: "plan.md", contentType: "markdown", createdAt: 1, updatedAt: 3 },
      { name: "Page", fileName: "page.html", contentType: "html", createdAt: 1, updatedAt: 2 },
    ]);
    const plan = artifacts.find((artifact) => artifact.name === "Plan")!._id;
    const page = artifacts.find((artifact) => artifact.name === "Page")!._id;
    expect((await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId: plan }))?.content).toBe("# Live");
    expect((await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId: page }))?.content).toBe("<p>Hi</p>");
    const comments = await asUser.query(api.artifacts.artifactComments.listByArtifact, { artifactId: plan });
    expect(comments.map((comment) => comment.content)).toEqual(["Root", "Reply"]);
    const checks = await asUser.query(api.checks.checklists.getForTask, { taskId: task._id });
    expect(checks?.checks.flatMap((check) => check.results.map((result) => result.artifactId))).toEqual([plan]);
    await t.run(async (run) => {
      expect((await run.db.get("taskArtifacts", old.plan))?.migratedTo).toBe(plan);
      expect((await run.runQuery(components.prosemirrorSync.lib.getSnapshot, { id: old.plan })).content).toBeNull();
    });
  });
});
