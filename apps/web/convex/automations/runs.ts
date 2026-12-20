import { ConvexError, v } from "convex/values";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { DEFAULT_RUNS_PER_HOUR, TRIGGER_CATALOG, conditionsPass, automationTriggerValidator, type AutomationRounds, type ThreadAction } from "../lib/contracts/automations";
import { emitEvent } from "../lib/events";
import { getProjectById } from "../projects/lib/projectsRepo";
import { getCliProfileById } from "../cli/lib/cliProfilesRepo";
import { getAutomationById, patchAutomation, type AutomationPatch } from "./lib/automationsRepo";
import { insertAutomationRun, type AutomationRunInsert } from "./lib/automationRunsRepo";
import { automationEventSubjectValidator, type AutomationEventSubject } from "./lib/validators";
import {
  findUnavailable,
  loadCommitSubject,
  loadIssueSubject,
  loadPullRequestSubject,
  loadTaskSubject,
  NEEDS_ISSUE_READ,
  NEEDS_REVIEW_THREADS_READ,
  nextAutomationRounds,
  startAutomationThread,
  type AutomationSubject,
  type CreatedTask,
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
    const loaded = await loadSubject(ctx, automation, subject, project);
    if (loaded === NEEDS_ISSUE_READ) {
      if (subject.kind !== "issue") return null;
      const { kind, id, linkId, label } = subject;
      const issue = { kind, id, linkId, ...(label !== undefined ? { label } : {}) };
      await ctx.scheduler.runAfter(0, internal.integrations.github.trackedIssues.readIssueForAutomation, { automationId: automation._id, eventId: args.eventId, triggerKind: args.triggerKind, subject: issue });
      return null;
    }
    if (loaded === NEEDS_REVIEW_THREADS_READ) {
      if (subject.kind !== "pull_request") return null;
      const { kind, id, linkId } = subject;
      await ctx.scheduler.runAfter(0, internal.integrations.github.guides.readReviewThreadsForAutomation, {
        automationId: automation._id,
        eventId: args.eventId,
        triggerKind: args.triggerKind,
        subject: { kind, id, linkId },
      });
      return null;
    }
    // A failed issue read already passed every other condition.
    if (!loaded || (loaded.readError === undefined && !conditionsPass(automation.trigger.conditions, loaded.fields))) return null;
    const now = Date.now();
    const record = async (result: RunResult, patch: AutomationPatch = {}) => {
      const run = { automationId: automation._id, projectId: automation.projectId, about: loaded.about, aboutLabel: loaded.aboutLabel, actingUserId: automation.actingUserId, ...result };
      const runCount = await insertAutomationRun(ctx, run, automation.runCount ?? 0);
      const lastRun = { at: now, outcome: result.outcome, ...(result.reason ? { reason: result.reason } : {}), ...(result.missing ? { missing: result.missing } : {}) };
      await patchAutomation(ctx, automation._id, { runCount, lastRun, ...patch });
    };

    if (loaded.readError !== undefined) {
      await record({ outcome: "skipped", reason: "failed", error: loaded.readError });
      return null;
    }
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
    const { result, created } = await runActions(ctx, automation, loaded, { rounds, eventId: args.eventId });
    // Only the first of a row of gone-List skips notifies: the last run says whether one came before.
    if (isListSkip(result) && !isListSkip(automation.lastRun ?? {})) {
      await emitEvent(ctx, {
        type: "automation.list_unavailable",
        projectId: automation.projectId,
        subject: { kind: "automation", id: automation._id },
        payload: { actingUserId: automation.actingUserId },
      });
    }
    // A run counts once it wrote something: a thread, or a task it made. Reusing the issue's tracked task writes neither.
    await record(result, result.threadId || created?.created ? { runWindow: { ...window, count: window.count + 1 } } : {});
    return null;
  },
});

function isListSkip(run: { reason?: string; missing?: string }): boolean {
  return run.reason === "unavailable" && run.missing === "list";
}

/** Each kind of subject's loader. */
function loadSubject(
  ctx: MutationCtx,
  automation: Doc<"automations">,
  subject: AutomationEventSubject,
  project: Doc<"projects">
): Promise<AutomationSubject | typeof NEEDS_ISSUE_READ | typeof NEEDS_REVIEW_THREADS_READ | null> {
  switch (subject.kind) {
    case "pull_request":
      return loadPullRequestSubject(ctx, automation, subject, project);
    case "issue":
      return loadIssueSubject(ctx, automation, subject, project);
    case "task":
      return loadTaskSubject(ctx, automation, subject, project);
    case "commit":
      return loadCommitSubject(ctx, automation, subject, project);
  }
}

type RunResult = Pick<AutomationRunInsert, "outcome" | "reason" | "missing" | "error" | "threadId" | "taskId" | "taskRef">;

/** The Actions in order, and the task Create a task made or reused. */
async function runActions(
  ctx: MutationCtx,
  automation: Doc<"automations">,
  subject: AutomationSubject,
  run: { rounds: AutomationRounds; eventId: Id<"events"> }
): Promise<{ result: RunResult; created?: CreatedTask }> {
  // Rule 8: whoever it runs as can still act.
  const missing = await findUnavailable(ctx, automation);
  if (missing) return { result: { outcome: "skipped", reason: "unavailable", missing } };
  // Every thread's checkout is found before any Action writes, so a missing one creates no task.
  const checkouts = new Map<ThreadAction, string>();
  for (const action of automation.actions) {
    if (action.kind === "create_task") continue;
    const profile = await getCliProfileById(ctx, action.composer.profileId);
    const checkout = profile ? subject.findCheckout(profile.paths, action.composer) : null;
    if (!checkout) return { result: { outcome: "skipped", reason: "unavailable", missing: subject.missingCheckout } };
    checkouts.set(action, checkout.id);
  }
  let threadId: Id<"cliThreads"> | undefined;
  let created: CreatedTask | null = null;
  for (const action of automation.actions) {
    try {
      // Each is a subtransaction: a refused one writes nothing.
      if (action.kind === "create_task") {
        if (!subject.createTask) return { result: { outcome: "skipped", reason: "failed", error: "This event has nothing to create a task from" } };
        created = await subject.createTask(action, run.rounds);
      } else {
        if (action.kind === "generate_pr_guide" && !subject.describeGuide) return { result: { outcome: "skipped", reason: "failed", error: "This event has no pull request to guide" } };
        const guide = action.kind === "generate_pr_guide" ? await subject.describeGuide?.(action.guidePrompt) : undefined;
        threadId = await startAutomationThread(ctx, automation, action, { pathId: checkouts.get(action)!, thread: await subject.describeThread(created), ...(guide ? { guide } : {}), ...run });
      }
    } catch (error) {
      if (!(error instanceof ConvexError)) throw error;
      // A task made before a refused thread stays, so the run row links it.
      const result: RunResult = { outcome: "skipped", reason: "failed", error: String(error.data), ...(created ? { taskId: created.taskId, taskRef: created.refId } : {}) };
      return { result, ...(created ? { created } : {}) };
    }
  }
  return { result: { outcome: "ran", ...(threadId ? { threadId } : {}), ...(created ? { taskId: created.taskId, taskRef: created.refId } : {}) }, ...(created ? { created } : {}) };
}
