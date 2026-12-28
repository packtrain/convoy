import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { ChangeHistory } from "./validators";

/** How long a request waits, and how long it and what it shows are kept after the last thing that happened to it. */
export const requestLifetimeMs = 24 * 60 * 60_000;
/** How long after the decision an approved change may still run. */
export const approvalLifetimeMs = 60 * 60_000;
/** The most requests for one and the same change in a day, whatever came of them. `create` refuses more, so a history is always whole. */
export const changeLimit = 10;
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

type Row = Doc<"connectorApprovals">;
type Change = Pick<Row, "connectionId" | "digest"> & Partial<Pick<Row, "_id">>;

/** Every request of the last day for the same change on the connection. */
export function listSameChange(ctx: QueryCtx, { connectionId, digest }: Change) {
  return ctx.db
    .query("connectorApprovals")
    .withIndex("by_connectionId_and_digest", (range) => range.eq("connectionId", connectionId).eq("digest", digest))
    .take(changeLimit);
}

/** What a request adds to the history of its change. Null while it didn't run, and when it was refused before it was sent. */
function toOutcome({ status, outcome = "uncertain" }: Row): ChangeHistory["entries"][number]["outcome"] | null {
  if (status === "declined") return "declined";
  return status !== "used" || outcome === "credential" || outcome === "denied" ? null : outcome;
}

/**
 * What already happened to the same change: every run that may have done something, and the last decline, the newest first.
 * The only place that says so (docs/specs/connectors.md#the-history-of-a-change). `revision` covers every decline, so two in the same millisecond differ too.
 */
export async function getHistory(ctx: QueryCtx, change: Change): Promise<ChangeHistory> {
  const found = (await listSameChange(ctx, change)).flatMap((row) => {
    const outcome = row._id === change._id ? null : toOutcome(row);
    return outcome ? [{ id: row._id, at: row.changedAt ?? row._creationTime, outcome }] : [];
  });
  found.sort((a, b) => b.at - a.at);
  const declined = found.find((entry) => entry.outcome === "declined");
  const kept = found.filter((entry) => entry.outcome !== "declined" || entry === declined);
  return { revision: found.map(({ id, outcome }) => `${id}:${outcome}`).join(), entries: kept.map(({ at, outcome }) => ({ at, outcome })) };
}

type Fields = Omit<Row, "_id" | "_creationTime">;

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
