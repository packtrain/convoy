import { v, type Infer } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import {
  automationActionValidator,
  automationLastRunValidator,
  automationMissingValidator,
  automationRunAboutValidator,
  automationRunAsValidator,
  automationRunOutcomeValidator,
  automationRunWindowValidator,
  automationSkipReasonValidator,
  automationTriggerValidator,
} from "../../lib/contracts/automations";
import { statusValidator } from "../../lib/contracts/validators";
import {
  automationCommitSubjectValidator,
  automationIssueReadValidator,
  automationIssueSubjectValidator,
  automationPullRequestSubjectValidator,
  automationRoundsValidator,
} from "../../lib/contracts/automations";
import { settledReviewThreadValidator } from "../../lib/contracts/github";

/**
 * What an event hands its run: the pull request, issue, or commit and the project's link to its repository, or the task
 * with the statuses of a status change and the rounds of the thread or run that caused it, read once by the fan-out.
 */
export const automationEventSubjectValidator = v.union(
  // `reviewThreads` is set once a Generate a PR Guide run read them: the head GitHub had, null when the read failed.
  v.object({
    ...automationPullRequestSubjectValidator.fields,
    reviewThreads: v.optional(v.object({ headSha: v.union(v.string(), v.null()), settled: v.array(settledReviewThreadValidator) })),
  }),
  v.object({
    kind: v.literal("task"),
    id: v.id("tasks"),
    oldStatus: v.optional(statusValidator),
    newStatus: v.optional(statusValidator),
    rounds: v.optional(automationRoundsValidator),
  }),
  // `read` is set once a run that needs the issue's body read it.
  v.object({ ...automationIssueSubjectValidator.fields, read: v.optional(automationIssueReadValidator) }),
  automationCommitSubjectValidator
);
export type AutomationEventSubject = Infer<typeof automationEventSubjectValidator>;

/** An Automation as the settings list, its page, and the CLI read it. */
export const automationReturnValidator = v.object({
  _id: v.id("automations"),
  projectId: v.id("projects"),
  name: v.string(),
  paused: v.boolean(),
  pauseReason: v.optional(v.literal("run_limit")),
  runAs: automationRunAsValidator,
  trigger: automationTriggerValidator,
  actions: v.array(automationActionValidator),
  actingUser: v.object({ _id: v.id("users"), name: v.string(), avatarUrl: v.optional(v.string()) }),
  /** The caller may pause, resume, rename, and delete it: they are its Acting user or a project admin. */
  canManage: v.boolean(),
  createdAt: v.number(),
  lastRun: v.optional(automationLastRunValidator),
  /** The run limit's current hour; after a run limit pause, `count` is how many runs it had. */
  runWindow: v.optional(automationRunWindowValidator),
  /** It names an archived or deleted List: as Create a task's List, or in a List condition. */
  goneList: v.optional(v.union(v.literal("create_task"), v.literal("condition"))),
});
export type AutomationReturn = Infer<typeof automationReturnValidator>;

export function toAutomation(
  row: Doc<"automations">,
  extra: { actingUser: { name: string; avatarUrl?: string }; canManage: boolean; goneList?: AutomationReturn["goneList"] }
): AutomationReturn {
  return {
    _id: row._id,
    projectId: row.projectId,
    name: row.name,
    paused: row.paused,
    ...(row.pauseReason ? { pauseReason: row.pauseReason } : {}),
    runAs: row.runAs,
    trigger: row.trigger,
    actions: row.actions,
    actingUser: { _id: row.actingUserId, ...extra.actingUser },
    canManage: extra.canManage,
    createdAt: row._creationTime,
    ...(row.lastRun ? { lastRun: row.lastRun } : {}),
    ...(row.runWindow ? { runWindow: row.runWindow } : {}),
    ...(extra.goneList ? { goneList: extra.goneList } : {}),
  };
}

/** One run in the runs list. `threadId` only for the thread's owner, since threads are private to them. */
export const automationRunReturnValidator = v.object({
  _id: v.id("automationRuns"),
  at: v.number(),
  about: automationRunAboutValidator,
  aboutLabel: v.string(),
  outcome: automationRunOutcomeValidator,
  reason: v.optional(automationSkipReasonValidator),
  missing: v.optional(automationMissingValidator),
  error: v.optional(v.string()),
  threadId: v.optional(v.id("cliThreads")),
  /** The task Create a task made or found, and its ref as of the run. */
  taskId: v.optional(v.id("tasks")),
  taskRef: v.optional(v.string()),
  /** Who it ran as; absent when that member is gone. */
  actingUserName: v.optional(v.string()),
});
export type AutomationRunReturn = Infer<typeof automationRunReturnValidator>;

export function toAutomationRun(row: Doc<"automationRuns">, viewerId: Id<"users">, actingUserName: string | undefined): AutomationRunReturn {
  return {
    _id: row._id,
    at: row._creationTime,
    about: row.about,
    aboutLabel: row.aboutLabel,
    outcome: row.outcome,
    ...(row.reason ? { reason: row.reason } : {}),
    ...(row.missing ? { missing: row.missing } : {}),
    ...(row.error ? { error: row.error } : {}),
    ...(row.threadId && row.actingUserId === viewerId ? { threadId: row.threadId } : {}),
    ...(row.taskId ? { taskId: row.taskId } : {}),
    ...(row.taskRef ? { taskRef: row.taskRef } : {}),
    ...(actingUserName ? { actingUserName } : {}),
  };
}

/** A Connected repository a repository condition names, as `owner/name`. */
export const connectedRepositoryValidator = v.object({ id: v.id("integrationRepositories"), name: v.string() });
export type ConnectedRepository = Infer<typeof connectedRepositoryValidator>;

/** What a branch, label, or author condition can be picked from: what the repositories' recent pull requests use. */
export const conditionOptionsValidator = v.object({
  targetBranches: v.array(v.string()),
  labels: v.array(v.string()),
  authors: v.array(v.string()),
});
export type ConditionOptions = Infer<typeof conditionOptionsValidator>;

/** What a task condition can be picked from: the project's Lists by list key, and its labels. */
export const taskConditionOptionsValidator = v.object({
  lists: v.array(v.object({ key: v.string(), ref: v.string(), name: v.string() })),
  labels: v.array(v.object({ id: v.id("projectLabels"), name: v.string(), color: v.string() })),
});
export type TaskConditionOptions = Infer<typeof taskConditionOptionsValidator>;
