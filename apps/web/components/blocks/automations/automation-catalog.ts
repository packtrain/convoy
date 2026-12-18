import {
  AlignLeft,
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
  AutomationLastRun,
  AutomationMissing,
  AutomationTriggerKind,
} from "@/convex/lib/contracts/automations";

// The catalogs' looks; what each Trigger is about and what each Action needs live in the contract.

export const TRIGGER_UI: Record<AutomationTriggerKind, { icon: LucideIcon; group: string; when: string }> = {
  "pull_request.opened": { icon: GitPullRequest, group: "Pull requests", when: "a pull request opens" },
  "pull_request.merged": { icon: GitMerge, group: "Pull requests", when: "a pull request is merged" },
  "pull_request.closed": { icon: GitPullRequestClosed, group: "Pull requests", when: "a pull request is closed without merging" },
  "task.created": { icon: SquarePlus, group: "Tasks", when: "a task is created" },
  "task.status_changed": { icon: Workflow, group: "Tasks", when: "a task's status changes" },
};

export const ACTION_UI: Record<AutomationActionKind, { icon: LucideIcon; does: string }> = {
  start_thread: { icon: MessageSquarePlus, does: "start a thread" },
};

/** Catalog entries a later slice builds, listed disabled with a Soon tag (docs/specs/automations.md#ui). */
export const PLANNED_TRIGGERS: readonly { label: string; icon: LucideIcon; group: string }[] = [
  { label: "Issue opened", icon: CircleDot, group: "GitHub Issues" },
  { label: "Issue closed", icon: CircleCheck, group: "GitHub Issues" },
  { label: "Label added to an issue", icon: Tag, group: "GitHub Issues" },
  { label: "Checks failed on a branch", icon: CircleX, group: "Checks" },
];

export const PLANNED_ACTIONS: readonly { label: string; icon: LucideIcon }[] = [
  { label: "Create a task", icon: SquarePlus },
  { label: "Generate a PR Guide", icon: BookOpen },
];

export const CONDITION_UI: Record<AutomationConditionField, { icon: LucideIcon }> = {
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
};

/** The operator's name in the form; Labels reads "Any of", the single-valued fields "Is". */
export function operatorLabel(field: AutomationConditionField, operator: AutomationConditionOperator): string {
  const labels: Record<AutomationConditionOperator, string> = { any_of: field === "labels" ? "Any of" : "Is", all_of: "All of", contains: "Contains", starts_with: "Starts with", ends_with: "Ends with" };
  return labels[operator];
}

/** The branch phrase for each operator the branch takes; any other is counted as one more condition. */
const BRANCH_WORDS: Partial<Record<AutomationConditionOperator, (values: readonly string[]) => string>> = {
  any_of: (values) => `into ${values.join(" or ")}`,
  starts_with: ([text]) => `into a branch starting with ${text}`,
  contains: ([text]) => `into a branch containing ${text}`,
};

/** "from In Progress to In Review": the statuses read as words, so they are not counted. */
const STATUS_WORDS: Record<"old_status" | "new_status", (values: readonly string[]) => string> = {
  old_status: (values) => `from ${values.join(" or ")}`,
  new_status: (values) => `to ${values.join(" or ")}`,
};

/**
 * "When a pull request opens in acme/web into main, start a thread" (docs/specs/automations.md#ui).
 * `repositoryNames` maps ids to `owner/name`; without it the repository is left out of the words.
 */
export function ruleInWords(
  trigger: AutomationTriggerKind,
  actions: readonly AutomationActionKind[],
  conditions: readonly AutomationCondition[] = [],
  repositoryNames?: ReadonlyMap<string, string>
): string {
  const or = (values: readonly string[]) => values.join(" or ");
  const repository = repositoryNames && conditions.find((condition) => condition.field === "repository");
  const branch = conditions.find((condition) => condition.field === "target_branch");
  const branchWords = branch && BRANCH_WORDS[branch.operator];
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
  const more = conditions.length - phrases.length;
  const when = [TRIGGER_UI[trigger].when, ...phrases].join(" ");
  const extra = more > 0 ? ` and ${more} more ${more === 1 ? "condition passes" : "conditions pass"}` : "";
  return `When ${when}${extra}, ${actions.map((action) => ACTION_UI[action].does).join(" and ")}`;
}

/** What an `unavailable` skip found gone (docs/specs/automations.md#automation-runs). `actingUserName` is who it ran as, when known. */
export function missingText(missing: AutomationMissing, actingUserName?: string): string {
  const text: Record<AutomationMissing, string> = {
    acting_user: `${actingUserName ?? "The member it ran as"} can no longer start threads in this project`,
    cli_profile: actingUserName ? `${actingUserName}'s CLI profile is gone` : "The CLI profile is gone",
    agent: "The project agent is gone",
    checkout: "The CLI profile has no checkout of the repository",
    path: "The path it runs in is gone from the CLI profile, or can no longer hold a worktree",
  };
  return text[missing];
}

/** The warning a row shows in place of its last result, or null when there is none. */
export function automationProblem(automation: {
  pauseReason?: "run_limit";
  runWindow?: { count: number };
  lastRun?: AutomationLastRun;
  actingUser: { name: string };
}): string | null {
  if (automation.pauseReason === "run_limit") return `Paused after ${automation.runWindow?.count ?? "too many"} runs in an hour`;
  const { lastRun } = automation;
  if (lastRun?.reason === "unavailable" && lastRun.missing) return missingText(lastRun.missing, automation.actingUser.name);
  if (lastRun?.reason === "failed") return "The last run could not start a thread. See its runs";
  if (lastRun?.reason === "round_limit") return "Round limit reached";
  return null;
}
