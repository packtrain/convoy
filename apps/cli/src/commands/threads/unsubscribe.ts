import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { parseId } from "../../lib/id.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";

/** Stop the messages a `threads create --subscribe` asked for (docs/specs/thread-subscriptions.md). */
export const unsubscribeThreadCommand = addGlobalOptions(
  addOutputOptions(
    new Command("unsubscribe")
      .description("Stop the status messages you subscribed to with `threads create --subscribe`; neither thread stops")
      .argument("<threadId>", "The thread you subscribed to")
  )
).action(async (threadId: string, options: OutputOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const parsedThreadId = parseId<"cliThreads">(threadId, "threadId");
    const unsubscribed: boolean = await client.mutation(api.cli.threads.subscriptions.unsubscribe, { threadId: parsedThreadId });
    printOutput(resolveOutputMode(options), { threadId: parsedThreadId, unsubscribed }, () => {
      console.log(unsubscribed ? chalk.green("✓") + " Unsubscribed" : "No subscription to stop");
      console.log();
    });
  });
});
