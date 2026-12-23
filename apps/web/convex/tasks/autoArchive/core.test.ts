/// <reference types="vite/client" />
// Closest: tasks/core/bulk.test.ts, which archives the IDs it is given and so can't reach timed selection.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { createTestContext } from "../../../convex-testing";

const NOW = Date.UTC(2026, 11, 1, 5);
const DAY = 24 * 60 * 60 * 1000;

type Ctx = ReturnType<typeof createTestContext>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW - 1000);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setup(options: { days?: number; context?: Parameters<typeof createTestContext>[0] } = {}) {
  const ctx = createTestContext(options.context);
  const base = await ctx.setupProject({ project: { autoArchiveDays: options.days ?? 30 } });
  const closed = async (daysAgo: number, overrides: Parameters<Ctx["task"]>[2] = {}, projectId = base.project._id) => {
    const task = await ctx.task(projectId, base.user._id, { status: "Done", ...overrides });
    const at = NOW - daysAgo * DAY;
    await ctx.t.run((c) => c.db.patch("tasks", task._id, { closedAt: at, autoArchiveFrom: at }));
    return task;
  };
  return { ctx, ...base, closed };
}

/** One daily run and everything it schedules. */
async function sweep(ctx: Ctx, at = NOW) {
  vi.setSystemTime(at);
  await ctx.t.mutation(internal.tasks.autoArchive.core.sweep, {});
  await ctx.t.finishAllScheduledFunctions(vi.runAllTimers);
}

const read = (ctx: Ctx, id: Id<"tasks">) => ctx.t.run((c) => c.db.get("tasks", id));
const isArchived = async (ctx: Ctx, id: Id<"tasks">) => (await read(ctx, id))?.isArchived;

describe("tasks.autoArchive (docs/specs/task-auto-archive.md)", () => {
  test("archives a task closed exactly the interval ago, and not one millisecond sooner", async () => {
    const { ctx, project, closed } = await setup();
    const task = await closed(30);
    // Called directly: a scheduled run starts a few milliseconds later.
    const runAt = async (at: number) => {
      vi.setSystemTime(at);
      await ctx.t.mutation(internal.tasks.autoArchive.core.archiveDue, { projectId: project._id });
    };

    await runAt(NOW - 1);
    expect(await isArchived(ctx, task._id)).toBe(false);
    await runAt(NOW);
    expect(await isArchived(ctx, task._id)).toBe(true);
  });

  test("selects only live top-level closed tasks with a known date, in every List", async () => {
    const { ctx, user, project, closed } = await setup();
    const done = await closed(45);
    const canceledInBacklog = await closed(45, { status: "Canceled", listKey: "system:backlog" });
    const epoch = await closed(NOW / DAY);
    const open = await ctx.task(project._id, user._id, { status: "In Progress" });
    const overdueSubtask = await closed(45, { parentId: open._id });
    const deleted = await closed(45, { isDeleted: true });
    const legacy = await ctx.task(project._id, user._id, { status: "Done" });
    await ctx.t.run((c) => c.db.patch("tasks", legacy._id, { closedAt: undefined, autoArchiveFrom: undefined }));

    await sweep(ctx);

    expect(await isArchived(ctx, done._id)).toBe(true);
    expect(await isArchived(ctx, canceledInBacklog._id)).toBe(true);
    expect((await read(ctx, epoch._id))?.autoArchiveFrom).toBe(0);
    expect(await isArchived(ctx, epoch._id)).toBe(true);
    for (const task of [open, overdueSubtask, deleted, legacy]) expect(await isArchived(ctx, task._id)).toBe(false);
    expect((await read(ctx, overdueSubtask._id))?.parentId).toBe(open._id);
  });

  test("archives the whole tree with its open descendants and keeps every parent link", async () => {
    const { ctx, user, project, closed } = await setup();
    const root = await closed(45);
    const child = await ctx.task(project._id, user._id, { status: "In Progress", parentId: root._id });
    const grandchild = await ctx.task(project._id, user._id, { status: "To Do", parentId: child._id });

    await sweep(ctx);

    for (const task of [root, child, grandchild]) expect(await isArchived(ctx, task._id)).toBe(true);
    expect((await read(ctx, child._id))?.parentId).toBe(root._id);
    expect((await read(ctx, grandchild._id))?.parentId).toBe(child._id);
  });

  test("reads the setting on each run: Never, archived and other projects stay untouched", async () => {
    const { ctx, org, user, project, asUser, closed } = await setup({ days: 90 });
    const never = await ctx.project(org._id, user._id);
    const hidden = await ctx.project(org._id, user._id, { autoArchiveDays: 30, isArchived: true });
    const mine = await closed(45);
    const inNever = await closed(400, {}, never._id);
    const inHidden = await closed(45, {}, hidden._id);

    await sweep(ctx);
    for (const task of [mine, inNever, inHidden]) expect(await isArchived(ctx, task._id)).toBe(false);

    await asUser.mutation(api.projects.core.update, { id: project._id, autoArchiveDays: 30 });
    await ctx.t.run((c) => c.db.patch("projects", hidden._id, { isArchived: false }));
    await sweep(ctx);
    expect(await isArchived(ctx, mine._id)).toBe(true);
    // The time the project spent archived counts.
    expect(await isArchived(ctx, inHidden._id)).toBe(true);
    expect(await isArchived(ctx, inNever._id)).toBe(false);

    // A longer interval, then Never, reverse nothing.
    await asUser.mutation(api.projects.core.update, { id: project._id, autoArchiveDays: null });
    await sweep(ctx);
    expect(await isArchived(ctx, mine._id)).toBe(true);
  });

  test("a restored task waits a full interval again", async () => {
    const { ctx, project, asUser, closed } = await setup();
    const task = await closed(45);
    const runAt = async (at: number) => {
      vi.setSystemTime(at);
      await ctx.t.mutation(internal.tasks.autoArchive.core.archiveDue, { projectId: project._id });
    };
    await runAt(NOW);
    expect(await isArchived(ctx, task._id)).toBe(true);
    await asUser.mutation(api.tasks.core.unarchive, { id: task._id });

    await runAt(NOW + 29 * DAY);
    expect(await isArchived(ctx, task._id)).toBe(false);
    await runAt(NOW + 31 * DAY);
    expect(await isArchived(ctx, task._id)).toBe(true);
  });

  test("archives as the Project service account, one activity entry per tree, once, and notifies nobody", async () => {
    const { ctx, project, asUser, closed } = await setup();
    const root = await closed(45);
    await closed(45, { parentId: root._id });
    const second = await closed(40);

    await sweep(ctx);
    // An overlapping run finds nothing left.
    await sweep(ctx);

    const state = await ctx.t.run(async (c) => ({
      accounts: await c.db.query("users").withIndex("by_serviceProjectId", (q) => q.eq("serviceProjectId", project._id)).collect(),
      logs: (await c.db.query("taskActivityLogs").collect()).filter((log) => log.eventType === "archived"),
      notifications: await c.db.query("notifications").collect(),
    }));
    expect(state.accounts).toHaveLength(1);
    const accountId = state.accounts[0]._id;
    expect((await read(ctx, root._id))?.archivedBy).toBe(accountId);
    expect(state.logs.map((log) => [log.taskId, log.userId])).toEqual([[root._id, accountId], [second._id, accountId]]);
    expect(state.notifications).toEqual([]);
    const activity = await asUser.query(api.tasks.activity.listByTask, { taskId: root._id, paginationOpts: { numItems: 10, cursor: null } });
    expect(activity.page.map((row) => [row.userName, row.eventType])).toEqual([["Convoy", "archived"]]);
  });

  test("a project with nothing due gets no service account", async () => {
    const { ctx, project, closed } = await setup();
    await closed(5);
    await sweep(ctx);
    const account = await ctx.t.run((c) => c.db.query("users").withIndex("by_serviceProjectId", (q) => q.eq("serviceProjectId", project._id)).first());
    expect(account).toBeNull();
  });

  test("continues over more tasks and more projects than one batch holds, and stops when the setting changes", async () => {
    const { ctx, org, user, project, closed } = await setup();
    const tasks: { _id: Id<"tasks"> }[] = [];
    for (let index = 0; index < 120; index++) tasks.push(await closed(45));
    const lastProject = await ctx.t.run(async (c) => {
      let id = project._id;
      for (let index = 0; index < 105; index++) {
        const { _id: _, _creationTime: __, ...fields } = (await c.db.get("projects", project._id))!;
        id = await c.db.insert("projects", { ...fields, alias: `P${index}`, organizationId: org._id, createdBy: user._id });
      }
      return id;
    });
    const inLast = await closed(45, {}, lastProject);

    // One batch, then the admin turns it off: the continuation archives nothing more.
    vi.setSystemTime(NOW);
    await ctx.t.mutation(internal.tasks.autoArchive.core.archiveDue, { projectId: project._id });
    await ctx.t.run((c) => c.db.patch("projects", project._id, { autoArchiveDays: undefined }));
    await ctx.t.finishAllScheduledFunctions(vi.runAllTimers);
    const countArchived = async () => (await Promise.all(tasks.map((task) => isArchived(ctx, task._id)))).filter(Boolean).length;
    const afterFirst = await countArchived();
    expect(afterFirst).toBeGreaterThan(0);
    expect(afterFirst).toBeLessThan(120);

    await ctx.t.run((c) => c.db.patch("projects", project._id, { autoArchiveDays: 30 }));
    await sweep(ctx);
    expect(await countArchived()).toBe(120);
    expect(await isArchived(ctx, inLast._id)).toBe(true);
  });

  test("reports a tree too large for one transaction, leaves it whole and archives the rest", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { ctx, user, project, closed } = await setup({ context: { transactionLimits: { databaseQueries: 200 } } });
    const small = await closed(50);
    const huge = await closed(45);
    const children = await ctx.t.run(async (c) => {
      const { _id: _, _creationTime: __, ...fields } = (await c.db.get("tasks", small._id))!;
      const ids: Id<"tasks">[] = [];
      for (let index = 0; index < 80; index++) {
        ids.push(await c.db.insert("tasks", { ...fields, projectId: project._id, createdBy: user._id, parentId: huge._id, refNumber: 1000 + index }));
      }
      return ids;
    });
    const after = await closed(40);

    await sweep(ctx);

    expect(await isArchived(ctx, small._id)).toBe(true);
    expect(await isArchived(ctx, after._id)).toBe(true);
    expect(await isArchived(ctx, huge._id)).toBe(false);
    expect(await isArchived(ctx, children[0])).toBe(false);
    expect(error).toHaveBeenCalledWith(expect.stringContaining(huge._id));
    expect(error).toHaveBeenCalledWith(expect.stringContaining(project._id));
  });

  // Closest: the oversized tree above; here every task fits alone, but not all in one transaction.
  test("splits tasks that together exceed one transaction over several batches", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { ctx, closed } = await setup({ context: { transactionLimits: { bytesRead: 1024 * 1024 } } });
    const tasks: { _id: Id<"tasks"> }[] = [];
    for (let index = 0; index < 6; index++) tasks.push(await closed(45, { description: "x".repeat(150_000) }));

    await sweep(ctx);

    for (const task of tasks) expect(await isArchived(ctx, task._id)).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });

  // Closest: the oversized tree above; one skipped root is too cheap to use up a later batch.
  test("skipped trees cost the rest of the run nothing, also when closed at the same moment", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { ctx, user, project, closed } = await setup({ context: { transactionLimits: { bytesRead: 1024 * 1024 } } });
    const huge: Id<"tasks">[] = [];
    const addHuge = async (daysAgo: number) => {
      const root = await closed(daysAgo, { description: "x".repeat(80_000) });
      for (let index = 0; index < 3; index++) await ctx.task(project._id, user._id, { parentId: root._id, description: "x".repeat(120_000) });
      huge.push(root._id);
    };
    for (let index = 0; index < 5; index++) await addHuge(45);
    const tied = await closed(45);
    await addHuge(44);
    const later = await closed(44, { description: "x".repeat(80_000) });
    const laterChild = await ctx.task(project._id, user._id, { parentId: later._id, description: "x".repeat(80_000) });

    // A longer interval set after the first skip applies behind it too, also to a tied task.
    vi.setSystemTime(NOW);
    await ctx.t.mutation(internal.tasks.autoArchive.core.archiveDue, { projectId: project._id });
    await ctx.t.run((c) => c.db.patch("projects", project._id, { autoArchiveDays: 90 }));
    await ctx.t.finishAllScheduledFunctions(vi.runAllTimers);
    for (const task of [tied, later]) expect(await isArchived(ctx, task._id)).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockClear();
    await ctx.t.run((c) => c.db.patch("projects", project._id, { autoArchiveDays: 30 }));

    await sweep(ctx);

    for (const id of huge) expect(await isArchived(ctx, id)).toBe(false);
    for (const task of [tied, later, laterChild]) expect(await isArchived(ctx, task._id)).toBe(true);
    expect(error).toHaveBeenCalledTimes(huge.length);
  });

  // Closest: the many-projects test above, whose rows are small and run without limits.
  test("projects with very long descriptions do not stop the run for the others", async () => {
    const { ctx, org, user, closed } = await setup({ context: { transactionLimits: true } });
    let lastId: Id<"projects"> | undefined;
    for (let index = 0; index < 20; index++) {
      lastId = (await ctx.project(org._id, user._id, { autoArchiveDays: 30, description: "x".repeat(900_000) }))._id;
    }
    const task = await closed(45, {}, lastId);

    await sweep(ctx);

    expect(await isArchived(ctx, task._id)).toBe(true);
  });
});
