import { v, type Infer } from "convex/values";
import { internalAction, internalMutation, internalQuery, mutation, type QueryCtx } from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { MERGE_STATUS_LEASE_MS, MERGE_STATUS_REQUEST_MAX, mergeStatusValidator } from "../../lib/contracts/github";
import { GithubError, githubGraphqlPartial, mintRepositoryToken, requireConfig } from "./lib/github";
import { normalizeMergeStatusNode, record } from "./lib/parsers";
import { getPullRequestById, patchPullRequestMergeStatus } from "./lib/integrationPullRequestsRepo";
import { getRepositoryById, updateRepositorySync } from "./lib/integrationRepositoriesRepo";
import { getActiveRepositoryLinkForRepository } from "./lib/integrationRepositoryLinksRepo";
import { getReadableRepositoryLinks } from "./lib/permissions";
import { toPullRequestSummary } from "./lib/validators";

// The sidebar's merge status: batched GraphQL reads for visible open rows (docs/specs/github-integration.md#merge-status-in-the-sidebar).

/** PRs per GraphQL request. */
const BATCH_SIZE = 50;
/** Missed pushes one read repairs per repository; reconciliation catches the rest. */
const REPAIRS_PER_REPOSITORY = 3;
/** The wait after a rate limit that names none (GraphQL's own answers 200, without headers). */
const RATE_LIMIT_WAIT_MS = 60_000;

const isDue = (row: Doc<"integrationPullRequests">, now: number) => {
  const dueAt = toPullRequestSummary(row).mergeStatusDueAt;
  const leased = (row.mergeStatusRequestedAt ?? 0) > (row.mergeStatus?.checkedAt ?? 0) && now - row.mergeStatusRequestedAt! < MERGE_STATUS_LEASE_MS;
  return dueAt !== undefined && dueAt <= now && !leased;
};

/** The browser's visible open rows whose merge status is missing or expired; rows another viewer just asked for are skipped. */
export const request = mutation({
  args: { projectId: v.id("projects"), pullRequestIds: v.array(v.id("integrationPullRequests")) },
  returns: v.null(),
  handler: async (ctx, { projectId, pullRequestIds }) => {
    const readable = new Set(((await getReadableRepositoryLinks(ctx, projectId)) ?? []).map((link) => link.repositoryId));
    const lookup = repositoryLookup(ctx);
    const now = Date.now();
    const ids = [];
    for (const id of new Set(pullRequestIds.slice(0, MERGE_STATUS_REQUEST_MAX))) {
      const row = await getPullRequestById(ctx, id);
      if (!row || !readable.has(row.repositoryId) || !isDue(row, now)) continue;
      // A rate limit holds the repository's every row, whatever its revision.
      if (((await lookup(row.repositoryId)).repository?.mergeStatusNotBefore ?? 0) > now) continue;
      await patchPullRequestMergeStatus(ctx, id, { mergeStatusRequestedAt: now });
      ids.push(id);
    }
    // The claim is the request time: only the newest claim on a row may read or store it.
    if (ids.length) await ctx.scheduler.runAfter(0, internal.integrations.github.mergeStatuses.fetch, { ids, claimedAt: now });
    return null;
  },
});

/** Each repository's row and active link, read once per transaction. */
function repositoryLookup(ctx: QueryCtx) {
  const cache = new Map<Id<"integrationRepositories">, Promise<{ repository: Doc<"integrationRepositories"> | null; link: Doc<"integrationRepositoryLinks"> | null }>>();
  return (repositoryId: Id<"integrationRepositories">) => {
    if (!cache.has(repositoryId)) {
      cache.set(
        repositoryId,
        (async () => ({ repository: await getRepositoryById(ctx, repositoryId), link: await getActiveRepositoryLinkForRepository(ctx, repositoryId) }))()
      );
    }
    return cache.get(repositoryId)!;
  };
}

const targetValidator = v.object({
  id: v.id("integrationPullRequests"),
  number: v.number(),
  headSha: v.string(),
  baseSha: v.string(),
  owner: v.string(),
  name: v.string(),
  repositoryLinkId: v.id("integrationRepositoryLinks"),
  generation: v.number(),
  installationId: v.number(),
  providerRepositoryId: v.number(),
});
type Target = Infer<typeof targetValidator>;

/** The open rows this claim still holds, behind an active link, with what a read needs. */
export const getTargets = internalQuery({
  args: { ids: v.array(v.id("integrationPullRequests")), claimedAt: v.number() },
  returns: v.array(targetValidator),
  handler: async (ctx, { ids, claimedAt }) => {
    const lookup = repositoryLookup(ctx);
    const targets: Target[] = [];
    for (const id of ids) {
      const row = await getPullRequestById(ctx, id);
      if (row?.state !== "open" || row.mergeStatusRequestedAt !== claimedAt) continue;
      const { repository, link } = await lookup(row.repositoryId);
      if (!repository || !link) continue;
      targets.push({
        id,
        number: row.number,
        headSha: row.headSha,
        baseSha: row.baseSha,
        owner: repository.owner,
        name: repository.name,
        repositoryLinkId: link._id,
        generation: link.generation,
        installationId: link.github.installationId,
        providerRepositoryId: repository.providerRepositoryId,
      });
    }
    return targets;
  },
});

const answerValidator = mergeStatusValidator.pick("mergeable", "mergeBlock", "checks", "review").extend({ headSha: v.string(), draft: v.boolean() });

const resultValidator = v.object({
  id: v.id("integrationPullRequests"),
  repositoryLinkId: v.id("integrationRepositoryLinks"),
  generation: v.number(),
  /** The stored revision the read was asked for. */
  requestedHead: v.string(),
  requestedBase: v.string(),
  /** Null: GitHub gave no full answer for this PR. */
  answer: v.union(answerValidator, v.null()),
  /** GitHub's rate limit asked to wait until then. */
  notBefore: v.optional(v.number()),
});
type Result = Infer<typeof resultValidator>;

const FIELDS = "headRefOid isDraft mergeable mergeStateStatus reviewDecision commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }";

/** One GraphQL request for up to BATCH_SIZE PRs; owner and name go in as variables. A field error drops only its PR or repository. */
async function readBatch(token: Promise<string>, batch: Target[]): Promise<Result[]> {
  const repositories = [...Map.groupBy(batch, (target) => `${target.owner}/${target.name}`).values()];
  const variables: Record<string, string> = {};
  const selections = repositories.map((targets, index) => {
    variables[`o${index}`] = targets[0].owner;
    variables[`n${index}`] = targets[0].name;
    const pulls = targets.map((target) => `p${target.number}: pullRequest(number: ${Math.trunc(target.number)}) { ${FIELDS} }`).join(" ");
    return `r${index}: repository(owner: $o${index}, name: $n${index}) { ${pulls} }`;
  });
  const declarations = repositories.map((_, index) => `$o${index}: String!, $n${index}: String!`).join(", ");
  let answer: Awaited<ReturnType<typeof githubGraphqlPartial>> | null = null;
  let notBefore: number | undefined;
  try {
    answer = await githubGraphqlPartial(await token, `query(${declarations}) { ${selections.join(" ")} }`, variables);
  } catch (error) {
    // A rate limit, an outage, or lost access: the whole batch reads unknown and backs off, at least as long as GitHub asked.
    if (error instanceof GithubError && (error.rateLimited || error.retryAfterMs)) notBefore = Date.now() + (error.retryAfterMs ?? RATE_LIMIT_WAIT_MS);
  }
  return repositories.flatMap((targets, index) =>
    targets.map((target) => {
      const [repository, pull] = [`r${index}`, `p${target.number}`];
      const failed = !answer || answer.errorPaths.some(([first, second]) => first === repository && (second === undefined || second === pull));
      let parsed = null;
      try {
        parsed = failed ? null : normalizeMergeStatusNode(record(answer!.data[repository])[pull]);
      } catch {
        // An answer in a shape Convoy can't parse counts as none.
      }
      return {
        id: target.id,
        repositoryLinkId: target.repositoryLinkId,
        generation: target.generation,
        requestedHead: target.headSha,
        requestedBase: target.baseSha,
        answer: parsed,
        ...(notBefore === undefined ? {} : { notBefore }),
      };
    })
  );
}

/** Reads the claimed rows' merge status: one token per installation, one GraphQL request per BATCH_SIZE rows, then stores what is still current. */
export const fetch = internalAction({
  args: { ids: v.array(v.id("integrationPullRequests")), claimedAt: v.number() },
  returns: v.null(),
  handler: async (ctx, { ids, claimedAt }) => {
    const config = requireConfig();
    const targets = await ctx.runQuery(internal.integrations.github.mergeStatuses.getTargets, { ids, claimedAt });
    const reads = [...Map.groupBy(targets, (target) => target.installationId).values()].flatMap((group) => {
      const token = mintRepositoryToken(config, group[0].installationId, ...new Set(group.map((target) => target.providerRepositoryId)));
      // Batches without a token still answer, as failures; the rejection is read in each.
      token.catch(() => undefined);
      return Array.from({ length: Math.ceil(group.length / BATCH_SIZE) }, (_, index) => readBatch(token, group.slice(index * BATCH_SIZE, (index + 1) * BATCH_SIZE)));
    });
    const results = (await Promise.all(reads)).flat();
    if (results.length) await ctx.runMutation(internal.integrations.github.mergeStatuses.store, { results, claimedAt });
    return null;
  },
});

/**
 * Stores each answer while the claim, the row's revision, and its link are unchanged. A head GitHub has but the
 * row lacks is a missed push: a few rows per repository are synced, and the answer is stored as unknown.
 * `checkedAt` is the claim time, so any event after the claim leaves the row stale. A rate limit's wait goes on
 * the repository, whatever happened to the row.
 */
export const store = internalMutation({
  args: { results: v.array(resultValidator), claimedAt: v.number() },
  returns: v.null(),
  handler: async (ctx, { results, claimedAt }) => {
    const checkedAt = claimedAt;
    const lookup = repositoryLookup(ctx);
    const repairs = new Map<Id<"integrationRepositories">, number>();
    for (const { id, repositoryLinkId, generation, requestedHead, requestedBase, answer, notBefore } of results) {
      const row = await getPullRequestById(ctx, id);
      const repository = row && notBefore !== undefined ? (await lookup(row.repositoryId)).repository : null;
      if (repository && (repository.mergeStatusNotBefore ?? 0) < notBefore!) {
        await updateRepositorySync(ctx, repository._id, { mergeStatusNotBefore: notBefore });
        repository.mergeStatusNotBefore = notBefore;
      }
      if (row?.state !== "open" || row.mergeStatusRequestedAt !== claimedAt || row.headSha !== requestedHead || row.baseSha !== requestedBase) continue;
      const { link } = await lookup(row.repositoryId);
      if (link?._id !== repositoryLinkId || link.generation !== generation) continue;
      const missedPush = answer !== null && answer.headSha !== row.headSha;
      const repaired = repairs.get(row.repositoryId) ?? 0;
      if (missedPush && repaired < REPAIRS_PER_REPOSITORY) {
        repairs.set(row.repositoryId, repaired + 1);
        await ctx.scheduler.runAfter(0, internal.integrations.github.sync.syncRepository, {
          repositoryId: row.repositoryId,
          repositoryLinkId,
          generation,
          target: { kind: "pullRequest", number: row.number },
        });
      }
      const read = answer && !missedPush ? answer : null;
      const previous = row.mergeStatus;
      const sameRevision = previous?.headSha === row.headSha && previous.baseSha === row.baseSha;
      const unsettled = !read || read.mergeable === "unknown";
      const retries = unsettled ? (sameRevision && previous.retries !== undefined ? previous.retries + 1 : 0) : undefined;
      const conflicts = read && read.mergeable !== "unknown" ? read.mergeable === "conflicting" : undefined;
      await patchPullRequestMergeStatus(ctx, id, {
        mergeStatus: {
          headSha: row.headSha,
          baseSha: row.baseSha,
          checkedAt,
          mergeable: read?.mergeable ?? "unknown",
          mergeBlock: read?.mergeBlock ?? null,
          checks: read?.checks ?? null,
          review: read?.review ?? null,
          ...(read ? {} : { failed: true as const }),
          ...(read?.draft ? { draft: true as const } : {}),
          ...(retries === undefined ? {} : { retries }),
        },
        // The list's Conflicts mark follows the newest answer too.
        ...(conflicts === undefined || row.conflicts === conflicts ? {} : { conflicts }),
      });
    }
    return null;
  },
});
