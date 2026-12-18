import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { formatRunOutcome } from "./formatters.js";
import { requireAutomation } from "./get.js";
import type { AutomationRun } from "./parsers.js";

/** An Automation keeps its 100 newest runs, so one page can hold them all. */
const MAX_LIMIT = 100;

export const runsAutomationCommand = addGlobalOptions(
  addOutputOptions(
    new Command("runs")
      .description("List an automation's recent runs, newest first")
      .argument("<automationId>", "Automation ID (see `automations list`)")
      .option("--limit <n>", `How many runs, 1 to ${MAX_LIMIT}`, "20")
  )
).action(async (automationId: string, options: OutputOptions & { limit: string }, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const limit = Number(options.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new Error(`--limit must be a whole number from 1 to ${MAX_LIMIT}.`);
    const automation = await requireAutomation(client, automationId);
    const { page }: { page: AutomationRun[] } = await client.query(api.automations.core.runs, {
      automationId: automation._id,
      paginationOpts: { numItems: limit, cursor: null },
    });
    printOutput(resolveOutputMode(options), page, (runs) => {
      if (runs.length === 0) console.log(chalk.dim("No runs yet."));
      for (const run of runs) {
        const thread = [run.taskRef ? ` · task ${run.taskRef}` : "", run.threadId ? ` · thread ${run.threadId}` : ""].map((part) => chalk.dim(part)).join("");
        console.log(`${new Date(run.at).toLocaleString()}  ${run.aboutLabel}\n    ${formatRunOutcome(run)}${thread}`);
      }
    });
  });
});
