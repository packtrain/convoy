import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";

/** How long a request waits, and how long it and what it shows are kept after the last thing that happened to it. */
export const requestLifetimeMs = 24 * 60 * 60_000;
/** How long after the decision an approved change may still run. */
export const approvalLifetimeMs = 60 * 60_000;
/** The most requests for one and the same change that didn't run yet, so checking all of them stays cheap. */
export const twinLimit = 10;
/** The most open requests one person has in a project, and in a thread, so a loop can't fill their screen. */
export const pendingLimit = 20;

export function getApproval(ctx: QueryCtx, id: Id<"connectorApprovals">) {
  return ctx.db.get("connectorApprovals", id);
}

export function normalizeApprovalId(ctx: QueryCtx, id: string) {
  return ctx.db.normalizeId("connectorApprovals", id);
}

/** A person's requests waiting in a thread, the oldest first. All of them: `create` refuses more. */
export function listThreadPending(ctx: QueryCtx, threadId: Id<"cliThreads">, userId: Id<"users">) {
  return ctx.db
    .query("connectorApprovals")
    .withIndex("by_threadId_and_userId_and_status", (range) => range.eq("threadId", threadId).eq("userId", userId).eq("status", "pending"))
    .take(pendingLimit);
}

export function listPersonPending(ctx: QueryCtx, projectId: Id<"projects">, userId: Id<"users">) {
  return ctx.db
    .query("connectorApprovals")
    .withIndex("by_projectId_and_userId_and_status", (range) => range.eq("projectId", projectId).eq("userId", userId).eq("status", "pending"))
    .take(pendingLimit);
}

type Change = Pick<Doc<"connectorApprovals">, "connectionId" | "digest">;
type Status = Doc<"connectorApprovals">["status"];

function twins(ctx: QueryCtx, { connectionId, digest }: Change, status: Status) {
  return ctx.db
    .query("connectorApprovals")
    .withIndex("by_connectionId_and_digest_and_status_and_changedAt", (range) => range.eq("connectionId", connectionId).eq("digest", digest).eq("status", status))
    .order("desc");
}

/** The requests of the last day for the same change on the connection. All of those that didn't run: `twinLimit` caps them. */
export function listTwins(ctx: QueryCtx, change: Change, status: Exclude<Status, "used">) {
  return twins(ctx, change, status).take(twinLimit);
}

/** The one whose status changed last. */
export function getLatestTwin(ctx: QueryCtx, change: Change, status: Status) {
  return twins(ctx, change, status).first();
}

type Fields = Omit<Doc<"connectorApprovals">, "_id" | "_creationTime">;

export function insertApproval(ctx: MutationCtx, fields: Fields) {
  return ctx.db.insert("connectorApprovals", fields);
}

export function updateApproval(ctx: MutationCtx, id: Id<"connectorApprovals">, fields: Partial<Fields>) {
  return ctx.db.patch("connectorApprovals", id, fields);
}

export async function deleteApproval(ctx: MutationCtx, id: Id<"connectorApprovals">) {
  if (await getApproval(ctx, id)) await ctx.db.delete("connectorApprovals", id);
}

export async function purgeApprovalsBatch(ctx: MutationCtx, projectId: Id<"projects">) {
  const rows = await ctx.db
    .query("connectorApprovals")
    .withIndex("by_projectId_and_userId_and_status", (range) => range.eq("projectId", projectId))
    .take(20);
  for (const row of rows) await ctx.db.delete("connectorApprovals", row._id);
  return rows.length === 20;
}
