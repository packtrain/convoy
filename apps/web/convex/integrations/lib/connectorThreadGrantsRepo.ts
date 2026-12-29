import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";

type Grant = Doc<"connectorThreadGrants">;

/** What a person allowed in a thread, one for each tool. More than 100 still count, and only don't show. */
export function listThreadGrants(ctx: QueryCtx, threadId: Id<"cliThreads">, userId: Id<"users">) {
  return ctx.db
    .query("connectorThreadGrants")
    .withIndex("by_threadId_and_userId_and_connectionId_and_operation", (range) => range.eq("threadId", threadId).eq("userId", userId))
    .take(100);
}

export function getThreadGrant(ctx: QueryCtx, { threadId, userId, connectionId, operation }: Pick<Grant, "threadId" | "userId" | "connectionId" | "operation">) {
  return ctx.db
    .query("connectorThreadGrants")
    .withIndex("by_threadId_and_userId_and_connectionId_and_operation", (range) => range.eq("threadId", threadId).eq("userId", userId).eq("connectionId", connectionId).eq("operation", operation))
    .unique();
}

export function getGrant(ctx: QueryCtx, id: Id<"connectorThreadGrants">) {
  return ctx.db.get("connectorThreadGrants", id);
}

export function insertGrant(ctx: MutationCtx, fields: Omit<Grant, "_id" | "_creationTime">) {
  return ctx.db.insert("connectorThreadGrants", fields);
}

export function deleteGrant(ctx: MutationCtx, id: Id<"connectorThreadGrants">) {
  return ctx.db.delete("connectorThreadGrants", id);
}

// ponytail: reads every grant on the connection, so tens of thousands near a transaction's limit; count generations on the connection then.
/** Ends what threads were allowed on a connection: every tool, or the ones that aren't in `kept`. In the caller's transaction, so none comes back with its tool. */
export async function endGrants(ctx: MutationCtx, connectionId: Id<"connectorConnections">, kept: string[] = []) {
  const grants = await ctx.db
    .query("connectorThreadGrants")
    .withIndex("by_connectionId", (range) => range.eq("connectionId", connectionId))
    .collect();
  for (const { _id, operation } of grants) if (!kept.includes(operation)) await deleteGrant(ctx, _id);
}
