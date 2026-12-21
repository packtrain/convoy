import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../../cli.js";
import { api } from "../../../convex/_generated/api.js";
import { runOneShotCommand } from "../../../lib/one-shot-command.js";
import { addOutputOptions, type OutputOptions } from "../../../lib/output.js";
import { resolveTaskIdForCommand } from "../resolve.js";
import { buildThreadComposer, parseRecurrenceRule, type RecurrenceRuleFlags, type ThreadComposerFlags } from "../parsers.js";
import { CLI_TYPES } from "../../threads/parsers.js";
import { printRecurrence } from "./formatters.js";
import { resolveWorkflowIdForTask } from "../../workflows/resolve.js";

interface SetRecurrenceOptions extends OutputOptions, RecurrenceRuleFlags, ThreadComposerFlags {
  org?: string;
  tz?: string;
  list?: string;
  underTask?: boolean;
  datePrefix?: boolean;
  background?: boolean;
  startThread?: boolean;
  checkScript?: string | false;
  checkPath?: string;
  skipReason?: string;
  checkTimeout?: number;
  // false for --no-workflow.
  workflow?: string | false;
}

export const setRecurrenceCommand = addGlobalOptions(
  addOutputOptions(
    new Command("set")
      .description("Make a task recurring, or edit its Recurrence. Flags left out keep their stored value")
      .argument("<taskId>", "Task ID or ref")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
      .option("--every <interval>", "Interval and unit: <n><h|d|w|mo|y>, e.g. 1w or 2d")
      .option("--at <HH:mm>", "Time of day (not for hourly rules); default 09:00")
      .option("--on <days>", "Weekdays for a weekly rule, e.g. mon,thu; default mon")
      .option("--day <1-31>", "Day of month for monthly and yearly rules; default 1")
      .option("--month <1-12>", "Month for a yearly rule; default 1")
      .option("--tz <iana>", "IANA timezone; defaults to this machine's for a new Recurrence")
      .option("--list <list>", "Create Occurrences at the top of this List (ID, ref, or backlog)")
      .option("--under-task", "Create Occurrences as subtasks of the task, the default")
      .option("--date-prefix", 'Start each Occurrence\'s name with its slot time, e.g. "[2026-12-31 23:59] Weekly review", the default')
      .option("--no-date-prefix", "Name Occurrences after the task alone")
      .option("--start-thread", "Start a thread on every Occurrence; needs a stored or given --profile-id and --path-id")
      .option("--no-start-thread", "Stop starting threads; the stored composer is kept")
      .option("--check-script <bash>", "Authorize unattended Bash on the selected profile before each run. Exit 0 starts, 1 skips, other codes fail")
      .option("--no-check-script", "Remove the precheck")
      .option("--check-path <directory>", "Absolute checkout directory reviewed with --check-script")
      .option("--skip-reason <text>", "Reason to show on exit 1")
      .option("--check-timeout <seconds>", "Bash timeout (1–600 seconds, default 60). Pass with --check-script and --check-path", Number)
      .option("--background", "Start each thread as a background thread, out of the thread list; a Workflow run ignores it")
      .option("--no-background", "Start each thread in the thread list, the default")
      .option("--prompt <text>", "The thread's first message; may be empty")
      .option("--profile-id <profileId>", "Your CLI profile to start threads on (see `profiles list`); makes you the Acting user")
      .option("--path-id <pathId>", "Working path on that profile")
      .option("--workspace <workspace>", "local: work in the path as is; worktree: a new worktree per Occurrence, branch named after its ref")
      .option("--cli-type <type>", `Runtime: ${CLI_TYPES.join(", ")}`)
      .option("--cli-model <model>", "Model for the runtime")
      .option("--cli-effort <effort>", "Reasoning effort")
      .option("--cli-mode <mode>", "Mode, e.g. plan")
      .option("--workflow <workflow>", "Start a run of this Workflow (ID or name) on every Occurrence instead of a thread, with the prompt as its input")
      .option("--no-workflow", "Start a plain thread again")
  )
).action(async (taskId: string, options: SetRecurrenceOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    if (options.list !== undefined && options.underTask) throw new Error("Use --list or --under-task, not both.");
    const targetList = options.list ?? (options.underTask ? null : undefined);
    const id = await resolveTaskIdForCommand({ client, config, cmd, taskIdOrRef: taskId, org: options.org });
    const existing = await client.query(api.tasks.recurrences.core.get, { taskId: id });
    if (!existing && options.every === undefined) {
      throw new Error("--every is required to make a task recurring.");
    }
    // In the task's project, which need not be the command's.
    const workflowId =
      typeof options.workflow === "string" ? await resolveWorkflowIdForTask(client, id, options.workflow) : options.workflow === false ? null : undefined;
    await client.mutation(api.tasks.recurrences.core.set, {
      taskId: id,
      rule: parseRecurrenceRule(options, existing?.rule ?? null),
      timezone: options.tz ?? existing?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...(targetList !== undefined ? { targetList } : {}),
      ...(options.datePrefix !== undefined ? { datePrefix: options.datePrefix } : {}),
      ...(options.startThread !== undefined ? { startThread: options.startThread } : {}),
      ...(options.checkScript !== undefined ? { checkScript: options.checkScript === false ? null : options.checkScript } : {}),
      ...(options.checkPath ? { authorizedPath: options.checkPath } : {}),
      ...(options.skipReason !== undefined ? { skipReason: options.skipReason } : {}),
      ...(options.checkTimeout !== undefined ? { checkTimeoutSeconds: options.checkTimeout } : {}),
      ...(options.background !== undefined ? { backgroundThread: options.background } : {}),
      ...buildThreadComposer(options, existing?.thread ?? null, workflowId),
    });
    await printRecurrence(client, id, options, chalk.green("✓") + (existing ? " Recurrence updated" : " Task is now recurring"));
  });
});
