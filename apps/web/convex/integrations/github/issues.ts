import { v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { query } from "../../_generated/server";
import { paginateOpenIssues } from "./lib/integrationIssuesRepo";
import { getReadableRepositoryLinks } from "./lib/permissions";
import { issueSummaryValidator, toIssueSummary } from "./lib/validators";

// Stored issue reads (docs/specs/github-issues.md). Every read needs project membership and the project's own active link.

/** The project's open issues across its connected repositories, or one of them when `repositoryId` is set; newest updated first. */
export const list = query({
  args: {
    projectId: v.id("projects"),
    /** From a URL, so any string; only the project's own connected repositories match. */
    repositoryId: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(issueSummaryValidator),
  handler: async (ctx, { projectId, repositoryId, paginationOpts }) => {
    const links = (await getReadableRepositoryLinks(ctx, projectId)) ?? [];
    const repositoryIds = links.map((link) => link.repositoryId).filter((id) => repositoryId === undefined || id === repositoryId);
    const result = await paginateOpenIssues(ctx, repositoryIds, paginationOpts);
    return { ...result, page: result.page.map(toIssueSummary) };
  },
});
