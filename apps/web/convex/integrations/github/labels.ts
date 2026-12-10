import { ConvexError, v } from "convex/values";
import { action } from "../../_generated/server";
import { normalizedIssueValidator, type NormalizedIssue } from "../../lib/contracts/github";
import { errors } from "./errors";
import { writeAs } from "./accounts";
import { fetchLabels, githubFetch } from "./lib/github";
import { list as asList, normalizeLabel } from "./lib/parsers";
import { readLive } from "./pullRequests";

// Issue labels (docs/specs/github-issues.md#reader): read with the repository token, written as the member's Linked GitHub account (ADR 0012).

type Label = NormalizedIssue["labels"][number];
const target = { projectId: v.id("projects"), repositoryId: v.string(), number: v.number() };
const labelsValidator = normalizedIssueValidator.fields.labels;

/** Every label the issue's repository has, for the picker. */
export const list = action({
  args: target,
  returns: labelsValidator,
  handler: async (ctx, args): Promise<Label[]> =>
    (await readLive(ctx, { ...args, kind: "issue" }, async (token, context) => (await fetchLabels(token, context)).map(normalizeLabel), errors.ISSUE_NOT_FOUND))
      .result,
});

/** Adds or removes one label, leaving the others; returns the issue's labels after. */
export const update = action({
  args: { ...target, name: v.string(), applied: v.boolean() },
  returns: labelsValidator,
  handler: async (ctx, { name, applied, ...args }): Promise<Label[]> =>
    writeAs(
      ctx,
      args,
      async (token, repository) => {
        const path = `${repository}/issues/${args.number}/labels`;
        const answer = applied
          ? await githubFetch(path, { token }, { method: "POST", body: { labels: [name] } })
          : await githubFetch(`${path}/${encodeURIComponent(name)}`, { token }, { method: "DELETE" });
        const labels = asList(answer).map(normalizeLabel);
        if (labels.some((label) => label.name === name) !== applied) throw new ConvexError(errors.PULL_REQUEST_WRITE_REFUSED);
        return labels;
      },
      { refused: errors.PULL_REQUEST_WRITE_REFUSED, refresh: true, kind: "issue", store: (labels) => ({ labels }) }
    ),
});
