import { v, type Infer } from "convex/values";
import { storedComposerValidator } from "./storedComposer";

// Stored Automation shapes and the two catalogs (docs/specs/automations.md#the-catalog).
// The stored shape is wider than v1's UI, so conditions and chains need no migration.

/** What a Trigger's event is about, and what an Action needs. */
export type AutomationAbout = "pull_request" | "issue" | "task" | "commit";

/** Trigger kinds, named as their bus events. Each arrives in its spec slice. */
export const AUTOMATION_TRIGGER_KINDS = ["pull_request.opened", "pull_request.merged", "pull_request.closed", "task.created", "task.status_changed"] as const;
export type AutomationTriggerKind = (typeof AUTOMATION_TRIGGER_KINDS)[number];

export const AUTOMATION_CONDITION_OPERATORS = ["any_of", "all_of", "contains", "starts_with", "ends_with"] as const;
export type AutomationConditionOperator = (typeof AUTOMATION_CONDITION_OPERATORS)[number];
/** The operators that take one typed text instead of picks. */
export const TEXT_OPERATORS: Record<AutomationConditionOperator, boolean> = { any_of: false, all_of: false, contains: true, starts_with: true, ends_with: true };

/** The fields a condition can test, with the operators each takes (docs/specs/automations.md#conditions). */
export const CONDITION_FIELDS = {
  repository: { label: "Repository", operators: ["any_of"] },
  target_branch: { label: "Target branch", operators: ["any_of", "starts_with", "contains"] },
  labels: { label: "Labels", operators: ["any_of", "all_of"] },
  author: { label: "Author", operators: ["any_of"] },
  title: { label: "Title", operators: ["contains", "starts_with", "ends_with"] },
  description: { label: "Description", operators: ["contains"] },
  // Task fields. A List is stored by its list key, a label by its id, a task type by its key.
  list: { label: "List", operators: ["any_of"] },
  task_type: { label: "Task type", operators: ["any_of"] },
  task_label: { label: "Label", operators: ["any_of"] },
  new_status: { label: "New status", operators: ["any_of"] },
  old_status: { label: "Old status", operators: ["any_of"] },
} as const satisfies Record<string, { label: string; operators: readonly AutomationConditionOperator[] }>;
export type AutomationConditionField = keyof typeof CONDITION_FIELDS;

/** The fields the pull request Triggers' conditions test. */
const PULL_REQUEST_FIELDS = ["repository", "target_branch", "labels", "author", "title", "description"] as const;
/** The fields the task Triggers' conditions test; Task status changed adds the statuses. */
const TASK_FIELDS = ["list", "task_type", "task_label", "title", "description"] as const;

/**
 * `prompt` is a new Automation's default, which the user edits freely (docs/specs/automations.md#default-prompts).
 * `fields` are the ones its conditions can test.
 */
export const TRIGGER_CATALOG: Record<AutomationTriggerKind, { label: string; about: AutomationAbout; prompt: string; fields: readonly AutomationConditionField[] }> = {
  "pull_request.opened": {
    label: "Pull request opened",
    about: "pull_request",
    fields: PULL_REQUEST_FIELDS,
    prompt: [
      "A pull request was opened in this repository. The details are below this prompt.",
      "",
      "1. Read the pull request and its diff with `gh pr view <link>` and `gh pr diff <link>`, with the link from the Pull request line below.",
      "2. Review the change for bugs and for breaks of this repository's rules.",
      "3. Post what you find as one review with `gh pr review <link> --comment`. Do not push to the pull request's branch.",
    ].join("\n"),
  },
  "pull_request.merged": {
    label: "Pull request merged",
    about: "pull_request",
    fields: PULL_REQUEST_FIELDS,
    prompt: [
      "A pull request was merged in this repository. The details are below this prompt.",
      "",
      "1. Read the pull request and its diff with `gh pr view <link>` and `gh pr diff <link>`, with the link from the Pull request line below.",
      "2. Find what the change leaves to do: docs, a changelog entry, or follow-up work its description or review mentions.",
      "3. Report what you find in this thread. Do not push to the target branch.",
    ].join("\n"),
  },
  "pull_request.closed": {
    label: "Pull request closed",
    about: "pull_request",
    fields: PULL_REQUEST_FIELDS,
    prompt: [
      "A pull request was closed without merging in this repository. The details are below this prompt.",
      "",
      "1. Read the pull request, its comments, and its diff with `gh pr view <link> --comments` and `gh pr diff <link>`, with the link from the Pull request line below.",
      "2. Find out why it was closed, and whether any of its work should be kept.",
      "3. Report what you find in this thread. Do not reopen the pull request or push to its branch.",
    ].join("\n"),
  },
  "task.created": {
    label: "Task created",
    about: "task",
    fields: TASK_FIELDS,
    prompt: [
      "A task was created in this project. The details are below this prompt.",
      "",
      "1. Read the task with `convoy tasks get <ref>`, with the ref from the Task line below.",
      "2. Check that its description says what to do and how to verify it. Ask in a task comment about anything that is missing.",
      "3. Report what you find in this thread. Do not change the task's status.",
    ].join("\n"),
  },
  "task.status_changed": {
    label: "Task status changed",
    about: "task",
    fields: ["new_status", "old_status", ...TASK_FIELDS],
    prompt: [
      "A task's status changed in this project. The details are below this prompt.",
      "",
      "1. Read the task with `convoy tasks get <ref>`, with the ref from the Task line below.",
      "2. Do the work its new status asks for.",
      "3. Report what you did in this thread.",
    ].join("\n"),
  },
};

/** The Trigger's default prompt, unedited and without slash command refs: a new Trigger swaps it for its own. */
export function isDefaultPrompt(prompt: { displayContent: string; composerDocument?: unknown }, trigger: AutomationTriggerKind): boolean {
  return !prompt.composerDocument && prompt.displayContent.trim() === TRIGGER_CATALOG[trigger].prompt;
}

export const AUTOMATION_ACTION_KINDS = ["start_thread"] as const;
export type AutomationActionKind = (typeof AUTOMATION_ACTION_KINDS)[number];

/** `needs: null` takes any event; the Action attaches whatever the event is about. */
export const ACTION_CATALOG: Record<AutomationActionKind, { label: string; needs: readonly AutomationAbout[] | null }> = {
  start_thread: { label: "Start a thread", needs: null },
};

/** The fit rule: the Action needs nothing, or needs what the Trigger is about. */
export function actionFits(action: AutomationActionKind, trigger: AutomationTriggerKind): boolean {
  const { needs } = ACTION_CATALOG[action];
  return needs === null || needs.includes(TRIGGER_CATALOG[trigger].about);
}

export const automationConditionValidator = v.object({
  field: v.string(),
  operator: v.union(...AUTOMATION_CONDITION_OPERATORS.map((operator) => v.literal(operator))),
  values: v.array(v.string()),
});
export type AutomationCondition = Infer<typeof automationConditionValidator>;

/** An event's value for each field: a list for the picked fields, the text for title and description. */
export type AutomationFieldValues = Partial<Record<AutomationConditionField, readonly string[] | string>>;

export const automationTriggerValidator = v.object({
  kind: v.union(...AUTOMATION_TRIGGER_KINDS.map((kind) => v.literal(kind))),
  // All must pass.
  conditions: v.array(automationConditionValidator),
  // Issue Triggers only (slice 5).
  outsideAuthors: v.optional(v.boolean()),
});
export type AutomationTrigger = Infer<typeof automationTriggerValidator>;

export const startThreadActionValidator = v.object({
  kind: v.literal("start_thread"),
  composer: storedComposerValidator,
  projectAgentId: v.optional(v.id("projectAgents")),
  // On: the thread stays out of the thread list (docs/specs/automations.md#background-thread).
  background: v.boolean(),
});
export type StartThreadAction = Infer<typeof startThreadActionValidator>;

export const automationActionValidator = v.union(startThreadActionValidator);
export type AutomationAction = Infer<typeof automationActionValidator>;

/** `member` is the Acting user; `project` arrives with the service account (OS-2921). */
export const automationRunAsValidator = v.union(v.literal("member"), v.literal("project"));

/** The thing an event was about, kept on its run. */
export const automationRunAboutValidator = v.union(
  v.object({ kind: v.literal("pull_request"), id: v.id("integrationPullRequests") }),
  v.object({ kind: v.literal("task"), id: v.id("tasks") })
);
export type AutomationRunAbout = Infer<typeof automationRunAboutValidator>;

/**
 * A thread's rounds: for each Automation behind it, how many times it ran on the way to this thread. Written once, at
 * creation (docs/specs/automations.md#the-round-limit).
 */
export const automationRoundsValidator = v.array(v.object({ automationId: v.id("automations"), count: v.number() }));
export type AutomationRounds = Infer<typeof automationRoundsValidator>;

/**
 * What an `unavailable` skip found gone. `checkout`: no path on the profile is a checkout of the event's repository.
 * `path`: a task run's stored path is gone from the profile, or can no longer hold a worktree.
 */
export const AUTOMATION_MISSING = ["acting_user", "cli_profile", "agent", "checkout", "path"] as const;
export type AutomationMissing = (typeof AUTOMATION_MISSING)[number];

export const automationRunOutcomeValidator = v.union(v.literal("ran"), v.literal("skipped"));
export const automationSkipReasonValidator = v.union(v.literal("round_limit"), v.literal("unavailable"), v.literal("run_limit"), v.literal("failed"));
export const automationMissingValidator = v.union(...AUTOMATION_MISSING.map((missing) => v.literal(missing)));

/** The last run, on the Automation's row for the settings list. */
export const automationLastRunValidator = v.object({
  at: v.number(),
  outcome: automationRunOutcomeValidator,
  reason: v.optional(automationSkipReasonValidator),
  missing: v.optional(automationMissingValidator),
});
export type AutomationLastRun = Infer<typeof automationLastRunValidator>;

/** The run limit's fixed hourly window: when it started and how many runs it has had (docs/specs/automations.md#the-run-limit). */
export const automationRunWindowValidator = v.object({ startedAt: v.number(), count: v.number() });

/** Runs per hour when the project sets none. */
export const DEFAULT_RUNS_PER_HOUR = 100;
export const MAX_RUNS_PER_HOUR = 10_000;
