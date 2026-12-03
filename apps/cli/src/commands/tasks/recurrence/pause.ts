import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../../cli.js";
import { api } from "../../../convex/_generated/api.js";
import { runOneShotCommand } from "../../../lib/one-shot-command.js";
import { addOutputOptions, type OutputOptions } from "../../../lib/output.js";
import { resolveTaskIdForCommand } from "../resolve.js";
import { printRecurrence } from "./formatters.js";

interface PauseRecurrenceOptions extends OutputOptions {
  org?: string;
}

function pauseCommand(name: "pause" | "resume") {
  const paused = name === "pause";
  return addGlobalOptions(
    addOutputOptions(
      new Command(name)
        .description(paused ? "Pause a Recurring task: it keeps its rule and creates nothing" : "Resume a paused Recurring task at its next future slot")
        .argument("<taskId>", "Task ID or ref")
        .option("--org <org>", "Organization ID or slug (used with --project alias)")
    )
  ).action(async (taskId: string, options: PauseRecurrenceOptions, cmd: Command) => {
    await runOneShotCommand(cmd, async ({ client, config }) => {
      const id = await resolveTaskIdForCommand({ client, config, cmd, taskIdOrRef: taskId, org: options.org });
      await client.mutation(api.tasks.recurrences.core.set, { taskId: id, paused });
      await printRecurrence(client, id, options, chalk.green("✓") + (paused ? " Recurrence paused" : " Recurrence resumed"));
    });
  });
}

export const pauseRecurrenceCommand = pauseCommand("pause");
export const resumeRecurrenceCommand = pauseCommand("resume");
