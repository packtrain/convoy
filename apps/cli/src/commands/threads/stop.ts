import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { threadAttributionArgs } from "../../lib/constants.js";
import { parseId } from "../../lib/id.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";

interface StopThreadOptions extends OutputOptions {
  sourceThread?: string;
}

/** The Stop button for agents (OS-2875): stops the thread's run, queued messages stay held. */
export const stopThreadCommand = addGlobalOptions(
  addOutputOptions(
    new Command("stop")
      .description("Stop a thread's run like the Stop button; queued messages wait for the next send")
      .argument("<threadId>", "Thread ID")
      .option("--source-thread <threadId>", "Your own thread ID, so the stop names your thread and notifies the owner")
  )
).action(async (threadId: string, options: StopThreadOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const parsedThreadId = parseId<"cliThreads">(threadId, "threadId");
    const stoppedBy = options.sourceThread === undefined
      ? undefined
      : { kind: "thread" as const, threadId: parseId<"cliThreads">(options.sourceThread, "sourceThread") };
    // The run's context names this thread to the stopped one's subscriptions (docs/specs/thread-subscriptions.md).
    await client.mutation(api.cli.threads.runControl.cancelProcessing, { threadId: parsedThreadId, ...(stoppedBy ? { stoppedBy } : {}), ...threadAttributionArgs() });
    printOutput(resolveOutputMode(options), { threadId: parsedThreadId }, () => {
      console.log(chalk.green("✓") + " Stop requested");
      console.log();
    });
  });
});
