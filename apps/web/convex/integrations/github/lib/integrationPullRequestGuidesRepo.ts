import type { Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../../_generated/server";
import type { GuideChanges, GuideStep } from "../../../lib/contracts/github";

type Ctx = QueryCtx | MutationCtx;

export async function getGuideById(ctx: Ctx, guideId: Id<"integrationPullRequestGuides">): Promise<Doc<"integrationPullRequestGuides"> | null> {
  return ctx.db.get("integrationPullRequestGuides", guideId);
}

export async function getGuideByThreadId(ctx: Ctx, threadId: Id<"cliThreads">): Promise<Doc<"integrationPullRequestGuides"> | null> {
  return ctx.db
    .query("integrationPullRequestGuides")
    .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
    .first();
}

/** The PR's newest Guides in the project, newest first. */
export async function listGuidesForPullRequest(
  ctx: Ctx,
  pullRequest: { projectId: Id<"projects">; repositoryId: Id<"integrationRepositories">; number: number },
  limit: number
): Promise<Doc<"integrationPullRequestGuides">[]> {
  return ctx.db
    .query("integrationPullRequestGuides")
    .withIndex("by_projectId_and_repositoryId_and_number_and_createdAt", (q) =>
      q.eq("projectId", pullRequest.projectId).eq("repositoryId", pullRequest.repositoryId).eq("number", pullRequest.number)
    )
    .order("desc")
    .take(limit);
}

/** How many of the pull request's newest Guides `hasLiveGuideForHead` looks through. */
const RECENT_GUIDES = 20;

/** Whether the project has a ready or writing Guide for the pull request's head, whoever asked for it. */
export async function hasLiveGuideForHead(
  ctx: Ctx,
  projectId: Id<"projects">,
  pullRequest: Pick<Doc<"integrationPullRequests">, "repositoryId" | "number" | "headSha">
): Promise<boolean> {
  // ponytail: the newest 20 Guides only; an index on the head if a pull request outgrows that.
  const guides = await listGuidesForPullRequest(ctx, { projectId, repositoryId: pullRequest.repositoryId, number: pullRequest.number }, RECENT_GUIDES);
  return guides.some((guide) => guide.headSha === pullRequest.headSha && guide.status !== "failed");
}

/** `guidePrompt` is the project's Guide prompt at the request; null is the built-in default. */
export async function insertGuide(
  ctx: MutationCtx,
  guide: Omit<Doc<"integrationPullRequestGuides">, "_id" | "_creationTime">,
  guidePrompt: string | null
): Promise<Id<"integrationPullRequestGuides">> {
  const guideId = await ctx.db.insert("integrationPullRequestGuides", guide);
  if (guidePrompt !== null) await ctx.db.insert("integrationPullRequestGuidePrompts", { guideId, prompt: guidePrompt });
  return guideId;
}

async function findGuidePromptRow(ctx: Ctx, guideId: Id<"integrationPullRequestGuides">) {
  return ctx.db
    .query("integrationPullRequestGuidePrompts")
    .withIndex("by_guideId", (q) => q.eq("guideId", guideId))
    .unique();
}

/** Without `followUp`, the Guide is stored as a plain one: a base deleted during the run leaves none to follow up. */
export async function completeGuide(
  ctx: MutationCtx,
  guideId: Id<"integrationPullRequestGuides">,
  steps: GuideStep[],
  followUp: { removedStepTitles: string[]; changes: GuideChanges } | undefined,
  now: number
) {
  await ctx.db.insert("integrationPullRequestGuideSteps", { guideId, steps, removedStepTitles: followUp?.removedStepTitles });
  await ctx.db.patch("integrationPullRequestGuides", guideId, {
    status: "ready",
    completedAt: now,
    failureReason: undefined,
    changes: followUp?.changes,
    ...(followUp ? {} : { base: undefined }),
  });
}

/** A run error can be long; the menu row and the Failed state show a line or two. */
const FAILURE_REASON_MAX = 1000;

export async function failGuide(ctx: MutationCtx, guideId: Id<"integrationPullRequestGuides">, reason: string) {
  await ctx.db.patch("integrationPullRequestGuides", guideId, { status: "failed", failureReason: reason.slice(0, FAILURE_REASON_MAX) });
}

const GUIDE_RUN_ENDED_REASON = "The run ended before a guide was submitted.";

/** A Guide run's turn ended: a Guide still writing fails, with the run's error if it had one (docs/specs/github-integration.md → Guides). */
export async function settleGuideRun(ctx: MutationCtx, thread: Doc<"cliThreads">, runError: string | undefined) {
  if (!thread.pullRequestGuide) return;
  const guide = await getGuideByThreadId(ctx, thread._id);
  if (guide?.status === "writing") {
    await failGuide(ctx, guide._id, runError ?? GUIDE_RUN_ENDED_REASON);
  }
}

/** Retry: the same Guide, written again by `run`'s thread at the PR's current revision. */
export async function restartGuide(
  ctx: MutationCtx,
  guideId: Id<"integrationPullRequestGuides">,
  run: Pick<Doc<"integrationPullRequestGuides">, "threadId" | "baseSha" | "headSha" | "cliType" | "cliModel" | "createdAt" | "base">,
  guidePrompt: string | null
) {
  await ctx.db.patch("integrationPullRequestGuides", guideId, { ...run, status: "writing", failureReason: undefined });
  // The retry is written with today's Guide prompt, not the failed run's.
  const stored = await findGuidePromptRow(ctx, guideId);
  if (stored) await ctx.db.delete("integrationPullRequestGuidePrompts", stored._id);
  if (guidePrompt !== null) await ctx.db.insert("integrationPullRequestGuidePrompts", { guideId, prompt: guidePrompt });
}

/** A ready Guide's steps and, for a follow-up, the base steps it left out; a writing one has none. */
export async function getGuideSteps(ctx: Ctx, guideId: Id<"integrationPullRequestGuides">): Promise<{ steps: GuideStep[]; removedStepTitles: string[] }> {
  const row = await ctx.db
    .query("integrationPullRequestGuideSteps")
    .withIndex("by_guideId", (q) => q.eq("guideId", guideId))
    .unique();
  return { steps: row?.steps ?? [], removedStepTitles: row?.removedStepTitles ?? [] };
}

/** Deletes a Guide, its steps, and its Guide prompt. */
export async function deleteGuide(ctx: MutationCtx, guideId: Id<"integrationPullRequestGuides">) {
  const steps = await ctx.db
    .query("integrationPullRequestGuideSteps")
    .withIndex("by_guideId", (q) => q.eq("guideId", guideId))
    .unique();
  if (steps) await ctx.db.delete("integrationPullRequestGuideSteps", steps._id);
  const prompt = await findGuidePromptRow(ctx, guideId);
  if (prompt) await ctx.db.delete("integrationPullRequestGuidePrompts", prompt._id);
  await ctx.db.delete("integrationPullRequestGuides", guideId);
}

/** Deletes up to `limit` of the project's Guides on one repository; returns how many. */
export async function deleteGuidesBatch(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  repositoryId: Id<"integrationRepositories">,
  limit: number
): Promise<number> {
  const rows = await ctx.db
    .query("integrationPullRequestGuides")
    .withIndex("by_projectId_and_repositoryId_and_number_and_createdAt", (q) => q.eq("projectId", projectId).eq("repositoryId", repositoryId))
    .take(limit);
  for (const row of rows) {
    await deleteGuide(ctx, row._id);
  }
  return rows.length;
}
