import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { requireAutomation } from "./get.js";

export const deleteAutomationCommand = addGlobalOptions(
  new Command("delete")
    .description("Delete an automation and its runs. Threads it started stay")
    .argument("<automationId>", "Automation ID (see `automations list`)")
).action(async (automationId: string, _options: unknown, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const automation = await requireAutomation(client, automationId);
    await client.mutation(api.automations.core.remove, { automationId: automation._id });
    console.log(chalk.green("✓") + ` ${automation.name} deleted`);
  });
});
