import { ConvexError, v } from "convex/values";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
  DEFAULT_RUNS_PER_HOUR,
  TRIGGER_CATALOG,
  automationRunAsValidator,
  conditionsPass,
  automationTriggerValidator,
  type AutomationRounds,
  type ThreadAction,
} from "../lib/contracts/automations";
import { emitEvent } from "../lib/events";
import { getProjectById } from "../projects/lib/projectsRepo";
import { getCliProfileById } from "../cli/lib/cliProfilesRepo";
import { getAutomationById, patchAutomation, type AutomationPatch } from "./lib/automationsRepo";
import {
  countQueuedAutomationRuns,
  deleteAutomationRun,
  getNewestAutomationRun,
  insertAutomationRun,
  listQueuedAutomationRuns,
  replaceAutomationRun,
  type AutomationRunInsert,
} from "./lib/automationRunsRepo";
import { MAX_AUTOMATION_RUNS } from "./lib/constants";
import { holdsDesiredGrants, listAutomationGrants } from "../lib/projectGrantsRepo";
import { automationEventSubjectValidator, type AutomationEventSubject } from "./lib/validators";
import {
  findProjectSpace,
  findUnavailable,
  isMemberComposer,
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
    // Who the event was accepted to run as: a queued or continued project run never becomes a member's (CR OS-2921 round 1 #2).
    runAs: v.optional(automationRunAsValidator),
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
        runAs: args.runAs ?? automation.runAs,
      });
      return null;
    }
    // A failed issue read already passed every other condition.
    if (!loaded || (loaded.readError === undefined && !conditionsPass(automation.trigger.conditions, loaded.fields))) return null;
    const now = Date.now();
    // Switched between Me and Project since the event was accepted: it ran as neither, so it is dropped with why.
    const ranAsNeither = args.runAs !== undefined && args.runAs !== automation.runAs;
    const record = async (result: RunResult, patch: AutomationPatch = {}) => {
      // A project run runs as the project's service account, never the member who saved it.
      const actingUserId = ranAsNeither ? undefined : automation.runAs === "project" ? result.actingUserId : automation.actingUserId;
      const run = { automationId: automation._id, projectId: automation.projectId, about: loaded.about, aboutLabel: loaded.aboutLabel, ...result, actingUserId };
      const queued = result.outcome === "queued" ? { queued: { eventId: args.eventId, triggerKind: args.triggerKind, subject: compactSubject(subject), runAs: automation.runAs } } : {};
      const runCount = await insertAutomationRun(ctx, { ...run, ...queued }, automation.runCount ?? 0);
      await patchAutomation(ctx, automation._id, { runCount, lastRun: toLastRun(now, result), ...patch });
    };

    if (loaded.readError !== undefined) {
      await record({ outcome: "skipped", reason: "failed", error: loaded.readError });
      return null;
    }
    if (ranAsNeither) {
      await record({ outcome: "skipped", reason: "unavailable", missing: "grant" });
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

function toLastRun(at: number, result: RunResult): Doc<"automations">["lastRun"] {
  return { at, outcome: result.outcome, ...(result.reason ? { reason: result.reason } : {}), ...(result.missing ? { missing: result.missing } : {}) };
}

/**
 * The project's queued runs, run again from the start now that its Space registered (docs/specs/automations.md#run-as-project).
 * Each queued row goes, so a second register finds none; the run writes its own row. One queued before this setup was
 * asked for waited for a Space that is gone, so it is skipped instead.
 */
export const dispatchQueued = internalMutation({
  args: { projectId: v.id("projects") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const rows = await listQueuedAutomationRuns(ctx, args.projectId, QUEUED_PAGE);
    const since = (await getProjectById(ctx, args.projectId))?.serviceSpaceRequestedAt ?? 0;
    const removed = new Map<Id<"automations">, number>();
    for (const row of rows) {
      if (row._creationTime < since) {
        await settleQueuedAsSkip(ctx, row, WORKSPACE_SKIP);
        continue;
      }
      await deleteAutomationRun(ctx, row._id);
      removed.set(row.automationId, (removed.get(row.automationId) ?? 0) + 1);
      if (row.queued) await ctx.scheduler.runAfter(0, internal.automations.runs.run, { automationId: row.automationId, ...row.queued });
    }
    for (const [automationId, count] of removed) {
      const automation = await getAutomationById(ctx, automationId);
      // The replay writes its own last run; a dropped one leaves none rather than a stale "queued".
      const lastRun = automation?.lastRun?.outcome === "queued" ? { lastRun: undefined } : {};
      if (automation) await patchAutomation(ctx, automationId, { runCount: Math.max((automation.runCount ?? count) - count, 0), ...lastRun });
    }
    if (rows.length === QUEUED_PAGE) await ctx.scheduler.runAfter(0, internal.automations.runs.dispatchQueued, args);
    return null;
  },
});

/**
 * The project's Space failed to set up, or was removed: what waited for it by `before` is skipped, saying why
 * (docs/specs/automations.md#run-as-project). What queued later waits for the next setup.
 */
export const skipQueued = internalMutation({
  args: { projectId: v.id("projects"), error: v.optional(v.string()), before: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const rows = await listQueuedAutomationRuns(ctx, args.projectId, QUEUED_PAGE, args.before);
    const skip = { ...WORKSPACE_SKIP, ...(args.error !== undefined ? { error: args.error } : {}) };
    for (const row of rows) await settleQueuedAsSkip(ctx, row, skip);
    if (rows.length === QUEUED_PAGE) await ctx.scheduler.runAfter(0, internal.automations.runs.skipQueued, args);
    return null;
  },
});

/** Queued rows hold events a page at a time; a review read is redone when the run comes back, so it is not kept. */
const QUEUED_PAGE = 100;

const WORKSPACE_SKIP = { outcome: "skipped" as const, reason: "unavailable" as const, missing: "workspace" as const };

/** A queued run becomes a skip in place; it is the Automation's last run only while it is still the newest. */
async function settleQueuedAsSkip(ctx: MutationCtx, row: Doc<"automationRuns">, skip: RunResult) {
  const { queued: _, ...rest } = row;
  void _;
  await replaceAutomationRun(ctx, row._id, { ...rest, ...skip });
  if ((await getNewestAutomationRun(ctx, row.automationId))?._id === row._id) await patchAutomation(ctx, row.automationId, { lastRun: toLastRun(row._creationTime, skip) });
}

function compactSubject(subject: AutomationEventSubject): AutomationEventSubject {
  if (subject.kind !== "pull_request" || subject.reviewThreads === undefined) return subject;
  const { reviewThreads: _, ...compact } = subject;
  void _;
  return compact;
}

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

type RunResult = Pick<AutomationRunInsert, "outcome" | "reason" | "missing" | "error" | "threadId" | "taskId" | "taskRef" | "actingUserId">;

/** The Actions in order, and the task Create a task made or reused. */
async function runActions(
  ctx: MutationCtx,
  automation: Doc<"automations">,
  subject: AutomationSubject,
  run: { rounds: AutomationRounds; eventId: Id<"events"> }
): Promise<{ result: RunResult; created?: CreatedTask }> {
  if (automation.runAs === "project") return runAsProject(ctx, automation, subject, run);
  // Rule 8: whoever it runs as can still act.
  const missing = await findUnavailable(ctx, automation);
  if (missing) return { result: { outcome: "skipped", reason: "unavailable", missing } };
  // Every thread's checkout is found before any Action writes, so a missing one creates no task.
  const checkouts = new Map<ThreadAction, { pathId: string; profileId: Id<"cliProfiles"> }>();
  for (const action of automation.actions) {
    if (action.kind === "create_task") continue;
    const profile = isMemberComposer(action.composer) ? await getCliProfileById(ctx, action.composer.profileId) : null;
    const checkout = profile && isMemberComposer(action.composer) ? subject.findCheckout(profile.paths, action.composer) : null;
    if (!profile || !checkout) return { result: { outcome: "skipped", reason: "unavailable", missing: subject.missingCheckout } };
    checkouts.set(action, { pathId: checkout.id, profileId: profile._id });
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
        const { pathId, profileId } = checkouts.get(action)!;
        const as = { userId: automation.actingUserId, profileId };
        threadId = await startAutomationThread(ctx, automation, action, { as, pathId, thread: await subject.describeThread(created), ...(guide ? { guide } : {}), ...run });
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

/**
 * A Run as Project run (docs/specs/automations.md#run-as-project): the project's Space and its grants, never a member.
 * A Space still setting up queues the run; a failed or gone one, or missing grants, skip it.
 */
async function runAsProject(
  ctx: MutationCtx,
  automation: Doc<"automations">,
  subject: AutomationSubject,
  run: { rounds: AutomationRounds; eventId: Id<"events"> }
): Promise<{ result: RunResult }> {
  const project = await getProjectById(ctx, automation.projectId);
  const space = project ? await findProjectSpace(ctx, project) : null;
  const skip = (missing: "workspace" | "grant" | "checkout", error?: string) => ({ result: { outcome: "skipped" as const, reason: "unavailable" as const, missing, ...(error ? { error } : {}) } });
  if (!space || space.state === "none" || space.state === "failed") return skip("workspace", space?.state === "failed" ? space.error : undefined);
  if (!holdsDesiredGrants(automation, await listAutomationGrants(ctx, automation._id))) return skip("grant");
  // One rule holds at most the history's cap of waiting events, so its history and deletion stay bounded (CR round 2 #8).
  const queue = async () =>
    (await countQueuedAutomationRuns(ctx, automation._id, MAX_AUTOMATION_RUNS)) >= MAX_AUTOMATION_RUNS
      ? skip("workspace", `${MAX_AUTOMATION_RUNS} events already wait for the project's workspace`)
      : { result: { outcome: "queued" as const, actingUserId: space.account._id } };
  if (space.state !== "ready") return queue();
  const as = { userId: space.account._id, profileId: space.profile._id };
  let threadId: Id<"cliThreads"> | undefined;
  for (const action of automation.actions) {
    if (action.kind !== "generate_pr_guide" || !subject.describeGuide) return { result: { outcome: "skipped", reason: "failed", error: "This event has no pull request to guide", actingUserId: as.userId } };
    // The Space's own clone of the pull request's repository; a project run always gets a new worktree.
    const checkout = subject.findCheckout(space.profile.paths, { pathId: "", workspace: "worktree" });
    // A multi-repository Space reports its clones just after it registers; until it first has, the event waits.
    if (!checkout && !space.profile.reposReportedAt) return queue();
    if (!checkout) return { result: { ...skip("checkout").result, actingUserId: as.userId } };
    try {
      const guide = await subject.describeGuide(action.guidePrompt);
      threadId = await startAutomationThread(ctx, automation, action, { as, pathId: checkout.id, thread: await subject.describeThread(null), guide, ...run });
    } catch (error) {
      if (!(error instanceof ConvexError)) throw error;
      return { result: { outcome: "skipped", reason: "failed", error: String(error.data), actingUserId: as.userId } };
    }
  }
  return { result: { outcome: "ran", actingUserId: as.userId, ...(threadId ? { threadId } : {}) } };
}
