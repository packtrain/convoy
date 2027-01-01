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
  automationRunReasonValidator,
  automationTriggerValidator,
} from "../../lib/contracts/automations";
import { eventBlock } from "../../lib/contracts/integrations";
export { automationEventSubjectValidator, type AutomationEventSubject, type AutomationPrecheck } from "../../lib/contracts/automations";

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
  /** Its threads ask again before they use its integrations, until a project admin confirms a change (docs/specs/connectors.md#when-the-automation-changes). */
  toolsPaused: v.optional(v.literal(true)),
  /** Why it doesn't start on its connection's event (docs/specs/connectors.md#who-may-use-an-event). */
  startBlock: v.optional(eventBlock),
  /** Why Composio doesn't deliver its event, in words (docs/specs/connectors.md#turning-an-event-on-and-off). */
  eventError: v.optional(v.string()),
});
export type AutomationReturn = Infer<typeof automationReturnValidator>;

export function toAutomation(
  row: Doc<"automations">,
  extra: { actingUser: { name: string; avatarUrl?: string }; canManage: boolean; goneList?: AutomationReturn["goneList"]; toolsPaused: boolean; startBlock?: AutomationReturn["startBlock"]; eventError?: string }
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
    ...(extra.startBlock ? { startBlock: extra.startBlock } : {}),
    ...(extra.eventError ? { eventError: extra.eventError } : {}),
    ...(extra.toolsPaused ? { toolsPaused: true as const } : {}),
  };
}

/** One run in the runs list. `threadId` only for the thread's owner, since threads are private to them. */
export const automationRunReturnValidator = v.object({
  _id: v.id("automationRuns"),
  at: v.number(),
  about: automationRunAboutValidator,
  aboutLabel: v.string(),
  outcome: automationRunOutcomeValidator,
  reason: v.optional(automationRunReasonValidator),
  missing: v.optional(automationMissingValidator),
  error: v.optional(v.string()),
  exitCode: v.optional(v.number()),
  threadId: v.optional(v.id("cliThreads")),
  /** The task Create a task made or found, and its ref as of the run. */
  taskId: v.optional(v.id("tasks")),
  taskRef: v.optional(v.string()),
  /** Who it ran as; absent when that member is gone. */
  actingUserName: v.optional(v.string()),
});
export type AutomationRunReturn = Infer<typeof automationRunReturnValidator>;

/** `readsSetupError`: a workspace skip's error, which may name the machine's folders, is a project admin's. */
export function toAutomationRun(row: Doc<"automationRuns">, viewerId: Id<"users">, actingUserName: string | undefined, readsSetupError: boolean): AutomationRunReturn {
  return {
    _id: row._id,
    at: row._creationTime,
    about: row.about,
    aboutLabel: row.aboutLabel,
    outcome: row.outcome,
    // An open tab and an older CLI fail on a reason that they don't know. A precheck's they show with its own words.
    ...(row.reason === "has_task" ? { reason: "precheck" as const, error: "this item already has its task" } : row.reason ? { reason: row.reason } : {}),
    ...(row.missing ? { missing: row.missing } : {}),
    ...(row.error && (readsSetupError || row.missing !== "workspace") ? { error: row.error } : {}),
    ...(row.exitCode !== undefined ? { exitCode: row.exitCode } : {}),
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
  lists: v.array(v.object({ key: v.string(), ref: v.string(), name: v.string(), color: v.optional(v.string()) })),
  labels: v.array(v.object({ id: v.id("projectLabels"), name: v.string(), color: v.string() })),
});
export type TaskConditionOptions = Infer<typeof taskConditionOptionsValidator>;
