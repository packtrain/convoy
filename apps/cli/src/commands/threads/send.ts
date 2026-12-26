import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { parseId } from "../../lib/id.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { readTextFile } from "../../lib/text-input.js";
import { requireThreadProject, withThreadAttachments } from "../../lib/thread-attachments.js";
import { parseSendAt } from "./parsers.js";

interface SendThreadMessageOptions extends OutputOptions {
  contentFile?: string;
  attach?: string[];
  at?: string;
  in?: string;
  cliModel?: string;
  cliEffort?: string;
  cliMode?: string;
  sourceThread?: string;
}

export const sendThreadMessageCommand = addGlobalOptions(
  addOutputOptions(
    new Command("send")
      .description("Queue a message in a CLI thread for its next run")
      .argument("<threadId>", "Thread ID")
      .argument("[content]", "Message text")
      .option("--content-file <path>", "Read the message from a file")
      .option("--attach <file...>", "Files to attach")
      .option("--at <time>", "Schedule it for an ISO-8601 time instead of sending now")
      .option("--in <duration>", "Schedule it after a delay instead of sending now: 30m, 3h, 7d")
      .option("--cli-model <model>", "Switch the thread to this model from its next run on")
      .option("--cli-effort <effort>", "Reasoning effort from the next run on")
      .option("--cli-mode <mode>", "Mode from the next run on, e.g. plan; one the thread's runtime offers")
      .option("--source-thread <threadId>", "The thread this message comes from, so the recipient shows it as the sender")
  )
).action(async (threadId: string, positional: string | undefined, options: SendThreadMessageOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const outputMode = resolveOutputMode(options);
    if (positional !== undefined && options.contentFile !== undefined) {
      throw new Error("Cannot use a content argument and --content-file together");
    }

    const content = (
      options.contentFile === undefined
        ? (positional ?? "")
        : readTextFile(options.contentFile, "content")
    ).trim();
    const attach = options.attach ?? [];
    if (content.length === 0 && attach.length === 0) {
      throw new Error("Pass a content argument, --content-file, or --attach.");
    }

    const parsedThreadId = parseId<"cliThreads">(threadId, "threadId");
    const sender = options.sourceThread === undefined
      ? {}
      : { sentBy: { kind: "thread" as const, threadId: parseId<"cliThreads">(options.sourceThread, "sourceThread") } };
    const sendAt = parseSendAt(options.at, options.in, Date.now());
    // Omitted fields inherit the thread's last-used selection (OS-1894).
    const selection = {
      ...(options.cliModel === undefined ? {} : { cliModel: options.cliModel.trim() }),
      ...(options.cliEffort === undefined ? {} : { cliEffort: options.cliEffort.trim() }),
      ...(options.cliMode === undefined ? {} : { cliMode: options.cliMode.trim() }),
    };
    const hasSelection = Object.keys(selection).length > 0;
    if (sendAt !== undefined) {
      if (attach.length > 0) {
        throw new Error("A scheduled message cannot have attachments");
      }
      if (hasSelection) {
        throw new Error("A scheduled message cannot set --cli-model, --cli-effort or --cli-mode");
      }
      const scheduledMessageId = await client.mutation(api.cli.scheduledMessages.schedule, {
        threadId: parsedThreadId,
        content,
        sendAt,
        ...sender,
      });
      printOutput(outputMode, { threadId: parsedThreadId, scheduledMessageId, sendAt: new Date(sendAt).toISOString() }, (value) => {
        console.log(chalk.green("✓") + ` Message scheduled for ${new Date(sendAt).toLocaleString()}`);
        console.log(`  Scheduled message ID: ${value.scheduledMessageId}`);
        console.log();
      });
      return;
    }

    const projectId = await requireThreadProject(client, parsedThreadId);

    const messageId = await withThreadAttachments(client, projectId, attach, (attachments) =>
      client.mutation(api.cli.messages.send, {
        threadId: parsedThreadId,
        content,
        ...sender,
        // Strict: fails on a value the runtime would drop, so what was asked is what runs.
        ...(hasSelection ? { ...selection, strictSelection: true } : {}),
        ...(attachments.length === 0 ? {} : { attachments }),
      })
    );

    printOutput(outputMode, { threadId: parsedThreadId, messageId }, (value) => {
      console.log(chalk.green("✓") + " Message queued");
      console.log(`  Message ID: ${value.messageId}`);
      console.log();
    });
  });
});
