import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { resolveTaskIdForCommand } from "./resolve.js";
import { parseOptionalLimit } from "./parsers.js";

interface OccurrencesOptions extends OutputOptions {
  org?: string;
  limit?: string;
}

export const occurrencesCommand = addGlobalOptions(
  addOutputOptions(
    new Command("occurrences")
      .description("List a Recurring task's kept Occurrences, newest first. Older closed ones are archived")
      .argument("<taskId>", "Task ID or ref of the Recurring task")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
      .option("--limit <n>", "Show at most n Occurrences")
  )
).action(async (taskId: string, options: OccurrencesOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const limit = parseOptionalLimit(options.limit);
    const id = await resolveTaskIdForCommand({ client, config, cmd, taskIdOrRef: taskId, org: options.org });
    const recurrence = await client.query(api.tasks.recurrences.core.get, { taskId: id });
    if (!recurrence) throw new Error("This task does not repeat");
    const occurrences = recurrence.occurrences.slice(0, limit);
    printOutput(resolveOutputMode(options), { taskId: id, occurrences }, (value) => {
      if (value.occurrences.length === 0) console.log("No occurrences yet");
      for (const occurrence of value.occurrences) {
        const slot = new Date(occurrence.slotAt).toISOString();
        const thread = occurrence.threadStatus ? `  thread: ${occurrence.threadStatus}` : "";
        console.log(`${occurrence.refId.padEnd(10)} ${occurrence.status.padEnd(12)} ${slot}  ${occurrence.name} (${occurrence._id})${thread}`);
      }
    });
  });
});
