import type { Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../../_generated/server";
import { LINKED_ISSUES_MAX, LINKED_PULL_REQUESTS_MAX } from "../../../lib/contracts/github";

type Ctx = QueryCtx | MutationCtx;

/** The issues a PR is linked to; a link refuses past `LINKED_ISSUES_MAX`, so this reads them all. */
export async function listLinksForPullRequest(
  ctx: Ctx,
  repositoryId: Id<"integrationRepositories">,
  pullRequestNumber: number
): Promise<Doc<"integrationIssuePullRequests">[]> {
  return ctx.db
    .query("integrationIssuePullRequests")
    .withIndex("by_repositoryId_and_pullRequestNumber", (q) => q.eq("repositoryId", repositoryId).eq("pullRequestNumber", pullRequestNumber))
    .take(LINKED_ISSUES_MAX);
}

/** The PRs linked to an issue; a link refuses past `LINKED_PULL_REQUESTS_MAX`, so this reads them all. */
export async function listLinksForIssue(ctx: Ctx, repositoryId: Id<"integrationRepositories">, issueNumber: number): Promise<Doc<"integrationIssuePullRequests">[]> {
  return ctx.db
    .query("integrationIssuePullRequests")
    .withIndex("by_repositoryId_and_issueNumber", (q) => q.eq("repositoryId", repositoryId).eq("issueNumber", issueNumber))
    .take(LINKED_PULL_REQUESTS_MAX);
}

export async function insertIssuePullRequest(
  ctx: MutationCtx,
  repositoryId: Id<"integrationRepositories">,
  pullRequestNumber: number,
  issueNumber: number
): Promise<void> {
  await ctx.db.insert("integrationIssuePullRequests", { repositoryId, pullRequestNumber, issueNumber });
}

/** An issue row's links go with it, so a row stored again starts with none. */
export async function deleteLinksForIssue(ctx: MutationCtx, repositoryId: Id<"integrationRepositories">, issueNumber: number): Promise<void> {
  for (const row of await listLinksForIssue(ctx, repositoryId, issueNumber)) await ctx.db.delete("integrationIssuePullRequests", row._id);
}
