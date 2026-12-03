/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FunctionArgs } from "convex/server";
import type { Id } from "../../_generated/dataModel";
import { api } from "../../_generated/api";
import { createTestContext } from "../../../convex-testing";
import { signThreadContext } from "../../lib/access/threadContext";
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

type TestContext = ReturnType<typeof createTestContext>;

/** Names of a task's direct, non-deleted children in rank order. */
async function childNames(ctx: TestContext, parentId: Id<"tasks">) {
  const children = await ctx.t.run((runCtx) =>
    runCtx.db.query("tasks").withIndex("by_parent_and_isDeleted_and_rank", (q) => q.eq("parentId", parentId).eq("isDeleted", false)).collect()
  );
  return children.map((child) => child.name);
}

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

  test("duplicating a Recurring task copies its Recurrence, paused, acting as the duplicator, without its Occurrences", async () => {
    const { ctx, org, project, user, asUser, task } = await setup();
    await ctx.task(project._id, user._id, { name: "Agenda", parentId: task._id });
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "Asia/Tokyo" });
    await asUser.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id });
    const other = await ctx.user();
    await ctx.orgMember(org._id, other._id, "member");
    await ctx.projectMember(project._id, other._id, "member");
    const asMember = ctx.asUser(other);

    const copyId = await asMember.mutation(api.tasks.core.duplicate, { id: task._id, newClientId: "copy", newRank: "0|i00000:" });

    const copy = await ctx.t.run((runCtx) => runCtx.db.get("tasks", copyId));
    expect(copy?.recurrence).toEqual({ rule: weeklyMonday, timezone: "Asia/Tokyo", paused: true });
    expect(await childNames(ctx, copyId)).toEqual(["Agenda"]);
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

  // docs/specs/recurring-tasks.md#run-now
  describe("runNow", () => {
    async function setupRecurring() {
      const base = await setup();
      const { ctx, project, user, asUser, task } = base;
      await ctx.t.run((runCtx) => runCtx.db.patch("tasks", task._id, { priority: "High", tags: ["ops"], description: "Check the queue" }));
      const agenda = await ctx.task(project._id, user._id, { name: "Agenda", parentId: task._id, status: "Done", rank: "0|i00000:" });
      await ctx.task(project._id, user._id, { name: "Notes", parentId: task._id, rank: "0|i00002:" });
      await ctx.task(project._id, user._id, { name: "Agenda item", parentId: agenda._id, status: "Done" });
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "UTC" });
      const runNow = async (as = asUser) => {
        const result = await as.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id });
        if (!result.ok) throw new Error(result.message);
        return result;
      };
      const readOccurrence = (id: Id<"tasks">) => ctx.t.run((runCtx) => runCtx.db.get("tasks", id));
      return { ...base, runNow, readOccurrence };
    }

    test("creates an Occurrence as the first subtask: To Do, due now, with the task's fields and subtasks", async () => {
      const { ctx, project, user, task, runNow, readOccurrence, readRow } = await setupRecurring();

      const { occurrenceId, refId } = await runNow();

      const occurrence = await readOccurrence(occurrenceId);
      expect(occurrence).toMatchObject({
        name: "Weekly review",
        description: "Check the queue",
        priority: "High",
        tags: ["ops"],
        status: "To Do",
        parentId: task._id,
        listKey: task.listKey,
        createdBy: user._id,
        occurrenceOf: { taskId: task._id },
      });
      // Due at the moment Run now was used, which is also its slot.
      expect(occurrence?.dueDate).toBeGreaterThanOrEqual(NOW);
      expect(occurrence?.occurrenceOf?.slotAt).toBe(occurrence?.dueDate);
      expect(occurrence?.recurrence).toBeUndefined();
      expect(refId).toBe(`${project.alias}-${occurrence?.refNumber}`);
      expect(await childNames(ctx, task._id)).toEqual(["Weekly review", "Agenda", "Notes"]);
      expect(await childNames(ctx, occurrenceId)).toEqual(["Agenda", "Notes"]);
      const subtasks = await ctx.t.run((runCtx) =>
        runCtx.db.query("tasks").withIndex("by_parent_and_isDeleted_and_rank", (q) => q.eq("parentId", occurrenceId).eq("isDeleted", false)).collect()
      );
      expect(subtasks.map((subtask) => subtask.status)).toEqual(["To Do", "To Do"]);
      expect(await childNames(ctx, subtasks[0]._id)).toEqual(["Agenda item"]);
      expect((await readRow())?.occurrenceIds).toEqual([occurrenceId]);
      await ctx.t.finishAllScheduledFunctions(vi.runAllTimers);
      const activity = await ctx.t.run((runCtx) =>
        runCtx.db.query("taskActivityLogs").withIndex("by_task_and_createdAt", (q) => q.eq("taskId", occurrenceId)).collect()
      );
      expect(activity.map((entry) => [entry.eventType, entry.userId])).toEqual([["created", user._id]]);
    });

    test("notifies the copied assignee, as a created task does", async () => {
      const { ctx, org, project, task, runNow } = await setupRecurring();
      const assignee = await ctx.user();
      await ctx.orgMember(org._id, assignee._id, "member");
      await ctx.projectMember(project._id, assignee._id, "member");
      await ctx.t.run((runCtx) => runCtx.db.patch("tasks", task._id, { assigneeId: assignee._id }));

      const { occurrenceId } = await runNow();
      await ctx.t.finishAllScheduledFunctions(vi.runAllTimers);

      const notifications = await ctx.t.run((runCtx) => runCtx.db.query("notifications").collect());
      expect(notifications.map((row) => [row.userId, row.type, row.subject.id])).toEqual([[assignee._id, "task.created", occurrenceId]]);
    });

    test("a later Occurrence goes on top, copies no earlier Occurrence, and get lists them newest first", async () => {
      const { ctx, asUser, task, runNow } = await setupRecurring();
      const first = await runNow();
      vi.setSystemTime(NOW + 60_000);
      const second = await runNow();
      vi.setSystemTime(NOW + 120_000);
      const third = await runNow();

      expect(await childNames(ctx, third.occurrenceId)).toEqual(["Agenda", "Notes"]);
      const recurrence = await asUser.query(api.tasks.recurrences.core.get, { taskId: task._id });
      expect(recurrence?.occurrences.map((occurrence) => occurrence.refId)).toEqual([third.refId, second.refId, first.refId]);
      expect(recurrence?.occurrences[0]).toMatchObject({ _id: third.occurrenceId, name: "Weekly review", status: "To Do" });
      expect(recurrence?.actingUser).toMatchObject({ isMember: true });
    });

    test("keeps the 10 newest closed Occurrences and archives older closed ones, never an open one", async () => {
      const { asUser, task, runNow, readOccurrence, readRow } = await setupRecurring();
      const open = await runNow();
      const closed: Id<"tasks">[] = [];
      for (let i = 0; i < 11; i++) {
        vi.setSystemTime(NOW + (i + 1) * 60_000);
        const { occurrenceId } = await runNow();
        await asUser.mutation(api.tasks.core.update, { id: occurrenceId, status: i % 2 ? "Done" : "Canceled" });
        closed.push(occurrenceId);
      }
      expect((await readOccurrence(closed[0]))?.isArchived).toBe(false);

      const latest = await runNow();

      const oldest = await readOccurrence(closed[0]);
      expect(oldest).toMatchObject({ isArchived: true, occurrenceOf: { taskId: task._id } });
      expect(oldest?.parentId).toBeUndefined();
      expect((await readOccurrence(closed[1]))?.isArchived).toBe(false);
      expect((await readOccurrence(open.occurrenceId))?.isArchived).toBe(false);
      expect((await readRow())?.occurrenceIds).toEqual([open.occurrenceId, ...closed.slice(1), latest.occurrenceId]);
    });

    // Closest is the retention test above; this one moves an Occurrence under the archive candidate.
    test("a closed Occurrence with another Occurrence under it stays, so the nested one is not archived with it", async () => {
      const { asUser, runNow, readOccurrence, readRow } = await setupRecurring();
      const outer = await runNow();
      await asUser.mutation(api.tasks.core.update, { id: outer.occurrenceId, status: "Done" });
      vi.setSystemTime(NOW + 60_000);
      const nested = await runNow();
      await asUser.mutation(api.tasks.core.move.toParent, { id: nested.occurrenceId, parentId: outer.occurrenceId, rank: "0|hzzzzz:" });
      for (let i = 0; i < 10; i++) {
        vi.setSystemTime(NOW + (i + 2) * 60_000);
        const { occurrenceId } = await runNow();
        await asUser.mutation(api.tasks.core.update, { id: occurrenceId, status: "Done" });
      }

      await runNow();

      expect((await readOccurrence(nested.occurrenceId))?.isArchived).toBe(false);
      expect((await readOccurrence(outer.occurrenceId))?.isArchived).toBe(false);
      expect((await readRow())?.occurrenceIds).toContain(outer.occurrenceId);
    });

    test("works while paused and while the previous Occurrence is open, and moves no slot", async () => {
      const { asUser, task, runNow, readRow } = await setupRecurring();
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, paused: true });
      await runNow();
      await runNow();
      expect((await readRow())?.occurrenceIds).toHaveLength(2);
      expect((await readRow())?.nextFireAt).toBeUndefined();
    });

    test("an Occurrence moved to the top level cannot repeat", async () => {
      const { asUser, runNow, readOccurrence } = await setupRecurring();
      const { occurrenceId } = await runNow();
      await asUser.mutation(api.tasks.core.move.toParent, { id: occurrenceId, parentId: null, rank: "0|hzzzzz:" });

      await expect(
        asUser.mutation(api.tasks.recurrences.core.set, { taskId: occurrenceId, rule: weeklyMonday, timezone: "UTC" })
      ).rejects.toThrow("An Occurrence cannot repeat");
      expect((await readOccurrence(occurrenceId))?.recurrence).toBeUndefined();
    });

    test("rejects a plain task, a closed Recurring task and a viewer", async () => {
      const { ctx, project, user, asUser, task, member } = await setupRecurring();
      const plain = await ctx.task(project._id, user._id);
      await expect(asUser.mutation(api.tasks.recurrences.core.runNow, { taskId: plain._id })).rejects.toThrow("This task does not repeat");
      const asViewer = await member("viewer");
      await expect(asViewer.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id })).rejects.toThrow();
      await asUser.mutation(api.tasks.core.update, { id: task._id, status: "Done" });
      await expect(asUser.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id })).rejects.toThrow("Reopen the task to run it");
    });

    test("a duplicate of an Occurrence is an Occurrence of the same Recurring task", async () => {
      const { ctx, asUser, task, runNow, readOccurrence, readRow } = await setupRecurring();
      const { occurrenceId } = await runNow();

      const copyId = await asUser.mutation(api.tasks.core.duplicate, { id: occurrenceId, newClientId: "copy", newRank: "0|hzzzzz:" });

      expect((await readOccurrence(copyId))?.occurrenceOf).toEqual((await readOccurrence(occurrenceId))?.occurrenceOf);
      expect((await readOccurrence(copyId))?.occurrenceOf?.taskId).toBe(task._id);
      expect((await readRow())?.occurrenceIds).toEqual([occurrenceId, copyId]);
      expect(await childNames(ctx, copyId)).toEqual(["Agenda", "Notes"]);
    });

    test("credits the agent only when the caller is the Acting user", async () => {
      vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
      try {
        const { ctx, org, project, asUser, user, task, readOccurrence } = await setupRecurring();
        const token = (await signThreadContext({ kind: "mcpClient", userId: user._id, issuedAt: NOW }))!;
        const own = await asUser.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id, attributionToken: token });
        expect(own.ok && (await readOccurrence(own.occurrenceId))?.createdAttribution).toEqual({ kind: "mcpClient" });

        const otherUser = await ctx.user();
        await ctx.orgMember(org._id, otherUser._id, "member");
        await ctx.projectMember(project._id, otherUser._id, "member");
        const asMember = ctx.asUser(otherUser);
        const otherToken = (await signThreadContext({ kind: "mcpClient", userId: otherUser._id, issuedAt: NOW }))!;
        const other = await asMember.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id, attributionToken: otherToken });
        const otherOccurrence = other.ok ? await readOccurrence(other.occurrenceId) : null;
        expect(otherOccurrence?.createdBy).toBe(user._id);
        expect(otherOccurrence?.createdAttribution).toBeUndefined();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    test("when the Acting user leaves, get warns, Run now fails and flags the chip, and a member's save takes over", async () => {
      const { ctx, org, project, task, readTask, readRow, member } = await setup();
      const leaver = await ctx.user({ name: "Alice" });
      await ctx.orgMember(org._id, leaver._id, "member");
      await ctx.projectMember(project._id, leaver._id, "member");
      await ctx.asUser(leaver).mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "UTC" });
      const asMember = await member("member");
      await ctx.t.run(async (runCtx) => {
        for (const row of await runCtx.db.query("projectMembers").collect()) if (row.userId === leaver._id) await runCtx.db.delete("projectMembers", row._id);
        for (const row of await runCtx.db.query("organizationMembers").collect()) if (row.userId === leaver._id) await runCtx.db.delete("organizationMembers", row._id);
      });

      expect((await asMember.query(api.tasks.recurrences.core.get, { taskId: task._id }))?.actingUser).toEqual({
        name: "Alice",
        isMember: false,
      });
      const failed = await asMember.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id });
      expect(failed).toEqual({ ok: false, message: "Alice is no longer in this project" });
      expect((await readTask())?.recurrence?.needsAttention).toBe(true);
      expect((await readRow())?.occurrenceIds).toEqual([]);

      // Even a pause from another member takes over.
      await asMember.mutation(api.tasks.recurrences.core.set, { taskId: task._id, paused: false });

      expect((await readTask())?.recurrence?.needsAttention).toBeUndefined();
      expect((await asMember.query(api.tasks.recurrences.core.get, { taskId: task._id }))?.actingUser.isMember).toBe(true);
      expect((await asMember.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id })).ok).toBe(true);
    });

    test("a Run now that finds the Acting user back clears the chip's flag", async () => {
      const { ctx, org, project, task, readTask, member } = await setup();
      const leaver = await ctx.user({ name: "Alice" });
      await ctx.orgMember(org._id, leaver._id, "member");
      const membership = await ctx.projectMember(project._id, leaver._id, "member");
      await ctx.asUser(leaver).mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "UTC" });
      const asMember = await member("member");
      await ctx.t.run((runCtx) => runCtx.db.patch("projectMembers", membership._id, { role: "viewer" }));
      expect((await asMember.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id })).ok).toBe(false);
      expect((await readTask())?.recurrence?.needsAttention).toBe(true);

      await ctx.t.run((runCtx) => runCtx.db.patch("projectMembers", membership._id, { role: "member" }));
      expect((await asMember.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id })).ok).toBe(true);
      expect((await readTask())?.recurrence?.needsAttention).toBeUndefined();
    });
  });
});
