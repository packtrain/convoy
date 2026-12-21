import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { printAutomation } from "./formatters.js";
import { requireAutomation } from "./get.js";
import { addAutomationOptions } from "./create.js";
import { buildActions, isIssueTrigger, parseActionKind, parseRunAs, parseTrigger, parseWheres, conditionNamesFor, resolveProjectAgentId, resolveTaskTargets, mergeNames, type AutomationFlags } from "./parsers.js";

export const updateAutomationCommand = addGlobalOptions(
  addOutputOptions(
    addAutomationOptions(
      new Command("update")
        .description("Change an automation. Flags left out keep their stored value; a change to the Trigger or any Action makes you the member it runs as")
        .argument("<automationId>", "Automation ID (see `automations list`)")
    )
      // After --where, so its default stays undefined: neither flag keeps the stored conditions.
      .option("--no-where", "Drop every condition")
      .option("--no-check-script", "Remove the precheck")
      .option("--no-outside-authors", "Issue triggers: run only for issues from the repository's people")
      .option("--no-task-type", "--do task: drop the new task's type")
      .option("--no-label", "--do task: drop the new task's label")
      .option("--no-start-thread", "--do task: start no thread on the new task")
      .option("--no-prompt", "--do guide: go back to the project's Guide prompt")
  )
).action(async (automationId: string, options: AutomationFlags & OutputOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const stored = await requireAutomation(client, automationId);
    if (options.do) parseActionKind(options.do);
    const runAs = parseRunAs(options.runAs);
    const agentId =
      typeof options.agent === "string" ? await resolveProjectAgentId(client, stored.projectId, options.agent) : options.agent === false ? null : undefined;
    const targets = await resolveTaskTargets(client, stored.projectId, options);
    const actions = buildActions(options, stored.actions, { agentId, ...targets }, stored.runAs) ?? (options.checkScript ? stored.actions : undefined);
    // --where replaces the stored conditions, --no-where drops them, and neither keeps them.
    const parsed = options.where === undefined ? undefined : await parseWheres(client, stored.projectId, options.where || []);
    const conditions = parsed?.conditions ?? stored.trigger.conditions;
    const triggerChanged = options.on !== undefined || options.where !== undefined || options.outsideAuthors !== undefined;
    // A new issue Trigger keeps the stored switch; any other Trigger has none.
    const kind = options.on ? parseTrigger(options.on).kind : stored.trigger.kind;
    const outsideAuthors = options.outsideAuthors ?? (isIssueTrigger(kind) ? stored.trigger.outsideAuthors : undefined);
    await client.mutation(api.automations.core.update, {
      automationId: stored._id,
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(triggerChanged ? { trigger: options.on ? parseTrigger(options.on, conditions, outsideAuthors) : { ...stored.trigger, conditions, outsideAuthors } } : {}),
      ...(actions ? { actions } : {}),
      ...(runAs ? { runAs } : {}),
      ...(options.checkScript ? { authorizePrecheck: options.checkPath ?? [] } : {}),
    });
    const updated = await requireAutomation(client, automationId);
    const names = await conditionNamesFor(client, [updated], resolveOutputMode(options), mergeNames(parsed?.names, targets.names));
    printOutput(resolveOutputMode(options), updated, (value) => {
      console.log(chalk.green("✓") + " Automation updated");
      printAutomation(value, names);
    });
  });
});
