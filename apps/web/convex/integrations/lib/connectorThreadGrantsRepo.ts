import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";

type Grant = Doc<"connectorThreadGrants">;

export function getThreadGrant(ctx: QueryCtx, { threadId, userId, connectionId, operation }: Pick<Grant, "threadId" | "userId" | "connectionId" | "operation">) {
  return ctx.db
    .query("connectorThreadGrants")
    .withIndex("by_threadId_and_userId_and_connectionId_and_operation", (range) => range.eq("threadId", threadId).eq("userId", userId).eq("connectionId", connectionId).eq("operation", operation))
    .unique();
}

export function insertGrant(ctx: MutationCtx, fields: Omit<Grant, "_id" | "_creationTime">) {
  return ctx.db.insert("connectorThreadGrants", fields);
}

export function deleteGrant(ctx: MutationCtx, id: Id<"connectorThreadGrants">) {
  return ctx.db.delete("connectorThreadGrants", id);
}

/** What threads were allowed on a connection, newest first. */
export function connectionGrants(ctx: QueryCtx, connectionId: Id<"connectorConnections">) {
  return ctx.db
    .query("connectorThreadGrants")
    .withIndex("by_connectionId", (range) => range.eq("connectionId", connectionId))
    .order("desc");
}
