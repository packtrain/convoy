import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { threadAttributionArgs } from "../../lib/constants.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { resolveTrigger } from "./events.js";
import { warnUnknownVariables } from "./fields.js";
import { printAutomation } from "./formatters.js";
import { readTools, requestTools, requireAutomation } from "./get.js";
import { addAutomationOptions } from "./create.js";
import { buildActions, parseActionKind, parseRunAs, conditionNamesFor, resolveAllowedTools, resolveProjectAgentId, resolveTaskTargets, mergeNames, type AutomationFlags } from "./parsers.js";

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
      .option("--no-title", "--do task: name new tasks as Convoy does")
      .option("--no-description", "--do task: describe new tasks as Convoy does")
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
    const triggerChanged = options.on !== undefined || options.set !== undefined || options.where !== undefined || options.outsideAuthors !== undefined;
    const { trigger, names: read } = triggerChanged ? await resolveTrigger(client, stored.projectId, options, stored.trigger) : {};
    const tools = await resolveAllowedTools(client, stored.projectId, options.allow);
    const changes = {
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(trigger ? { trigger } : {}),
      ...(actions ? { actions } : {}),
      ...(runAs ? { runAs } : {}),
      ...(options.checkScript ? { authorizePrecheck: options.checkPath ?? [] } : {}),
    };
    // Asking for tools alone isn't an edit.
    if (tools.length === 0 || Object.keys(changes).length > 0) await client.mutation(api.automations.core.update, { automationId: stored._id, ...changes, ...((trigger ?? stored.trigger).source ? threadAttributionArgs() : {}) });
    const updated = await requireAutomation(client, automationId);
    const request = await requestTools(client, updated, tools);
    const integrations = await readTools(client, automationId);
    const names = await conditionNamesFor(client, [updated], resolveOutputMode(options), mergeNames(read, targets.names));
    printOutput(resolveOutputMode(options), { ...updated, integrations, request }, (value) => {
      console.log(chalk.green("✓") + " Automation updated");
      printAutomation(value, names, integrations);
      if (request) console.log(request.next);
    });
    await warnUnknownVariables(client, automationId);
  });
});
