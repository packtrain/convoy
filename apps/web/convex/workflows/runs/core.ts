import { ConvexError, v } from "convex/values";
import { internal } from "../../_generated/api";
import { internalMutation, mutation, query, type MutationCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { ProjectPermission } from "../../../lib/authz/permissions";
import { getAuthenticatedAccess, getOptionalAuthenticatedAccess } from "../../lib/access/auth";
import { authorizeProjectAccess, requireAuthorizedProject } from "../../lib/access/permissions";
import { ensure } from "../../lib/shared/ensure";
import { getThreadById } from "../../cli/threads/lib/cliThreadsRepo";
import { getUserById } from "../../users/lib/usersRepo";
import { errors } from "../errors";
import { getWorkflowById } from "../lib/workflowsRepo";
import { getWorkflowVersionById } from "../lib/versionsRepo";
import { advanceWorkflowRun, cancelWorkflowRun, startWorkflowRun, stopCanceledRunThreads } from "./lib/lifecycle";
import { clearLaneHold, clearLaneThread, getLaneByRunAndLaneId, listLanesByRun } from "./lib/runLanesRepo";
import { getWorkflowRunById, listLiveRunsByWorkflow, listRunsByWorkflowAndStarter } from "./lib/runsRepo";
import {
  getWorkflowRunStepById,
  listStepsByRun,
  markStepApproved,
  markStepCompleted,
  markStepRetried,
  markStepSkipped,
} from "./lib/runStepsRepo";
import { resolveStepDefinition } from "./lib/resolution";
import {
  startWorkflowRunArgs,
  toWorkflowRunDetail,
  toWorkflowRunSummary,
  workflowRunDetailValidator,
  workflowRunSummaryValidator,
} from "./lib/validators";

const RUNS_BY_WORKFLOW_LIMIT = 50;

/**
 * Start a Workflow run (docs/specs/workflows.md → Run model): cut/pin the
 * version, create the run + lane + step rows with everything pre-resolved,
 * and create the container thread the run lives under in the thread list.
 * No step is dispatched inline — the scheduled `advance` picks up the first
 * pending step.
 */
export const start = mutation({
  args: { ...startWorkflowRunArgs, apiKey: v.optional(v.string()) },
  returns: v.object({
    runId: v.id("workflowRuns"),
    containerThreadId: v.id("cliThreads"),
  }),
  handler: async (ctx, args) => {
    const { apiKey, ...startArgs } = args;
    return startWorkflowRun(ctx, await getAuthenticatedAccess(ctx, apiKey), startArgs);
  },
});

/** A Recurrence's Occurrence starts a run as its Acting user, whom the spawn checked (docs/specs/recurring-tasks.md#starting-the-thread). */
export const startForRecurrence = internalMutation({
  args: { ...startWorkflowRunArgs, userId: v.id("users") },
  returns: v.id("workflowRuns"),
  handler: async (ctx, args) => {
    const { userId, ...startArgs } = args;
    const user = await getUserById(ctx, userId);
    if (!user) throw new Error(`Acting user ${userId} not found`);
    const { runId } = await startWorkflowRun(ctx, { user, principal: { userId: user._id, apiKeyScope: null } }, startArgs);
    return runId;
  },
});

/**
 * The run engine's single entry point (docs/specs/workflows.md →
 * Orchestration): scheduled from run start and from the `cliThreadsRepo`
 * write seams whenever a run-bound thread's lifecycle moves. Logic lives in
 * `lib/lifecycle.ts`; idempotent, so concurrent triggers converge.
 */
export const advance = internalMutation({
  args: { runId: v.id("workflowRuns") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await advanceWorkflowRun(ctx, args.runId);
    return null;
  },
});

/**
 * Cancel a run (docs/specs/workflows.md → Cancel). Only the starting user;
 * terminal and idempotent — a canceled run stays canceled, a completed run
 * refuses. Full cancel (OS-1871): in-flight steps flip to `canceled` and
 * each lane thread gets the stop treatment, in `cancelWorkflowRun`.
 */
export const cancel = mutation({
  args: { runId: v.id("workflowRuns"), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const run = await ensure(getWorkflowRunById(ctx, args.runId)).notNull(errors.WORKFLOW_RUN_NOT_FOUND);
    // Membership before identity: an outsider must not learn who a run belongs to.
    await requireAuthorizedProject(ctx, principal, run.projectId, ProjectPermission.CLI_THREAD);
    ensure(run.startedBy).eq(user._id, errors.WORKFLOW_RUN_NOT_STARTER);

    if (run.status === "canceled") {
      return null;
    }
    ensure(run.status).notEq("completed", errors.WORKFLOW_RUN_ALREADY_FINISHED);

    await cancelWorkflowRun(ctx, run, user._id, Date.now());
    return null;
  },
});

/**
 * A canceled run's thread stops, batched (docs/specs/workflows.md → Cancel):
 * `cancelWorkflowRun` commits terminal state and schedules this to apply the
 * stop treatment a few threads per transaction, rescheduling the remainder.
 */
export const stopRunThreads = internalMutation({
  args: { threadIds: v.array(v.id("cliThreads")), canceledBy: v.id("users") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await stopCanceledRunThreads(ctx, args.threadIds, args.canceledBy);
    return null;
  },
});

/**
 * Workflow soft delete cancels the workflow's live runs, across all starters
 * (docs/specs/workflows.md → Versioning). The runs module's boundary for
 * `workflows/core.ts`, whose `remove` already checked edit permission.
 */
export const cancelRunsForDeletedWorkflow = internalMutation({
  args: { workflowId: v.id("workflows"), projectId: v.id("projects"), canceledBy: v.id("users") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    for (const run of await listLiveRunsByWorkflow(ctx, args.workflowId, args.projectId)) {
      await cancelWorkflowRun(ctx, run, args.canceledBy, now);
    }
    return null;
  },
});

/**
 * Resume a held lane (docs/specs/workflows.md → Lane hold): clears the hold
 * and reschedules the advance, which re-derives run and container status.
 * Starting user only; idempotent — resuming an unheld lane answers quietly.
 */
export const resumeLane = mutation({
  args: { runId: v.id("workflowRuns"), laneId: v.string(), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const run = await ensure(getWorkflowRunById(ctx, args.runId)).notNull(errors.WORKFLOW_RUN_NOT_FOUND);
    // Membership before identity, same as cancel.
    await requireAuthorizedProject(ctx, principal, run.projectId, ProjectPermission.CLI_THREAD);
    ensure(run.startedBy).eq(user._id, errors.WORKFLOW_RUN_NOT_STARTER);
    ensure(run.status).notEq("completed", errors.WORKFLOW_RUN_ALREADY_FINISHED);
    ensure(run.status).notEq("canceled", errors.WORKFLOW_RUN_ALREADY_FINISHED);

    const lane = await getLaneByRunAndLaneId(ctx, args.runId, args.laneId);
    if (!lane?.hold) {
      return null;
    }
    await clearLaneHold(ctx, lane._id);
    await ctx.scheduler.runAfter(0, internal.workflows.runs.core.advance, { runId: args.runId });
    return null;
  },
});

/** Shared guard for the step-row interventions (`retryStep`/`skipStep`/`approveStep`): starter of a live run, a step of that run in the expected status. */
async function requireStepOfLiveRun(
  ctx: MutationCtx,
  args: { runId: Id<"workflowRuns">; stepId: Id<"workflowRunSteps">; apiKey?: string },
  expected: { status: Doc<"workflowRunSteps">["status"]; error: string }
): Promise<{ run: Doc<"workflowRuns">; step: Doc<"workflowRunSteps"> }> {
  const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
  const run = await ensure(getWorkflowRunById(ctx, args.runId)).notNull(errors.WORKFLOW_RUN_NOT_FOUND);
  // Membership before identity, same as cancel.
  await requireAuthorizedProject(ctx, principal, run.projectId, ProjectPermission.CLI_THREAD);
  ensure(run.startedBy).eq(user._id, errors.WORKFLOW_RUN_NOT_STARTER);
  ensure(run.status).notEq("completed", errors.WORKFLOW_RUN_ALREADY_FINISHED);
  ensure(run.status).notEq("canceled", errors.WORKFLOW_RUN_ALREADY_FINISHED);

  const step = await getWorkflowRunStepById(ctx, args.stepId);
  if (!step || step.runId !== args.runId) {
    throw new ConvexError(errors.WORKFLOW_STEP_NOT_FOUND);
  }
  ensure(step.status).eq(expected.status, expected.error);
  return { run, step };
}

/**
 * Skip a failed step (docs/specs/workflows.md → Step / run lifecycle):
 * skipped satisfies the stage barrier, so the run moves on without it. The
 * rescheduled advance re-derives run and container status.
 */
export const skipStep = mutation({
  args: { runId: v.id("workflowRuns"), stepId: v.id("workflowRunSteps"), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { step } = await requireStepOfLiveRun(ctx, args, { status: "failed", error: errors.WORKFLOW_STEP_NOT_FAILED });
    await markStepSkipped(ctx, step._id, Date.now());
    await ctx.scheduler.runAfter(0, internal.workflows.runs.core.advance, { runId: args.runId });
    return null;
  },
});

/**
 * Approve a waiting step (docs/specs/workflows.md → Wait steps, Bash steps):
 * a wait step completes; a bash step held for approval goes back to pending,
 * marked approved, so the rescheduled advance dispatches its script. Either
 * way the advance un-parks the lane thread. Starting user only.
 */
export const approveStep = mutation({
  args: { runId: v.id("workflowRuns"), stepId: v.id("workflowRunSteps"), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { run, step } = await requireStepOfLiveRun(ctx, args, { status: "waiting", error: errors.WORKFLOW_STEP_NOT_WAITING });
    const version = await getWorkflowVersionById(ctx, run.workflowVersionId);
    const definitionStep = version ? resolveStepDefinition(version.definition, step) : undefined;
    if (definitionStep?.action.type === "bash") {
      await markStepApproved(ctx, step._id, Date.now());
    } else {
      await markStepCompleted(ctx, step._id, Date.now());
    }
    await ctx.scheduler.runAfter(0, internal.workflows.runs.core.advance, { runId: args.runId });
    return null;
  },
});

/**
 * Retry a failed step (docs/specs/workflows.md → Step / run lifecycle). A
 * thread-run failure rides the in-thread retry — the same requeue as the
 * message retry button; a step whose prompt never landed (dispatch refusal,
 * deleted lane thread) resets to pending and re-dispatches, on a fresh
 * thread when the old one is gone.
 */
export const retryStep = mutation({
  args: { runId: v.id("workflowRuns"), stepId: v.id("workflowRunSteps"), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { step } = await requireStepOfLiveRun(ctx, args, { status: "failed", error: errors.WORKFLOW_STEP_NOT_FAILED });

    if (step.errorMessage === errors.WORKFLOW_STEP_THREAD_FAILED && step.threadId !== undefined && step.userMessageId !== undefined) {
      const thread = await getThreadById(ctx, step.threadId);
      if (thread && !thread.isDeleted) {
        if (thread.status === "failed") {
          // The requeue seam schedules the advance, which revives the step.
          await ctx.runMutation(internal.cli.messages.retryForWorkflowStep, {
            threadId: step.threadId,
            userMessageId: step.userMessageId,
          });
        } else {
          // Already recovered in-thread — the advance revives it.
          await ctx.scheduler.runAfter(0, internal.workflows.runs.core.advance, { runId: args.runId });
        }
        return null;
      }
    }

    await markStepRetried(ctx, step._id);
    const lane = await getLaneByRunAndLaneId(ctx, args.runId, step.laneId);
    if (lane?.threadId !== undefined) {
      const laneThread = await getThreadById(ctx, lane.threadId);
      if (!laneThread || laneThread.isDeleted) {
        await clearLaneThread(ctx, lane._id);
      }
    }
    await ctx.scheduler.runAfter(0, internal.workflows.runs.core.advance, { runId: args.runId });
    return null;
  },
});

/** The Run view's payload: run state plus steps grouped by stage. Starting user only. */
export const get = query({
  args: { runId: v.id("workflowRuns"), apiKey: v.optional(v.string()) },
  returns: v.union(workflowRunDetailValidator, v.null()),
  handler: async (ctx, args) => {
    const caller = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    if (!caller) {
      return null;
    }
    const run = await getWorkflowRunById(ctx, args.runId);
    if (!run || run.startedBy !== caller.user._id) {
      return null;
    }
    const access = await authorizeProjectAccess(ctx, caller.principal, run.projectId, ProjectPermission.CLI_THREAD);
    if (!access) {
      return null;
    }
    const version = await getWorkflowVersionById(ctx, run.workflowVersionId);
    if (!version) {
      return null;
    }
    // Soft-deleted workflows keep rendering run history — read the row as-is.
    const workflow = await getWorkflowById(ctx, run.workflowId);
    const steps = await listStepsByRun(ctx, args.runId);
    const lanes = await listLanesByRun(ctx, args.runId);
    return toWorkflowRunDetail({
      run,
      workflowName: workflow?.name ?? "Workflow",
      workflowDeleted: !workflow || workflow.isDeleted,
      version,
      steps,
      lanes,
    });
  },
});

/** A workflow's run history, newest first — the caller's own runs only (threads are user-scoped). */
export const listByWorkflow = query({
  args: { workflowId: v.id("workflows"), apiKey: v.optional(v.string()) },
  returns: v.array(workflowRunSummaryValidator),
  handler: async (ctx, args) => {
    const caller = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    if (!caller) {
      return [];
    }
    const workflow = await getWorkflowById(ctx, args.workflowId);
    if (!workflow) {
      return [];
    }
    const access = await authorizeProjectAccess(ctx, caller.principal, workflow.projectId, ProjectPermission.CLI_THREAD);
    if (!access) {
      return [];
    }
    const runs = await listRunsByWorkflowAndStarter(ctx, args.workflowId, caller.user._id, RUNS_BY_WORKFLOW_LIMIT);
    return runs.map(toWorkflowRunSummary);
  },
});
