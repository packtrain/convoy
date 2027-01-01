import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import { threadAttributionArgs } from "../../lib/constants.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { resolveProjectFromCommand } from "../../lib/project-resolution.js";
import { CLI_TYPES } from "../threads/parsers.js";
import { resolveTrigger } from "./events.js";
import { warnUnknownVariables } from "./fields.js";
import { printAutomation } from "./formatters.js";
import { readTools, requestTools, requireAutomation } from "./get.js";
import {
  ACTION_FLAGS,
  TRIGGER_FLAGS,
  buildActions,
  parseActionKind,
  parseTrigger,
  conditionNamesFor,
  resolveAllowedTools,
  resolveProjectAgentId,
  resolveTaskTargets,
  mergeNames,
  parseRunAs,
  RUN_AS_FLAGS,
  type AutomationFlags,
} from "./parsers.js";

/** The flags `create` and `update` share (docs/specs/automations.md#cli). */
export function addAutomationOptions(command: Command): Command {
  return command
    .option("--name <name>", "The automation's name")
    .option("--on <trigger>", `Trigger: ${Object.keys(TRIGGER_FLAGS).join(", ")}, or an event of a connection as connection:event from \`connectors events\`. Such an event has to be allowed by a project admin in Convoy; until then the automation doesn't start`)
    .option("--set <setting=value>", "A setting of a connection's event, repeatable, e.g. team=Engineering. `connectors events --connection <id> --event <event>` lists them. Without a value it is cleared", (value: string, previous: string[] = []) => [...previous, value])
    .option("--do <action>", `Action: ${Object.keys(ACTION_FLAGS).join(", ")}. guide is for the pull request triggers; Convoy writes its prompt from the project's Guide prompt, or from --prompt`)
    .option(
      "--where <condition>",
      "A condition, repeatable: field=value, field=a,b (one of them), labels=a+b (all of them), field~text, field^=text, field$=text (contains, starts with, ends with). Pull request fields: repository, target-branch, labels, author, title, description. Issue fields: repository, labels, author, title, description; issue-labeled takes added-label in place of labels and author. Task fields: list, task-type, task-label, new-status, old-status, title, description. checks-failed fields: repository, branch. An event of a connection has its own fields, listed by `connectors events --connection <id> --event <event>`; a number also takes field>=3 and field<=3",
      // After --no-where the value is false, and the list starts again.
      (value: string, previous: string[] | false | undefined) => [...(Array.isArray(previous) ? previous : []), value]
    )
    .option("--outside-authors", "Issue triggers: also run for issues from people outside the repository")
    .option("--title <text>", "--do task: the new task's title. {{event.title}} puts in a field of the event, and `automations fields --on <trigger>` lists them")
    .option("--description <text>", "--do task: the new task's description, as Markdown, with the event's fields as in --title. Pass an empty text for none")
    .option("--list <list>", "--do task: the List for the new task, by ref or name")
    .option("--task-type <type>", "--do task: the new task's type, e.g. bug")
    .option("--label <label>", "--do task: the new task's label, by name")
    .option("--start-thread", "--do task: start a thread on the new task, with the thread flags below")
    .option("--profile-id <profileId>", "Your CLI profile to start threads on (see `profiles list`); makes you the member it runs as")
    .option("--path-id <pathId>", "Working path on that profile")
    .option("--check-script <bash>", "Authorize unattended Bash in the local checkout. Exit 0 starts, 1 skips, other codes fail. An event of a connection is in $CONVOY_EVENT as JSON")
    .option("--check-path <mapping>", "Reviewed directory: /path for task triggers and events of a connection, or owner/repo=/path for each repository", (value: string, previous: string[] = []) => [...previous, value])
    .option("--skip-reason <text>", "Reason to show on exit 1")
    .option("--check-timeout <seconds>", "Bash timeout (1–600 seconds, default 60). Pass with --check-script and --check-path", Number)
    .option("--cli-type <type>", `Runtime: ${CLI_TYPES.join(", ")}`)
    .option("--cli-model <model>", "Model for the runtime")
    .option("--cli-effort <effort>", "Reasoning effort")
    .option("--cli-mode <mode>", "Mode, e.g. plan")
    .option("--prompt <text>", "The thread's prompt; the event's details are added below it. {{event.title}} names a field of the event, and `automations fields --on <trigger>` lists them. --do guide: a custom Guide prompt in place of the project's")
    .option("--prompt-file <path>", "Read the prompt from a file")
    .option("--run-in <where>", "worktree: a new worktree per run, from the pull request's branch when it opens, its target branch when it merges or closes, and the path's HEAD for a task; local: the path as is")
    .option("--agent <agent>", "Project agent (ID or name) the thread runs as")
    .option("--no-agent", "Run without a Project agent")
    .option("--foreground", "Show the threads in the thread list, not only in Background threads")
    .option("--no-foreground", "Keep the threads out of the thread list, the default")
    .option(
      "--allow <connection:tool>",
      "Ask a project admin to let its threads use a tool that changes data without asking, repeatable. The connection by ID, name or service from `connectors list`, and the tool's ID, e.g. linear:LINEAR_CREATE_LINEAR_ISSUE. Only an admin can allow it, in Convoy; until then its threads ask before each change",
      (value: string, previous: string[] = []) => [...previous, value]
    )
    .option("--run-as <who>", `Who it runs as: ${Object.keys(RUN_AS_FLAGS).join(", ")}. project runs --do guide as the project's service account, in the project's workspace, with no member's profile`);
}

type CreateOptions = AutomationFlags & OutputOptions & { org?: string };

export const createAutomationCommand = addGlobalOptions(
  addOutputOptions(
    addAutomationOptions(new Command("create").description("Create an automation that runs as you").option("--org <org>", "Organization ID or slug (used with --project alias)"))
  )
).action(async (options: CreateOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    if (!options.name) throw new Error("--name is required.");
    if (!options.on) throw new Error("--on is required.");
    if (!options.do) throw new Error("--do is required.");
    parseActionKind(options.do);
    const runAs = parseRunAs(options.runAs);
    if (!options.on.includes(":")) parseTrigger(options.on, [], options.outsideAuthors);
    const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
    const { trigger, names: read } = await resolveTrigger(client, projectId, options);
    const agentId = typeof options.agent === "string" ? await resolveProjectAgentId(client, projectId, options.agent) : undefined;
    const targets = await resolveTaskTargets(client, projectId, options);
    const tools = await resolveAllowedTools(client, projectId, options.allow);
    // Without --prompt the server stores the Trigger's default prompt; without --run-in, a worktree per run.
    const actions = buildActions(options, undefined, { agentId, ...targets }) ?? [];
    const automationId: Id<"automations"> = await client.mutation(api.automations.core.create, {
      projectId, name: options.name, trigger, actions, ...(runAs ? { runAs } : {}), ...(options.checkScript ? { authorizePrecheck: options.checkPath ?? [] } : {}),
      // Its card then shows in this thread.
      ...(trigger.source ? threadAttributionArgs() : {}),
    });
    const automation = await requireAutomation(client, automationId);
    const request = await requestTools(client, automation, tools, true);
    const integrations = await readTools(client, automationId);
    const names = await conditionNamesFor(client, [automation], resolveOutputMode(options), mergeNames(read, targets.names));
    printOutput(resolveOutputMode(options), { ...automation, integrations, request }, (value) => {
      console.log(chalk.green("✓") + " Automation created");
      printAutomation(value, names, integrations);
      if (request) console.log(request.next);
    });
    await warnUnknownVariables(client, automationId);
  });
});
