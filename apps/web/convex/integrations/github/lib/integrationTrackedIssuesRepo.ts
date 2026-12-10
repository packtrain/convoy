import type { Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../../_generated/server";

type Ctx = QueryCtx | MutationCtx;

/** A task tracks a handful of issues (duplicates); Link refuses more, so a delete reads them all. */
export const MAX_TRACKED_PER_TASK = 50;
/** Projects of one organization that track one issue, each with at most one task for it. */
const MAX_TRACKED_PER_ISSUE = 100;

/** The repository identity a Tracked issue keeps, which outlives the repository row. */
export type TrackedRepository = Pick<Doc<"integrationRepositories">, "organizationId" | "provider" | "host" | "providerRepositoryId">;

/** One tenant's Tracked issue rows for one issue, one per project tracking it. */
export async function listTrackedIssuesForIssue(ctx: Ctx, repository: TrackedRepository, number: number): Promise<Doc<"integrationTrackedIssues">[]> {
  const rows = await ctx.db
    .query("integrationTrackedIssues")
    .withIndex("by_organizationId_and_providerRepositoryId_and_number", (q) =>
      q.eq("organizationId", repository.organizationId).eq("providerRepositoryId", repository.providerRepositoryId).eq("number", number)
    )
    .take(MAX_TRACKED_PER_ISSUE);
  return rows.filter((row) => row.provider === repository.provider && row.host === repository.host);
}

export async function getTrackedIssue(
  ctx: Ctx,
  projectId: Id<"projects">,
  repository: TrackedRepository,
  number: number
): Promise<Doc<"integrationTrackedIssues"> | null> {
  return (await listTrackedIssuesForIssue(ctx, repository, number)).find((row) => row.projectId === projectId) ?? null;
}

export async function listTrackedIssuesForTask(ctx: Ctx, taskId: Id<"tasks">): Promise<Doc<"integrationTrackedIssues">[]> {
  return ctx.db
    .query("integrationTrackedIssues")
    .withIndex("by_taskId", (q) => q.eq("taskId", taskId))
    .take(MAX_TRACKED_PER_TASK);
}

export async function insertTrackedIssue(ctx: MutationCtx, fields: Omit<Doc<"integrationTrackedIssues">, "_id" | "_creationTime" | "createdAt">): Promise<void> {
  await ctx.db.insert("integrationTrackedIssues", { ...fields, createdAt: Date.now() });
}

export async function deleteTrackedIssue(ctx: MutationCtx, id: Id<"integrationTrackedIssues">): Promise<void> {
  await ctx.db.delete("integrationTrackedIssues", id);
}
