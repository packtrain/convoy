import { LexoRank } from "lexorank";
import type { MutationCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { planRankInsert, type RankUpdate } from "@/lib/tasks/rank";
import { ensure } from "../../lib/shared/ensure";
import {
  getFirstChildTaskByRank,
  getLastChildTaskByRank,
  getRootTaskAtRankBoundary,
  getLastActiveTaskInListByRank,
  getFirstActiveRootTaskInList,
  querySiblingsByRank,
  type SiblingGroup,
} from "./tasksRepo";

/** Guard for client-supplied LexoRank strings; throws `errorMessage` when unparsable. */
export function validateRank(rank: string, errorMessage: string): string {
  let parses = true;
  try {
    LexoRank.parse(rank);
  } catch {
    parses = false;
  }
  ensure(parses).isTrue(errorMessage);
  return rank;
}

/** Rank appending after `previousRank`; `LexoRank.middle()` when the group is empty. */
export function appendRank(previousRank: string | undefined): string {
  return previousRank ? LexoRank.parse(previousRank).genNext().toString() : LexoRank.middle().toString();
}

/**
 * LexoRank appending a task to the END of its sibling group: after the parent's last
 * child, or for a root task after the project's last root with the same `isArchived`
 * (so active and archived roots rank independently). `LexoRank.middle()` when empty.
 *
 * Scoped by parent/project, NOT by List — see {@link getAppendRankForList}.
 */
export async function getAppendRankForParent(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  parentId: Id<"tasks"> | null,
  isArchived: boolean
): Promise<string> {
  if (parentId) {
    const lastChild = await getLastChildTaskByRank(ctx, parentId);
    return appendRank(lastChild?.rank);
  }

  const lastRoot = await getRootTaskAtRankBoundary(ctx, projectId, {
    isArchived,
    order: "desc",
  });

  return appendRank(lastRoot?.rank);
}

/** LexoRank putting a task FIRST among a parent's subtasks; `LexoRank.middle()` when it has none. */
export async function getFirstRankForParent(ctx: MutationCtx, parentId: Id<"tasks">): Promise<string> {
  const firstChild = await getFirstChildTaskByRank(ctx, parentId);
  return firstChild ? LexoRank.parse(firstChild.rank).genPrev().toString() : LexoRank.middle().toString();
}

/**
 * LexoRank appending a task to the END of a List, over every active task in it
 * regardless of nesting. `LexoRank.middle()` when the List is empty.
 *
 * Scoped by `listKey`, NOT by parent — see {@link getAppendRankForParent}.
 */
export async function getAppendRankForList(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  listKey: string
): Promise<string> {
  const lastTask = await getLastActiveTaskInListByRank(ctx, projectId, listKey);
  return appendRank(lastTask?.rank);
}

/**
 * Rank of the topmost ROOT task in a List — the upper boundary for prepending.
 * Walks ascending and returns the first root, ignoring subtasks;
 * `LexoRank.middle()` when there are none. Callers typically `genPrev()` from it.
 */
export async function getTopRootRankForList(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  listKey: string
): Promise<string> {
  const topRoot = await getFirstActiveRootTaskInList(ctx, projectId, listKey);
  return topRoot ? topRoot.rank : LexoRank.middle().toString();
}

/** Next to `anchor`, or at the group's edge on that side when `anchor` is null. */
export type InsertPoint = { side: "before" | "after"; anchor: Doc<"tasks"> | null };

/**
 * Ranks for `movedIds` placed at `point` in `group`, duplicate healing included. Reads only
 * the anchor's rank run and the nearest distinct rank on each side, then calls `planRankInsert`.
 */
export async function planGroupInsert(
  ctx: MutationCtx,
  group: SiblingGroup,
  point: InsertPoint,
  movedIds: readonly Id<"tasks">[]
): Promise<RankUpdate<Id<"tasks">>[]> {
  const moved = new Set(movedIds);
  // The root group's index also yields subtasks, so skip those along with the moved tasks.
  const isSibling = (row: Doc<"tasks">) => !moved.has(row._id) && (group.parentId !== null || row.parentId === undefined);
  const firstSibling = async (rows: AsyncIterable<Doc<"tasks">>) => {
    for await (const row of rows) {
      if (isSibling(row)) return row;
    }
    return null;
  };

  const anchor = point.anchor ?? (await firstSibling(querySiblingsByRank(ctx, group).order(point.side === "before" ? "asc" : "desc")));
  if (!anchor) return planRankInsert([], 0, movedIds);

  const run: Doc<"tasks">[] = [];
  for await (const row of querySiblingsByRank(ctx, group, { op: "eq", rank: anchor.rank })) {
    if (isSibling(row)) run.push(row);
  }
  const prev = await firstSibling(querySiblingsByRank(ctx, group, { op: "lt", rank: anchor.rank }).order("desc"));
  const next = await firstSibling(querySiblingsByRank(ctx, group, { op: "gt", rank: anchor.rank }).order("asc"));
  const window = [...(prev ? [prev] : []), ...run, ...(next ? [next] : [])];
  const anchorIndex = window.findIndex((row) => row._id === anchor._id);
  return planRankInsert(window, anchorIndex + (point.side === "after" ? 1 : 0), movedIds);
}
