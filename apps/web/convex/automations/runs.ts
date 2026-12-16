import { ConvexError, v } from "convex/values";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import type { EventHandler } from "../lib/eventRegistry";
import { automationTriggerValidator } from "../lib/contracts/automations";
import { isTrustedAuthor } from "../lib/contracts/github";
import { findRepositoryCheckout, getCliProfileById } from "../cli/lib/cliProfilesRepo";
import { getPullRequestById } from "../integrations/github/lib/integrationPullRequestsRepo";
import { getRepositoryById } from "../integrations/github/lib/integrationRepositoriesRepo";
import {
  getRepositoryLinkById,
  paginateActiveRepositoryLinksForRepository,
} from "../integrations/github/lib/integrationRepositoryLinksRepo";
import { getAutomationById, listActiveAutomationsForTrigger, patchAutomation } from "./lib/automationsRepo";
import { insertAutomationRun, type AutomationRunInsert } from "./lib/automationRunsRepo";
import { findUnavailable, startAutomationThread, type AutomationEvent } from "./lib/lifecycle";

// How an event reaches an Automation (docs/specs/automations.md#how-an-event-reaches-an-automation).

/** The bus handler: one fan-out job per event, so a sync batch never nears the scheduler's per-mutation limit. */
export const automationsHandler: EventHandler<"pull_request.opened"> = {
  name: "automations",
  async handle(ctx, event) {
    await ctx.scheduler.runAfter(0, internal.automations.runs.fanOut, { triggerKind: event.type, pullRequestId: event.subject.id, eventId: event.eventId });
  },
};

const LINKS_PER_PAGE = 100;

/**
 * Without `linkId`: one job per link to the repository, so per project that connected it, a page at a time.
 * With it: one run per active Automation of the link's project.
 */
export const fanOut = internalMutation({
  args: {
    triggerKind: automationTriggerValidator.fields.kind,
    pullRequestId: v.id("integrationPullRequests"),
    eventId: v.id("events"),
    linkId: v.optional(v.id("integrationRepositoryLinks")),
    cursor: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { linkId, cursor, ...rest } = args;
    if (linkId) {
      const link = await getRepositoryLinkById(ctx, linkId);
      if (link?.status !== "active") return null;
      for (const automation of await listActiveAutomationsForTrigger(ctx, link.projectId, args.triggerKind)) {
        await ctx.scheduler.runAfter(0, internal.automations.runs.run, { automationId: automation._id, pullRequestId: args.pullRequestId, eventId: args.eventId, linkId });
      }
      return null;
    }
    const pullRequest = await getPullRequestById(ctx, args.pullRequestId);
    if (!pullRequest) return null;
    const page = await paginateActiveRepositoryLinksForRepository(ctx, pullRequest.repositoryId, { numItems: LINKS_PER_PAGE, cursor: cursor ?? null });
    for (const link of page.page) await ctx.scheduler.runAfter(0, internal.automations.runs.fanOut, { ...rest, linkId: link._id });
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.automations.runs.fanOut, { ...rest, cursor: page.continueCursor });
    return null;
  },
});

/** One run: the rules in order, then the Actions, then the run row. The fresh and opened-once rules held before it was scheduled. */
export const run = internalMutation({
  // `eventId` tells two accepted events for one pull request apart, for the worktree branch.
  args: {
    automationId: v.id("automations"),
    pullRequestId: v.id("integrationPullRequests"),
    eventId: v.id("events"),
    linkId: v.id("integrationRepositoryLinks"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const automation = await getAutomationById(ctx, args.automationId);
    if (!automation || automation.paused) return null;
    const pullRequest = await getPullRequestById(ctx, args.pullRequestId);
    if (!pullRequest || !isTrustedAuthor({ association: pullRequest.authorAssociation, isBot: pullRequest.authorIsBot === true })) return null;
    const repository = await getRepositoryById(ctx, pullRequest.repositoryId);
    // Disconnecting keeps the repository row, so the project's link is checked here.
    const link = await getRepositoryLinkById(ctx, args.linkId);
    const linked = link?.status === "active" && link.projectId === automation.projectId && link.repositoryId === pullRequest.repositoryId;
    if (!repository || !linked) return null;
    const base = {
      automationId: automation._id,
      projectId: automation.projectId,
      about: { kind: "pull_request" as const, id: pullRequest._id },
      aboutLabel: `${repository.owner}/${repository.name}#${pullRequest.number} ${pullRequest.title}`,
    };
    const record = await runActions(ctx, automation, { pullRequest, repository, eventId: args.eventId });
    const runCount = await insertAutomationRun(ctx, { ...base, ...record }, automation.runCount ?? 0);
    await patchAutomation(ctx, automation._id, { runCount });
    return null;
  },
});

type RunResult = Pick<AutomationRunInsert, "outcome" | "reason" | "missing" | "error" | "threadId">;

async function runActions(ctx: MutationCtx, automation: Doc<"automations">, event: AutomationEvent): Promise<RunResult> {
  const { repository } = event;
  const missing = await findUnavailable(ctx, automation);
  if (missing) return { outcome: "skipped", reason: "unavailable", missing };
  let threadId;
  for (const action of automation.actions) {
    const profile = await getCliProfileById(ctx, action.composer.profileId);
    const checkout = profile ? findRepositoryCheckout(profile.paths, action.composer, `${repository.owner}/${repository.name}`) : null;
    if (!checkout) return { outcome: "skipped", reason: "unavailable", missing: "checkout" };
    try {
      // A subtransaction: a refused thread start writes nothing.
      threadId = await startAutomationThread(ctx, automation, action, checkout.id, event);
    } catch (error) {
      if (!(error instanceof ConvexError)) throw error;
      return { outcome: "skipped", reason: "failed", error: String(error.data) };
    }
  }
  return { outcome: "ran", threadId };
}
