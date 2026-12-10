import type { Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../../_generated/server";
import type { PaginationOptions, PaginationResult } from "convex/server";
import { mergedStream, stream } from "convex-helpers/server/stream";
import schema from "../../../schema";
import type { IssueState, NormalizedIssue } from "../../../lib/contracts/github";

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

/** One tab of several repositories' issues, newest updated first, merged in index order (one stream per repository and state). */
export async function paginateIssues(
  ctx: Ctx,
  repositoryIds: Id<"integrationRepositories">[],
  /** `updatedSince`: only rows updated at or after this (closed history's coverage). */
  { tab, updatedSince }: { tab: "open" | "closed"; updatedSince?: number },
  paginationOpts: PaginationOptions
): Promise<PaginationResult<Doc<"integrationIssues">>> {
  if (repositoryIds.length === 0) return { page: [], isDone: true, continueCursor: "" };
  const states: IssueState[] = tab === "open" ? ["open"] : ["completed", "not_planned"];
  const streams = repositoryIds.flatMap((repositoryId) =>
    states.map((state) =>
      stream(ctx.db, schema)
        .query("integrationIssues")
        .withIndex("by_repositoryId_and_state_and_providerUpdatedAt", (q) => {
          const scoped = q.eq("repositoryId", repositoryId).eq("state", state);
          return updatedSince === undefined ? scoped : scoped.gte("providerUpdatedAt", updatedSince);
        })
        .order("desc")
    )
  );
  return mergedStream(streams, ["providerUpdatedAt"]).paginate(paginationOpts);
}

export async function listIssuesAfterNumber(
  ctx: Ctx,
  repositoryId: Id<"integrationRepositories">,
  after: number,
  limit: number
): Promise<Doc<"integrationIssues">[]> {
  return ctx.db
    .query("integrationIssues")
    .withIndex("by_repositoryId_and_number", (q) => q.eq("repositoryId", repositoryId).gt("number", after))
    .take(limit);
}

function isUnchanged(existing: Doc<"integrationIssues">, incoming: NormalizedIssue): boolean {
  return (Object.keys(incoming) as (keyof NormalizedIssue)[]).every((key) => JSON.stringify(existing[key]) === JSON.stringify(incoming[key]));
}

/**
 * One row per repository and number. Older provider timestamps never
 * overwrite newer ones, and unchanged rows are not written. Closed issues
 * update stored rows, and are added only with `insertClosed` (once closed history started).
 */
export async function upsertIssue(
  ctx: MutationCtx,
  repositoryId: Id<"integrationRepositories">,
  incoming: NormalizedIssue,
  { insertClosed }: { insertClosed: boolean }
): Promise<{ written: false } | { written: true; previousState: IssueState | null }> {
  const existing = await getIssueByNumber(ctx, repositoryId, incoming.number);
  if (!existing) {
    if (incoming.state !== "open" && !insertClosed) return { written: false };
    await ctx.db.insert("integrationIssues", { repositoryId, ...incoming, syncedAt: Date.now() });
    return { written: true, previousState: null };
  }
  if (incoming.providerUpdatedAt < existing.providerUpdatedAt || isUnchanged(existing, incoming)) return { written: false };
  await ctx.db.patch("integrationIssues", existing._id, { ...incoming, syncedAt: Date.now() });
  return { written: true, previousState: existing.state };
}

/** Returns the deleted row's state, or null when none was stored. */
export async function deleteIssue(ctx: MutationCtx, repositoryId: Id<"integrationRepositories">, number: number): Promise<IssueState | null> {
  const existing = await getIssueByNumber(ctx, repositoryId, number);
  if (!existing) return null;
  await ctx.db.delete("integrationIssues", existing._id);
  return existing.state;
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
