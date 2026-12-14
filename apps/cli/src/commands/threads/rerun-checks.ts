import chalk from "chalk";
import { Command } from "commander";
import type { FunctionReturnType } from "convex/server";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { parseId } from "../../lib/id.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";

type RerunResult = FunctionReturnType<typeof api.integrations.github.pullRequestWatches.rerunFailedChecks>;

const link = (url: string | null) => (url ? ` ${chalk.dim(url)}` : "");

/** Spec: docs/specs/pull-request-watch.md → Re-running failed checks. */
function printRerun(threadId: string, result: RerunResult) {
  const name = `${result.pullRequest} (${result.headSha.slice(0, 7)})`;
  if (result.rerun.length > 0) {
    console.log(chalk.green("✓") + ` Re-running failed jobs on ${name} ${chalk.dim(result.url)}`);
    for (const run of result.rerun) console.log(`  - ${run.name}, attempt ${run.attempt}${link(run.url)}`);
  } else if (result.capped.length === 0) {
    console.log(`No GitHub Actions run failed on ${name}. Checks from other CI systems can't be re-run from Convoy.`);
  }
  if (result.capped.length > 0) {
    console.log("Not re-run: attempt limit (3) reached, or GitHub didn't say the attempt. Treat these failures as real:");
    for (const run of result.capped) console.log(`  - ${run.name}${link(run.url)}`);
  }
  if (result.notRerun.length > 0) {
    console.log("GitHub refused these, or stopped answering before them:");
    for (const run of result.notRerun) console.log(`  - ${run.name}${link(run.url)}`);
  }
  if (result.rerun.length > 0) {
    console.log(result.watched ? "The watch reports the results. End your turn now." : `Watch the pull request to hear the results: convoy threads watch-pr ${threadId}`);
  }
  console.log();
}

export const rerunChecksCommand = addGlobalOptions(
  addOutputOptions(
    new Command("rerun-checks")
      .description("Re-run the failed GitHub Actions jobs on the head of the thread's pull request, as your GitHub account")
      .argument("<threadId>", "Thread ID")
  )
).action(async (threadId: string, options: OutputOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const result = await client.action(api.integrations.github.pullRequestWatches.rerunFailedChecks, {
      threadId: parseId<"cliThreads">(threadId, "threadId"),
    });
    printOutput(resolveOutputMode(options), result, () => printRerun(threadId, result));
  });
});
