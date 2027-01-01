import chalk from "chalk";
import { TEXT_SIGNS, isMemberComposer, type Automation, type AutomationRun, type Condition, type ConditionOptions } from "./parsers.js";

const WHEN = {
  "pull_request.opened": "a pull request opens",
  "pull_request.merged": "a pull request is merged",
  "pull_request.closed": "a pull request is closed without merging",
  "task.created": "a task is created",
  "task.status_changed": "a task's status changes",
  "issue.opened": "an issue opens",
  "issue.closed": "an issue is closed",
  "issue.labeled": "a label is added to an issue",
  "commit.checks_failed": "checks fail on a branch",
  "connection.event": "something happens in a connection",
} satisfies Record<Automation["trigger"]["kind"], string>;
const DO = { start_thread: "start a thread", create_task: "create a task", generate_pr_guide: "generate a PR Guide" } satisfies Record<Automation["actions"][number]["kind"], string>;

const NO_NAMES: ConditionOptions = {};

const MISSING = {
  acting_user: (name?: string) => `${name ?? "The member it ran as"} can no longer run this automation in this project`,
  cli_profile: (name?: string) => (name ? `${name}'s CLI profile is gone` : "The CLI profile is gone"),
  agent: () => "The project agent is gone",
  checkout: () => "The CLI profile has no checkout of the repository",
  path: () => "The path it runs in is gone from the CLI profile, or can no longer hold a worktree",
  list: () => "The List for new tasks is gone",
  workspace: () => "The project's workspace is not ready",
  grant: () => "The project's grant for this automation is gone",
} satisfies Record<NonNullable<AutomationRun["missing"]>, (name?: string) => string>;

/** "When a pull request opens, start a thread" (docs/specs/automations.md#ui). */
export function formatRule(automation: Automation): string {
  const { kind, source } = automation.trigger;
  return `When ${source ? `${source.service} reports "${source.name}"` : ((WHEN as Partial<Record<string, string>>)[kind] ?? kind)}, ${automation.actions.map((action) => DO[action.kind]).join(" and ")}`;
}

/** As `--where` takes it, so it can be pasted back: `target-branch=main,release`, `labels=bug+ui`, `title~login`. */
export function formatCondition(condition: Condition, known: ConditionOptions = NO_NAMES): string {
  // Only a field of a connection's event has a label. Its "list" isn't a List of Convoy. A label can be another field's in a later catalog, a path can't.
  const isEvent = condition.label !== undefined;
  const field = isEvent ? condition.field : condition.field.replace(/_/g, "-");
  const sign = Object.entries(TEXT_SIGNS).find(([, operator]) => operator === condition.operator)?.[0];
  if (sign) return `${field}${sign}${condition.values[0] ?? ""}`;
  const nameOf: Record<string, (value: string) => string | undefined> = {
    repository: (value) => known.repositories?.find((repository) => repository.id === value)?.name,
    list: (value) => known.lists?.find((list) => list.key === value)?.ref,
    task_label: (value) => known.labels?.find((label) => label.id === value)?.name,
  };
  const name = !isEvent && Object.hasOwn(nameOf, condition.field) ? nameOf[condition.field] : undefined;
  const names = condition.values.map((value) => name?.(value) ?? value);
  return `${field}=${names.map((value) => value.replace(/[\\,+]/g, "\\$&")).join(condition.operator === "all_of" ? "+" : ",")}`;
}

const EVENT_ERROR = "Its event couldn't be turned on";

/** The warning that takes the last result's place, or null (docs/specs/automations.md#ui). */
export function formatProblem(automation: Automation): string | null {
  if (automation.pauseReason === "run_limit") return `Paused after ${automation.runWindow?.count ?? "too many"} runs in an hour`;
  if (automation.startBlock === "gone") return "The connection it starts on is gone";
  if (automation.startBlock === "resource") return "Its connection lost access to what it starts on";
  if (automation.startBlock === "waiting") return "Doesn't start until a project admin allows it";
  if (automation.toolsPaused && automation.trigger.source) return "Doesn't start until a project admin approves an edit";
  if (automation.eventError) return EVENT_ERROR;
  const { lastRun } = automation;
  if (lastRun?.reason === "unavailable" && lastRun.missing) return MISSING[lastRun.missing](automation.actingUser.name);
  if (lastRun?.reason === "round_limit") return "Round limit reached";
  if (lastRun?.reason === "precheck_failed") return "The last precheck failed. See `automations runs`";
  return lastRun?.reason === "failed" ? "The last run failed. See `automations runs`" : null;
}

/** It names the member the run ran as, who may no longer be the Acting user. */
export function formatRunOutcome(run: AutomationRun): string {
  if (run.outcome === "pending") return "precheck pending";
  if (run.reason === "precheck") return `skipped: ${run.error ?? "Precheck returned exit 1"}`;
  if (run.reason === "precheck_failed") return `precheck failed: ${run.error}`;
  if (run.outcome === "ran") return "ran";
  if (run.outcome === "queued") return "queued: waiting for the project's workspace";
  if (run.reason === "unavailable") return `skipped: ${run.missing ? MISSING[run.missing](run.actingUserName) : "unavailable"}`;
  if (run.reason === "run_limit") return "skipped: Runs per hour reached, paused";
  if (run.reason === "round_limit") return "skipped: round limit reached";
  return `failed: ${run.error ?? "the run did not finish"}`;
}

export function formatAutomationRow(automation: Automation, names: ConditionOptions = NO_NAMES): string {
  const state = automation.paused ? chalk.yellow(" paused") : "";
  const problem = formatProblem(automation);
  const where = automation.trigger.conditions.map((condition) => formatCondition(condition, names)).join(" ");
  const last = automation.lastRun ? ` · last ${automation.lastRun.outcome} ${new Date(automation.lastRun.at).toLocaleString()}` : "";
  const rule = `${formatRule(automation)}${where ? ` where ${where}` : ""}`;
  return `${automation._id}  ${automation.name}${state}\n    ${chalk.dim(rule)}${problem ? chalk.yellow(` · ${problem}`) : chalk.dim(last)}`;
}

type ShownTool = { connection: string; operation: string; destructive: boolean };
export type AutomationTools = { allowed: ShownTool[]; requested: ShownTool[]; paused: boolean };

/** As `--allow` takes them. */
const formatTools = (tools: ShownTool[]) => tools.map((tool) => `${tool.connection}:${tool.operation}${tool.destructive ? " (can delete or overwrite)" : ""}`).join(", ");

export function printAutomation(automation: Automation, names: ConditionOptions = NO_NAMES, tools?: AutomationTools): void {
  console.log(`${automation.name}${automation.paused ? chalk.yellow(" (paused)") : ""}`);
  console.log(`  ID: ${automation._id}`);
  console.log(`  Rule: ${formatRule(automation)}`);
  console.log(`  Runs as: ${automation.runAs === "project" ? "Project" : automation.actingUser.name}`);
  for (const condition of automation.trigger.conditions) console.log(`  Where: ${formatCondition(condition, names)}`);
  const { source } = automation.trigger;
  if (source) console.log(`  Connection: ${source.connectionId}`);
  for (const { name, value, shown } of source?.settings ?? []) console.log(`  Set: ${name}=${value}${shown === undefined ? "" : ` (${shown})`}`);
  const problem = formatProblem(automation);
  if (problem) console.log(chalk.yellow(`  Warning: ${problem === EVENT_ERROR ? automation.eventError : problem}`));
  if (automation.trigger.outsideAuthors) console.log("  Outside authors: on");
  if (tools?.allowed.length) console.log(`  Runs without asking: ${formatTools(tools.allowed)}`);
  if (tools?.paused && !source) console.log(chalk.yellow("  Warning: Asks before each change until an admin approves an edit"));
  if (tools?.requested.length) console.log(`  Waiting for an admin: ${formatTools(tools.requested)}`);
  for (const action of automation.actions) {
    if (action.kind === "create_task") {
      const list = names.lists?.find((item) => item.key === action.listKey)?.ref ?? action.listKey;
      const label = action.labelId ? (names.labels?.find((item) => item.id === action.labelId)?.name ?? action.labelId) : null;
      console.log(`  Task: list ${list}${action.taskTypeKey ? ` · type ${action.taskTypeKey}` : ""}${label ? ` · label ${label}` : ""}`);
      if (action.title) console.log(`  Title: ${action.title}`);
      if (action.description !== undefined) console.log(action.description ? `  Description:\n${action.description.replace(/^/gm, "    ")}` : "  Description: none");
      continue;
    }
    const { composer } = action;
    const runtime = [composer.cliType, composer.cliModel, composer.cliEffort, composer.mode].filter(Boolean).join(" ");
    const where = isMemberComposer(composer)
      ? `profile ${composer.profileId} · path ${composer.pathId} · ${composer.workspace === "worktree" ? "new worktree" : "local"}`
      : "the project's workspace · new worktree";
    console.log(`  Thread: ${where} · ${runtime}`);
    if (action.kind === "generate_pr_guide") {
      console.log(action.guidePrompt === undefined ? "  Prompt: the project's Guide prompt (Settings → Pull requests)" : `  Guide prompt:\n${action.guidePrompt.replace(/^/gm, "    ")}`);
      continue;
    }
    console.log(`  Background thread: ${action.background ? "on" : "off"}`);
    if (action.checkScript) console.log(`  Bash precheck: ${JSON.stringify(action.checkScript)}`);
    if (action.checkScript) console.log(`  Timeout: ${action.checkTimeoutSeconds ?? 60}s`);
    if (action.skipReason) console.log(`  Reason when skipped: ${JSON.stringify(action.skipReason)}`);
    if (action.projectAgentId) console.log(`  Agent: ${action.projectAgentId}`);
    console.log(`  Prompt:\n${action.composer.prompt.displayContent.replace(/^/gm, "    ")}`);
  }
}
