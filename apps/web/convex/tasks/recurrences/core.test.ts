/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FunctionArgs } from "convex/server";
import type { Id } from "../../_generated/dataModel";
import { api, internal } from "../../_generated/api";
import { errors } from "../errors";
import { createTestContext } from "../../../convex-testing";
import { signThreadContext } from "../../lib/access/threadContext";
import { finishRecurrencePrecheck, validateRecurrencePrecheck } from "./lib/lifecycle";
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
    return Object.assign(ctx.asUser(other), { userId: other._id });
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
      datePrefix: true,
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

  test("duplicating a Recurring task copies its Recurrence and composer, paused, acting as the duplicator, without its Occurrences", async () => {
    const { ctx, org, project, user, asUser, task } = await setup();
    await ctx.task(project._id, user._id, { name: "Agenda", parentId: task._id });
    const profile = await ctx.cliProfile(user._id, project._id);
    const thread = { prompt: { displayContent: "Triage" }, profileId: profile._id, pathId: profile.paths[0].id };
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "Asia/Tokyo", startThread: true, thread });
    await asUser.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id });
    await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, targetList: "backlog", datePrefix: false, checkScript: "true", authorizedPath: profile.paths[0].path, skipReason: "Empty" });
    const mine = await asUser.mutation(api.tasks.core.duplicate, { id: task._id, newClientId: "mine", newRank: "0|h00000:" });
    expect(await asUser.query(api.tasks.recurrences.core.get, { taskId: mine })).toMatchObject({ checkScript: "true", skipReason: "Empty", checkAuthorized: false, startThread: true, lastRun: null });
    expect(await asUser.mutation(api.tasks.recurrences.core.runNow, { taskId: mine })).toMatchObject({ ok: false });
    const other = await ctx.user();
    await ctx.orgMember(org._id, other._id, "member");
    await ctx.projectMember(project._id, other._id, "member");
    const asMember = ctx.asUser(other);

    const copyId = await asMember.mutation(api.tasks.core.duplicate, { id: task._id, newClientId: "copy", newRank: "0|i00000:" });

    const copy = await ctx.t.run((runCtx) => runCtx.db.get("tasks", copyId));
    expect(copy?.recurrence).toEqual({ rule: weeklyMonday, timezone: "Asia/Tokyo", paused: true, createsInList: true });
    expect(await childNames(ctx, copyId)).toEqual(["Agenda"]);
    const row = await ctx.t.run((runCtx) =>
      runCtx.db.query("taskRecurrences").withIndex("by_taskId", (q) => q.eq("taskId", copyId)).unique()
    );
    expect(row).toMatchObject({
      projectId: project._id,
      paused: true,
      actingUserId: other._id,
      occurrenceIds: [],
      checkScript: "true", skipReason: "Empty",
      targetListKey: "system:backlog",
      datePrefix: false,
      // The duplicator is not the Acting user, so the source's profile is not theirs.
      startThread: false,
      thread,
    });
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
        if ("pending" in result) throw new Error("Expected an immediate Occurrence");
        return result;
      };
      const readOccurrence = (id: Id<"tasks">) => ctx.t.run((runCtx) => runCtx.db.get("tasks", id));
      return { ...base, runNow, readOccurrence };
    }

    test("creates an Occurrence as the first subtask: To Do, due now, with the task's fields and subtasks", async () => {
      const { ctx, project, user, asUser, task, runNow, readOccurrence, readRow } = await setupRecurring();

      const { occurrenceId, refId } = await runNow();

      const occurrence = await readOccurrence(occurrenceId);
      expect(occurrence).toMatchObject({
        // Prefixed with its slot in the Recurrence's zone; subtasks keep their names.
        name: "[2026-12-03 12:00] Weekly review",
        description: "Check the queue",
        priority: "High",
        tags: ["ops"],
        status: "To Do",
        parentId: task._id,
        listKey: task.listKey,
        createdBy: user._id,
        occurrenceOf: { taskId: task._id, refNumber: task.refNumber },
      });
      // Due at the moment Run now was used, which is also its slot.
      expect(occurrence?.dueDate).toBeGreaterThanOrEqual(NOW);
      expect(occurrence?.occurrenceOf?.slotAt).toBe(occurrence?.dueDate);
      expect(occurrence?.recurrence).toBeUndefined();
      expect(refId).toBe(`${project.alias}-${occurrence?.refNumber}`);
      expect(await childNames(ctx, task._id)).toEqual(["[2026-12-03 12:00] Weekly review", "Agenda", "Notes"]);
      expect(await childNames(ctx, occurrenceId)).toEqual(["Agenda", "Notes"]);
      const subtasks = await ctx.t.run((runCtx) =>
        runCtx.db.query("tasks").withIndex("by_parent_and_isDeleted_and_rank", (q) => q.eq("parentId", occurrenceId).eq("isDeleted", false)).collect()
      );
      expect(subtasks.map((subtask) => subtask.status)).toEqual(["To Do", "To Do"]);
      expect(await childNames(ctx, subtasks[0]._id)).toEqual(["Agenda item"]);
      expect((await readRow())?.occurrenceIds).toEqual([occurrenceId]);
      // A Run now is the last run, with its own time as the slot.
      expect((await readRow())?.lastRun).toEqual({ outcome: "created", manual: true, slotAt: occurrence?.dueDate, occurrenceId });
      await ctx.t.finishAllScheduledFunctions(vi.runAllTimers);
      const activity = await ctx.t.run((runCtx) =>
        runCtx.db.query("taskActivityLogs").withIndex("by_task_and_createdAt", (q) => q.eq("taskId", occurrenceId)).collect()
      );
      expect(activity.map((entry) => [entry.eventType, entry.userId])).toEqual([["created", user._id]]);

      // With the prefix switched off, the next Occurrence takes the task's name as is.
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, datePrefix: false });
      expect((await asUser.query(api.tasks.recurrences.core.get, { taskId: task._id }))?.datePrefix).toBe(false);
      const plain = await runNow();
      expect((await readOccurrence(plain.occurrenceId))?.name).toBe("Weekly review");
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
      expect(recurrence?.occurrences[0]).toMatchObject({ _id: third.occurrenceId, name: "[2026-12-03 12:02] Weekly review", status: "To Do" });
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

    // Not in the subtask test above: every placement assertion there differs.
    test("with a List chosen, an Occurrence is a top-level task at the top of that List, and deleting the Recurring task keeps it", async () => {
      const { ctx, project, user, asUser, task, runNow, readOccurrence, readRow } = await setupRecurring();
      const sprintId = await asUser.mutation(api.tasks.lists.create, { projectId: project._id, name: "Sprint" });
      const sprintKey = `list:${sprintId}`;
      const section = await ctx.t.run((runCtx) =>
        runCtx.db.insert("taskSections", { projectId: project._id, listKey: task.listKey!, name: "Now", rank: "0|i00000:", createdBy: user._id, updatedBy: user._id, createdAt: NOW, updatedAt: NOW })
      );
      await ctx.t.run((runCtx) => runCtx.db.patch("tasks", task._id, { sectionId: section }));
      const top = await ctx.task(project._id, user._id, { name: "Already there", listKey: sprintKey, rank: "0|i00000:" });

      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, targetList: "SPRINT" });
      expect((await readRow())?.targetListKey).toBe(sprintKey);
      // The board keeps the Recurring task's card when its Occurrences live in a List.
      expect((await readOccurrence(task._id))?.recurrence?.createsInList).toBe(true);
      expect((await asUser.query(api.tasks.recurrences.core.get, { taskId: task._id }))?.targetList).toEqual({ ref: "SPRINT", name: "Sprint", gone: false });
      const { occurrenceId } = await runNow();

      const occurrence = await readOccurrence(occurrenceId);
      expect(occurrence).toMatchObject({ listKey: sprintKey, occurrenceOf: { taskId: task._id, refNumber: task.refNumber } });
      expect(occurrence?.parentId).toBeUndefined();
      expect(occurrence?.sectionId).toBeUndefined();
      expect(occurrence!.rank < top.rank).toBe(true);
      const [subtask] = await ctx.t.run((runCtx) =>
        runCtx.db.query("tasks").withIndex("by_parent_and_isDeleted_and_rank", (q) => q.eq("parentId", occurrenceId).eq("isDeleted", false)).collect()
      );
      expect(subtask.listKey).toBe(sprintKey);
      expect(await childNames(ctx, task._id)).toEqual(["Agenda", "Notes"]);

      // Back under the task: a subtask again, and the List Occurrence is still tracked.
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, targetList: null });
      expect((await readOccurrence(task._id))?.recurrence).not.toHaveProperty("createsInList");
      vi.setSystemTime(NOW + 60_000);
      const second = await runNow();
      expect((await readOccurrence(second.occurrenceId))?.parentId).toBe(task._id);
      expect((await readRow())?.occurrenceIds).toEqual([occurrenceId, second.occurrenceId]);
      expect((await readRow())?.targetListKey).toBeUndefined();

      await asUser.mutation(api.tasks.core.remove, { id: task._id });
      expect((await readOccurrence(occurrenceId))?.isDeleted).toBe(false);
      expect((await readOccurrence(second.occurrenceId))?.isDeleted).toBe(true);
    });

    test("an archived List sends the Occurrence to the default List with a warning; set rejects one and accepts the Backlog", async () => {
      const { project, asUser, task, runNow, readOccurrence } = await setupRecurring();
      const sprintId = await asUser.mutation(api.tasks.lists.create, { projectId: project._id, name: "Sprint" });
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, targetList: "SPRINT" });
      await asUser.mutation(api.tasks.lists.archive, { id: sprintId });

      expect((await asUser.query(api.tasks.recurrences.core.get, { taskId: task._id }))?.targetList).toEqual({ ref: "SPRINT", name: "Sprint", gone: true });
      const { occurrenceId, fallback } = await runNow();
      expect(fallback).toEqual({ name: "Sprint" });
      expect((await readOccurrence(occurrenceId))).toMatchObject({ listKey: `list:${project.defaultListId}` });
      expect((await readOccurrence(occurrenceId))?.parentId).toBeUndefined();

      // A deleted List has no name left, and the Occurrence still lands in the default List.
      const planningId = await asUser.mutation(api.tasks.lists.create, { projectId: project._id, name: "Planning" });
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, targetList: "PLANNING" });
      await asUser.mutation(api.tasks.lists.remove, { id: planningId });
      expect((await asUser.query(api.tasks.recurrences.core.get, { taskId: task._id }))?.targetList).toEqual({ ref: null, name: null, gone: true });
      vi.setSystemTime(NOW + 30_000);
      const deleted = await runNow();
      expect(deleted.fallback).toEqual({ name: null });
      expect((await readOccurrence(deleted.occurrenceId))?.listKey).toBe(`list:${project.defaultListId}`);

      await expect(asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, targetList: "SPRINT" })).rejects.toThrow("List not found");
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, targetList: "backlog" });
      expect((await asUser.query(api.tasks.recurrences.core.get, { taskId: task._id }))?.targetList).toEqual({ ref: "BACKLOG", name: "Backlog", gone: false });
      vi.setSystemTime(NOW + 60_000);
      const backlog = await runNow();
      expect(backlog).not.toHaveProperty("fallback");
      expect((await readOccurrence(backlog.occurrenceId))?.listKey).toBe("system:backlog");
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
        expect(own.ok && !("pending" in own) && (await readOccurrence(own.occurrenceId))?.createdAttribution).toEqual({ kind: "mcpClient" });

        const otherUser = await ctx.user();
        await ctx.orgMember(org._id, otherUser._id, "member");
        await ctx.projectMember(project._id, otherUser._id, "member");
        const asMember = ctx.asUser(otherUser);
        const otherToken = (await signThreadContext({ kind: "mcpClient", userId: otherUser._id, issuedAt: NOW }))!;
        const other = await asMember.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id, attributionToken: otherToken });
        const otherOccurrence = other.ok && !("pending" in other) ? await readOccurrence(other.occurrenceId) : null;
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
      expect(failed).toEqual({ ok: false, message: "Alice is no longer in this workspace" });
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

  describe("schedule", () => {
    const daily = (time: string): RecurrenceRule => ({ every: 1, unit: "day", weekdays: [1], dayOfMonth: 1, month: 0, time });
    const at = (iso: string) => Date.parse(iso);

    /**
     * Moves the clock and runs the tick with what it schedules right away. Not `runAllTimers`:
     * a far-off job elsewhere would jump the clock and make every slot late.
     */
    async function runTick(ctx: TestContext, when: number) {
      vi.setSystemTime(when);
      await ctx.t.mutation(internal.tasks.recurrences.core.tick, {});
      for (let round = 0; round < 4; round++) {
        vi.advanceTimersByTime(1);
        await ctx.t.finishInProgressScheduledFunctions();
      }
    }

    async function setupScheduled(time = "12:03") {
      const base = await setup();
      await base.asUser.mutation(api.tasks.recurrences.core.set, { taskId: base.task._id, rule: daily(time), timezone: "UTC" });
      const tickAt = (when: number) => runTick(base.ctx, when);
      const get = () => base.asUser.query(api.tasks.recurrences.core.get, { taskId: base.task._id });
      const readOccurrence = (id: Id<"tasks">) => base.ctx.t.run((runCtx) => runCtx.db.get("tasks", id));
      const skipEntries = (taskId: Id<"tasks">) =>
        base.ctx.t.run(async (runCtx) =>
          (await runCtx.db.query("taskActivityLogs").withIndex("by_task_and_createdAt", (q) => q.eq("taskId", taskId)).collect()).filter(
            (row) => row.eventType === "slot_skipped"
          )
        );
      return { ...base, tickAt, get, readOccurrence, skipEntries };
    }

    test("saving a changed rule sets the next fire time to the first slot after now", async () => {
      const { asUser, task, readRow } = await setupScheduled("09:00");
      expect((await readRow())?.nextFireAt).toBe(at("2026-12-04T09:00:00Z"));
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: daily("12:03") });
      expect((await readRow())?.nextFireAt).toBe(at("2026-12-03T12:03:00Z"));
    });

    test("a due slot creates an Occurrence due at the slot and records the last run", async () => {
      const { tickAt, readRow, get, readOccurrence, task } = await setupScheduled();
      await tickAt(at("2026-12-03T12:00:30Z"));
      expect((await readRow())?.occurrenceIds).toEqual([]);

      await tickAt(at("2026-12-03T12:05:00Z"));

      const row = await readRow();
      const [occurrenceId] = row?.occurrenceIds ?? [];
      const slotAt = at("2026-12-03T12:03:00Z");
      // Named after the slot (12:03), not the moment the spawner reached it (12:05).
      expect(await readOccurrence(occurrenceId)).toMatchObject({
        name: "[2026-12-03 12:03] Weekly review",
        dueDate: slotAt,
        occurrenceOf: { taskId: task._id, slotAt },
        parentId: task._id,
      });
      expect(row?.nextFireAt).toBe(at("2026-12-04T12:03:00Z"));
      const recurrence = await get();
      expect(recurrence?.lastRun).toMatchObject({ slotAt, outcome: "created", occurrenceId, occurrenceRefId: expect.stringMatching(/-\d+$/) });
    });

    test("an open Occurrence skips later slots with one activity entry; closing it lets the next slot spawn", async () => {
      const { asUser, tickAt, readRow, get, skipEntries } = await setupScheduled();
      await tickAt(at("2026-12-03T12:05:00Z"));
      const [first] = (await readRow())?.occurrenceIds ?? [];

      await tickAt(at("2026-12-04T12:05:00Z"));
      await tickAt(at("2026-12-05T12:05:00Z"));

      expect((await get())?.lastRun).toMatchObject({ outcome: "skipped", reason: "previous_open", occurrenceId: first });
      expect((await get())?.recentRuns?.map((run) => run.outcome)).toEqual(["skipped", "skipped", "created"]);
      expect((await readRow())?.skippedSinceSpawn).toBe(2);
      expect(await skipEntries(first)).toHaveLength(1);
      expect((await readRow())?.occurrenceIds).toEqual([first]);

      // A late skip in between means an outage, so the next open skip logs again.
      await tickAt(at("2026-12-06T12:30:00Z"));
      await tickAt(at("2026-12-07T12:05:00Z"));
      expect(await skipEntries(first)).toHaveLength(2);
      expect((await readRow())?.skippedSinceSpawn).toBe(4);

      await asUser.mutation(api.tasks.core.update, { id: first, status: "Done" });
      await tickAt(at("2026-12-08T12:05:00Z"));
      expect((await readRow())?.occurrenceIds).toHaveLength(2);
      expect((await readRow())?.skippedSinceSpawn).toBe(0);
      expect((await get())?.lastRun?.outcome).toBe("created");
    });

    test("a slot reached more than 15 minutes late is skipped and the schedule moves on", async () => {
      const { tickAt, readRow, get } = await setupScheduled();
      await tickAt(at("2026-12-03T12:19:00Z"));
      expect((await readRow())?.occurrenceIds).toEqual([]);
      expect((await get())?.lastRun).toMatchObject({ slotAt: at("2026-12-03T12:03:00Z"), outcome: "skipped", reason: "late" });
      expect((await readRow())?.nextFireAt).toBe(at("2026-12-04T12:03:00Z"));
    });

    test("a gone Acting user skips the slot as unavailable and flags the chip; a slot that finds them back clears it", async () => {
      const { ctx, user, tickAt, readRow, readTask, get } = await setupScheduled();
      const setRole = (role: "member" | "viewer") =>
        ctx.t.run(async (runCtx) => {
          for (const row of await runCtx.db.query("projectMembers").collect()) if (row.userId === user._id) await runCtx.db.patch("projectMembers", row._id, { role });
        });
      await setRole("viewer");
      await tickAt(at("2026-12-03T12:05:00Z"));
      expect((await readRow())?.occurrenceIds).toEqual([]);
      expect((await get())?.lastRun).toMatchObject({ outcome: "skipped", reason: "unavailable" });
      expect((await readTask())?.recurrence?.needsAttention).toBe(true);

      await setRole("member");
      await tickAt(at("2026-12-04T12:05:00Z"));
      expect((await readRow())?.occurrenceIds).toHaveLength(1);
      expect((await readTask())?.recurrence?.needsAttention).toBeUndefined();
    });

    test("late outranks an open Occurrence, which outranks a gone Acting user but still flags the chip", async () => {
      const { ctx, user, tickAt, get, readTask } = await setupScheduled();
      await tickAt(at("2026-12-03T12:05:00Z"));
      await tickAt(at("2026-12-04T12:30:00Z"));
      expect((await get())?.lastRun).toMatchObject({ reason: "late" });

      await ctx.t.run(async (runCtx) => {
        for (const row of await runCtx.db.query("projectMembers").collect()) if (row.userId === user._id) await runCtx.db.patch("projectMembers", row._id, { role: "viewer" });
      });
      await tickAt(at("2026-12-05T12:05:00Z"));
      expect((await ctx.t.run((runCtx) => runCtx.db.query("taskRecurrences").first()))?.lastRun).toMatchObject({ reason: "previous_open" });
      expect((await readTask())?.recurrence?.needsAttention).toBe(true);
    });

    test("a doubled spawn creates one Occurrence, and a paused, closed or deleted task creates none", async () => {
      const { ctx, task, readRow } = await setupScheduled();
      const recurrenceId = (await readRow())!._id;
      vi.setSystemTime(at("2026-12-03T12:05:00Z"));
      await ctx.t.mutation(internal.tasks.recurrences.core.spawnDue, { recurrenceId });
      await ctx.t.mutation(internal.tasks.recurrences.core.spawnDue, { recurrenceId });
      expect((await readRow())?.occurrenceIds).toHaveLength(1);

      // Paused, but a due fire time left behind: the spawn clears it instead.
      await ctx.t.run((runCtx) => runCtx.db.patch("taskRecurrences", recurrenceId, { paused: true, nextFireAt: at("2026-12-03T12:04:00Z") }));
      await ctx.t.mutation(internal.tasks.recurrences.core.spawnDue, { recurrenceId });
      expect((await readRow())?.nextFireAt).toBeUndefined();
      expect((await readRow())?.occurrenceIds).toHaveLength(1);

      // A due fire time left on a closed, then a deleted, task: written raw so `patchTask` does not clear it.
      for (const stop of [{ status: "Done" as const }, { status: "To Do" as const, isDeleted: true }]) {
        await ctx.t.run(async (runCtx) => {
          await runCtx.db.patch("taskRecurrences", recurrenceId, { paused: false, nextFireAt: at("2026-12-03T12:04:00Z") });
          await runCtx.db.patch("tasks", task._id, stop);
        });
        await ctx.t.mutation(internal.tasks.recurrences.core.spawnDue, { recurrenceId });
        expect((await readRow())?.nextFireAt).toBeUndefined();
        expect((await readRow())?.occurrenceIds).toHaveLength(1);
      }
    });

    // New tests: no test above ages the project or the last save past 60 days.
    test("a slot pauses the Recurrence once the last visit and the last save are both over 60 days old; Resume clears the reason", async () => {
      const { ctx, project, asUser, task, tickAt, readRow, readTask, get } = await setupScheduled();
      await ctx.t.run((runCtx) => runCtx.db.patch("projects", project._id, { lastOpenedAt: NOW }));
      const taskUpdatedAt = (await readTask())?.updatedAt;

      await tickAt(at("2027-02-02T12:05:00Z")); // 61 days later
      expect(await readRow()).toMatchObject({ paused: true, pauseReason: "inactive", occurrenceIds: [] });
      expect((await readRow())?.nextFireAt).toBeUndefined();
      expect((await readRow())?.lastRun).toBeUndefined();
      expect((await readTask())?.recurrence?.paused).toBe(true);
      expect((await readTask())?.updatedAt).toBe(taskUpdatedAt);
      expect((await get())?.pauseReason).toBe("inactive");

      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, paused: false });
      expect((await readRow())?.pauseReason).toBeUndefined();
      expect((await get())).toMatchObject({ paused: false, pauseReason: null, nextFireAt: at("2027-02-03T12:03:00Z") });

      // No visit at all counts as an old one.
      await ctx.t.run((runCtx) => runCtx.db.patch("projects", project._id, { lastOpenedAt: undefined }));
      await tickAt(at("2027-04-05T12:05:00Z"));
      expect(await readRow()).toMatchObject({ paused: true, pauseReason: "inactive" });
    });

    test("a visit or a save within 60 days keeps the slots running, and slot writes are not a save", async () => {
      const { ctx, project, asUser, task, tickAt, readRow } = await setupScheduled();
      await tickAt(at("2026-12-03T12:05:00Z")); // creates
      await tickAt(at("2026-12-04T12:05:00Z")); // skips, the Occurrence is open
      // convex-test's clock moves a millisecond per call.
      expect((await readRow())?.savedAt).toBeLessThan(NOW + 10);

      // Saved 62 days ago, opened 30 days ago.
      await ctx.t.run((runCtx) => runCtx.db.patch("projects", project._id, { lastOpenedAt: at("2027-01-04T12:00:00Z") }));
      await tickAt(at("2027-02-03T12:05:00Z"));
      expect((await readRow())?.paused).toBe(false);
      expect((await readRow())?.lastRun?.outcome).toBe("skipped");

      // Never opened, saved the day before.
      await ctx.t.run((runCtx) => runCtx.db.patch("projects", project._id, { lastOpenedAt: undefined }));
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, datePrefix: false });
      expect((await readRow())?.savedAt).toBeGreaterThanOrEqual(at("2027-02-03T12:05:00Z"));
      await tickAt(at("2027-02-04T12:05:00Z"));
      expect((await readRow())?.paused).toBe(false);
    });

    test("a full page of 200 schedules the tick again, so every due Recurrence is reached", async () => {
      const { ctx, project, user, task, readRow } = await setupScheduled();
      const base = (await readRow())!;
      await ctx.t.run(async (runCtx) => {
        for (let i = 0; i < 200; i++) {
          // Paused rows only clear their fire time, which keeps 200 spawns cheap.
          await runCtx.db.insert("taskRecurrences", {
            projectId: project._id,
            taskId: task._id,
            rule: base.rule,
            timezone: base.timezone,
            paused: true,
            actingUserId: user._id,
            firstSlotAt: base.firstSlotAt,
            nextFireAt: base.nextFireAt,
            skippedSinceSpawn: 0,
            occurrenceIds: [],
            createdAt: NOW,
            updatedAt: NOW,
          });
        }
      });
      await runTick(ctx, at("2026-12-03T12:05:00Z"));
      const due = await ctx.t.run(async (runCtx) => (await runCtx.db.query("taskRecurrences").collect()).filter((row) => row.nextFireAt !== undefined));
      expect(due.map((row) => row.nextFireAt)).toEqual([at("2026-12-04T12:03:00Z")]);
    });
  });

  // New block: the runNow and schedule blocks above set up no CLI profile or stored composer.
  describe("thread", () => {
    async function setupThread() {
      const base = await setup();
      const { ctx, project, user, asUser, task } = base;
      const profile = await ctx.cliProfile(user._id, project._id, { name: "alice-macbook" });
      const path = profile.paths[0];
      const thread = {
        prompt: { displayContent: "Triage the queue" },
        profileId: profile._id,
        pathId: path.id,
        cliType: "codex" as const,
        cliModel: "gpt-5",
        mode: "plan",
      };
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: weeklyMonday, timezone: "UTC", startThread: true, thread });
      const get = (as = asUser) => as.query(api.tasks.recurrences.core.get, { taskId: task._id });
      const runNow = (as = asUser) => as.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id });
      const threadsOn = (taskId: Id<"tasks">) =>
        ctx.t.run(async (runCtx) => (await runCtx.db.query("cliThreads").collect()).filter((row) => row.associatedTaskId === taskId));
      const firstMessage = (threadId: Id<"cliThreads">) =>
        ctx.t.run(async (runCtx) => (await runCtx.db.query("cliMessages").collect()).find((row) => row.threadId === threadId));
      return { ...base, profile, path, thread, get, runNow, threadsOn, firstMessage };
    }

    test("set stores the composer and get returns it with the profile and path for Runs on", async () => {
      const { ctx, thread, path, get, readRow, readTask, asUser, task } = await setupThread();
      expect(await readRow()).toMatchObject({ startThread: true, thread });
      expect(await get()).toMatchObject({
        startThread: true,
        thread: { ...thread, profileName: "alice-macbook", path: path.path, available: true },
      });
      const save = (checkScript: string | null) => asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, checkScript, authorizedPath: path.path });
      const key = await asUser.mutation(api.apiKeys.core.create, { name: "MCP", expiresAt: Date.now() + 86400000 });
      await ctx.t.run(({ db }) => db.patch("apiKeys", key.id, { kind: "mcp-oauth" }));
      await expect(ctx.t.mutation(api.tasks.recurrences.core.set, { taskId: task._id, apiKey: key.key, checkScript: "true", authorizedPath: path.path })).rejects.toThrow(errors.RECURRENCE_CHECK_APPROVAL);
      await expect(asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, checkScript: "true", authorizedPath: "/other" })).rejects.toThrow(errors.RECURRENCE_CHECK_APPROVAL);
      await expect(save("true\0false")).rejects.toThrow(/Bash/);
      await save("true");
      await ctx.t.mutation(api.tasks.recurrences.core.set, { taskId: task._id, apiKey: key.key, paused: true });
      expect((await readTask())?.recurrence?.hasPrecheck).toBe(true);
      expect(await get()).toMatchObject({ checkScript: "true", checkAuthorized: true });
      await save(null);
      expect((await readTask())?.recurrence?.hasPrecheck).toBeUndefined();
    });

    test("Run now starts a thread on the Occurrence as the Acting user, with the prompt and the overrides", async () => {
      const { ctx, user, profile, path, runNow, threadsOn, firstMessage, get } = await setupThread();

      const result = await runNow();
      if (!result.ok) throw new Error(result.message);
      if ("pending" in result) throw new Error("Expected an immediate Occurrence");

      const [started] = await threadsOn(result.occurrenceId);
      expect(started).toMatchObject({ userId: user._id, profileId: profile._id, pathId: path.id, cliType: "codex" });
      // The model is normalized against the profile's catalog, which this test profile lacks (OS-2569).
      const message = await firstMessage(started._id);
      expect(message).toMatchObject({ cliType: "codex", cliMode: "plan", taskId: result.occurrenceId });
      const chunks = await ctx.t.run(async (runCtx) => (await runCtx.db.query("cliMessageChunks").collect()).filter((row) => row.messageId === message?._id));
      expect(chunks.map((chunk) => chunk.data)).toEqual(["Triage the queue"]);
      // A newer thread a person attached is not the Recurrence's.
      await ctx.t.run((runCtx) =>
        runCtx.db.insert("agentThreadWork", {
          projectId: started.projectId, taskId: result.occurrenceId, threadId: started._id, threadTitle: "Manual", userId: user._id, userName: "A",
          cliType: "codex", status: "failed", source: "manual_attachment", createdAt: Date.now() + 1, updatedAt: Date.now() + 1,
        })
      );
      expect((await get())?.occurrences[0]).toMatchObject({ _id: result.occurrenceId, threadStatus: "pending" });
      expect(started.isBackground).toBeUndefined();
      expect(await get()).toMatchObject({ backgroundThread: false });
    });

    // Not folded into the Run now case: this one runs two Occurrences and groups one.
    test("with Background thread on, the Occurrence's thread and its group stay in Background threads until it is turned off", async () => {
      const { asUser, task, project, profile, path, runNow, threadsOn, get, readRow } = await setupThread();
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, backgroundThread: true });
      expect(await get()).toMatchObject({ backgroundThread: true });

      const result = await runNow();
      if (!result.ok) throw new Error(result.message);
      if ("pending" in result) throw new Error("Expected an immediate Occurrence");
      const [started] = await threadsOn(result.occurrenceId);
      expect(started).toMatchObject({ isBackground: true, recurrenceId: (await readRow())?._id });
      expect((await asUser.query(api.cli.threads.core.get, { threadId: started._id }))?.background).toBe("recurrence");

      // The agent starts a sibling: the new group takes the thread's place in Background threads.
      const { containerId } = await asUser.mutation(api.cli.threads.groups.addThreadToGroup, {
        sourceThreadId: started._id, profileId: profile._id, pathId: path.id, cliType: "codex", content: "Sibling",
      });
      const list = (background: boolean) =>
        asUser.query(api.cli.threads.lists.listByProject, { projectId: project._id, background, paginationOpts: { numItems: 10, cursor: null } });
      expect((await list(false)).page).toEqual([]);
      expect((await list(true)).page.map((row) => [row._id, row.background])).toEqual([[containerId, "recurrence"]]);

      // Turned off, the next Occurrence's thread is a normal one, and the earlier group stays put.
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, backgroundThread: false });
      const next = await runNow();
      if (!next.ok) throw new Error(next.message);
      if ("pending" in next) throw new Error("Expected an immediate Occurrence");
      const [plain] = await threadsOn(next.occurrenceId);
      expect(plain.isBackground).toBeUndefined();
      expect((await list(false)).page.map((row) => row._id)).toEqual([plain._id]);
      expect((await list(true)).page.map((row) => row._id)).toEqual([containerId]);
    });

    test("an empty prompt still starts a thread, and with the switch off none starts and the composer is kept", async () => {
      const { asUser, task, thread, runNow, threadsOn, readRow } = await setupThread();
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, thread: { ...thread, prompt: { displayContent: "" } } });
      const empty = await runNow();
      if (!empty.ok) throw new Error(empty.message);
      if ("pending" in empty) throw new Error("Expected an immediate Occurrence");
      expect(await threadsOn(empty.occurrenceId)).toHaveLength(1);

      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, startThread: false });
      const off = await runNow();
      if (!off.ok) throw new Error(off.message);
      if ("pending" in off) throw new Error("Expected an immediate Occurrence");
      expect(await threadsOn(off.occurrenceId)).toEqual([]);
      expect((await readRow())?.thread?.profileId).toBe(thread.profileId);
    });

    const checks = (ctx: TestContext) => ctx.t.run((runCtx) => runCtx.db.query("cliPrechecks").collect());

    test.each([false, true])("a due slot starts the thread on its Occurrence (checked: %s)", async (checked) => {
      const { ctx, asUser, task, threadsOn, readRow, get, path } = await setupThread();
      const daily = { ...weeklyMonday, unit: "day" as const, time: "12:03" };
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: daily });
      if (checked) {
        const check = { taskId: task._id, checkScript: "exit 0", authorizedPath: path.path, skipReason: "No work" };
        await expect(asUser.mutation(api.tasks.recurrences.core.set, { ...check, checkTimeoutSeconds: 0 })).rejects.toThrow(/timeout/i);
        await asUser.mutation(api.tasks.recurrences.core.set, { ...check, checkTimeoutSeconds: 180 });
        expect((await get())?.checkTimeoutSeconds).toBe(180);
        const recurrenceId = (await readRow())!._id;
        for (const [index, result] of [{ exitCode: 1 }, { error: "Timed out" }, { exitCode: 0 }].entries()) {
          const slotAt = (await readRow())!.nextFireAt!;
          vi.setSystemTime(slotAt + 1000);
          await ctx.t.mutation(internal.tasks.recurrences.core.spawnDue, { recurrenceId });
          await ctx.t.mutation(internal.tasks.recurrences.core.spawnDue, { recurrenceId });
          expect((await readRow())?.occurrenceIds).toEqual([]);
          const queued = await checks(ctx);
          expect(queued).toHaveLength(index + 1);
          const op = queued[index];
          expect(op.checkTimeoutSeconds).toBe(180);
          expect(op.env.CONVOY_SLOT_AT).toBe(new Date(slotAt).toISOString());
          expect(await ctx.t.run((runCtx) => validateRecurrencePrecheck(runCtx, op))).toBe(true);
          await ctx.t.run((runCtx) => finishRecurrencePrecheck(runCtx, op, result));
          await ctx.t.run((runCtx) => finishRecurrencePrecheck(runCtx, op, { exitCode: 0 }));
        }
        expect((await get())?.recentRuns).toMatchObject([
          { outcome: "created", precheck: "passed", occurrenceRefId: expect.any(String) },
          { precheck: "failed", message: "Timed out" },
          { precheck: "skipped", message: "No work", exitCode: 1 },
        ]);
        expect((await readRow())?.occurrenceIds).toHaveLength(1);
      }
      vi.setSystemTime(Date.parse("2026-12-03T12:05:00Z"));
      await ctx.t.mutation(internal.tasks.recurrences.core.spawnDue, { recurrenceId: (await readRow())!._id });
      const [occurrenceId] = (await readRow())?.occurrenceIds ?? [];
      expect(await threadsOn(occurrenceId)).toHaveLength(1);
    });

    test("unlike a due slot, paused manual checks can overlap and finish after a bypass", async () => {
      const { ctx, asUser, task, runNow, get, readRow, path } = await setupThread();
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, checkScript: "true", authorizedPath: path.path, paused: true });
      const pending = await runNow();
      expect(pending).toMatchObject({ ok: true, pending: true, requestId: expect.any(String) });
      await asUser.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id, skipPrecheck: true });
      const [op] = await checks(ctx);
      await ctx.t.run((runCtx) => finishRecurrencePrecheck(runCtx, op, { exitCode: 0 }));
      expect(await get()).toMatchObject({ nextFireAt: null, lastRun: { precheck: "bypassed" }, recentRuns: [{ precheck: "bypassed" }, { precheck: "passed", manual: true }] });
      expect((await readRow())?.occurrenceIds).toHaveLength(2);
      expect(await runNow()).toMatchObject({ pending: true });
      const second = (await checks(ctx))[1];
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, paused: false });
      expect(await ctx.t.run((runCtx) => validateRecurrencePrecheck(runCtx, second))).toBe(false);
      await ctx.t.run((runCtx) => finishRecurrencePrecheck(runCtx, second, { exitCode: 0 }));
      expect((await readRow())?.occurrenceIds).toHaveLength(2);
      expect((await get())?.lastRun).toMatchObject({ precheck: "failed" });
      await runNow();
      const slow = (await checks(ctx)).at(-1)!;
      for (let index = 0; index < 10; index++) {
        await runNow();
        const latest = (await checks(ctx)).at(-1)!;
        await ctx.t.run((runCtx) => finishRecurrencePrecheck(runCtx, latest, { exitCode: 1 }));
      }
      expect((await get())?.recentRuns).toHaveLength(11);
      await ctx.t.run((runCtx) => finishRecurrencePrecheck(runCtx, slow, { exitCode: 2 }));
      expect((await get())?.recentRuns).toHaveLength(10);
      expect((await get())?.recentRuns?.at(-1)).toMatchObject({ exitCode: 2, precheck: "failed" });
      expect((await get())?.lastRun).toMatchObject({ precheck: "skipped", message: "Precheck returned exit 1" });
      for (let index = 0; index < 10; index++) expect(await runNow()).toMatchObject({ pending: true });
      const first = (await checks(ctx)).at(-10)!;
      expect(await runNow()).toMatchObject({ ok: false, message: expect.stringMatching(/pending/i) });
      expect(await ctx.t.run((runCtx) => validateRecurrencePrecheck(runCtx, first))).toBe(true);
      await ctx.t.run((runCtx) => finishRecurrencePrecheck(runCtx, first, { exitCode: 1 }));
      expect((await get())?.recentRuns?.[9].precheck).toBe("skipped");
      expect((await get())?.occurrences).toHaveLength(2);
    });

    test("turning the switch on needs a composer; a member picking their own profile becomes the Acting user, another's is rejected", async () => {
      const { ctx, project, user, asUser, task, thread, readRow, member } = await setupThread();
      const plain = await ctx.task(project._id, user._id, { name: "Plain" });
      await expect(
        asUser.mutation(api.tasks.recurrences.core.set, { taskId: plain._id, rule: weeklyMonday, timezone: "UTC", startThread: true })
      ).rejects.toThrow("Pick your CLI profile and path");

      const asMember = await member("member");
      await expect(asMember.mutation(api.tasks.recurrences.core.set, { taskId: task._id, thread })).rejects.toThrow("your own CLI profiles");
      // Turning it back on would start threads on the Acting user's machine, so only they can without a profile.
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, startThread: false });
      await expect(asMember.mutation(api.tasks.recurrences.core.set, { taskId: task._id, startThread: true })).rejects.toThrow("Pick your CLI profile");
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, startThread: true });
      // Editing the rule keeps the Acting user.
      await asMember.mutation(api.tasks.recurrences.core.set, { taskId: task._id, timezone: "Asia/Tokyo" });
      expect((await readRow())?.actingUserId).toBe(user._id);

      const memberId = asMember.userId;
      const own = await ctx.cliProfile(memberId, project._id);
      await expect(
        asMember.mutation(api.tasks.recurrences.core.set, { taskId: task._id, thread: { ...thread, profileId: own._id, pathId: "nope" } })
      ).rejects.toThrow("That path is not on the CLI profile");
      expect((await readRow())?.actingUserId).toBe(user._id);
      await asMember.mutation(api.tasks.recurrences.core.set, { taskId: task._id, thread: { ...thread, profileId: own._id, pathId: own.paths[0].id } });
      expect(await readRow()).toMatchObject({ actingUserId: memberId, thread: { profileId: own._id } });
    });

    // Extends nothing above: the gone-profile cases need the stored composer.
    test("unlike a gone profile, a deleted Skill refuses launch after the check passes", async () => {
      const { ctx, asUser, task, project, path, thread, runNow, get } = await setupThread();
      const skillId = await asUser.mutation(api.skills.core.createInProject, { projectId: project._id, name: "pdf-tools", content: "# PDF" });
      const prompt = { displayContent: "Use [/pdf-tools](convoy://skill/pdf-tools)", composerDocument: { version: 1 as const, refs: [
        { type: "skill" as const, id: skillId, scope: "skill" as const, key: "pdf-tools", canonicalKey: "skill:pdf-tools", displayLabel: "/pdf-tools" },
      ] } };
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, thread: { ...thread, prompt }, checkScript: "true", authorizedPath: path.path });
      await runNow();
      const [op] = await checks(ctx);
      await asUser.mutation(api.skills.core.deleteSkill, { skillId });
      await ctx.t.run((runCtx) => finishRecurrencePrecheck(runCtx, op, { exitCode: 0 }));
      expect(await get()).toMatchObject({ lastRun: { precheck: "failed", exitCode: 0, message: expect.stringMatching(/skill/i) }, occurrences: [] });
      expect(await childNames(ctx, task._id)).toEqual([]);
    });

    test("a deleted CLI profile or removed path: get warns, Run now fails and flags the chip, a slot skips, and only a Pause saves", async () => {
      const { ctx, asUser, task, profile, get, runNow, readRow, readTask } = await setupThread();
      const daily = { ...weeklyMonday, unit: "day" as const, time: "12:03" };
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: daily, checkScript: "true", authorizedPath: profile.paths[0].path });
      await runNow();
      const [op] = await checks(ctx);
      await ctx.t.run((runCtx) => runCtx.db.patch("cliProfiles", profile._id, { paths: [{ ...profile.paths[0], path: "/other" }] }));
      expect(await ctx.t.run((runCtx) => validateRecurrencePrecheck(runCtx, op))).toBe(false);
      await ctx.t.run((runCtx) => finishRecurrencePrecheck(runCtx, op, { exitCode: 0 }));
      expect(await runNow()).toMatchObject({ ok: false });
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, datePrefix: false });
      await ctx.t.run((runCtx) => runCtx.db.patch("cliProfiles", profile._id, { paths: profile.paths }));
      expect(await get()).toMatchObject({ checkAuthorized: false });
      await ctx.t.run((runCtx) => runCtx.db.patch("cliProfiles", profile._id, { paths: [] }));
      expect((await get())?.thread?.available).toBe(false);
      await ctx.t.run((runCtx) => runCtx.db.patch("cliProfiles", profile._id, { paths: profile.paths, isDeleted: true }));

      expect((await get())?.thread?.available).toBe(false);
      expect(await runNow()).toEqual({ ok: false, message: "The CLI profile is gone. Pick one in Repeat" });
      expect((await readTask())?.recurrence?.needsAttention).toBe(true);

      vi.setSystemTime(Date.parse("2026-12-03T12:05:00Z"));
      await ctx.t.mutation(internal.tasks.recurrences.core.spawnDue, { recurrenceId: (await readRow())!._id });
      expect((await readRow())?.lastRun).toMatchObject({ outcome: "skipped", reason: "unavailable", missing: "cli_profile" });
      expect((await readRow())?.occurrenceIds).toEqual([]);

      // A save that leaves it running needs a profile; a Pause does not, and keeps the chip's warning.
      await expect(asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, timezone: "Asia/Tokyo" })).rejects.toThrow("Pick your CLI profile");
      await expect(asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, startThread: true })).rejects.toThrow("Pick your CLI profile");
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, paused: true });
      expect((await readTask())?.recurrence).toMatchObject({ paused: true, needsAttention: true });
    });

    // Extends nothing above: none stores a prompt with a saved-prompt ref.
    test("a thread start that throws after the checks rolls back the whole spawn, so the slot retries", async () => {
      const { ctx, org, user, asUser, task, thread, readRow } = await setupThread();
      const commandId = await ctx.t.run((runCtx) =>
        runCtx.db.insert("slashCommands", {
          scope: "organization", organizationId: org._id, key: "triage", content: "Triage", autoExpand: false,
          createdBy: user._id, updatedBy: user._id, createdAt: 1, updatedAt: 1, isDeleted: true,
        })
      );
      const ref = { type: "slash-command" as const, id: commandId, scope: "organization" as const, key: "triage", canonicalKey: "org:triage", displayLabel: "/triage" };
      const daily = { ...weeklyMonday, unit: "day" as const, time: "12:03" };
      await asUser.mutation(api.tasks.recurrences.core.set, {
        taskId: task._id,
        rule: daily,
        thread: { ...thread, prompt: { displayContent: "/triage", composerDocument: { version: 1, refs: [ref] } } },
      });
      vi.setSystemTime(Date.parse("2026-12-03T12:05:00Z"));
      await expect(ctx.t.mutation(internal.tasks.recurrences.core.spawnDue, { recurrenceId: (await readRow())!._id })).rejects.toThrow();

      const row = await readRow();
      expect(row?.occurrenceIds).toEqual([]);
      expect(row?.nextFireAt).toBe(Date.parse("2026-12-03T12:03:00Z"));
      const children = await ctx.t.run((runCtx) => runCtx.db.query("tasks").collect());
      expect(children.filter((child) => child.occurrenceOf)).toEqual([]);
    });

    async function delegate(base: Awaited<ReturnType<typeof setupThread>>, name = "Reviewer") {
      const { ctx, project, user, asUser, task } = base;
      const projectAgentId = await ctx.t.run((runCtx) =>
        runCtx.db.insert("projectAgents", {
          projectId: project._id, name, normalizedName: name.toLowerCase(), appearance: { color: "#8b5cf6" },
          createdBy: user._id, updatedBy: user._id, createdAt: 1, updatedAt: 1, isDeleted: false,
        })
      );
      await asUser.mutation(api.tasks.core.update, { id: task._id, delegatedToAgentId: projectAgentId });
      return projectAgentId;
    }

    // The Run now test above pins a plain local thread; this one needs a delegated agent and the worktree workspace.
    test("the thread runs as the task's delegated agent, and New worktree gives each Occurrence its own branch", async () => {
      const base = await setupThread();
      const { ctx, project, asUser, task, thread, path, runNow, threadsOn, get } = base;
      const projectAgentId = await delegate(base);
      expect((await get())?.agentGone).toBe(false);
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, thread: { ...thread, workspace: "worktree" } });

      const first = await runNow();
      const second = await runNow();
      if (!first.ok || !second.ok || "pending" in first || "pending" in second) throw new Error("Run now failed");
      const [a] = await threadsOn(first.occurrenceId);
      const [b] = await threadsOn(second.occurrenceId);
      expect(a).toMatchObject({ projectAgentId, pathId: path.id });
      expect(a.git?.worktree).toMatchObject({ parentPathId: path.id, branch: `feat/${first.refId.toLowerCase()}-weekly-review`, status: "pending" });
      expect(b.git?.worktree?.branch).toBe(`feat/${second.refId.toLowerCase()}-weekly-review`);

      // A worktree needs a repository path to branch from.
      const folder = await ctx.cliProfile(base.user._id, project._id, { paths: [{ id: "f", path: "/code", label: "code" }, { id: "r", path: "/code/api", label: "api", kind: "repo", parentPathId: "f" }] });
      await expect(
        asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, thread: { ...thread, profileId: folder._id, pathId: "f", workspace: "worktree" } })
      ).rejects.toThrow("cannot hold a worktree");

      // A path that stops holding one (a repo found under it) makes the Recurrence unavailable, not late.
      await ctx.t.run((runCtx) => runCtx.db.patch("cliProfiles", base.profile._id, { paths: [path, { id: "sub", path: `${path.path}/api`, label: "api", kind: "repo", parentPathId: path.id }] }));
      expect(await runNow()).toEqual({ ok: false, message: "The path can no longer hold a worktree. Pick another in Repeat" });
      expect((await base.readTask())?.recurrence?.needsAttention).toBe(true);
    });

    // The gone-profile test above breaks the profile; an agent breaks without touching it.
    test("a deleted delegated agent: get flags it, Run now fails and flags the chip, and a slot skips", async () => {
      const base = await setupThread();
      const { ctx, asUser, task, get, runNow, readRow, readTask } = base;
      const projectAgentId = await delegate(base);
      const daily = { ...weeklyMonday, unit: "day" as const, time: "12:03" };
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: daily });
      await ctx.t.run((runCtx) => runCtx.db.patch("projectAgents", projectAgentId, { isDeleted: true }));

      expect((await get())?.agentGone).toBe(true);
      expect(await runNow()).toEqual({ ok: false, message: "The agent is gone. Pick another in Repeat" });
      expect((await readTask())?.recurrence?.needsAttention).toBe(true);
      vi.setSystemTime(Date.parse("2026-12-03T12:05:00Z"));
      await ctx.t.mutation(internal.tasks.recurrences.core.spawnDue, { recurrenceId: (await readRow())!._id });
      expect((await readRow())?.lastRun).toMatchObject({ outcome: "skipped", reason: "unavailable", missing: "agent" });

      // A rule edit or a Pause keeps the flag; a save that picks a deleted agent changes nothing.
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, timezone: "Asia/Tokyo" });
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, paused: true });
      expect((await readTask())?.recurrence).toMatchObject({ paused: true, needsAttention: true });
      await expect(
        asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, paused: false, delegatedToAgentId: projectAgentId })
      ).rejects.toThrow();
      expect((await readRow())?.paused).toBe(true);

      // Picking another agent in the same save delegates the task and clears the flag.
      const other = await delegate(base, "Builder");
      await ctx.t.run((runCtx) => runCtx.db.patch("tasks", task._id, { delegatedToAgentId: projectAgentId }));
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, paused: false, delegatedToAgentId: other });
      expect(await readTask()).toMatchObject({ delegatedToAgentId: other, recurrence: { paused: false } });
      expect((await readTask())?.recurrence?.needsAttention).toBeUndefined();

      // A fix through the Assignee field clears it too.
      await ctx.t.run((runCtx) => runCtx.db.patch("tasks", task._id, { delegatedToAgentId: projectAgentId }));
      expect(await runNow()).toMatchObject({ ok: false });
      await asUser.mutation(api.tasks.core.update, { id: task._id, delegatedToAgentId: other });
      expect((await readTask())?.recurrence?.needsAttention).toBeUndefined();

      // With the switch off nothing runs as the agent, so nothing is missing.
      await ctx.t.run((runCtx) => runCtx.db.patch("tasks", task._id, { delegatedToAgentId: projectAgentId }));
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, startThread: false });
      expect((await get())?.agentGone).toBe(false);
      expect((await runNow()).ok).toBe(true);
    });

    // The Run now test above pins a single thread; a Workflow run needs a workflow and starts no thread of its own.
    test("with a Workflow, the spawn starts a run on the Occurrence with the prompt as its input; cleared, a thread", async () => {
      const base = await setupThread();
      const { ctx, project, user, asUser, task, thread, path, profile, get, runNow, readRow, readTask } = base;
      const workflowId = await asUser.mutation(api.workflows.core.create, {
        projectId: project._id,
        name: "Release Train",
        definition: {
          lanes: [{ laneId: "lane-1", name: "Executor", type: "single", defaults: { cliType: "claude-code" } }],
          stages: [{ stageId: "stage-1", name: "Plan", steps: [{ stepId: "step-1", laneId: "lane-1", action: { type: "prompt", content: { displayContent: "plan it" } } }] }],
        },
      });
      const runsOn = (taskId: Id<"tasks">) =>
        ctx.t.run(async (runCtx) => (await runCtx.db.query("workflowRuns").collect()).filter((run) => run.attachedTaskId === taskId));
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, thread: { ...thread, workspace: "worktree", workflowId } });
      expect(await get()).toMatchObject({ thread: { workflowId, workflow: { name: "Release Train", gone: false } } });

      const result = await runNow();
      if (!result.ok) throw new Error(result.message);
      if ("pending" in result) throw new Error("Expected an immediate Occurrence");
      const [run] = await runsOn(result.occurrenceId);
      expect(run).toMatchObject({
        workflowId,
        startedBy: user._id,
        selection: { profileId: profile._id, workspace: { pathId: path.id, worktree: { parentPathId: path.id, branch: `feat/${result.refId.toLowerCase()}-weekly-review` } } },
      });
      const steps = await ctx.t.run(async (runCtx) => (await runCtx.db.query("workflowRunSteps").collect()).filter((step) => step.runId === run._id));
      expect(steps.map((step) => step.promptOverride)).toEqual([{ displayContent: "Triage the queue" }]);
      // The run's lane threads carry the Occurrence; the spawn starts no thread of its own.
      await ctx.t.mutation(internal.workflows.runs.core.advance, { runId: run._id });
      const threads = await base.threadsOn(result.occurrenceId);
      expect(threads.length).toBeGreaterThan(1);
      expect(threads.every((row) => row.workflowRunId === run._id)).toBe(true);
      // A lane thread is not the Recurrence's thread, so the Occurrences section shows no status for a run.
      expect((await get())?.occurrences[0]).toMatchObject({ _id: result.occurrenceId });
      expect((await get())?.occurrences[0]).not.toHaveProperty("threadStatus");
      // Another member's Run now starts the run as them, in a worktree under their own path.
      const asMember = await base.member("member");
      const own = await ctx.cliProfile(asMember.userId, project._id);
      const theirs = await asMember.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id, profileId: own._id, pathId: own.paths[0].id });
      if (!theirs.ok) throw new Error(theirs.message);
      if ("pending" in theirs) throw new Error("Expected an immediate Occurrence");
      expect((await runsOn(theirs.occurrenceId))[0]).toMatchObject({
        startedBy: asMember.userId,
        selection: { profileId: own._id, workspace: { pathId: own.paths[0].id, worktree: { parentPathId: own.paths[0].id } } },
      });

      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, checkScript: "true", authorizedPath: path.path });
      expect(await runNow()).toMatchObject({ pending: true });
      const [op] = await checks(ctx);
      expect((await readRow())?.occurrenceIds).toHaveLength(2);
      await ctx.t.run((runCtx) => finishRecurrencePrecheck(runCtx, op, { exitCode: 0 }));
      expect(await runsOn((await readRow())!.occurrenceIds.at(-1)!)).toHaveLength(1);
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, checkScript: null });
      // A deleted agent does not block it: the run's lanes bring their own.
      const projectAgentId = await delegate(base);
      await ctx.t.run((runCtx) => runCtx.db.patch("projectAgents", projectAgentId, { isDeleted: true }));
      expect((await get())?.agentGone).toBe(false);

      // Cleared, the Occurrence gets a plain thread again.
      await ctx.t.run((runCtx) => runCtx.db.patch("projectAgents", projectAgentId, { isDeleted: false }));
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, thread });
      const plain = await runNow();
      if (!plain.ok) throw new Error(plain.message);
      if ("pending" in plain) throw new Error("Expected an immediate Occurrence");
      expect(await runsOn(plain.occurrenceId)).toEqual([]);
      expect(await base.threadsOn(plain.occurrenceId)).toHaveLength(1);

      // A draft under edit that the version cut rejects: Run now names why, and the chip is flagged.
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, thread: { ...thread, workflowId } });
      await ctx.t.run(async (runCtx) => {
        const row = await runCtx.db.get("workflows", workflowId);
        await runCtx.db.patch("workflows", workflowId, { dirtySinceLastVersion: true, draftDefinition: { ...row!.draftDefinition, stages: [{ stageId: "s", name: "Empty", steps: [] }] } });
      });
      expect(await runNow()).toEqual({ ok: false, message: "The workflow cannot run: Every stage needs at least one step to run" });
      expect((await readTask())?.recurrence?.needsAttention).toBe(true);
      await ctx.t.run(async (runCtx) => {
        const row = await runCtx.db.get("workflows", workflowId);
        await runCtx.db.patch("workflows", workflowId, { dirtySinceLastVersion: false, draftDefinition: (await runCtx.db.get("workflowVersions", row!.latestVersionId!))!.definition });
      });

      // A deleted workflow: set rejects it, get warns, Run now fails and flags the chip, and a slot skips.
      await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, rule: { ...weeklyMonday, unit: "day", time: "12:03" }, thread: { ...thread, workflowId } });
      await asUser.mutation(api.workflows.core.remove, { workflowId });
      await expect(asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, thread: { ...thread, workflowId } })).rejects.toThrow("Workflow not found");
      expect((await get())?.thread?.workflow).toMatchObject({ gone: true });
      expect(await runNow()).toEqual({ ok: false, message: "The workflow is gone. Pick another in Repeat" });
      expect((await readTask())?.recurrence?.needsAttention).toBe(true);
      await ctx.t.run((runCtx) => runCtx.db.patch("tasks", plain.occurrenceId, { status: "Done" }));
      vi.setSystemTime(Date.parse("2026-12-03T12:05:00Z"));
      await ctx.t.mutation(internal.tasks.recurrences.core.spawnDue, { recurrenceId: (await readRow())!._id });
      expect((await readRow())?.lastRun).toMatchObject({ outcome: "skipped", reason: "unavailable", missing: "workflow" });
    });

    test("taking over from a gone Acting user needs the new one's own profile while the switch is on", async () => {
      const { ctx, project, user, task, thread, readRow, readTask, member } = await setupThread();
      const asMember = await member("member");
      await ctx.t.run(async (runCtx) => {
        for (const row of await runCtx.db.query("projectMembers").collect()) if (row.userId === user._id) await runCtx.db.patch("projectMembers", row._id, { role: "viewer" });
      });

      await expect(asMember.mutation(api.tasks.recurrences.core.set, { taskId: task._id, paused: false })).rejects.toThrow("Pick your CLI profile");

      // Run now on their own profile works while the Acting user is gone, without taking over or clearing the chip's flag.
      const memberId = asMember.userId;
      const own = await ctx.cliProfile(memberId, project._id);
      await ctx.t.run(async (runCtx) => {
        const copy = (await runCtx.db.get("tasks", task._id))!.recurrence!;
        await runCtx.db.patch("tasks", task._id, { recurrence: { ...copy, needsAttention: true } });
      });
      const ran = await asMember.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id, profileId: own._id, pathId: own.paths[0].id });
      expect(ran.ok).toBe(true);
      expect(await readRow()).toMatchObject({ actingUserId: user._id, thread: { profileId: thread.profileId } });
      expect((await readTask())?.recurrence?.needsAttention).toBe(true);

      // Pausing a broken Recurrence needs no profile.
      await asMember.mutation(api.tasks.recurrences.core.set, { taskId: task._id, paused: true });
      expect((await readRow())?.paused).toBe(true);

      await asMember.mutation(api.tasks.recurrences.core.set, { taskId: task._id, thread: { ...thread, profileId: own._id, pathId: own.paths[0].id } });
      expect((await readRow())?.actingUserId).toBe(memberId);
    });

    // The Run now test above pins the Acting user's own thread; this one needs a second member with a profile of their own.
    test("another member's Run now runs this one Occurrence on their own profile, as them, and leaves the Recurrence alone", async () => {
      vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
      try {
        const { ctx, project, user, asUser, task, thread, profile, path, readRow, threadsOn, member } = await setupThread();
        await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, thread: { ...thread, workspace: "worktree" } });
        const before = await readRow();
        const asMember = await member("member");
        const memberId = asMember.userId;
        const own = await ctx.cliProfile(memberId, project._id, { name: "bob-laptop" });
        const runAs = (args: { profileId?: Id<"cliProfiles">; pathId?: string; attributionToken?: string }) =>
          asMember.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id, ...args });

        expect(await runAs({})).toEqual({ ok: false, needsProfile: true, message: "Pick your CLI profile and path to run this occurrence" });
        await expect(runAs({ profileId: profile._id, pathId: path.id })).rejects.toThrow("Pick one of your own CLI profiles in this workspace");
        await expect(runAs({ profileId: own._id, pathId: "nope" })).rejects.toThrow("That path is not on the CLI profile");
        const folder = await ctx.cliProfile(memberId, project._id, { paths: [{ id: "w", path: "/code/x", label: "x", kind: "worktree", parentPathId: "r" }] });
        await expect(runAs({ profileId: folder._id, pathId: "w" })).rejects.toThrow("That directory cannot hold a worktree. Pick a repository");
        expect((await readRow())?.occurrenceIds).toEqual([]);

        const token = (await signThreadContext({ kind: "mcpClient", userId: memberId, issuedAt: NOW }))!;
        const ran = await runAs({ profileId: own._id, pathId: own.paths[0].id, attributionToken: token });
        if (!ran.ok) throw new Error(ran.message);
        if ("pending" in ran) throw new Error("Expected an immediate Occurrence");
        const occurrence = await ctx.t.run((runCtx) => runCtx.db.get("tasks", ran.occurrenceId));
        expect(occurrence).toMatchObject({ createdBy: memberId, createdAttribution: { kind: "mcpClient" } });
        const [started] = await threadsOn(ran.occurrenceId);
        expect(started).toMatchObject({ userId: memberId, profileId: own._id, pathId: own.paths[0].id, cliType: "codex" });
        expect(started.git?.worktree).toMatchObject({ parentPathId: own.paths[0].id, branch: `feat/${ran.refId.toLowerCase()}-weekly-review` });
        // This one Occurrence only: the Acting user, their profile and the schedule stay.
        expect(await readRow()).toMatchObject({ actingUserId: user._id, thread: before?.thread, nextFireAt: before?.nextFireAt });

        // In a thread of their own in this project, its profile and path are the default.
        const own2 = await ctx.cliProfile(memberId, project._id, { name: "bob-desktop" });
        const chat = await ctx.cliThread(memberId, project._id, own2._id, { pathId: own2.paths[0].id });
        const message = await ctx.cliMessage(chat._id, own2._id);
        const threadToken = (await signThreadContext({
          kind: "thread", projectId: project._id, threadId: chat._id, messageId: message._id, cliType: "claude-code", userId: memberId, issuedAt: NOW,
        }))!;
        const fromThread = await runAs({ attributionToken: threadToken });
        if (!fromThread.ok) throw new Error(fromThread.message);
        if ("pending" in fromThread) throw new Error("Expected an immediate Occurrence");
        expect((await threadsOn(fromThread.occurrenceId))[0]).toMatchObject({ userId: memberId, profileId: own2._id, pathId: own2.paths[0].id });

        // The Acting user's Run now is unchanged: a passed profile is not theirs to use and is ignored.
        const mine = await asUser.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id, profileId: own._id, pathId: own.paths[0].id });
        if (!mine.ok) throw new Error(mine.message);
        if ("pending" in mine) throw new Error("Expected an immediate Occurrence");
        expect((await threadsOn(mine.occurrenceId))[0]).toMatchObject({ userId: user._id, profileId: profile._id });
        const target = { profileId: own._id, pathId: own.paths[0].id };
        await asUser.mutation(api.tasks.recurrences.core.set, { taskId: task._id, checkScript: "true", authorizedPath: path.path });
        await expect(asMember.mutation(api.tasks.recurrences.core.set, { taskId: task._id, checkScript: "false" })).rejects.toThrow();
        expect(await asMember.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id, ...target, authorizedScript: "false" })).toMatchObject({ ok: false });
        expect(await checks(ctx)).toHaveLength(0);
        expect(await asMember.mutation(api.tasks.recurrences.core.runNow, { taskId: task._id, ...target, authorizedScript: "true", authorizedPath: own.paths[0].path })).toMatchObject({ pending: true });
        const [op] = await checks(ctx);
        expect(op).toMatchObject(target);
        await ctx.t.run((runCtx) => finishRecurrencePrecheck(runCtx, op, { exitCode: 0 }));
        expect((await threadsOn((await readRow())!.occurrenceIds.at(-1)!))[0]).toMatchObject({ userId: memberId, ...target });
        await asMember.mutation(api.tasks.recurrences.core.set, { taskId: task._id, thread: { ...thread, ...target } });
        expect(await asMember.query(api.tasks.recurrences.core.get, { taskId: task._id })).toMatchObject({ checkAuthorized: false, checkScript: "true" });
        expect(await runAs({})).toMatchObject({ ok: false });
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });
});
