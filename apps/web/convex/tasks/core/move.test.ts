/// <reference types="vite/client" />
import { afterEach, describe, expect, test, vi } from "vitest";
import { LexoRank } from "lexorank";
import type { FunctionArgs } from "convex/server";
import { api } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { createTestContext } from "../../../convex-testing";
import { createPersistedTaskListKey } from "../../lib/contracts/taskListKeys";

// Placing tasks (docs/specs/task-lists.md#placing-tasks-os-3050).
describe("move.toPosition", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const ranks = (count: number) => {
    const result: string[] = [];
    let rank = LexoRank.middle();
    for (let i = 0; i < count; i++) {
      result.push(rank.toString());
      rank = rank.genNext();
    }
    return result;
  };

  async function setup() {
    const ctx = createTestContext();
    const setupResult = await ctx.setupProject();
    const { project, user, t } = setupResult;
    const task = (name: string, rank: string, overrides: { parentId?: Id<"tasks">; sectionId?: Id<"taskSections">; isArchived?: boolean } = {}) =>
      ctx.task(project._id, user._id, { name, rank, ...overrides });
    const order = (parentId?: Id<"tasks">) =>
      t.run(async (run) => {
        const rows = await run.db
          .query("tasks")
          .withIndex("by_project_and_isDeleted_and_isArchived_and_parentId_and_rank", (q) =>
            q.eq("projectId", project._id).eq("isDeleted", false).eq("isArchived", false).eq("parentId", parentId)
          )
          .collect();
        return rows.map((row) => row.name);
      });
    const get = (id: Id<"tasks">) => t.run((run) => run.db.get("tasks", id));
    return { ...setupResult, ctx, task, order, get };
  }

  test("places tasks after X in the order given", async () => {
    const { asUser, task, order } = await setup();
    const [r0, r1, r2, r3] = ranks(4);
    const a = await task("A", r0);
    await task("B", r1);
    const c = await task("C", r2);
    const d = await task("D", r3);

    const result = await asUser.mutation(api.tasks.core.move.toPosition, { taskIds: [d._id, c._id], afterTaskId: a._id });

    expect(result).toEqual({ taskIds: [d._id, c._id], parentId: null });
    expect(await order()).toEqual(["A", "D", "C", "B"]);
  });

  test("before a subtask X reparents the tasks under X's parent, clears their section and logs parentChanged", async () => {
    vi.useFakeTimers();
    const { asUser, task, order, get, t, project, user } = await setup();
    const [r0, r1, r2] = ranks(3);
    const sectionId = await t.run((run) =>
      run.db.insert("taskSections", {
        projectId: project._id,
        listKey: createPersistedTaskListKey(project.defaultListId!),
        name: "Now",
        rank: r0,
        createdBy: user._id,
        updatedBy: user._id,
        createdAt: 0,
        updatedAt: 0,
      })
    );
    const parent = await task("Parent", r0);
    await task("First", r0, { parentId: parent._id });
    const x = await task("X", r1, { parentId: parent._id });
    const root = await task("Root", r2, { sectionId });

    await asUser.mutation(api.tasks.core.move.toPosition, { taskIds: [root._id], beforeTaskId: x._id });

    expect(await order(parent._id)).toEqual(["First", "Root", "X"]);
    const moved = await get(root._id);
    expect(moved?.parentId).toBe(parent._id);
    expect(moved?.sectionId).toBeUndefined();

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const logs = await t.run((run) =>
      run.db
        .query("taskActivityLogs")
        .withIndex("by_task_and_createdAt", (q) => q.eq("taskId", root._id))
        .collect()
    );
    expect(logs.filter((log) => log.eventType === "parent_changed")).toHaveLength(1);
  });

  test("after a root X promotes a subtask into X's section", async () => {
    const { asUser, task, order, get, t, project, user } = await setup();
    const [r0, r1] = ranks(2);
    const sectionId = await t.run((run) =>
      run.db.insert("taskSections", {
        projectId: project._id,
        listKey: createPersistedTaskListKey(project.defaultListId!),
        name: "Later",
        rank: r0,
        createdBy: user._id,
        updatedBy: user._id,
        createdAt: 0,
        updatedAt: 0,
      })
    );
    const parent = await task("Parent", r0);
    const child = await task("Child", r0, { parentId: parent._id });
    const x = await task("X", r1, { sectionId });

    await asUser.mutation(api.tasks.core.move.toPosition, { taskIds: [child._id], afterTaskId: x._id });

    expect(await order()).toEqual(["Parent", "X", "Child"]);
    const moved = await get(child._id);
    expect(moved?.parentId).toBeUndefined();
    expect(moved?.sectionId).toBe(sectionId);
  });

  test("first goes to the top of the named group, or of the tasks' current group", async () => {
    const { asUser, task, order } = await setup();
    const [r0, r1, r2] = ranks(3);
    const parent = await task("Parent", r0);
    await task("Child 1", r0, { parentId: parent._id });
    const child2 = await task("Child 2", r1, { parentId: parent._id });
    const loose = await task("Loose", r2);

    await asUser.mutation(api.tasks.core.move.toPosition, { taskIds: [loose._id], parentId: parent._id, afterTaskId: null });
    expect(await order(parent._id)).toEqual(["Loose", "Child 1", "Child 2"]);

    await asUser.mutation(api.tasks.core.move.toPosition, { taskIds: [child2._id], afterTaskId: null });
    expect(await order(parent._id)).toEqual(["Child 2", "Loose", "Child 1"]);
  });

  test("a group alone appends to its end", async () => {
    const { asUser, task, order } = await setup();
    const [r0, r1, r2] = ranks(3);
    const parent = await task("Parent", r0);
    await task("Child", r1, { parentId: parent._id });
    const loose = await task("Loose", r2);
    const other = await task("Other", r0);

    await asUser.mutation(api.tasks.core.move.toPosition, { taskIds: [other._id, loose._id], parentId: parent._id });

    expect(await order(parent._id)).toEqual(["Child", "Other", "Loose"]);
  });

  test("heals a duplicate run at the insert point in the same mutation", async () => {
    const { asUser, task, get } = await setup();
    const [r0, r1, r2, r3] = ranks(4);
    await task("A", r0);
    const b = await task("B", r1);
    const c = await task("C", r1);
    await task("D", r2);
    const moved = await task("Moved", r3);

    await asUser.mutation(api.tasks.core.move.toPosition, { taskIds: [moved._id], afterTaskId: b._id });

    const [bRank, movedRank, cRank] = await Promise.all([b._id, moved._id, c._id].map(async (id) => (await get(id))!.rank));
    expect(r0 < bRank && bRank < movedRank && movedRank < cRank && cRank < r2).toBe(true);
  });

  test("heals and places only within the tasks' List", async () => {
    const { asUser, task, get, project, t } = await setup();
    const [r0, r1] = ranks(2);
    const anchor = await task("Anchor", r0);
    await task("Next", r1);
    const moved = await task("Moved", r1);
    const otherListId = await asUser.mutation(api.tasks.lists.create, { projectId: project._id, name: "Other", ref: "OTHER" });
    // Another List's root at the anchor's rank: a duplicate only across Lists.
    const elsewhere = await task("Elsewhere", r0);
    await t.run((run) => run.db.patch("tasks", elsewhere._id, { listKey: createPersistedTaskListKey(otherListId) }));
    const untouched = (await get(elsewhere._id))!;

    await asUser.mutation(api.tasks.core.move.toPosition, { taskIds: [moved._id], afterTaskId: anchor._id });

    const after = (await get(elsewhere._id))!;
    expect(after.rank).toBe(untouched.rank);
    expect(after.updatedAt).toBe(untouched.updatedAt);
  });

  test("rejects tasks from different Lists, and archived tasks", async () => {
    const { asUser, task, get, project, t } = await setup();
    const [r0, r1] = ranks(2);
    const here = await task("Here", r0);
    const otherListId = await asUser.mutation(api.tasks.lists.create, { projectId: project._id, name: "Other", ref: "OTHER" });
    const elsewhere = await task("Elsewhere", r1);
    await t.run((run) => run.db.patch("tasks", elsewhere._id, { listKey: createPersistedTaskListKey(otherListId) }));
    const archived = await task("Archived", r1, { isArchived: true });
    const archivedSibling = await task("Archived sibling", r0, { isArchived: true });

    for (const parentId of [undefined, null]) {
      await expect(
        asUser.mutation(api.tasks.core.move.toPosition, { taskIds: [here._id, elsewhere._id], afterTaskId: null, ...(parentId === null && { parentId }) })
      ).rejects.toThrow("Tasks must be in the same List");
    }
    expect((await get(here._id))!.rank).toBe(r0);
    await expect(
      asUser.mutation(api.tasks.core.move.toPosition, { taskIds: [archived._id], beforeTaskId: archivedSibling._id })
    ).rejects.toThrow("Unarchive them first");
    await expect(asUser.mutation(api.tasks.core.move.toPosition, { taskIds: [here._id], afterTaskId: archived._id })).rejects.toThrow(
      "Unarchive them first"
    );
  });

  test("rejects bad shapes and targets", async () => {
    const { asUser, task, project } = await setup();
    const [r0, r1] = ranks(2);
    const a = await task("A", r0);
    const b = await task("B", r1);
    const child = await task("Child", r0, { parentId: a._id });
    const otherListId = await asUser.mutation(api.tasks.lists.create, { projectId: project._id, name: "Other", ref: "OTHER" });
    const elsewhere = await task("Elsewhere", r1);
    await asUser.mutation(api.tasks.core.move.toList, { rootIds: [elsewhere._id], listId: otherListId });

    const move = (args: FunctionArgs<typeof api.tasks.core.move.toPosition>) => asUser.mutation(api.tasks.core.move.toPosition, args);

    await expect(move({ taskIds: [b._id] })).rejects.toThrow("Pass a parent or a position");
    await expect(move({ taskIds: [b._id], afterTaskId: a._id, beforeTaskId: a._id })).rejects.toThrow("Pass only one of after or before");
    await expect(move({ taskIds: [b._id], afterTaskId: a._id, parentId: null })).rejects.toThrow("already sets the parent");
    await expect(move({ taskIds: [b._id], afterTaskId: elsewhere._id })).rejects.toThrow("within their own List");
    await expect(move({ taskIds: [a._id], afterTaskId: a._id })).rejects.toThrow("one of the tasks being moved");
    await expect(move({ taskIds: [a._id], afterTaskId: child._id })).rejects.toThrow("one of the tasks being moved");
    await expect(move({ taskIds: [b._id], parentId: b._id })).rejects.toThrow("one of the tasks being moved");
    await expect(move({ taskIds: [a._id, child._id], parentId: null })).rejects.toThrow("Move roots cannot overlap");
    await expect(move({ taskIds: [b._id, child._id], afterTaskId: null })).rejects.toThrow("different groups");
    await expect(move({ taskIds: Array.from({ length: 26 }, () => b._id), parentId: null })).rejects.toThrow("at most 25");
  });

  test("rejects callers without access to the project", async () => {
    const { task, ctx } = await setup();
    const [r0] = ranks(1);
    const a = await task("A", r0);
    const outsider = await ctx.setupProject();

    await expect(outsider.asUser.mutation(api.tasks.core.move.toPosition, { taskIds: [a._id], parentId: null })).rejects.toThrow();
  });
});
