import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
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

export async function deleteWorktreeOp(ctx: MutationCtx, opId: Id<"cliWorktreeOps">): Promise<void> {
  await ctx.db.delete("cliWorktreeOps", opId);
  await removeOnDemandWork(ctx, opId);
}
