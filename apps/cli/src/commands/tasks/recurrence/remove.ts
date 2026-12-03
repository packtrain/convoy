import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../../cli.js";
import { api } from "../../../convex/_generated/api.js";
import { runOneShotCommand } from "../../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../../lib/output.js";
import { resolveTaskIdForCommand } from "../resolve.js";

interface RemoveRecurrenceOptions extends OutputOptions {
  org?: string;
}

export const removeRecurrenceCommand = addGlobalOptions(
  addOutputOptions(
    new Command("remove")
      .description("Remove repeat: the task becomes a plain task again")
      .argument("<taskId>", "Task ID or ref")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (taskId: string, options: RemoveRecurrenceOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const id = await resolveTaskIdForCommand({ client, config, cmd, taskIdOrRef: taskId, org: options.org });
    await client.mutation(api.tasks.recurrences.core.remove, { taskId: id });
    printOutput(resolveOutputMode(options), { taskId: id, recurrence: null }, () => {
      console.log(chalk.green("✓") + " Repeat removed");
    });
  });
});
