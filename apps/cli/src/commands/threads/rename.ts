import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { parseId } from "../../lib/id.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";

export const renameThreadCommand = addGlobalOptions(
  addOutputOptions(
    new Command("rename")
      .description("Change the title of a thread, group or workflow run you own")
      .argument("<threadId>", "Thread ID; for a workflow run, its Thread ID, not its Run ID")
      .argument("<title>", "New title, up to 120 characters; quote it")
  )
).action(async (threadId: string, title: string, options: OutputOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const parsedThreadId = parseId<"cliThreads">(threadId, "threadId");
    await client.mutation(api.cli.threads.core.updateTitle, { threadId: parsedThreadId, title });
    printOutput(resolveOutputMode(options), { threadId: parsedThreadId }, () => {
      console.log(chalk.green("✓") + " Thread renamed");
      console.log();
    });
  });
});
