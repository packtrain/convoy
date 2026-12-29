import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { threadAttributionArgs } from "../../lib/constants.js";
import { parseId } from "../../lib/id.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { parseSubscribe, SUBSCRIPTION_EVENTS } from "./parsers.js";

/** Subscribe your own thread to one it started without `--subscribe`, or again (docs/specs/thread-subscriptions.md#subscribing-later). */
export const subscribeThreadCommand = addGlobalOptions(
  addOutputOptions(
    new Command("subscribe")
      .description("Message your own thread when a thread it started changes status; a question already open is sent right away")
      .argument("<threadId>", "A thread your thread started")
      .option("--events <events>", `${SUBSCRIPTION_EVENTS.join(", ")}, comma-separated (default: all); replaces an earlier list`)
  )
).action(async (threadId: string, options: OutputOptions & { events?: string }, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const parsedThreadId = parseId<"cliThreads">(threadId, "threadId");
    const events = parseSubscribe("--events", options.events ?? true) ?? [];
    // The server subscribes the thread CONVOY_THREAD_CONTEXT names.
    await client.mutation(api.cli.threads.subscriptions.subscribe, { threadId: parsedThreadId, events, ...threadAttributionArgs() });
    printOutput(resolveOutputMode(options), { threadId: parsedThreadId, subscribed: events }, () => {
      console.log(chalk.green("✓") + ` Subscribed: ${events.join(", ")}`);
      console.log();
    });
  });
});
