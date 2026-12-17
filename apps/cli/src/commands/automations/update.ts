import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { printAutomation } from "./formatters.js";
import { requireAutomation } from "./get.js";
import { addAutomationOptions } from "./create.js";
import { buildStartThreadAction, parseActionKind, parseTrigger, parseWheres, repositoriesFor, resolveProjectAgentId, type AutomationFlags } from "./parsers.js";

export const updateAutomationCommand = addGlobalOptions(
  addOutputOptions(
    addAutomationOptions(
      new Command("update")
        .description("Change an automation. Flags left out keep their stored value; a Trigger or thread change makes you the member it runs as")
        .argument("<automationId>", "Automation ID (see `automations list`)")
    )
      // After --where, so its default stays undefined: neither flag keeps the stored conditions.
      .option("--no-where", "Drop every condition")
  )
).action(async (automationId: string, options: AutomationFlags & OutputOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const stored = await requireAutomation(client, automationId);
    if (options.do) parseActionKind(options.do);
    const agentId =
      typeof options.agent === "string" ? await resolveProjectAgentId(client, stored.projectId, options.agent) : options.agent === false ? null : undefined;
    const action = buildStartThreadAction(options, stored.actions[0], agentId);
    // --where replaces the stored conditions, --no-where drops them, and neither keeps them.
    const parsed = options.where === undefined ? undefined : await parseWheres(client, stored.projectId, options.where || []);
    const conditions = parsed?.conditions ?? stored.trigger.conditions;
    const triggerChanged = options.on !== undefined || options.where !== undefined;
    await client.mutation(api.automations.core.update, {
      automationId: stored._id,
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(triggerChanged ? { trigger: options.on ? parseTrigger(options.on, conditions) : { ...stored.trigger, conditions } } : {}),
      ...(action ? { actions: [action] } : {}),
    });
    const updated = await requireAutomation(client, automationId);
    const repositories = await repositoriesFor(client, [updated], resolveOutputMode(options), parsed?.repositories);
    printOutput(resolveOutputMode(options), updated, (value) => {
      console.log(chalk.green("✓") + " Automation updated");
      printAutomation(value, repositories);
    });
  });
});
