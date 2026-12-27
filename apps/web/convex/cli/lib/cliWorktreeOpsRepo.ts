import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { internal } from "../../_generated/api";
import { addOnDemandWork, removeOnDemandWork } from "./onDemandWorkRepo";

type Ctx = QueryCtx | MutationCtx;

export async function getWorktreeOpById(ctx: Ctx, opId: Id<"cliWorktreeOps">): Promise<Doc<"cliWorktreeOps"> | null> {
  return ctx.db.get("cliWorktreeOps", opId);
}

/** Oldest first, all of them unless `limit` says how many. */
export async function listPendingWorktreeOpsByProfile(ctx: Ctx, profileId: Id<"cliProfiles">, limit?: number): Promise<Doc<"cliWorktreeOps">[]> {
  const pending = ctx.db
    .query("cliWorktreeOps")
    .withIndex("by_profile_and_status", (q) => q.eq("profileId", profileId).eq("status", "pending"));
  return limit === undefined ? pending.collect() : pending.take(limit);
}

type WorktreeOpInsert = Omit<Doc<"cliWorktreeOps">, "_id" | "_creationTime">;

export async function insertWorktreeOp(ctx: MutationCtx, op: WorktreeOpInsert): Promise<Id<"cliWorktreeOps">> {
  const opId = await ctx.db.insert("cliWorktreeOps", op);
  await addOnDemandWork(ctx, opId, op.profileId);
  return opId;
}

export async function updateWorktreeOp(
  ctx: MutationCtx,
  opId: Id<"cliWorktreeOps">,
  patch: Partial<Pick<Doc<"cliWorktreeOps">, "status" | "error" | "resultJson" | "storageId">>
): Promise<void> {
  await ctx.db.patch("cliWorktreeOps", opId, { ...patch, updatedAt: Date.now() });
  if (patch.status && patch.status !== "pending") await removeOnDemandWork(ctx, opId);
}

/**
 * Whether a Desktop project's operation still names the folder it was asked for, and a worktree's repository: once the
 * project's folder moved, another checkout may be there. A removal outlives its entry, which its own scan drops.
 */
export function namesCurrentFolder(op: Pick<Doc<"cliWorktreeOps">, "kind" | "pathId" | "path" | "parentPath">, entries: Doc<"cliProfiles">["paths"]): boolean {
  const entry = entries.find(({ id }) => id === op.pathId);
  if (!entry) return op.kind === "remove" && entries.some(({ path }) => path === op.parentPath);
  return entry.path === op.path && (op.parentPath === undefined || entries.find(({ id }) => id === entry.parentPathId)?.path === op.parentPath);
}

const MOVED_OPS_BATCH = 100;

/** Fails a Desktop project's operations that no longer do, a page at a time. `listPending` holds them back meanwhile. */
export async function failMovedWorktreeOps(ctx: MutationCtx, profileId: Id<"cliProfiles">, entries: Doc<"cliProfiles">["paths"], after = 0): Promise<void> {
  const page = await ctx.db
    .query("cliWorktreeOps")
    .withIndex("by_profile_and_status", (q) => q.eq("profileId", profileId).eq("status", "pending").gt("_creationTime", after))
    .take(MOVED_OPS_BATCH);
  for (const op of page) {
    if (!namesCurrentFolder(op, entries)) await updateWorktreeOp(ctx, op._id, { status: "failed", error: "This folder moved or is gone, so nothing was changed. Try again." });
  }
  const last = page.at(MOVED_OPS_BATCH - 1);
  if (last) await ctx.scheduler.runAfter(0, internal.cli.worktreeOps.failMoved, { profileId, after: last._creationTime });
}

export async function deleteWorktreeOp(ctx: MutationCtx, opId: Id<"cliWorktreeOps">): Promise<void> {
  await ctx.db.delete("cliWorktreeOps", opId);
  await removeOnDemandWork(ctx, opId);
}
