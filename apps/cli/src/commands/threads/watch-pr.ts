import chalk from "chalk";
import { Command, Option } from "commander";
import type { FunctionReturnType } from "convex/server";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { parseId } from "../../lib/id.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";

type WatchOptions = OutputOptions & { autoMerge?: boolean; method?: "squash" | "merge" | "rebase" };
type WatchResult = FunctionReturnType<typeof api.integrations.github.pullRequestWatches.watch>;

function printChecks(title: string, checks: WatchResult["failingChecks"]) {
  if (checks.length === 0) return;
  console.log(title);
  for (const check of checks) console.log(`  - ${check.name}${check.url ? ` ${chalk.dim(check.url)}` : ""}`);
}

/** The state at the start: the watch reports only what changes after it. Spec: docs/specs/pull-request-watch.md. */
function printWatch(result: WatchResult) {
  console.log(chalk.green("✓") + ` ${result.alreadyWatching ? "Already watching" : "Watching"} ${result.pullRequest} ${chalk.dim(result.url)}`);
  console.log();
  console.log(`Head ${result.headSha.slice(0, 7)}`);
  printChecks("Failing checks:", result.failingChecks);
  printChecks("Running checks:", result.runningChecks);
  if (result.conflicts === true) console.log(`Conflicts with ${result.baseRef}.`);
  if (result.conflicts === null) console.log("GitHub is still checking for conflicts.");
  if (result.autoMerge) console.log(`Auto-merge is on (${result.autoMerge}): GitHub merges it once its required checks and reviews are in.`);
  console.log();
  console.log(
    result.failingChecks.length > 0 || result.conflicts
      ? "Convoy reports only what changes from now on: fix what already fails, then end your turn."
      : "Convoy messages this thread when checks fail or pass, the branch conflicts, or someone else comments or reviews. End your turn now."
  );
  console.log();
}

export const watchPullRequestCommand = addGlobalOptions(
  addOutputOptions(
    new Command("watch-pr")
      .description("Watch the thread's pull request: Convoy messages the thread when its checks, conflicts, or comments change")
      .argument("<threadId>", "Thread ID")
      .argument("[pullRequest]", "github.com PR URL, or owner/repo#number; attached first when the thread has none")
      .option("--auto-merge", "Also turn on GitHub's auto-merge, as your GitHub account: GitHub merges once required checks and reviews are in")
      .addOption(new Option("--method <method>", "Merge method for --auto-merge (default: squash)").choices(["squash", "merge", "rebase"]))
  )
).action(async (threadId: string, pullRequest: string | undefined, options: WatchOptions, cmd: Command) => {
  if (options.method && !options.autoMerge) cmd.error("error: --method needs --auto-merge");
  await runOneShotCommand(cmd, async ({ client }) => {
    const result = await client.action(api.integrations.github.pullRequestWatches.watch, {
      threadId: parseId<"cliThreads">(threadId, "threadId"),
      ...(pullRequest === undefined ? {} : { pullRequest }),
      ...(options.autoMerge ? { autoMerge: options.method ?? "squash" } : {}),
    });
    printOutput(resolveOutputMode(options), result, () => printWatch(result));
  });
});
