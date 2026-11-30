import chalk from "chalk";
import { Command } from "commander";
import type { FunctionReturnType } from "convex/server";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { parseId } from "../../lib/id.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";

type ScheduledRow = FunctionReturnType<typeof api.cli.scheduledMessages.listPending>[number];

export const listScheduledMessagesCommand = addGlobalOptions(
  addOutputOptions(
    new Command("scheduled")
      .description("List a thread's scheduled messages that have not been sent yet")
      .argument("<threadId>", "Thread ID")
  )
).action(async (threadId: string, options: OutputOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const parsedThreadId = parseId<"cliThreads">(threadId, "threadId");
    const rows = await client.query(api.cli.scheduledMessages.listPending, { threadId: parsedThreadId });
    const value = rows.map((row: ScheduledRow) => ({ ...row, sendAt: new Date(row.sendAt).toISOString() }));
    printOutput(resolveOutputMode(options), value, () => {
      if (rows.length === 0) {
        console.log(chalk.dim("No scheduled messages"));
        return;
      }
      for (const row of rows) {
        console.log(`${chalk.bold(new Date(row.sendAt).toLocaleString())}  ${chalk.dim(row._id)}`);
        console.log(`  ${row.content.split("\n")[0]}`);
      }
      console.log();
    });
  });
});

export const unscheduleMessageCommand = addGlobalOptions(
  addOutputOptions(
    new Command("unschedule")
      .description("Delete a scheduled message before it is sent")
      .argument("<scheduledMessageId>", "Scheduled message ID, from `convoy threads scheduled`")
  )
).action(async (scheduledMessageId: string, options: OutputOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const parsedId = parseId<"cliScheduledMessages">(scheduledMessageId, "scheduledMessageId");
    await client.mutation(api.cli.scheduledMessages.remove, { scheduledMessageId: parsedId });
    printOutput(resolveOutputMode(options), { scheduledMessageId: parsedId }, () => {
      console.log(chalk.green("✓") + " Scheduled message deleted");
      console.log();
    });
  });
});
