import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";

export function getPrecheck(ctx: QueryCtx, opId: Id<"cliPrechecks">) {
  return ctx.db.get("cliPrechecks", opId);
}

export function findPrecheck(ctx: QueryCtx, source: Doc<"cliPrechecks">["source"]) {
  return ctx.db.query("cliPrechecks").withIndex("by_source", (query) => query.eq("source", source)).unique();
}

export function listPendingPrechecks(ctx: QueryCtx, profileId: Id<"cliProfiles">) {
  return ctx.db.query("cliPrechecks")
    .withIndex("by_profile_and_session", (query) => query.eq("profileId", profileId).eq("sessionId", undefined))
    .take(32);
}

export function insertPrecheck(ctx: MutationCtx, op: Omit<Doc<"cliPrechecks">, "_id" | "_creationTime">) {
  return ctx.db.insert("cliPrechecks", op);
}

export function claimPrecheck(ctx: MutationCtx, opId: Id<"cliPrechecks">, sessionId: Id<"cliSessions">, expiresAt: number) {
  return ctx.db.patch("cliPrechecks", opId, { sessionId, expiresAt });
}

export function deletePrecheck(ctx: MutationCtx, opId: Id<"cliPrechecks">) {
  return ctx.db.delete("cliPrechecks", opId);
}

export function awaitIssueRead(ctx: MutationCtx, opId: Id<"cliPrechecks">, expiresAt: number) {
  return ctx.db.patch("cliPrechecks", opId, { awaitingIssue: true, expiresAt });
}
