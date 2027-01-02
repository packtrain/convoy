import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { parseId } from "../../lib/id.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { ThreadRow } from "./formatters.js";
import type { FunctionReturnType } from "convex/server";

type OpenQuestions = FunctionReturnType<typeof api.cli.interactionRequests.listOpenQuestions>;

export const getThreadCommand = addGlobalOptions(
  addOutputOptions(
    new Command("get")
      .description("Get a CLI thread, or a thread group's metadata")
      .argument("<threadId>", "Thread ID or thread group container ID")
  )
).action(async (threadId: string, options: OutputOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const outputMode = resolveOutputMode(options);
    const parsedThreadId = parseId<"cliThreads">(threadId, "threadId");
    const thread: ThreadRow | null = await client.query(api.cli.threads.summaries.getSummary, { threadId: parsedThreadId });
    if (!thread) {
      throw new Error("Thread not found or not accessible.");
    }

    // Read only while a run waits on something.
    const openQuestions: OpenQuestions = thread.hasPendingInteraction
      ? await client.query(api.cli.interactionRequests.listOpenQuestions, { threadId: parsedThreadId })
      : [];

    printOutput(outputMode, openQuestions.length > 0 ? { ...thread, openQuestions } : thread, (value) => {
      console.log(chalk.bold(`\n${value.title}`));
      console.log(`  ID: ${value.threadId}`);
      console.log(`  Done: ${value.isDone ? "yes" : "no"}`);
      console.log(`  Last activity: ${new Date(value.lastActivityAt).toISOString()}`);
      if (value.associatedTaskId) {
        console.log(`  Task: ${value.associatedTaskId}`);
      }

      // Two disjoint field sets discriminated by `kind`: a container has no
      // runtime target, so it prints group metadata instead of an invented one.
      // It carries no `parentThreadId` by construction (`toContainerSummary`) —
      // groups don't nest — so this branch drops nothing.
      if (value.kind) {
        console.log(`  Kind: ${value.kind}`);
        console.log(`  Children: ${value.childCount ?? 0}`);
        console.log(`  Group status: ${value.aggregateStatus ?? "-"}`);
        if (value.originThreadId) {
          console.log(`  Origin thread: ${value.originThreadId}`);
        }
        console.log();
        return;
      }

      console.log(`  Status: ${value.status ?? "-"}`);
      if (value.continuesAt !== undefined) {
        console.log(`  Continues by itself: ${new Date(value.continuesAt).toISOString()}`);
      }
      console.log(`  Runtime: ${value.cliType ?? "-"}`);
      // `null` means no stored selection: the machine's default applies (OS-2556).
      console.log(`  Model: ${value.cliModel ?? "machine default"} (effort: ${value.cliEffort ?? "machine default"})`);
      console.log(`  Profile: ${value.profileName ?? "Unknown"} (${value.targetOnline ? "online" : "offline"})`);
      console.log(`  Path: ${value.path ?? "-"}`);
      const context = value.contextWindow;
      console.log(`  Context: ${context
        ? `${context.usedPercentage}% used (${context.usedTokens.toLocaleString("en-US")} / ${context.maxTokens.toLocaleString("en-US")} tokens)`
        : "not reported yet"}`);
      console.log(`  Queue: ${value.hasPendingUserMessages ? "pending messages" : "empty"}${value.queueHeldAt ? " (held)" : ""}`);
      if (value.parentThreadId) {
        console.log(`  Group: ${value.parentThreadId}`);
      }
      for (const request of openQuestions) {
        console.log(`  Open question: request ${request.requestId}`);
        for (const question of request.questions) {
          console.log(`    ${question.header ? `[${question.header}] ` : ""}${question.question}${question.multiSelect ? " (pick one or more)" : ""}`);
          for (const option of question.options) {
            console.log(`      - ${option.label}${option.description ? `: ${option.description}` : ""}`);
          }
        }
      }
      console.log();
    });
  });
});
