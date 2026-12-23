import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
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

    // OS-2860: Markdown artifacts saved before previews, and comments saved before comment projects.
    // More artifacts than one preview batch holds, so the backfill spans batches.
    const task = await ctx.task(project._id, user._id);
    const artifactIds: Id<"artifacts">[] = [];
    for (let index = 0; index < 10; index++) {
      artifactIds.push(
        await ctx.asUser(user).mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "Plan", content: `# Plan\n\nShip ${index}` })
      );
    }
    // Comments too: more than one comment batch.
    const commentIds: Id<"artifactComments">[] = [];
    for (const artifactId of artifactIds) {
      commentIds.push(await ctx.asUser(user).mutation(api.artifacts.artifactComments.create, { artifactId, content: "Ok" }));
    }
    await t.run(async (c) => {
      for (const id of artifactIds) await c.db.patch("artifacts", id, { preview: undefined });
      for (const id of commentIds) await c.db.patch("artifactComments", id, { projectId: undefined });
    });
    const readArtifactState = () =>
      t.run(async (c) => [
        await Promise.all(artifactIds.map(async (id) => (await c.db.get("artifacts", id))?.preview)),
        await Promise.all(commentIds.map(async (id) => (await c.db.get("artifactComments", id))?.projectId)),
      ]);

    // OS-922: closed tasks get their auto-archive timer from closedAt, unless a restore already set a later one.
    const known = await ctx.task(project._id, user._id, { status: "Done" });
    const unknown = await ctx.task(project._id, user._id, { status: "Done" });
    const restored = await ctx.task(project._id, user._id, { status: "Canceled" });
    const open = await ctx.task(project._id, user._id, { status: "To Do" });
    await t.run(async (c) => {
      await c.db.patch("tasks", known._id, { closedAt: 1_000, autoArchiveFrom: undefined, updatedAt: 1_000 });
      await c.db.patch("tasks", unknown._id, { closedAt: undefined, autoArchiveFrom: undefined });
      await c.db.patch("tasks", restored._id, { closedAt: 1_000, autoArchiveFrom: 2_000 });
    });
    const readTimers = () =>
      t.run((c) => Promise.all([known, unknown, restored, open].map(async ({ _id }) => (await c.db.get("tasks", _id))?.autoArchiveFrom ?? null)));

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
    expect(await readArtifactState()).toEqual([artifactIds.map((_, index) => `Ship ${index}`), commentIds.map(() => project._id)]);

    expect(await readTimers()).toEqual([1_000, null, 2_000, null]);
    expect(await t.run(async (c) => (await c.db.get("tasks", known._id))?.updatedAt)).toBe(1_000);

    expect(await deploy()).toEqual(first);
    expect(await readTimers()).toEqual([1_000, null, 2_000, null]);
    expect(await readState()).toEqual(moved);
  });

  // Closest: the full run above, whose tasks are small and run without limits.
  test("the auto-archive backfill finishes over tasks near the document size limit", async () => {
    const ctx = createTestContext({ transactionLimits: true });
    const { user, project } = await ctx.setupProject();
    const ids: Id<"tasks">[] = [];
    for (let index = 0; index < 20; index++) {
      const { _id } = await ctx.task(project._id, user._id, { status: "Done" });
      const text = "x".repeat(520_000);
      await ctx.t.run((c) => c.db.patch("tasks", _id, { description: text, searchText: text, closedAt: 1_000, autoArchiveFrom: undefined }));
      ids.push(_id);
    }

    await ctx.t.mutation(internal.migrations.runAll, {});
    await ctx.t.finishAllScheduledFunctions(vi.runAllTimers);

    const status = await ctx.t.query(internal.migrations.runAllStatus, {});
    expect(status.filter((m) => !m.isDone || m.error)).toEqual([]);
    for (const id of ids) expect(await ctx.t.run(async (c) => (await c.db.get("tasks", id))?.autoArchiveFrom)).toBe(1_000);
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
