import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { threadAttributionArgs } from "../../lib/constants.js";
import { parseId } from "../../lib/id.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";

/** Answer another thread's open question on the user's behalf (docs/specs/thread-subscriptions.md#answering). */
export const answerThreadCommand = addGlobalOptions(
  addOutputOptions(
    new Command("answer")
      .description("Answer a question another thread waits on, when the user asked you to; tool approvals stay with a person")
      .argument("<threadId>", "The thread that asked")
      .requiredOption("--request <requestId>", "The pending request (in the subscription message, or `threads get`)")
      .requiredOption(
        "--answer <text>",
        "An option's label, or your own text; repeat once per question, in order",
        (value: string, previous: string[] = []) => [...previous, value]
      )
  )
).action(async (threadId: string, options: OutputOptions & { request: string; answer: string[] }, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const parsedThreadId = parseId<"cliThreads">(threadId, "threadId");
    // The server names the answering thread from CONVOY_THREAD_CONTEXT.
    await client.mutation(api.cli.interactionRequests.answer, {
      threadId: parsedThreadId, requestId: options.request, answers: options.answer, ...threadAttributionArgs(),
    });
    printOutput(resolveOutputMode(options), { threadId: parsedThreadId, requestId: options.request, answered: true }, () => {
      console.log(chalk.green("✓") + " Answered");
      console.log();
    });
  });
});
