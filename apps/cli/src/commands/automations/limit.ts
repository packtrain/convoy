import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { resolveProjectFromCommand } from "../../lib/project-resolution.js";

/** Prints or sets the project's Runs per hour (docs/specs/automations.md#the-run-limit). */
export const limitAutomationsCommand = addGlobalOptions(
  addOutputOptions(
    new Command("limit")
      .description("Print the project's Runs per hour, or set it. After that many runs in an hour, an automation's next matching event pauses it")
      .argument("[runsPerHour]", "New Runs per hour, 1 to 10,000")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (value: string | undefined, options: OutputOptions & { org?: string }, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
    if (value !== undefined) {
      const runsPerHour = Number(value);
      if (!Number.isInteger(runsPerHour)) throw new Error(`Runs per hour must be a whole number, not "${value}".`);
      await client.mutation(api.automations.core.setRunLimit, { projectId, runsPerHour });
      printOutput(resolveOutputMode(options), { runsPerHour }, () => console.log(chalk.green("✓") + ` Runs per hour: ${runsPerHour}`));
      return;
    }
    const limit: { runsPerHour: number } | null = await client.query(api.automations.core.runLimit, { projectId });
    if (!limit) throw new Error("Project not found.");
    printOutput(resolveOutputMode(options), { runsPerHour: limit.runsPerHour }, (row) => console.log(`Runs per hour: ${row.runsPerHour}`));
  });
});
