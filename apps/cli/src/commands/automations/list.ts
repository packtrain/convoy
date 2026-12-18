import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { resolveProjectFromCommand } from "../../lib/project-resolution.js";
import { formatAutomationRow } from "./formatters.js";
import { conditionNamesFor, type Automation } from "./parsers.js";

export const listAutomationsCommand = addGlobalOptions(
  addOutputOptions(
    new Command("list").description("List the project's automations").option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (options: OutputOptions & { org?: string }, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
    const automations: Automation[] = await client.query(api.automations.core.list, { projectId });
    const names = await conditionNamesFor(client, automations, resolveOutputMode(options), undefined, { taskTargets: false });
    printOutput(resolveOutputMode(options), automations, (rows) => {
      if (rows.length === 0) console.log(chalk.dim("No automations."));
      for (const row of rows) console.log(formatAutomationRow(row, names));
    });
  });
});
