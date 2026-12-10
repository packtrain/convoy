import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { parseId } from "../../lib/id.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";

export const attachIssueToThreadCommand = addGlobalOptions(
  addOutputOptions(
    new Command("attach-issue")
      .description("Attach a GitHub issue to a thread that has none, and print its Convoy link")
      .argument("<threadId>", "Thread ID")
      .argument("<issue>", "github.com issue URL, or owner/repo#number")
  )
).action(async (threadId: string, issue: string, options: OutputOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const parsedThreadId = parseId<"cliThreads">(threadId, "threadId");
    const { url } = await client.mutation(api.cli.threads.core.attachIssue, { threadId: parsedThreadId, issue });
    printOutput(resolveOutputMode(options), { threadId: parsedThreadId, issue, url }, () => {
      console.log(chalk.green("✓") + " Issue attached to thread");
      console.log(`  ${url}`);
      console.log();
    });
  });
});
