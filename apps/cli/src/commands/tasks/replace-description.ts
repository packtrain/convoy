import { Command } from "commander";
import chalk from "chalk";
import { api } from "../../convex/_generated/api.js";
import { addGlobalOptions } from "../../cli.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { retryOnWriteConflict } from "../../lib/convex-error.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { resolveRequiredStringInput } from "../../lib/text-input.js";
import { threadAttributionArgs } from "../../lib/constants.js";
import { resolveTaskIdForCommand } from "./resolve.js";

interface ReplaceDescriptionOptions extends OutputOptions {
  oldString?: string;
  oldStringFile?: string;
  newString?: string;
  newStringFile?: string;
  replaceAll?: boolean;
  org?: string;
}

export const replaceDescriptionCommand = addGlobalOptions(
  addOutputOptions(
    new Command("replace-description")
      .description("Replace an exact string in a task's Markdown description, merged into the live document")
      .argument("<taskId>", "Task ID or ref")
      .option("--old-string <text>", "Exact existing Markdown to replace")
      .option("--old-string-file <path>", "Read the exact existing Markdown from a file")
      .option("--new-string <text>", "Replacement Markdown")
      .option("--new-string-file <path>", "Read the replacement Markdown from a file")
      .option("--replace-all", "Replace every occurrence")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (taskId: string, options: ReplaceDescriptionOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config, http }) => {
    const outputMode = resolveOutputMode(options);
    const oldString = resolveRequiredStringInput({
      inlineValue: options.oldString,
      filePath: options.oldStringFile,
      inlineLabel: "--old-string",
      fileLabel: "--old-string-file",
      displayName: "old string",
    });
    const newString = resolveRequiredStringInput({
      inlineValue: options.newString,
      filePath: options.newStringFile,
      inlineLabel: "--new-string",
      fileLabel: "--new-string-file",
      displayName: "new string",
    });
    if (oldString.length === 0) {
      throw new Error("oldString must be non-empty.");
    }

    const id = await resolveTaskIdForCommand({ client, config, cmd, taskIdOrRef: taskId, org: options.org });
    const result = await retryOnWriteConflict(() =>
      http.mutation(api.tasks.core.replaceInDescription, {
        id,
        oldString,
        newString,
        replaceAll: options.replaceAll === true,
        ...threadAttributionArgs(),
      })
    );
    if (!result.ok) {
      throw new Error(result.message);
    }

    printOutput(outputMode, { taskId: id, ...result }, (value) => {
      console.log(chalk.green("✓") + " Description updated");
      console.log(`  ID: ${value.taskId}`);
    });
  });
});
