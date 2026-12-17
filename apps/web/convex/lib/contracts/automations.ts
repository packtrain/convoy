import { v, type Infer } from "convex/values";
import { storedComposerValidator } from "./storedComposer";

// Stored Automation shapes and the two catalogs (docs/specs/automations.md#the-catalog).
// The stored shape is wider than v1's UI, so conditions and chains need no migration.

/** What a Trigger's event is about, and what an Action needs. */
export type AutomationAbout = "pull_request" | "issue" | "task" | "commit";

/** Trigger kinds, named as their bus events. Each arrives in its spec slice. */
export const AUTOMATION_TRIGGER_KINDS = ["pull_request.opened"] as const;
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
} as const satisfies Record<string, { label: string; operators: readonly AutomationConditionOperator[] }>;
export type AutomationConditionField = keyof typeof CONDITION_FIELDS;

/**
 * `prompt` is a new Automation's default, which the user edits freely (docs/specs/automations.md#default-prompts).
 * `fields` are the ones its conditions can test.
 */
export const TRIGGER_CATALOG: Record<AutomationTriggerKind, { label: string; about: AutomationAbout; prompt: string; fields: readonly AutomationConditionField[] }> = {
  "pull_request.opened": {
    label: "Pull request opened",
    about: "pull_request",
    fields: ["repository", "target_branch", "labels", "author", "title", "description"],
    prompt: [
      "A pull request was opened in this repository. The details are below this prompt.",
      "",
      "1. Read the pull request and its diff with `gh pr view` and `gh pr diff`.",
      "2. Review the change for bugs and for breaks of this repository's rules.",
      "3. Post what you find as one review with `gh pr review --comment`. Do not push to the pull request's branch.",
    ].join("\n"),
  },
};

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
export const automationRunAboutValidator = v.union(v.object({ kind: v.literal("pull_request"), id: v.id("integrationPullRequests") }));

/** What an `unavailable` skip found gone. `checkout`: no path on the profile is a checkout of the event's repository. */
export const AUTOMATION_MISSING = ["acting_user", "cli_profile", "agent", "checkout"] as const;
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
