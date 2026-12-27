import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { addOnDemandWork, removeOnDemandWork } from "./onDemandWorkRepo";

export function getPrecheck(ctx: QueryCtx, opId: Id<"cliPrechecks">) {
  return ctx.db.get("cliPrechecks", opId);
}

export function findPrecheck(ctx: QueryCtx, source: Doc<"cliPrechecks">["source"]) {
  return ctx.db.query("cliPrechecks").withIndex("by_source", (query) => query.eq("source", source)).unique();
}

export function listPendingPrechecks(ctx: QueryCtx, profileId: Id<"cliProfiles">, limit = 32) {
  return ctx.db.query("cliPrechecks")
    .withIndex("by_profile_and_session", (query) => query.eq("profileId", profileId).eq("sessionId", undefined))
    .take(limit);
}

export async function insertPrecheck(ctx: MutationCtx, op: Omit<Doc<"cliPrechecks">, "_id" | "_creationTime">) {
  const opId = await ctx.db.insert("cliPrechecks", op);
  await addOnDemandWork(ctx, opId, op.profileId);
  return opId;
}

export async function claimPrecheck(ctx: MutationCtx, opId: Id<"cliPrechecks">, sessionId: Id<"cliSessions">, expiresAt: number) {
  await ctx.db.patch("cliPrechecks", opId, { sessionId, expiresAt });
  await removeOnDemandWork(ctx, opId);
}

/** Still unclaimed, so its work row stays. */
export function extendPrecheck(ctx: MutationCtx, opId: Id<"cliPrechecks">, expiresAt: number) {
  return ctx.db.patch("cliPrechecks", opId, { expiresAt });
}

export async function deletePrecheck(ctx: MutationCtx, opId: Id<"cliPrechecks">) {
  await ctx.db.delete("cliPrechecks", opId);
  await removeOnDemandWork(ctx, opId);
}

export function awaitIssueRead(ctx: MutationCtx, opId: Id<"cliPrechecks">, expiresAt: number) {
  return ctx.db.patch("cliPrechecks", opId, { awaitingIssue: true, expiresAt });
}
