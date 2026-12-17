import { ConvexError, v } from "convex/values";
import { internalMutation, type MutationCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { DEFAULT_RUNS_PER_HOUR, automationTriggerValidator } from "../lib/contracts/automations";
import { emitEvent } from "../lib/events";
import { getProjectById } from "../projects/lib/projectsRepo";
import { isTrustedAuthor } from "../lib/contracts/github";
import { findRepositoryCheckout, getCliProfileById } from "../cli/lib/cliProfilesRepo";
import { getPullRequestById } from "../integrations/github/lib/integrationPullRequestsRepo";
import { getRepositoryById } from "../integrations/github/lib/integrationRepositoriesRepo";
import { getRepositoryLinkById } from "../integrations/github/lib/integrationRepositoryLinksRepo";
import { getAutomationById, patchAutomation, type AutomationPatch } from "./lib/automationsRepo";
import { insertAutomationRun, type AutomationRunInsert } from "./lib/automationRunsRepo";
import { conditionsPass, findUnavailable, pullRequestFields, startAutomationThread, type AutomationEvent } from "./lib/lifecycle";

const HOUR_MS = 60 * 60_000;

// One run of an Automation (docs/specs/automations.md#how-an-event-reaches-an-automation). The bus handler and fan-out are in fanout.ts.

/** One run: the rules in order, then the Actions, then the run row. The fresh and opened-once rules held before it was scheduled. */
export const run = internalMutation({
  // `eventId` tells two accepted events for one pull request apart, for the worktree branch.
  args: {
    automationId: v.id("automations"),
    pullRequestId: v.id("integrationPullRequests"),
    eventId: v.id("events"),
    linkId: v.id("integrationRepositoryLinks"),
    // The event's kind; jobs queued before slice 3 lack it and were all `pull_request.opened`. Required from slice 4.
    triggerKind: v.optional(automationTriggerValidator.fields.kind),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const automation = await getAutomationById(ctx, args.automationId);
    // A Trigger changed after the fan-out no longer matches the event.
    if (!automation || automation.paused || automation.trigger.kind !== (args.triggerKind ?? "pull_request.opened")) return null;
    const pullRequest = await getPullRequestById(ctx, args.pullRequestId);
    if (!pullRequest || !isTrustedAuthor({ association: pullRequest.authorAssociation, isBot: pullRequest.authorIsBot === true })) return null;
    if (!conditionsPass(automation.trigger.conditions, pullRequestFields(pullRequest))) return null;
    const repository = await getRepositoryById(ctx, pullRequest.repositoryId);
    // Disconnecting keeps the repository row, so the project's link is checked here.
    const link = await getRepositoryLinkById(ctx, args.linkId);
    const linked = link?.status === "active" && link.projectId === automation.projectId && link.repositoryId === pullRequest.repositoryId;
    if (!repository || !linked) return null;
    const now = Date.now();
    const record = async (result: RunResult, patch: AutomationPatch = {}) => {
      const run = {
        automationId: automation._id,
        projectId: automation.projectId,
        about: { kind: "pull_request" as const, id: pullRequest._id },
        aboutLabel: `${repository.owner}/${repository.name}#${pullRequest.number} ${pullRequest.title}`,
        actingUserId: automation.actingUserId,
        ...result,
      };
      const runCount = await insertAutomationRun(ctx, run, automation.runCount ?? 0);
      const lastRun = { at: now, outcome: result.outcome, ...(result.reason ? { reason: result.reason } : {}), ...(result.missing ? { missing: result.missing } : {}) };
      await patchAutomation(ctx, automation._id, { runCount, lastRun, ...patch });
    };

    // Rule 7, the run limit: a fixed hourly window, and skipped runs do not count.
    const project = await getProjectById(ctx, automation.projectId);
    const runsPerHour = project?.automations?.runsPerHour ?? DEFAULT_RUNS_PER_HOUR;
    const window = automation.runWindow && now - automation.runWindow.startedAt < HOUR_MS ? automation.runWindow : { startedAt: now, count: 0 };
    if (window.count >= runsPerHour) {
      await record({ outcome: "skipped", reason: "run_limit" }, { paused: true, pauseReason: "run_limit" });
      await emitEvent(ctx, {
        type: "automation.paused",
        projectId: automation.projectId,
        subject: { kind: "automation", id: automation._id },
        payload: { runs: window.count, actingUserId: automation.actingUserId },
      });
      return null;
    }
    const result = await runActions(ctx, automation, { pullRequest, repository, eventId: args.eventId });
    await record(result, result.outcome === "ran" ? { runWindow: { ...window, count: window.count + 1 } } : {});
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
