import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../../cli.js";
import { api } from "../../../convex/_generated/api.js";
import { threadAttributionArgs } from "../../../lib/constants.js";
import { runOneShotCommand } from "../../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../../lib/output.js";
import { parseId } from "../../../lib/id.js";
import { resolveTaskIdForCommand } from "../resolve.js";

interface RunRecurrenceOptions extends OutputOptions {
  org?: string;
  profileId?: string;
  pathId?: string;
}

export const runRecurrenceCommand = addGlobalOptions(
  addOutputOptions(
    new Command("run")
      .description("Run now: create an Occurrence of a Recurring task immediately, due now")
      .argument("<taskId>", "Task ID or ref")
      .option("--profile-id <profileId>", "Your CLI profile for this one Occurrence when you are not the Acting user (default: this thread's)")
      .option("--path-id <pathId>", "Working path on that profile")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (taskId: string, options: RunRecurrenceOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const id = await resolveTaskIdForCommand({ client, config, cmd, taskIdOrRef: taskId, org: options.org });
    if ((options.profileId === undefined) !== (options.pathId === undefined)) throw new Error("Pass --profile-id and --path-id together.");
    // Without them, the server uses the profile and path of the thread this runs in (docs/specs/recurring-tasks.md#run-now).
    const target = options.profileId && options.pathId ? { profileId: parseId<"cliProfiles">(options.profileId, "profileId"), pathId: options.pathId } : {};
    const result = await client.mutation(api.tasks.recurrences.core.runNow, { taskId: id, ...target, ...threadAttributionArgs() });
    if (!result.ok) throw new Error(result.message);
    printOutput(resolveOutputMode(options), { taskId: id, occurrenceId: result.occurrenceId, refId: result.refId }, (value) => {
      console.log(`${chalk.green("✓")} Created ${value.refId} (${value.occurrenceId})`);
    });
  });
});
