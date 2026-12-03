import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../../cli.js";
import { api } from "../../../convex/_generated/api.js";
import { threadAttributionArgs } from "../../../lib/constants.js";
import { runOneShotCommand } from "../../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../../lib/output.js";
import { resolveTaskIdForCommand } from "../resolve.js";

interface RunRecurrenceOptions extends OutputOptions {
  org?: string;
}

export const runRecurrenceCommand = addGlobalOptions(
  addOutputOptions(
    new Command("run")
      .description("Run now: create an Occurrence of a Recurring task immediately, due now")
      .argument("<taskId>", "Task ID or ref")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (taskId: string, options: RunRecurrenceOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const id = await resolveTaskIdForCommand({ client, config, cmd, taskIdOrRef: taskId, org: options.org });
    const result = await client.mutation(api.tasks.recurrences.core.runNow, { taskId: id, ...threadAttributionArgs() });
    if (!result.ok) throw new Error(result.message);
    printOutput(resolveOutputMode(options), { taskId: id, occurrenceId: result.occurrenceId, refId: result.refId }, (value) => {
      console.log(`${chalk.green("✓")} Created ${value.refId} (${value.occurrenceId})`);
    });
  });
});
