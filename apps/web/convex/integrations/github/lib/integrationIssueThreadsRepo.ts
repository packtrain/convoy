import type { Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../../_generated/server";
import { ISSUE_THREADS_MAX } from "../../../lib/contracts/github";

type Ctx = QueryCtx | MutationCtx;
type IssueThreadRow = Omit<Doc<"integrationIssueThreads">, "_id" | "_creationTime">;

export async function getIssueThreadByThread(ctx: Ctx, threadId: Id<"cliThreads">): Promise<Doc<"integrationIssueThreads"> | null> {
  return ctx.db
    .query("integrationIssueThreads")
    .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
    .unique();
}

/** One issue's thread rows in a project, newest status change first. */
export async function listIssueThreads(ctx: Ctx, projectId: Id<"projects">, ref: string): Promise<Doc<"integrationIssueThreads">[]> {
  return ctx.db
    .query("integrationIssueThreads")
    .withIndex("by_projectId_and_ref_and_updatedAt", (q) => q.eq("projectId", projectId).eq("ref", ref))
    .order("desc")
    .take(ISSUE_THREADS_MAX);
}

export async function putIssueThread(ctx: MutationCtx, existing: Id<"integrationIssueThreads"> | undefined, row: IssueThreadRow): Promise<void> {
  if (existing) await ctx.db.replace("integrationIssueThreads", existing, row);
  else await ctx.db.insert("integrationIssueThreads", row);
}

export async function deleteIssueThread(ctx: MutationCtx, id: Id<"integrationIssueThreads">): Promise<void> {
  await ctx.db.delete("integrationIssueThreads", id);
}
