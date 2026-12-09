import type { Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../../_generated/server";
import type { PaginationOptions, PaginationResult } from "convex/server";
import { mergedStream, stream } from "convex-helpers/server/stream";
import schema from "../../../schema";
import type { NormalizedIssue } from "../../../lib/contracts/github";

type Ctx = QueryCtx | MutationCtx;

export async function getIssueByNumber(
  ctx: Ctx,
  repositoryId: Id<"integrationRepositories">,
  number: number
): Promise<Doc<"integrationIssues"> | null> {
  return ctx.db
    .query("integrationIssues")
    .withIndex("by_repositoryId_and_number", (q) => q.eq("repositoryId", repositoryId).eq("number", number))
    .unique();
}

/** Open issues of several repositories, newest updated first, merged in index order. */
export async function paginateOpenIssues(
  ctx: Ctx,
  repositoryIds: Id<"integrationRepositories">[],
  paginationOpts: PaginationOptions
): Promise<PaginationResult<Doc<"integrationIssues">>> {
  if (repositoryIds.length === 0) return { page: [], isDone: true, continueCursor: "" };
  const streams = repositoryIds.map((repositoryId) =>
    stream(ctx.db, schema)
      .query("integrationIssues")
      .withIndex("by_repositoryId_and_state_and_providerUpdatedAt", (q) => q.eq("repositoryId", repositoryId).eq("state", "open"))
      .order("desc")
  );
  return mergedStream(streams, ["providerUpdatedAt"]).paginate(paginationOpts);
}

function isUnchanged(existing: Doc<"integrationIssues">, incoming: NormalizedIssue): boolean {
  return (Object.keys(incoming) as (keyof NormalizedIssue)[]).every((key) => JSON.stringify(existing[key]) === JSON.stringify(incoming[key]));
}

/**
 * One row per repository and number. Older provider timestamps never
 * overwrite newer ones, and unchanged rows are not written. Closed issues
 * update stored rows but are never added: closed history is not stored yet.
 */
export async function upsertIssue(ctx: MutationCtx, repositoryId: Id<"integrationRepositories">, incoming: NormalizedIssue): Promise<void> {
  const existing = await getIssueByNumber(ctx, repositoryId, incoming.number);
  if (!existing) {
    if (incoming.state === "open") await ctx.db.insert("integrationIssues", { repositoryId, ...incoming, syncedAt: Date.now() });
    return;
  }
  if (incoming.providerUpdatedAt < existing.providerUpdatedAt || isUnchanged(existing, incoming)) return;
  await ctx.db.patch("integrationIssues", existing._id, { ...incoming, syncedAt: Date.now() });
}

export async function deleteIssue(ctx: MutationCtx, repositoryId: Id<"integrationRepositories">, number: number): Promise<void> {
  const existing = await getIssueByNumber(ctx, repositoryId, number);
  if (existing) await ctx.db.delete("integrationIssues", existing._id);
}

/** Deletes up to `limit` of the repository's issues; returns how many were deleted. */
export async function deleteIssuesBatch(ctx: MutationCtx, repositoryId: Id<"integrationRepositories">, limit: number): Promise<number> {
  const rows = await ctx.db
    .query("integrationIssues")
    .withIndex("by_repositoryId_and_number", (q) => q.eq("repositoryId", repositoryId))
    .take(limit);
  for (const row of rows) await ctx.db.delete("integrationIssues", row._id);
  return rows.length;
}
