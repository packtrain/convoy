import { v, type Infer } from "convex/values";
import type { Doc } from "../../_generated/dataModel";
import { storedComposerValidator } from "./storedComposer";
import { cliEffortValidator, cliModelValidator, cliTypeValidator, statusValidator } from "./validators";
import { isTrustedAuthor, settledReviewThreadValidator } from "./github";
import { eventField, settingValue, type EventField, type SettingValue } from "./integrations";

// Stored Automation shapes and the two catalogs (docs/specs/automations.md#the-catalog).
// The stored shape is wider than v1's UI, so conditions and chains need no migration.

/** What a Trigger's event is about, and what an Action needs. */
export type AutomationAbout = "pull_request" | "issue" | "task" | "commit" | "connection_event";

/** Trigger kinds, named as their bus events. Each arrives in its spec slice. */
export const AUTOMATION_TRIGGER_KINDS = [
  "pull_request.opened",
  "pull_request.merged",
  "pull_request.closed",
  "task.created",
  "task.status_changed",
  "issue.opened",
  "issue.closed",
  "issue.labeled",
  "commit.checks_failed",
  "connection.event",
] as const;
export type AutomationTriggerKind = (typeof AUTOMATION_TRIGGER_KINDS)[number];

export const AUTOMATION_CONDITION_OPERATORS = ["any_of", "all_of", "contains", "starts_with", "ends_with", "at_least", "at_most"] as const;
export type AutomationConditionOperator = (typeof AUTOMATION_CONDITION_OPERATORS)[number];
/** The operators that take one typed text instead of picks. */
export const TEXT_OPERATORS: Record<AutomationConditionOperator, boolean> = { any_of: false, all_of: false, contains: true, starts_with: true, ends_with: true, at_least: true, at_most: true };

/** One field of a Trigger's event (docs/specs/automations.md#the-fields-of-an-event). `path` is what a condition stores. */
export type TriggerField = EventField & { operators: readonly AutomationConditionOperator[] };

/** The operators that each kind of field takes. Nobody compares an ID, a link or a time, so those are no conditions. */
export const KIND_OPERATORS: Record<EventField["kind"], readonly AutomationConditionOperator[]> = {
  text: ["contains", "starts_with", "ends_with"],
  name: ["any_of", "starts_with", "contains"],
  list: ["any_of", "all_of"],
  number: ["any_of", "at_least", "at_most"],
  boolean: ["any_of"],
  choice: ["any_of"],
  id: [],
  link: [],
  time: [],
};

/** The fields of Convoy's own Triggers. A connection's event brings its own. Some take fewer operators than their kind (docs/specs/automations.md#conditions). */
export const TRIGGER_FIELDS = {
  repository: { label: "Repository", kind: "name", operators: ["any_of"] },
  target_branch: { label: "Target branch", kind: "name", operators: ["any_of", "starts_with", "contains"] },
  labels: { label: "Labels", kind: "list", operators: ["any_of", "all_of"] },
  author: { label: "Author", kind: "name", operators: ["any_of"] },
  title: { label: "Title", kind: "text", operators: ["contains", "starts_with", "ends_with"] },
  description: { label: "Description", kind: "text", operators: ["contains"] },
  // Task fields. A List is stored by its list key, a label by its id, a task type by its key.
  list: { label: "List", kind: "name", operators: ["any_of"] },
  task_type: { label: "Task type", kind: "choice", operators: ["any_of"] },
  task_label: { label: "Label", kind: "name", operators: ["any_of"] },
  new_status: { label: "New status", kind: "choice", operators: ["any_of"] },
  old_status: { label: "Old status", kind: "choice", operators: ["any_of"] },
  // Label added to an issue: the label that was added, by name.
  added_label: { label: "Label added", kind: "name", operators: ["any_of"] },
  // Checks failed on a branch: the branch, by name.
  branch: { label: "Branch", kind: "name", operators: ["any_of", "starts_with", "contains"] },
} as const satisfies Record<string, Pick<TriggerField, "label" | "kind" | "operators">>;
export type AutomationConditionField = keyof typeof TRIGGER_FIELDS;

/** The fields the pull request Triggers' conditions test. */
const PULL_REQUEST_FIELDS = ["repository", "target_branch", "labels", "author", "title", "description"] as const;
/** The fields the issue Triggers' conditions test; Label added to an issue tests the added label instead of the labels and author. */
const ISSUE_FIELDS = ["repository", "labels", "author", "title", "description"] as const;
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
  "issue.opened": {
    label: "Issue opened",
    about: "issue",
    fields: ISSUE_FIELDS,
    prompt: [
      "An issue was opened in this repository. The details are below this prompt.",
      "",
      "1. Read the issue with `gh issue view <link> --comments`, with the link from the Issue line below.",
      "2. Find where in the code the problem lies, and what a fix would take.",
      "3. Report what you find in this thread. Do not push a fix or comment on the issue.",
    ].join("\n"),
  },
  "issue.closed": {
    label: "Issue closed",
    about: "issue",
    fields: ISSUE_FIELDS,
    prompt: [
      "An issue was closed in this repository. The details are below this prompt.",
      "",
      "1. Read the issue with `gh issue view <link> --comments`, with the link from the Issue line below.",
      "2. Find out how it was resolved, and whether anything it asked for is still left to do.",
      "3. Report what you find in this thread. Do not reopen the issue.",
    ].join("\n"),
  },
  "issue.labeled": {
    label: "Label added to an issue",
    about: "issue",
    fields: ["repository", "added_label", "title", "description"],
    prompt: [
      "A label was added to an issue in this repository. The details are below this prompt.",
      "",
      "1. Read the issue with `gh issue view <link> --comments`, with the link from the Issue line below.",
      "2. Do the work the label asks for.",
      "3. Report what you did in this thread. Do not push a fix or comment on the issue.",
    ].join("\n"),
  },
  "commit.checks_failed": {
    label: "Checks failed on a branch",
    about: "commit",
    fields: ["repository", "branch"],
    prompt: [
      "Checks failed on a branch of this repository. The details are below this prompt.",
      "",
      "1. Open each failed check's link from the Failed checks lines below, and read its log, with `gh run view <run id> --log-failed` for a GitHub Actions job.",
      "2. Read the commit with `git fetch origin <sha>` and `git show <sha>`, with the full SHA at the end of the Commit line's link below, without switching branches, and find the cause.",
      "3. Report the cause and a fix in this thread. Do not push to the branch.",
    ].join("\n"),
  },
  // Which event of which connection is its `source`, whose name people read instead of this label.
  "connection.event": {
    label: "Event in a connection",
    about: "connection_event",
    fields: [],
    prompt: [
      "Something happened in a connected service. The details are below this prompt.",
      "",
      "1. Read the details, and find the parts of this repository they are about.",
      "2. Work out what has to be done, and what it would take.",
      "3. Report what you find in this thread. Do not change anything in the service.",
    ].join("\n"),
  },
};

/** What a Trigger's event says: Convoy's own fields, or `eventFields` of a connection's event. */
export function fieldsOf(kind: AutomationTriggerKind, eventFields: readonly EventField[] = []): TriggerField[] {
  if (kind === "connection.event") return eventFields.map((field) => ({ ...field, operators: KIND_OPERATORS[field.kind] }));
  return TRIGGER_CATALOG[kind].fields.map((path) => ({ path, options: [], listed: false, ...TRIGGER_FIELDS[path] }));
}

/** The Trigger's default prompt, unedited and without slash command refs: a new Trigger swaps it for its own. */
export function isDefaultPrompt(prompt: { displayContent: string; composerDocument?: unknown }, trigger: AutomationTriggerKind): boolean {
  return !prompt.composerDocument && prompt.displayContent.trim() === TRIGGER_CATALOG[trigger].prompt;
}

export const AUTOMATION_ACTION_KINDS = ["start_thread", "create_task", "generate_pr_guide"] as const;
export type AutomationActionKind = (typeof AUTOMATION_ACTION_KINDS)[number];
export const automationActionKindValidator = v.union(...AUTOMATION_ACTION_KINDS.map((kind) => v.literal(kind)));

/** `needs: null` takes any event; the Action attaches whatever the event is about. `adds` is what it hands the Action after it. */
export const ACTION_CATALOG: Record<AutomationActionKind, { label: string; needs: readonly AutomationAbout[] | null; adds: AutomationAbout | null }> = {
  start_thread: { label: "Start a thread", needs: null, adds: null },
  create_task: { label: "Create a task", needs: ["pull_request", "issue", "commit", "connection_event"], adds: "task" },
  generate_pr_guide: { label: "Generate a PR Guide", needs: ["pull_request"], adds: null },
};

/** The fit rule: the Action needs nothing, or what the Trigger is about or an earlier Action added (docs/specs/automations.md#the-fit-rule). */
export function actionFits(action: AutomationActionKind, trigger: AutomationTriggerKind, earlier: readonly AutomationActionKind[] = []): boolean {
  const { needs } = ACTION_CATALOG[action];
  const has = [TRIGGER_CATALOG[trigger].about, ...earlier.flatMap((kind) => ACTION_CATALOG[kind].adds ?? [])];
  return needs === null || needs.some((about) => has.includes(about));
}

/** v1's Actions: one, or Create a task followed by Start a thread on the new task. */
export function isAllowedActionList(kinds: readonly AutomationActionKind[]): boolean {
  return kinds.length === 1 || (kinds.length === 2 && kinds[0] === "create_task" && kinds[1] === "start_thread");
}

export const automationConditionValidator = v.object({
  field: v.string(),
  operator: v.union(...AUTOMATION_CONDITION_OPERATORS.map((operator) => v.literal(operator))),
  values: v.array(v.string()),
  // A connection's field: what it's called and what it holds, from the service's catalog.
  label: v.optional(v.string()),
  kind: v.optional(eventField.fields.kind),
});
export type AutomationCondition = Infer<typeof automationConditionValidator>;

/** An event's value for each field: a list for the picked fields, the text for title and description. */
export type AutomationFieldValues = Partial<Record<string, readonly string[] | string>>;

/**
 * One value of an event's settings. `shown`: the name of what an ID stands for, as the service gave it. `chosen`: this save names it, which only a client says
 * and nothing stores (docs/specs/connectors.md#settings-that-belong-to-another).
 */
export const eventSettingValue = v.object({ name: v.string(), label: v.string(), value: settingValue, shown: v.optional(v.string()), chosen: v.optional(v.boolean()) });

/** The event of a connection that starts the automation. The server fills in every name and the version (docs/specs/connectors.md#events). */
export const automationEventSourceValidator = v.object({
  connectionId: v.id("connectorConnections"),
  provider: v.string(),
  /** The service's name, such as "Linear". */
  service: v.string(),
  event: v.string(),
  name: v.string(),
  version: v.string(),
  settings: v.array(eventSettingValue),
});
export type AutomationEventSource = Infer<typeof automationEventSourceValidator>;

/** Quoted when it could pass for more than one value. */
const oneValue = (value: SettingValue): string => {
  if (Array.isArray(value)) return value.map((item) => (item.includes(",") ? JSON.stringify(item) : oneValue(item))).join(", ");
  return /["·\p{C}]/u.test(String(value)) ? JSON.stringify(String(value)) : String(value);
};

/** "Card moved · From list: Done": the event with its settings, as an admin allows it. */
export const eventSourceName = ({ name, settings }: Pick<AutomationEventSource, "name" | "settings">) =>
  [name, ...settings.map(({ label, value, shown }) => `${label}: ${oneValue(shown ?? value)}`)].join(" · ");

export const automationTriggerValidator = v.object({
  kind: v.union(...AUTOMATION_TRIGGER_KINDS.map((kind) => v.literal(kind))),
  // All must pass.
  conditions: v.array(automationConditionValidator),
  // Issue Triggers only (slice 5).
  outsideAuthors: v.optional(v.boolean()),
  // `connection.event` only, which always has it.
  source: v.optional(automationEventSourceValidator),
});
export type AutomationTrigger = Infer<typeof automationTriggerValidator>;

export const startThreadActionValidator = v.object({
  kind: v.literal("start_thread"),
  checkScript: v.optional(v.string()),
  checkTimeoutSeconds: v.optional(v.number()),
  skipReason: v.optional(v.string()),
  composer: storedComposerValidator,
  projectAgentId: v.optional(v.id("projectAgents")),
  // On: the thread stays out of the thread list (docs/specs/automations.md#background-thread).
  background: v.boolean(),
});
export type StartThreadAction = Infer<typeof startThreadActionValidator>;

/**
 * The task's List by list key (`list:<id>` or `system:backlog`); without a type or label, the issue import's or the default.
 * Without a title or description, what Convoy writes for the event; both can name its fields (docs/specs/automations.md#the-tasks-title-and-description).
 */
export const createTaskActionValidator = v.object({
  kind: v.literal("create_task"),
  listKey: v.string(),
  taskTypeKey: v.optional(v.string()),
  labelId: v.optional(v.id("projectLabels")),
  title: v.optional(v.string()),
  description: v.optional(v.string()),
});
export type CreateTaskAction = Infer<typeof createTaskActionValidator>;

/** A project run's runtime: the project's Space is its profile and path, so no member picks one (docs/specs/automations.md#run-as-project). */
export const projectRunComposerValidator = v.object({
  cliType: cliTypeValidator,
  cliModel: v.optional(cliModelValidator),
  cliEffort: v.optional(cliEffortValidator),
  mode: v.optional(v.string()),
});
export type ProjectRunComposer = Infer<typeof projectRunComposerValidator>;

/** The Guide run the Generate guide button starts; the prompt is built at run time, so the stored one is empty (docs/specs/automations.md#generate-a-pr-guide). */
export const generatePrGuideActionValidator = v.object({
  kind: v.literal("generate_pr_guide"),
  // A project run's composer has no profile: Convoy runs it in the project's Space.
  composer: v.union(storedComposerValidator, projectRunComposerValidator),
  // Replaces the project's Guide prompt; unset uses it.
  guidePrompt: v.optional(v.string()),
});
export type GeneratePrGuideAction = Infer<typeof generatePrGuideActionValidator>;

/** The Actions that start a thread from a stored composer. */
export type ThreadAction = StartThreadAction | GeneratePrGuideAction;

export const automationActionValidator = v.union(startThreadActionValidator, createTaskActionValidator, generatePrGuideActionValidator);
export type AutomationAction = Infer<typeof automationActionValidator>;

const sentText = v.optional(v.union(v.string(), v.null()));
/** An Action as a client sends it. A created task's text that is left out stays as it was, since older clients don't know it; null takes it away. */
export const sentActionValidator = v.union(startThreadActionValidator, createTaskActionValidator.omit("title", "description").extend({ title: sentText, description: sentText }), generatePrGuideActionValidator);
export type SentAction = Infer<typeof sentActionValidator>;

/** `member` is the Acting user; `project` is the project's service account (docs/specs/automations.md#run-as-project). */
export const automationRunAsValidator = v.union(v.literal("member"), v.literal("project"));
export type AutomationRunAs = Infer<typeof automationRunAsValidator>;

/** Whether its threads can use integrations without asking: it starts one, as a member (docs/specs/connectors.md#allow-for-an-automation). */
export const usesIntegrations = ({ runAs, actions }: { runAs: AutomationRunAs; actions: { kind: string }[] }) => runAs === "member" && actions.some(({ kind }) => kind === "start_thread");

/** Whether an admin can allow it anything: its threads' tools, or the event it starts on (docs/specs/connectors.md#who-may-use-an-event). */
export const canBeAllowed = (automation: Parameters<typeof usesIntegrations>[0] & { trigger: Pick<AutomationTrigger, "source"> }) => usesIntegrations(automation) || automation.trigger.source !== undefined;

/** What an automation made a task for. `item` names the connection, its event and the item's ID (docs/specs/automations.md#one-task-for-each-item). */
export const madeFromValidator = v.object({ automationId: v.id("automations"), item: v.string() });

/** A change to what an automation does, or to what its threads read. `name` is the agent's, the saved prompt's or the skill's. */
export const automationChange = v.object({
  kind: v.union(v.literal("automation"), v.literal("agent"), v.literal("prompt"), v.literal("skill")),
  name: v.optional(v.string()),
});
export type AutomationChange = Infer<typeof automationChange>;

/** The thing an event was about, kept on its run. */
// What the runs list links it by, with no read: a repository ID survives a rename; a commit's GitHub URL needs `owner/name`.
// Optional for rows written before OS-3107.
export const automationRunAboutValidator = v.union(
  v.object({ kind: v.literal("pull_request"), id: v.id("integrationPullRequests"), repositoryId: v.optional(v.id("integrationRepositories")), number: v.optional(v.number()) }),
  v.object({ kind: v.literal("task"), id: v.id("tasks") }),
  v.object({ kind: v.literal("issue"), id: v.id("integrationIssues"), repositoryId: v.optional(v.id("integrationRepositories")), number: v.optional(v.number()) }),
  v.object({ kind: v.literal("commit"), repositoryId: v.id("integrationRepositories"), sha: v.string(), repository: v.optional(v.string()) }),
  // `url` is the service's own link, when the event has one.
  v.object({ kind: v.literal("connection_event"), provider: v.string(), url: v.optional(v.string()) })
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
 * `path`: a task run's stored path is gone from the profile, or can no longer hold a worktree. `list`: Create a task's List is gone.
 */
export const AUTOMATION_MISSING = ["acting_user", "cli_profile", "agent", "checkout", "path", "list", "workspace", "grant"] as const;
export type AutomationMissing = (typeof AUTOMATION_MISSING)[number];

// `queued`: a project run waiting for the project's Space to finish setting up (docs/specs/automations.md#run-as-project).
export const automationRunOutcomeValidator = v.union(v.literal("ran"), v.literal("skipped"), v.literal("queued"), v.literal("pending"));
/** The skip reasons that the runs list gets. A stored one that isn't here goes out as one of them, for open tabs and older CLIs (docs/specs/automations.md#automation-runs). */
export const automationRunReasonValidator = v.union(v.literal("round_limit"), v.literal("unavailable"), v.literal("run_limit"), v.literal("failed"), v.literal("precheck"), v.literal("precheck_failed"));
export const automationSkipReasonValidator = v.union(...automationRunReasonValidator.members, v.literal("has_task"));
export const automationMissingValidator = v.union(...AUTOMATION_MISSING.map((missing) => v.literal(missing)));

/** The last run, on the Automation's row for the settings list. */
export const automationLastRunValidator = v.object({
  runId: v.optional(v.id("automationRuns")),
  exitCode: v.optional(v.number()),
  error: v.optional(v.string()),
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

/** A pull request event's subject for its run: the pull request and the project's link to its repository. */
export const automationPullRequestSubjectValidator = v.object({
  kind: v.literal("pull_request"),
  id: v.id("integrationPullRequests"),
  linkId: v.id("integrationRepositoryLinks"),
});

/** An issue event's subject for its run: the issue and the project's link to its repository (docs/specs/automations.md#github-transitions). */
export const automationIssueSubjectValidator = v.object({
  kind: v.literal("issue"),
  id: v.id("integrationIssues"),
  linkId: v.id("integrationRepositoryLinks"),
  // Label added to an issue: the label, by name.
  label: v.optional(v.string()),
});

/** A failed check as `commit.checks_failed` carries it: one line of its name, and its link when it is an http(s) URL. */
export const failedCheckValidator = v.object({ name: v.string(), url: v.union(v.string(), v.null()) });

/** What `commit.checks_failed` reports: the branch, and its head's failed checks, the first ones listed and how many more. */
export const checksFailedPayloadValidator = v.object({ branch: v.string(), checks: v.array(failedCheckValidator), more: v.number() });

/** The commit `commit.checks_failed` is about, and what failed on it. */
export const failedCommitValidator = v.object({ repositoryId: v.id("integrationRepositories"), sha: v.string(), ...checksFailedPayloadValidator.fields });

/** A commit event's subject for its run: the failed commit and the project's link to its repository. */
export const automationCommitSubjectValidator = v.object({ kind: v.literal("commit"), ...failedCommitValidator.fields, linkId: v.id("integrationRepositoryLinks") });

/** A commit's values for its Trigger's conditions. */
export function commitFields(commit: { repositoryId: string; branch: string }): AutomationFieldValues {
  return { repository: [commit.repositoryId], branch: [commit.branch] };
}

/** The issue's body GitHub returned, or why the read failed (docs/specs/automations.md#conditions). */
export const automationIssueReadValidator = v.union(v.object({ kind: v.literal("body"), body: v.string() }), v.object({ kind: v.literal("error"), error: v.string() }));
export type AutomationIssueRead = Infer<typeof automationIssueReadValidator>;

/** An issue run needs the issue's body, which Convoy does not store: a description condition tests it, or Create a task imports it. */
export function needsIssueBody(rule: { trigger: Pick<AutomationTrigger, "conditions">; actions: readonly { kind: AutomationActionKind }[] }): boolean {
  return rule.trigger.conditions.some((condition) => condition.field === "description") || rule.actions.some((action) => action.kind === "create_task");
}

/** How each operator tests an event's values, lowercased, against the condition's. */
const MATCHES: Record<AutomationConditionOperator, (has: readonly string[], wanted: readonly string[]) => boolean> = {
  any_of: (has, wanted) => wanted.some((item) => has.includes(item)),
  all_of: (has, wanted) => wanted.every((item) => has.includes(item)),
  contains: (has, [text = ""]) => has.some((item) => item.includes(text)),
  starts_with: (has, [text = ""]) => has.some((item) => item.startsWith(text)),
  ends_with: (has, [text = ""]) => has.some((item) => item.endsWith(text)),
  // One with too many digits can look equal without being it.
  at_least: (has, [least]) => has.some((item) => Number(item) > Number(least) || item === least),
  at_most: (has, [most]) => has.some((item) => Number(item) < Number(most) || item === most),
};

/** Every condition passes. Matching ignores case; text is plain, no patterns (docs/specs/automations.md#conditions). */
export function conditionsPass(conditions: readonly AutomationCondition[], fields: AutomationFieldValues): boolean {
  return conditions.every(({ field, operator, values }) => {
    const value = fields[field];
    if (value === undefined) return false;
    const has = (typeof value === "string" ? [value] : value).map((item) => item.toLowerCase());
    return MATCHES[operator](has, values.map((item) => item.toLowerCase()));
  });
}

/** What the conditions read of a stored issue. */
type StoredIssue = Pick<Doc<"integrationIssues">, "repositoryId" | "labels" | "author" | "title" | "authorAssociation" | "authorIsBot">;

/** Rule 4 and the conditions, on the stored pull request: whether its event can still run the Automation. */
export function pullRequestPassesStoredFields(automation: { trigger: Pick<AutomationTrigger, "conditions"> }, pullRequest: Doc<"integrationPullRequests">): boolean {
  const trusted = isTrustedAuthor({ association: pullRequest.authorAssociation, isBot: pullRequest.authorIsBot === true });
  return trusted && conditionsPass(automation.trigger.conditions, pullRequestFields(pullRequest));
}

/** A pull request's values for its Trigger's conditions. The repository is matched by id, so a rename breaks nothing. */
export function pullRequestFields(pullRequest: Doc<"integrationPullRequests">): AutomationFieldValues {
  return {
    repository: [pullRequest.repositoryId],
    target_branch: [pullRequest.baseRef],
    labels: pullRequest.labels,
    author: [pullRequest.author],
    title: pullRequest.title,
    description: pullRequest.description,
  };
}

/** An issue's values for its Trigger's conditions. The description is the body GitHub returned, when it was read. */
export function issueFields(issue: StoredIssue, label: string | undefined, body: string | undefined): AutomationFieldValues {
  return {
    repository: [issue.repositoryId],
    labels: issue.labels.map((item) => item.name),
    author: [issue.author],
    title: issue.title,
    ...(body !== undefined ? { description: body } : {}),
    added_label: label !== undefined ? [label] : [],
  };
}

/**
 * Rule 4 and every condition but the description, which only GitHub's copy of the issue can answer: what the run and
 * a waiting body read both check before a read (docs/specs/automations.md#conditions).
 */
export function issuePassesStoredFields(
  rule: { trigger: Pick<AutomationTrigger, "conditions" | "outsideAuthors"> },
  issue: StoredIssue,
  label: string | undefined
): boolean {
  if (!rule.trigger.outsideAuthors && !isTrustedAuthor({ association: issue.authorAssociation, isBot: issue.authorIsBot === true })) return false;
  return conditionsPass(rule.trigger.conditions.filter((condition) => condition.field !== "description"), issueFields(issue, label, undefined));
}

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
  automationCommitSubjectValidator,
  v.object({ kind: v.literal("connection_event"), id: v.id("connectorEvents") })
);
export type AutomationEventSubject = Infer<typeof automationEventSubjectValidator>;

export const automationPrecheckValidator = v.object({
  subject: automationEventSubjectValidator,
  revision: v.number(),
  rounds: automationRoundsValidator,
  branch: v.optional(v.string()),
});
export type AutomationPrecheck = Infer<typeof automationPrecheckValidator>;

/** A `queued` run's event: what `run` needs to run it again (docs/specs/automations.md#run-as-project). */
export const automationQueuedEventValidator = v.object({
  eventId: v.id("events"),
  triggerKind: automationTriggerValidator.fields.kind,
  subject: automationEventSubjectValidator,
  runAs: v.optional(automationRunAsValidator),
});
export type AutomationQueuedEvent = Infer<typeof automationQueuedEventValidator>;

// A project-run Automation's grants, by integration, resource and action (docs/specs/automations.md#run-as-project).
export const projectGrantIntegrationValidator = v.union(v.literal("github"), v.literal("convoy"));
export const projectGrantResourceValidator = v.union(v.literal("repository"), v.literal("pull_request_guide"));
export const projectGrantActionValidator = v.union(v.literal("read"), v.literal("submit"));
export type ProjectGrant = { integration: Infer<typeof projectGrantIntegrationValidator>; resource: Infer<typeof projectGrantResourceValidator>; action: Infer<typeof projectGrantActionValidator> };

export const GUIDE_REPOSITORY_READ: ProjectGrant = { integration: "github", resource: "repository", action: "read" };
export const GUIDE_SUBMIT: ProjectGrant = { integration: "convoy", resource: "pull_request_guide", action: "submit" };

/** The grants each Action needs to run as Project; null: it cannot run as Project yet. */
export const PROJECT_RUN_GRANTS: Record<AutomationActionKind, readonly ProjectGrant[] | null> = {
  start_thread: null,
  create_task: null,
  generate_pr_guide: [GUIDE_REPOSITORY_READ, GUIDE_SUBMIT],
};
