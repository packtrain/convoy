import { ConvexError, v } from "convex/values";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { DEFAULT_RUNS_PER_HOUR, TRIGGER_CATALOG, conditionsPass, automationTriggerValidator, type AutomationRounds, type AutomationMissing } from "../lib/contracts/automations";
import { enqueuePrecheck } from "../lib/prechecks";
import { automationIssueReadValidator, needsIssueBody, type AutomationIssueRead } from "../lib/contracts/automations";
import { awaitIssueRead, getPrecheck, deletePrecheck } from "../cli/lib/cliPrechecksRepo";
import type { PrecheckResult } from "../cli/lib/validators";
import { emitEvent } from "../lib/events";
import { getProjectById } from "../projects/lib/projectsRepo";
import { getCliProfileById } from "../cli/lib/cliProfilesRepo";
import { getAutomationById, patchAutomation, type AutomationPatch } from "./lib/automationsRepo";
import { findEventRun, finishAutomationRun, getAutomationRun, insertAutomationRun, type AutomationRunInsert } from "./lib/automationRunsRepo";
import { automationEventSubjectValidator, type AutomationEventSubject, type AutomationPrecheck } from "./lib/validators";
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
    const action = automation.actions.find((candidate) => candidate.kind === "start_thread");
    if (action?.checkScript && await findEventRun(ctx, automation._id, args.eventId)) return null;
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
    const record = async (result: RunResult, patch: AutomationPatch = {}, precheck?: AutomationPrecheck) => {
      const run = { automationId: automation._id, projectId: automation.projectId, about: loaded.about, aboutLabel: loaded.aboutLabel, actingUserId: automation.actingUserId, eventId: args.eventId, precheck, ...result };
      const { runCount, runId } = await insertAutomationRun(ctx, run, automation.runCount ?? 0);
      const lastRun = { at: now, outcome: result.outcome, reason: result.reason, missing: result.missing, runId: precheck ? runId : undefined };
      await patchAutomation(ctx, automation._id, { runCount, lastRun, ...patch });
      return runId;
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
    const window = await availableWindow(ctx, automation, project);
    if (!window) {
      await record({ outcome: "skipped", reason: "run_limit" });
      return null;
    }
    const target = await resolveTarget(ctx, automation, loaded);
    if (action?.checkScript && target.checkout) {
      const savedSubject = subject.kind === "issue" ? { kind: subject.kind, id: subject.id, linkId: subject.linkId, label: subject.label } : subject;
      const runId = await record({ outcome: "pending" }, {}, { subject: savedSubject, rounds, revision: automation.revision ?? 0, branch: loaded.branch });
      await enqueuePrecheck(ctx, {
        profileId: action.composer.profileId, pathId: target.checkout.id, script: action.checkScript, env: loaded.env,
        checkTimeoutSeconds: action.checkTimeoutSeconds,
        source: { kind: "automation", id: runId },
      });
      return null;
    }
    const { result, created }: { result: RunResult; created?: CreatedTask } = target.missing
      ? { result: { outcome: "skipped", reason: "unavailable", missing: target.missing } }
      : await runActions(ctx, automation, loaded, { rounds, eventId: args.eventId }, target.checkout?.id);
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
    await record(result, quotaPatch(window, result, created));
    return null;
  },
});

function quotaPatch(window: { startedAt: number; count: number }, result: RunResult, created?: CreatedTask): AutomationPatch {
  return result.threadId || created?.created ? { runWindow: { ...window, count: window.count + 1 } } : {};
}

async function availableWindow(ctx: MutationCtx, automation: Doc<"automations">, project: Doc<"projects">) {
  const now = Date.now();
  const window = automation.runWindow && now - automation.runWindow.startedAt < HOUR_MS ? automation.runWindow : { startedAt: now, count: 0 };
  if (window.count < (project.automations?.runsPerHour ?? DEFAULT_RUNS_PER_HOUR)) return window;
  await patchAutomation(ctx, automation._id, { paused: true, pauseReason: "run_limit" });
  await emitEvent(ctx, {
    type: "automation.paused",
    projectId: automation.projectId,
    subject: { kind: "automation", id: automation._id },
    payload: { runs: window.count, actingUserId: automation.actingUserId },
  });
  return null;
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

type RunResult = Pick<AutomationRunInsert, "outcome" | "reason" | "missing" | "error" | "threadId" | "taskId" | "taskRef" | "exitCode">;

async function resolveTarget(ctx: MutationCtx, automation: Doc<"automations">, subject: AutomationSubject): Promise<{
  missing?: AutomationMissing;
  checkout?: { id: string; path: string };
}> {
  const missing = await findUnavailable(ctx, automation);
  if (missing) return { missing };
  const action = automation.actions.find((candidate) => candidate.kind !== "create_task");
  if (!action) return {};
  const profile = await getCliProfileById(ctx, action.composer.profileId);
  const checkout = profile && subject.findCheckout(profile.paths, action.composer);
  if (!checkout) return { missing: subject.missingCheckout };
  if (action.kind === "start_thread" && action.checkScript && !automation.precheckTargets?.some((target) =>
    target.id === checkout.id && target.path === checkout.path && target.repository === subject.env.CONVOY_REPO
  )) return { missing: subject.missingCheckout };
  return { checkout };
}

async function pendingCheck(ctx: MutationCtx, op: Doc<"cliPrechecks">) {
  if (op.source.kind !== "automation") return null;
  const row = await getAutomationRun(ctx, op.source.id);
  if (!row?.precheck || !row.eventId || row.outcome !== "pending") return null;
  const automation = await getAutomationById(ctx, row.automationId);
  return automation && { automation, row, eventId: row.eventId, precheck: row.precheck };
}

async function eligibleCheck(ctx: MutationCtx, op: Doc<"cliPrechecks">, pending: NonNullable<Awaited<ReturnType<typeof pendingCheck>>>, read?: AutomationIssueRead) {
  const { automation, precheck, row } = pending;
  const action = automation.actions.find((candidate) => candidate.kind === "start_thread");
  if (automation.paused || (automation.revision ?? 0) !== precheck.revision || automation.actingUserId !== row.actingUserId ||
      automation.actingUserId !== op.userId || automation.projectId !== op.projectId || action?.checkScript !== op.script || action.composer.profileId !== op.profileId) return null;
  const project = await getProjectById(ctx, automation.projectId);
  if (!project) return null;
  const { subject } = precheck;
  const loaded = subject.kind === "issue" ? await loadIssueSubject(ctx, automation, { ...subject, read }, project, !read) : await loadSubject(ctx, automation, subject, project);
  const conditions = subject.kind === "issue" && !read ? automation.trigger.conditions.filter((condition) => condition.field !== "description") : automation.trigger.conditions;
  if (!loaded || loaded === NEEDS_ISSUE_READ || loaded === NEEDS_REVIEW_THREADS_READ || loaded.readError !== undefined ||
      !conditionsPass(conditions, loaded.fields) || loaded.branch !== precheck.branch ||
      Object.entries(loaded.env).some(([key, value]) => op.env[key] !== value)) return null;
  const { checkout } = await resolveTarget(ctx, automation, loaded);
  if (!checkout || checkout.id !== op.pathId || checkout.path !== op.path) return null;
  return { action, loaded, project };
}

export async function validateAutomationPrecheck(ctx: MutationCtx, op: Doc<"cliPrechecks">): Promise<boolean> {
  const pending = await pendingCheck(ctx, op);
  return !!pending && !!await eligibleCheck(ctx, op, pending);
}

export async function finishAutomationPrecheck(ctx: MutationCtx, op: Doc<"cliPrechecks">, result: PrecheckResult, read?: AutomationIssueRead): Promise<void | "reading"> {
  const pending = await pendingCheck(ctx, op);
  if (!pending) return;
  const { automation, row, eventId, precheck } = pending;
  const { exitCode, error } = result;
  const finish = async (outcome: RunResult, patch: AutomationPatch = {}) => {
    await finishAutomationRun(ctx, row._id, { ...outcome, exitCode });
    if (automation.lastRun?.runId === row._id) {
      const message = outcome.reason === "precheck" || outcome.reason === "precheck_failed" ? outcome.error : undefined;
      patch.lastRun = { at: automation.lastRun.at, outcome: outcome.outcome, reason: outcome.reason, exitCode, error: message };
    }
    if (Object.keys(patch).length) await patchAutomation(ctx, automation._id, patch);
  };
  if (error || (exitCode !== 0 && exitCode !== 1)) {
    return finish({ outcome: "skipped", reason: "precheck_failed", error: error || (exitCode === undefined ? "Precheck did not finish" : `Precheck returned exit ${exitCode}`) });
  }
  if (read?.kind === "error") return finish({ outcome: "skipped", reason: "failed", error: read.error });
  const eligible = await eligibleCheck(ctx, op, pending, read);
  if (!eligible) return finish({ outcome: "skipped", reason: "precheck_failed", error: "Precheck is no longer authorized or eligible" });
  if (exitCode === 1) return finish({ outcome: "skipped", reason: "precheck", error: eligible.action.skipReason?.trim() || "Precheck returned exit 1" });
  if (precheck.subject.kind === "issue" && needsIssueBody(automation) && !read) {
    const expiresAt = Date.now() + 15 * 60_000;
    await awaitIssueRead(ctx, op._id, expiresAt);
    await ctx.scheduler.runAt(expiresAt, internal.cli.prechecks.expire, { opId: op._id });
    await ctx.scheduler.runAfter(0, internal.integrations.github.trackedIssues.readIssueForAutomation, {
      automationId: automation._id, eventId, triggerKind: automation.trigger.kind, subject: precheck.subject, precheckId: op._id,
    });
    return "reading";
  }
  const window = await availableWindow(ctx, automation, eligible.project);
  if (!window) return finish({ outcome: "skipped", reason: "run_limit" });
  const launch = await runActions(ctx, automation, eligible.loaded, { rounds: precheck.rounds, eventId }, op.pathId);
  await finish(launch.result, quotaPatch(window, launch.result, launch.created));
}

export const finishIssueRead = internalMutation({
  args: { opId: v.id("cliPrechecks"), read: automationIssueReadValidator },
  returns: v.null(),
  handler: async (ctx, { opId, read }) => {
    const op = await getPrecheck(ctx, opId);
    if (!op?.awaitingIssue) return null;
    await finishAutomationPrecheck(ctx, op, { exitCode: 0 }, read);
    await deletePrecheck(ctx, opId);
    return null;
  },
});

/** The Actions in order, and the task Create a task made or reused. */
async function runActions(
  ctx: MutationCtx,
  automation: Doc<"automations">,
  subject: AutomationSubject,
  run: { rounds: AutomationRounds; eventId: Id<"events"> },
  pathId?: string
): Promise<{ result: RunResult; created?: CreatedTask }> {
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
        threadId = await startAutomationThread(ctx, automation, action, { pathId: pathId!, thread: await subject.describeThread(created), ...(guide ? { guide } : {}), ...run });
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
