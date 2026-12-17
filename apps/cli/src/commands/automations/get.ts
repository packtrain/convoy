import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import type { ConvoyClient } from "../../lib/config/index.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { printAutomation } from "./formatters.js";
import { repositoriesFor, type Automation } from "./parsers.js";

export async function requireAutomation(client: ConvoyClient, automationId: string): Promise<Automation> {
  const automation = await client.query(api.automations.core.get, { automationId });
  if (!automation) throw new Error(`Automation ${automationId} not found.`);
  return automation;
}

export const getAutomationCommand = addGlobalOptions(
  addOutputOptions(new Command("get").description("Print an automation").argument("<automationId>", "Automation ID (see `automations list`)"))
).action(async (automationId: string, options: OutputOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const automation = await requireAutomation(client, automationId);
    const repositories = await repositoriesFor(client, [automation], resolveOutputMode(options));
    printOutput(resolveOutputMode(options), automation, (value) => printAutomation(value, repositories));
  });
});
