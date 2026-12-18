import { ConvexError, v } from "convex/values";
import { internalMutation, type MutationCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { DEFAULT_RUNS_PER_HOUR, TRIGGER_CATALOG, automationTriggerValidator, type AutomationRounds } from "../lib/contracts/automations";
import { emitEvent } from "../lib/events";
import { getProjectById } from "../projects/lib/projectsRepo";
import { getCliProfileById } from "../cli/lib/cliProfilesRepo";
import { getAutomationById, patchAutomation, type AutomationPatch } from "./lib/automationsRepo";
import { insertAutomationRun, type AutomationRunInsert } from "./lib/automationRunsRepo";
import { automationEventSubjectValidator } from "./lib/validators";
import {
  conditionsPass,
  findUnavailable,
  loadPullRequestSubject,
  loadTaskSubject,
  nextAutomationRounds,
  startAutomationThread,
  type AutomationSubject,
} from "./lib/lifecycle";

const HOUR_MS = 60 * 60_000;

// One run of an Automation (docs/specs/automations.md#how-an-event-reaches-an-automation). The bus handler and fan-out are in fanout.ts.

/** One run: the rules in order, then the Actions, then the run row. The fresh and opened-once rules held before it was scheduled. */
export const run = internalMutation({
  // `eventId` tells two accepted events for one subject apart, for the worktree branch.
  args: {
    automationId: v.id("automations"),
    eventId: v.id("events"),
    triggerKind: automationTriggerValidator.fields.kind,
    // Optional for one release: slice 3 queued `pullRequestId` and `linkId` instead.
    subject: v.optional(automationEventSubjectValidator),
    pullRequestId: v.optional(v.id("integrationPullRequests")),
    linkId: v.optional(v.id("integrationRepositoryLinks")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const subject = args.subject ?? (args.pullRequestId && args.linkId ? { kind: "pull_request" as const, id: args.pullRequestId, linkId: args.linkId } : null);
    const automation = await getAutomationById(ctx, args.automationId);
    // A Trigger changed after the fan-out no longer matches the event.
    if (!subject || !automation || automation.paused || automation.trigger.kind !== args.triggerKind) return null;
    if (TRIGGER_CATALOG[args.triggerKind].about !== subject.kind) return null;
    const project = await getProjectById(ctx, automation.projectId);
    if (!project) return null;
    const loaded = subject.kind === "pull_request" ? await loadPullRequestSubject(ctx, automation, subject) : await loadTaskSubject(ctx, automation, subject, project);
    if (!loaded || !conditionsPass(automation.trigger.conditions, loaded.fields)) return null;
    const now = Date.now();
    const record = async (result: RunResult, patch: AutomationPatch = {}) => {
      const run = { automationId: automation._id, projectId: automation.projectId, about: loaded.about, aboutLabel: loaded.aboutLabel, actingUserId: automation.actingUserId, ...result };
      const runCount = await insertAutomationRun(ctx, run, automation.runCount ?? 0);
      const lastRun = { at: now, outcome: result.outcome, ...(result.reason ? { reason: result.reason } : {}), ...(result.missing ? { missing: result.missing } : {}) };
      await patchAutomation(ctx, automation._id, { runCount, lastRun, ...patch });
    };

    // Rule 6, the round limit: at most 3 times in a row on its own work, and 20 Automations behind one thread.
    const rounds = nextAutomationRounds(await loaded.readRounds(), automation._id);
    if (!rounds) {
      await record({ outcome: "skipped", reason: "round_limit" });
      return null;
    }
    // Rule 7, the run limit: a fixed hourly window, and skipped runs do not count.
    const runsPerHour = project.automations?.runsPerHour ?? DEFAULT_RUNS_PER_HOUR;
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
    const result = await runActions(ctx, automation, loaded, { rounds, eventId: args.eventId });
    await record(result, result.outcome === "ran" ? { runWindow: { ...window, count: window.count + 1 } } : {});
    return null;
  },
});

type RunResult = Pick<AutomationRunInsert, "outcome" | "reason" | "missing" | "error" | "threadId">;
async function runActions(
  ctx: MutationCtx,
  automation: Doc<"automations">,
  subject: AutomationSubject,
  run: { rounds: AutomationRounds; eventId: Doc<"events">["_id"] }
): Promise<RunResult> {
  // Rule 8: whoever it runs as can still act.
  const missing = await findUnavailable(ctx, automation);
  if (missing) return { outcome: "skipped", reason: "unavailable", missing };
  let threadId;
  for (const action of automation.actions) {
    const profile = await getCliProfileById(ctx, action.composer.profileId);
    const checkout = profile ? subject.findCheckout(profile.paths, action.composer) : null;
    if (!checkout) return { outcome: "skipped", reason: "unavailable", missing: subject.missingCheckout };
    try {
      // A subtransaction: a refused thread start writes nothing.
      threadId = await startAutomationThread(ctx, automation, action, { pathId: checkout.id, thread: await subject.describeThread(), ...run });
    } catch (error) {
      if (!(error instanceof ConvexError)) throw error;
      return { outcome: "skipped", reason: "failed", error: String(error.data) };
    }
  }
  return { outcome: "ran", threadId };
}
