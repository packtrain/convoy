/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FunctionArgs } from "convex/server";
import { api } from "../../_generated/api";
import { createTestContext } from "../../../convex-testing";
import type { RecurrenceRule } from "../../../lib/tasks/recurrence/rule";

// New module, so a new file: tasks/core.test.ts covers task fields, not a second table.
const weeklyMonday: RecurrenceRule = { every: 1, unit: "week", weekdays: [1], dayOfMonth: 1, month: 0, time: "09:00" };
const NOW = Date.parse("2026-12-03T12:00:00Z"); // Thursday

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

async function setup() {
  const ctx = createTestContext();
  const { org, project, user, asUser, t } = await ctx.setupProject();
  const task = await ctx.task(project._id, user._id, { name: "Weekly review" });
  const readRow = () =>
    t.run((runCtx) => runCtx.db.query("taskRecurrences").withIndex("by_taskId", (q) => q.eq("taskId", task._id)).unique());
  const readTask = () => t.run((runCtx) => runCtx.db.get("tasks", task._id));
  const member = async (role: "member" | "viewer") => {
    const other = await ctx.user();
    await ctx.orgMember(org._id, other._id, "member");
    await ctx.projectMember(project._id, other._id, role);
    return ctx.asUser(other);
  };
  return { ctx, org, project, user, asUser, task, readRow, readTask, member };
}

describe("tasks.recurrences.core", () => {
  test("set makes a task recurring with every required field and the task copy", async () => {
    const { user, asUser, task, readRow, readTask } = await setup();

    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "Europe/Berlin" });

    const monday = Date.parse("2026-12-07T08:00:00Z"); // 09:00 in Berlin
    expect(await readRow()).toMatchObject({
      rule: weeklyMonday,
      timezone: "Europe/Berlin",
      paused: false,
      actingUserId: user._id,
      firstSlotAt: monday,
      nextFireAt: monday,
      skippedSinceSpawn: 0,
      occurrenceIds: [],
    });
    expect((await readTask())?.recurrence).toEqual({ rule: weeklyMonday, timezone: "Europe/Berlin", paused: false });
    expect(await asUser.query(api.tasks.recurrences.core.get, { taskId: task._id })).toMatchObject({
      nextFireAt: monday,
      timezone: "Europe/Berlin",
    });
    const [listed] = await asUser.query(api.tasks.core.listByProject, { projectId: task.projectId });
    expect(listed.recurrence?.rule).toEqual(weeklyMonday);
  });

  test("a timezone change moves the next slot and another member's edit keeps the Acting user", async () => {
    const { user, asUser, task, readRow, member } = await setup();
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "Europe/Berlin" });

    await (await member("member")).mutation(api.tasks.recurrences.core.set, { taskId: task._id, timezone: "Asia/Tokyo" });

    const row = await readRow();
    expect(row?.nextFireAt).toBe(Date.parse("2026-12-07T00:00:00Z"));
    expect(row?.firstSlotAt).toBe(Date.parse("2026-12-07T00:00:00Z"));
    expect(row?.rule).toEqual(weeklyMonday);
    expect(row?.actingUserId).toBe(user._id);
  });

  test("weekday order is not a change: the first slot stays and the task is not rewritten", async () => {
    const { asUser, task, readRow, readTask } = await setup();
    const twice = { ...weeklyMonday, every: 2, weekdays: [1, 4] };
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: twice, timezone: "UTC" });
    const before = { row: await readRow(), task: await readTask() };

    vi.setSystemTime(NOW + 60_000);
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: { ...twice, weekdays: [4, 1] }, timezone: "UTC" });

    expect((await readRow())?.firstSlotAt).toBe(before.row?.firstSlotAt);
    expect((await readTask())?.updatedAt).toBe(before.task?.updatedAt);
  });

  test("stores the timezone's canonical name and rejects a fixed offset", async () => {
    const { asUser, task, readRow } = await setup();
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "europe/berlin" });
    expect((await readRow())?.timezone).toBe("Europe/Berlin");
    await expect(
      asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, timezone: "+05:30" })
    ).rejects.toThrow('Unknown timezone "+05:30"');
  });

  test("pause clears the next slot and resume continues at the next future one", async () => {
    const { asUser, task, readRow, readTask } = await setup();
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "UTC" });

    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, paused: true });
    expect((await readRow())?.nextFireAt).toBeUndefined();
    expect((await readTask())?.recurrence?.paused).toBe(true);

    vi.setSystemTime(Date.parse("2026-12-08T00:00:00Z")); // past the first Monday
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, paused: false });
    const row = await readRow();
    expect(row?.firstSlotAt).toBe(Date.parse("2026-12-07T09:00:00Z"));
    expect(row?.nextFireAt).toBe(Date.parse("2026-12-14T09:00:00Z"));
    expect((await readTask())?.recurrence?.paused).toBe(false);
  });

  test("a closed task stores no next slot", async () => {
    const { ctx, project, user, asUser } = await setup();
    const done = await ctx.task(project._id, user._id, { status: "Done" });
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: done._id, rule: weeklyMonday, timezone: "UTC" });
    const row = await asUser.query(api.tasks.recurrences.core.get, { taskId: done._id });
    expect(row?.nextFireAt).toBeNull();
  });

  test("closing, deleting or archiving the task clears the next slot; reopening or restoring re-arms the next future one", async () => {
    const { asUser, task, readRow } = await setup();
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "UTC" });
    const later = Date.parse("2026-12-08T00:00:00Z"); // past the first Monday
    const afterLater = Date.parse("2026-12-14T09:00:00Z");
    const roundTrip = async (stop: () => Promise<unknown>, start: () => Promise<unknown>) => {
      vi.setSystemTime(NOW);
      await stop();
      expect((await readRow())?.nextFireAt).toBeUndefined();
      vi.setSystemTime(later);
      await start();
      expect((await readRow())?.nextFireAt).toBe(afterLater);
    };

    await roundTrip(
      () => asUser.mutation(api.tasks.core.update, { id: task._id, status: "Done" }),
      () => asUser.mutation(api.tasks.core.update, { id: task._id, status: "To Do" })
    );
    await roundTrip(
      () => asUser.mutation(api.tasks.core.update, { id: task._id, status: "Canceled" }),
      () => asUser.mutation(api.tasks.core.update, { id: task._id, status: "In Progress" })
    );
    await roundTrip(
      () => asUser.mutation(api.tasks.core.remove, { id: task._id }),
      () => asUser.mutation(api.tasks.core.restore, { id: task._id })
    );
    await roundTrip(
      () => asUser.mutation(api.tasks.core.archive, { id: task._id }),
      () => asUser.mutation(api.tasks.core.unarchive, { id: task._id })
    );
  });

  test("an open-to-open status change keeps a due next slot, and reopening a paused task arms nothing", async () => {
    const { asUser, task, readRow } = await setup();
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "UTC" });
    const due = (await readRow())?.nextFireAt;
    vi.setSystemTime(Date.parse("2026-12-08T00:00:00Z")); // the spawner has not reached the slot yet
    await asUser.mutation(api.tasks.core.update, { id: task._id, status: "In Progress" });
    expect((await readRow())?.nextFireAt).toBe(due);

    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, paused: true });
    await asUser.mutation(api.tasks.core.update, { id: task._id, status: "Done" });
    await asUser.mutation(api.tasks.core.update, { id: task._id, status: "To Do" });
    expect((await readRow())?.nextFireAt).toBeUndefined();
  });

  test("a Recurring task cannot become a subtask", async () => {
    const { ctx, project, user, asUser, task, readTask } = await setup();
    const other = await ctx.task(project._id, user._id, { name: "Other" });
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "UTC" });

    await expect(asUser.mutation(api.tasks.core.move.toParent, { id: task._id, parentId: other._id })).rejects.toThrow(
      "Remove repeat first"
    );
    expect((await readTask())?.parentId).toBeUndefined();
    // Making it top-level again, or ranking it among roots, still works.
    await asUser.mutation(api.tasks.core.move.toParent, { id: task._id, parentId: null, rank: "0|hzzzzz:" });
  });

  test("duplicating a Recurring task copies its Recurrence, paused, acting as the duplicator", async () => {
    const { ctx, org, project, asUser, task } = await setup();
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "Asia/Tokyo" });
    const other = await ctx.user();
    await ctx.orgMember(org._id, other._id, "member");
    await ctx.projectMember(project._id, other._id, "member");
    const asMember = ctx.asUser(other);

    const copyId = await asMember.mutation(api.tasks.core.duplicate, { id: task._id, newClientId: "copy", newRank: "0|i00000:" });

    const copy = await ctx.t.run((runCtx) => runCtx.db.get("tasks", copyId));
    expect(copy?.recurrence).toEqual({ rule: weeklyMonday, timezone: "Asia/Tokyo", paused: true });
    const row = await ctx.t.run((runCtx) =>
      runCtx.db.query("taskRecurrences").withIndex("by_taskId", (q) => q.eq("taskId", copyId)).unique()
    );
    expect(row).toMatchObject({ projectId: project._id, paused: true, actingUserId: other._id, occurrenceIds: [] });
    expect(row?.nextFireAt).toBeUndefined();
  });

  test("archiving the project pauses its Recurring tasks and unarchiving resumes none", async () => {
    const { ctx, project, user, asUser, task, readRow, readTask } = await setup();
    const done = await ctx.task(project._id, user._id, { name: "Closed one", status: "Done" });
    const plain = await ctx.task(project._id, user._id, { name: "Plain" });
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "UTC" });
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: done._id, rule: weeklyMonday, timezone: "UTC" });
    const hasPaused = () => asUser.query(api.projects.core.hasPausedRecurringTasks, { id: project._id });
    expect(await hasPaused()).toBe(false);

    await asUser.mutation(api.projects.core.setArchived, { id: project._id, isArchived: true });
    const row = await readRow();
    expect(row?.paused).toBe(true);
    expect(row?.nextFireAt).toBeUndefined();
    expect((await readTask())?.recurrence?.paused).toBe(true);
    expect((await asUser.query(api.tasks.recurrences.core.get, { taskId: done._id }))?.paused).toBe(true);
    expect((await ctx.t.run((runCtx) => runCtx.db.get("tasks", plain._id)))?.recurrence).toBeUndefined();

    await asUser.mutation(api.projects.core.setArchived, { id: project._id, isArchived: false });
    expect((await readRow())?.paused).toBe(true);
    expect(await hasPaused()).toBe(true);

    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, paused: false });
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: done._id, paused: false });
    expect(await hasPaused()).toBe(false);
  });

  test("archiving an already archived project keeps a Recurring task the user resumed", async () => {
    const { asUser, project, task, readRow } = await setup();
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "UTC" });
    await asUser.mutation(api.projects.core.setArchived, { id: project._id, isArchived: true });
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, paused: false });

    await asUser.mutation(api.projects.core.setArchived, { id: project._id, isArchived: true });

    const row = await readRow();
    expect(row?.paused).toBe(false);
    expect(row?.nextFireAt).toBeDefined();
  });

  test("hasPausedRecurringTasks is false to a caller who cannot archive the project", async () => {
    const { ctx, org, user, asUser, project, task, member } = await setup();
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "UTC", paused: true });
    expect(await asUser.query(api.projects.core.hasPausedRecurringTasks, { id: project._id })).toBe(true);
    const asMember = await member("member");
    expect(await asMember.query(api.projects.core.hasPausedRecurringTasks, { id: project._id })).toBe(false);

    // An org owner's API key scoped to another project gets false too.
    const other = await ctx.project(org._id, user._id, { name: "Other", alias: "OTHR" });
    const scoped = async (projectId: typeof project._id) =>
      (await asUser.mutation(api.apiKeys.core.create, {
        name: "scoped",
        expiresAt: Date.now() + 86_400_000,
        scope: { organizationId: org._id, projectIds: [projectId] },
      })).key;
    expect(await ctx.t.query(api.projects.core.hasPausedRecurringTasks, { apiKey: await scoped(other._id), id: project._id })).toBe(false);
    expect(await ctx.t.query(api.projects.core.hasPausedRecurringTasks, { apiKey: await scoped(project._id), id: project._id })).toBe(true);
  });

  test("remove deletes the Recurrence and the task copy", async () => {
    const { asUser, task, readRow, readTask } = await setup();
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "UTC" });

    await asUser.mutation(api.tasks.recurrences.core.remove, { taskId: task._id });

    expect(await readRow()).toBeNull();
    expect((await readTask())?.recurrence).toBeUndefined();
    expect(await asUser.query(api.tasks.recurrences.core.get, { taskId: task._id })).toBeNull();
    await asUser.mutation(api.tasks.recurrences.core.remove, { taskId: task._id });
  });

  test("rejects a subtask, a bad rule, an unknown timezone and a new Recurrence without a rule", async () => {
    const { ctx, project, user, asUser, task } = await setup();
    const subtask = await ctx.task(project._id, user._id, { parentId: task._id });
    const set = (args: FunctionArgs<typeof api.tasks.recurrences.core.set>) => asUser.mutation(api.tasks.recurrences.core.set, args);

    await expect(set({ taskId: subtask._id, rule: weeklyMonday, timezone: "UTC" })).rejects.toThrow("Only a top-level task can repeat");
    await expect(set({ taskId: task._id, rule: { ...weeklyMonday, weekdays: [] }, timezone: "UTC" })).rejects.toThrow(
      "A weekly repeat needs at least one weekday"
    );
    await expect(set({ taskId: task._id, rule: weeklyMonday, timezone: "Mars/Olympus" })).rejects.toThrow(
      'Unknown timezone "Mars/Olympus"'
    );
    await expect(set({ taskId: task._id, paused: true })).rejects.toThrow("This task does not repeat");
    await expect(set({ taskId: task._id, rule: weeklyMonday })).rejects.toThrow("Set a rule and a timezone to make this task repeat");
  });

  test("get returns null to a user outside the project", async () => {
    const { ctx, asUser, task } = await setup();
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "UTC" });
    const outsider = await ctx.user();
    expect(await ctx.asUser(outsider).query(api.tasks.recurrences.core.get, { taskId: task._id })).toBeNull();
  });

  test("a viewer can read a Recurrence but not change it", async () => {
    const { asUser, task, member } = await setup();
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "UTC" });
    const asViewer = await member("viewer");

    expect(await asViewer.query(api.tasks.recurrences.core.get, { taskId: task._id })).not.toBeNull();
    await expect(asViewer.mutation(api.tasks.recurrences.core.set, { taskId: task._id, paused: true })).rejects.toThrow();
    await expect(asViewer.mutation(api.tasks.recurrences.core.remove, { taskId: task._id })).rejects.toThrow();
  });
});
