import type { MutationCtx } from "../../_generated/server";
import type { Id, Doc } from "../../_generated/dataModel";
import { listChildTasks, getTaskById, queryChildTasks } from "./tasksRepo";

export async function getDescendants(
  ctx: MutationCtx,
  taskId: Id<"tasks">
): Promise<Doc<"tasks">[]> {
  const descendants: Doc<"tasks">[] = [];

  const children = await listChildTasks(ctx, taskId);

  for (const child of children) {
    descendants.push(child);
    const childDescendants = await getDescendants(ctx, child._id);
    descendants.push(...childDescendants);
  }

  return descendants;
}

const TREE_BUDGET_METRICS = ["bytesRead", "databaseQueries", "documentsRead"] as const;

/**
 * `getDescendants`, or null when archiving the tree might not fit in what is left of this transaction.
 * The walk may use a quarter of it; patching every row then reads the tree twice more and writes it once.
 */
export async function getDescendantsWithinBudget(ctx: MutationCtx, taskId: Id<"tasks">): Promise<Doc<"tasks">[] | null> {
  const start = await ctx.meta.getTransactionMetrics();
  // A nearly spent transaction has no room left for the root's own patch.
  if (TREE_BUDGET_METRICS.some((key) => start[key].used > start[key].remaining / 3)) return null;
  const isOverBudget = async () => {
    const now = await ctx.meta.getTransactionMetrics();
    return TREE_BUDGET_METRICS.some((key) => now[key].used - start[key].used > start[key].remaining / 4);
  };

  const descendants: Doc<"tasks">[] = [];
  const parentIds = [taskId];
  for (const parentId of parentIds) {
    for await (const child of queryChildTasks(ctx, parentId)) {
      descendants.push(child);
      parentIds.push(child._id);
      if (await isOverBudget()) return null;
    }
    // Again for a parent without children, whose query costs a read too.
    if (await isOverBudget()) return null;
  }
  return descendants;
}

/**
 * Check whether `targetId` is a descendant of `taskId`. Walks UP from target
 * instead of recursively searching DOWN — reduces O(subtree size) queries to
 * O(tree depth) queries (typically 3–5).
 */
export async function isDescendantOf(
  ctx: MutationCtx,
  taskId: Id<"tasks">,
  targetId: Id<"tasks">
): Promise<boolean> {
  let currentId: Id<"tasks"> | undefined = targetId;

  while (currentId) {
    const task: Doc<"tasks"> | null = await getTaskById(ctx, currentId);
    if (!task || task.isDeleted) return false;

    if (task.parentId === taskId) return true;
    currentId = task.parentId;
  }

  return false;
}

/** Top of `task`'s tree; a promoted subtask takes this root's section. */
export async function getRootTask(ctx: MutationCtx, task: Doc<"tasks">): Promise<Doc<"tasks">> {
  let root = task;
  while (root.parentId) {
    const parent = await getTaskById(ctx, root.parentId);
    if (!parent) break;
    root = parent;
  }
  return root;
}

/** IDs above `task`, nearest parent first. */
export async function getAncestorIds(ctx: MutationCtx, task: Doc<"tasks">): Promise<Id<"tasks">[]> {
  const ids: Id<"tasks">[] = [];
  let parentId = task.parentId;
  while (parentId) {
    ids.push(parentId);
    parentId = (await getTaskById(ctx, parentId))?.parentId;
  }
  return ids;
}
