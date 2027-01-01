import {
  AlignLeft,
  Clock,
  Hash,
  Link,
  ToggleLeft,
  Type,
  ListChecks,
  ScanSearch,
  CircleArrowRight,
  History,
  ListTodo,
  Shapes,
  BookMarked,
  BookOpen,
  GitBranch,
  Heading,
  UserRound,
  CircleCheck,
  CircleDot,
  CircleX,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  MessageSquarePlus,
  Plug,
  SquarePlus,
  Tag,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type {
  AutomationActionKind,
  AutomationCondition,
  AutomationConditionField,
  AutomationConditionOperator,
  AutomationEventSource,
  AutomationLastRun,
  AutomationMissing,
  AutomationRunAs,
  AutomationTriggerKind,
} from "@/convex/lib/contracts/automations";
import type { AutomationToolList } from "@/convex/integrations/lib/validators";
import type { EventBlock, EventField } from "@/convex/lib/contracts/integrations";
import { editsText, visibleName } from "@/lib/integrations/naming";

// The catalogs' looks; what each Trigger is about and what each Action needs live in the contract.

export const TRIGGER_UI: Record<AutomationTriggerKind, { icon: LucideIcon; group: string; when: string }> = {
  "pull_request.opened": { icon: GitPullRequest, group: "Pull requests", when: "a pull request opens" },
  "pull_request.merged": { icon: GitMerge, group: "Pull requests", when: "a pull request is merged" },
  "pull_request.closed": { icon: GitPullRequestClosed, group: "Pull requests", when: "a pull request is closed without merging" },
  "task.created": { icon: SquarePlus, group: "Tasks", when: "a task is created" },
  "task.status_changed": { icon: Workflow, group: "Tasks", when: "a task's status changes" },
  "issue.opened": { icon: CircleDot, group: "GitHub Issues", when: "an issue opens" },
  "issue.closed": { icon: CircleCheck, group: "GitHub Issues", when: "an issue is closed" },
  "issue.labeled": { icon: Tag, group: "GitHub Issues", when: "a label is added to an issue" },
  "commit.checks_failed": { icon: CircleX, group: "Checks", when: "checks fail on a branch" },
  "connection.event": { icon: Plug, group: "Connections", when: "something happens in a connection" },
};

export const ACTION_UI: Record<AutomationActionKind, { icon: LucideIcon; does: string }> = {
  start_thread: { icon: MessageSquarePlus, does: "start a thread" },
  create_task: { icon: SquarePlus, does: "create a task" },
  generate_pr_guide: { icon: BookOpen, does: "generate a PR Guide" },
};

export interface AutomationTemplate {
  id: string;
  name: string;
  trigger: AutomationTriggerKind;
  action: AutomationActionKind;
  prompt?: string;
  icon: LucideIcon;
  color: string;
}

export const AUTOMATION_TEMPLATES: AutomationTemplate[] = [
  {
    id: "pr-guide", name: "Write a PR Guide", trigger: "pull_request.opened", action: "generate_pr_guide",
    icon: BookOpen, color: "text-teal-600 dark:text-teal-400",
  },
  {
    id: "issue-task", name: "Issue to task", trigger: "issue.opened", action: "create_task",
    icon: CircleDot, color: "text-violet-600 dark:text-violet-400",
  },
  {
    id: "debug-checks", name: "Debug failures", trigger: "commit.checks_failed", action: "start_thread",
    icon: ScanSearch, color: "text-sky-600 dark:text-sky-400",
  },
  {
    id: "plan-tasks", name: "Plan new tasks", trigger: "task.created", action: "start_thread",
    prompt: "Read the new task with `convoy tasks get <ref>` using the Task line below. Draft a plan in this thread with steps, open questions, and how to verify the work. Leave the task and code unchanged.",
    icon: ListChecks, color: "text-amber-600 dark:text-amber-400",
  },
];

const CONDITION_UI: Record<AutomationConditionField, { icon: LucideIcon }> = {
  repository: { icon: BookMarked },
  target_branch: { icon: GitBranch },
  labels: { icon: Tag },
  author: { icon: UserRound },
  title: { icon: Heading },
  description: { icon: AlignLeft },
  list: { icon: ListTodo },
  task_type: { icon: Shapes },
  task_label: { icon: Tag },
  new_status: { icon: CircleArrowRight },
  old_status: { icon: History },
  added_label: { icon: Tag },
  branch: { icon: GitBranch },
};

const KIND_ICON: Record<EventField["kind"], LucideIcon> = { text: AlignLeft, name: Type, list: Tag, number: Hash, boolean: ToggleLeft, choice: ListChecks, id: Hash, link: Link, time: Clock };

/** A field of Convoy's own has its icon. One of a connection's event (`kind`) has the icon of its kind. */
export const conditionIcon = (field: string, kind?: EventField["kind"]): LucideIcon => (kind ? KIND_ICON[kind] : CONDITION_UI[field as AutomationConditionField].icon);

/** The operator's name in the form: a list, such as Labels, reads "Any of", a yes or no "Is", and any other field "Is any of". */
export function operatorLabel(kind: EventField["kind"] | undefined, operator: AutomationConditionOperator): string {
  const anyOf = kind === "list" ? "Any of" : kind === "boolean" ? "Is" : "Is any of";
  const labels: Record<AutomationConditionOperator, string> = { any_of: anyOf, all_of: "All of", contains: "Contains", starts_with: "Starts with", ends_with: "Ends with", at_least: "At least", at_most: "At most" };
  return labels[operator];
}

/** The branch phrase for each operator a branch field takes; any other is counted as one more condition. */
const BRANCH_WORDS: Record<"target_branch" | "branch", Partial<Record<AutomationConditionOperator, (values: readonly string[]) => string>>> = {
  target_branch: {
    any_of: (values) => `into ${values.join(" or ")}`,
    starts_with: ([text]) => `into a branch starting with ${text}`,
    contains: ([text]) => `into a branch containing ${text}`,
  },
  branch: {
    any_of: (values) => `on ${values.join(" or ")}`,
    starts_with: ([text]) => `on a branch starting with ${text}`,
    contains: ([text]) => `on a branch containing ${text}`,
  },
};

/** "from In Progress to In Review": the statuses read as words, so they are not counted. */
const STATUS_WORDS: Record<"old_status" | "new_status", (values: readonly string[]) => string> = {
  old_status: (values) => `from ${values.join(" or ")}`,
  new_status: (values) => `to ${values.join(" or ")}`,
};

/**
 * "When a pull request opens in acme/web into main, start a thread", "When checks fail in acme/web on main, start a thread"
 * (docs/specs/automations.md#ui).
 * `repositoryNames` maps ids to `owner/name`; without it the repository is left out of the words.
 * `source` is a connection's event, which keeps its name as it is: "When Linear reports “Issue created”, start a thread".
 */
export function ruleInWords(
  trigger: AutomationTriggerKind,
  actions: readonly AutomationActionKind[],
  conditions: readonly AutomationCondition[] = [],
  repositoryNames?: ReadonlyMap<string, string>,
  source?: Pick<AutomationEventSource, "name" | "service">
): string {
  // A condition with no value yet reads as no words.
  const set = conditions.filter((condition) => condition.values.some((value) => value.trim()));
  // Another service's "repository" or "branch" is none of Convoy's, so an event's conditions are only counted.
  conditions = source ? [] : set;
  const or = (values: readonly string[]) => values.join(" or ");
  const repository = repositoryNames && conditions.find((condition) => condition.field === "repository");
  const branch = conditions.find((condition) => condition.field === "target_branch" || condition.field === "branch");
  const branchWords = branch && BRANCH_WORDS[branch.field as "target_branch" | "branch"][branch.operator];
  const statuses = (["old_status", "new_status"] as const).flatMap((field) => {
    const condition = conditions.find((item) => item.field === field);
    return condition ? [STATUS_WORDS[field](condition.values)] : [];
  });
  // "in acme/web into main", whichever was added first.
  const phrases = [
    ...(repository ? [`in ${or(repository.values.map((id) => repositoryNames.get(id) ?? "a disconnected repository"))}`] : []),
    ...(branch && branchWords ? [branchWords(branch.values)] : []),
    ...statuses,
  ];
  // "When the label bug is added to an issue": the label reads as words, so it is not counted.
  const added = conditions.find((condition) => condition.field === "added_label");
  const more = set.length - phrases.length - (added ? 1 : 0);
  // "When checks fail on main": the branch takes the place of "on a branch".
  const event = added ? `the label ${or(added.values)} is added to an issue` : branch?.field === "branch" && branchWords ? "checks fail" : source ? `${visibleName(source.service)} reports “${visibleName(source.name)}”` : TRIGGER_UI[trigger].when;
  const when = [event, ...phrases].join(" ");
  const extra = more > 0 ? ` and ${more} more ${more === 1 ? "condition passes" : "conditions pass"}` : "";
  // After Create a task, the thread is the new task's.
  const does = actions.map((action, index) => (action === "start_thread" && actions[index - 1] === "create_task" ? "start a thread on it" : ACTION_UI[action].does));
  return `When ${when}${extra}, ${does.join(" and ")}`;
}

/** What an `unavailable` skip found gone (docs/specs/automations.md#automation-runs). `actingUserName` is who it ran as, when known. */
export function missingText(missing: AutomationMissing, actingUserName?: string): string {
  const text: Record<AutomationMissing, string> = {
    acting_user: `${actingUserName ?? "The member it ran as"} can no longer run this automation in this workspace`,
    cli_profile: actingUserName ? `${actingUserName}'s CLI profile is gone` : "The CLI profile is gone",
    agent: "The workspace agent is gone",
    checkout: "The CLI profile has no checkout of the repository",
    path: "The path it runs in is gone from the CLI profile, or can no longer hold a worktree",
    list: "The List for new tasks is archived or deleted",
    workspace: "The automation space is not ready, or its team environment is no longer connected",
    grant: "This automation's permissions for the workspace are gone",
  };
  return text[missing];
}

/** What to do about the problem `automationProblem` names, for the Automation's page; null when the banner carries its own action. */
export function problemNextStep(automation: Parameters<typeof automationProblem>[0] & { runAs?: AutomationRunAs }): string | null {
  if (automation.pauseReason === "run_limit") return null;
  if (automation.goneList === "create_task") return "Runs skip until you pick another List below, or restore this one.";
  if (automation.goneList === "condition") return "That List gets no new tasks. Pick another List in the conditions, or remove it.";
  const { lastRun } = automation;
  // The runner records one reason for both caps: this Automation's 3 rounds, or 20 Automations in the chain.
  if (lastRun?.reason === "round_limit") return "Automations reacting to each other's work reached the limit, so it skipped. A change by a person starts the count again.";
  if (lastRun?.reason !== "unavailable" || !lastRun.missing || lastRun.missing === "list") return null;
  const steps: Record<Exclude<AutomationMissing, "list">, string> = {
    acting_user: "Save a change to the trigger or action to run it as you.",
    cli_profile: "Pick your CLI profile in the composer and save.",
    agent: "Pick another agent in the composer, or none, and save.",
    checkout: "Add a checkout of the repository to the CLI profile, or pick another path in the composer.",
    path: "Pick another path in the composer and save.",
    workspace: "Retry the automation space below, or ask an admin to connect a team environment.",
    // A member's rule holds no grants: its skip was an event accepted as Project before the switch.
    grant: automation.runAs === "project" ? "Pause and resume the automation to grant it again." : "An event from before the switch to Me was dropped. New events run as set below.",
  };
  return steps[lastRun.missing];
}

/** The warning a row shows in place of its last result, or null when there is none. */
export function automationProblem(automation: {
  pauseReason?: "run_limit";
  runWindow?: { count: number };
  lastRun?: AutomationLastRun;
  actingUser: { name: string };
  goneList?: "create_task" | "condition";
  toolsPaused?: true;
  startBlock?: EventBlock;
  trigger?: { source?: unknown };
}): string | null {
  if (automation.pauseReason === "run_limit") return `Paused after ${automation.runWindow?.count ?? "too many"} runs in an hour`;
  if (automation.startBlock === "gone") return "The connection it starts on is gone";
  if (automation.startBlock === "resource") return "Its connection lost access to what it starts on";
  if (automation.startBlock === "waiting") return "Doesn't start until an admin allows it";
  if (automation.toolsPaused && automation.trigger?.source) return "Doesn't start until an admin approves an edit";
  if (automation.goneList === "create_task") return missingText("list");
  if (automation.goneList === "condition") return "A List in its conditions is archived or deleted";
  const { lastRun } = automation;
  // The List is back, so the next run works: its last skip is no warning.
  if (lastRun?.reason === "unavailable" && lastRun.missing && lastRun.missing !== "list") return missingText(lastRun.missing, automation.actingUser.name);
  if (lastRun?.reason === "precheck_failed") return "The last precheck failed";
  if (lastRun?.reason === "failed") return "The last run failed";
  if (lastRun?.reason === "round_limit") return "Round limit reached";
  if (automation.toolsPaused) return "Asks before each change until an admin approves an edit";
  return null;
}

/** "Sam edited the agent Triage. This automation asks before each change until you approve the edit." One on a connection's event doesn't even start (`starts`). */
export function pausedText(edits: NonNullable<AutomationToolList["paused"]>, admin: boolean, starts = true): string {
  const it = edits.every(({ kind }) => kind === "automation") ? "It" : "This automation";
  return `${editsText(edits)}. ${it} ${starts ? "asks before each change" : "doesn't start"} until ${admin ? "you approve" : "a workspace admin approves"} the ${edits.length > 1 ? "edits" : "edit"}.`;
}
