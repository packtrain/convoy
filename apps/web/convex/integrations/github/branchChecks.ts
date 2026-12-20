import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "../../_generated/server";
import { internal } from "../../_generated/api";
import { checksFailedPayloadValidator, commitFields, conditionsPass } from "../../lib/contracts/automations";
import { listActiveAutomationsForTrigger } from "../../automations/lib/automationsRepo";
import { emitEvent } from "../../lib/events";
import { BRANCH_CHECKS_DELAY_MS, BRANCH_CHECKS_LINKS_READ, BRANCH_CHECKS_LISTED_MAX } from "./lib/constants";
import { fetchHeadChecks, githubFetch, isAccessLoss, mintRepositoryToken, repoPath, requireConfig, syncRetryWaitMs } from "./lib/github";
import { getRepositoryById } from "./lib/integrationRepositoriesRepo";
import { getActiveRepositoryLinkForRepository, listActiveRepositoryLinksForRepository } from "./lib/integrationRepositoryLinksRepo";
import { normalizeChecks, record, str, toCheckLines } from "./lib/parsers";
import { syncContextValidator, toSyncContext } from "./lib/validators";

// Checks failed on a branch (docs/specs/automations.md#checks-failed-on-a-branch): a failed check's webhook is only a
// hint, so this reads the branch's head and its checks, then emits `commit.checks_failed` once per commit.

/**
 * A failed check's webhook: one evaluation 45 s out per hinted branch that an active Automation of a linked project
 * matches, so other branches read nothing from GitHub. The run checks the conditions again.
 */
// ponytail: one evaluation per failed check's webhook, and the bus key keeps one run per commit; skip a branch and SHA whose key the bus holds if the reads cost too much.
export const scheduleEvaluations = internalMutation({
  // `headSha` is the commit the webhook named; `projectIds` the linked projects left to read, absent on the first job.
  args: { repositoryId: v.id("integrationRepositories"), branches: v.array(v.string()), headSha: v.string(), projectIds: v.optional(v.array(v.id("projects"))) },
  returns: v.null(),
  handler: async (ctx, { repositoryId, branches, headSha, ...args }) => {
    const projectIds = args.projectIds ?? (await listActiveRepositoryLinksForRepository(ctx, repositoryId, BRANCH_CHECKS_LINKS_READ)).map((link) => link.projectId);
    const [projectId, ...rest] = projectIds;
    if (!projectId) return null;
    // One project a transaction: 200 rules at the byte budget fill half of one.
    const automations = await listActiveAutomationsForTrigger(ctx, projectId, "commit.checks_failed");
    const matches = (branch: string) => automations.some((automation) => conditionsPass(automation.trigger.conditions, commitFields({ repositoryId, branch })));
    for (const branch of branches.filter(matches)) {
      await ctx.scheduler.runAfter(BRANCH_CHECKS_DELAY_MS, internal.integrations.github.branchChecks.evaluate, { repositoryId, branch, headSha });
    }
    const unmatched = branches.filter((branch) => !matches(branch));
    if (unmatched.length && rest.length) {
      await ctx.scheduler.runAfter(0, internal.integrations.github.branchChecks.scheduleEvaluations, { repositoryId, branches: unmatched, headSha, projectIds: rest });
    }
    return null;
  },
});

/** What the read needs: the repository with any active link, for the installation's token. */
export const getEvaluationTarget = internalQuery({
  args: { repositoryId: v.id("integrationRepositories") },
  returns: v.union(v.null(), v.object({ context: syncContextValidator, repositoryLinkId: v.id("integrationRepositoryLinks"), generation: v.number() })),
  handler: async (ctx, { repositoryId }) => {
    const repository = await getRepositoryById(ctx, repositoryId);
    const link = repository ? await getActiveRepositoryLinkForRepository(ctx, repositoryId) : null;
    return repository && link ? { context: toSyncContext(link, repository), repositoryLinkId: link._id, generation: link.generation } : null;
  },
});

/** The branch's head and its failed checks, read from GitHub. A failed read retries with the sync backoff, then gives up. */
export const evaluate = internalAction({
  // `headSha`: the commit a check failed on, which must still be the branch's head.
  args: { repositoryId: v.id("integrationRepositories"), branch: v.string(), headSha: v.string(), attempt: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { attempt = 1, ...args }) => {
    const target = await ctx.runQuery(internal.integrations.github.branchChecks.getEvaluationTarget, { repositoryId: args.repositoryId });
    if (!target) return null;
    let read: { sha: string; failed: { key: string; name: string; url: string | null }[] };
    try {
      const config = requireConfig();
      const token = await mintRepositoryToken(config, target.context.installationId, target.context.providerRepositoryId);
      const branch = record(await githubFetch(`${repoPath(target.context)}/branches/${encodeURIComponent(args.branch)}`, { token }));
      // GitHub answers a renamed branch's read with the new one, which no rule here named.
      if (str(branch.name) !== args.branch) return null;
      // Only the head counts: a failure on an older commit, or a status for another one, is no news.
      const sha = str(record(branch.commit).sha);
      if (sha !== args.headSha) return null;
      const { checkRuns, status } = await fetchHeadChecks(token, target.context, sha);
      const lines = await toCheckLines(normalizeChecks(config.appId, checkRuns, status));
      read = { sha, failed: lines.filter((check) => check.state === "failure") };
    } catch (error) {
      // A deleted branch answers 404 too; the access check finds the repository still there and changes nothing.
      if (isAccessLoss(error)) {
        await ctx.scheduler.runAfter(0, internal.integrations.github.sync.confirmRepositoryAccess, { repositoryLinkId: target.repositoryLinkId, expectedGeneration: target.generation });
        return null;
      }
      const wait = syncRetryWaitMs(attempt, error);
      if (wait !== null) await ctx.scheduler.runAfter(wait, internal.integrations.github.branchChecks.evaluate, { ...args, attempt: attempt + 1 });
      return null;
    }
    if (read.failed.length === 0) return null;
    // A run and a status can share a name: one line each, with a link when either has one.
    const byKey = new Map<string, { name: string; url: string | null }>();
    for (const check of read.failed) byKey.set(check.key, { name: check.name, url: byKey.get(check.key)?.url ?? check.url });
    const unique = [...byKey.values()];
    await ctx.runMutation(internal.integrations.github.branchChecks.emitChecksFailed, {
      repositoryId: args.repositoryId,
      sha: read.sha,
      branch: args.branch,
      checks: unique.slice(0, BRANCH_CHECKS_LISTED_MAX),
      more: Math.max(unique.length - BRANCH_CHECKS_LISTED_MAX, 0),
    });
    return null;
  },
});

/** The bus drops a second event for the same branch and commit while it holds the first, so a later failure starts nothing. */
export const emitChecksFailed = internalMutation({
  args: { repositoryId: v.id("integrationRepositories"), sha: v.string(), ...checksFailedPayloadValidator.fields },
  returns: v.null(),
  handler: async (ctx, { repositoryId, sha, ...payload }) => {
    await emitEvent(ctx, {
      type: "commit.checks_failed",
      subject: { kind: "commit", repositoryId, sha },
      key: `commit.checks_failed:${repositoryId}:${payload.branch}:${sha}`,
      payload,
    });
    return null;
  },
});
