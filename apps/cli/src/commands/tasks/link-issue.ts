import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { parseIssue } from "./parsers.js";
import { resolveTaskIdForCommand } from "./resolve.js";

interface LinkIssueOptions extends OutputOptions {
  org?: string;
}

/** Link existing task (docs/specs/github-issues.md#link-existing-task). */
export const linkIssueCommand = addGlobalOptions(
  addOutputOptions(
    new Command("link-issue")
      .description("Link a GitHub issue of a connected repository to an existing task; copies nothing onto the task")
      .argument("<task>", "Task ID or ref")
      .argument("<issue>", "owner/repo#number, or a github.com issue URL")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (taskArg: string, issueArg: string, options: LinkIssueOptions, cmd: Command) => {
  const issue = parseIssue(issueArg);
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const taskId = await resolveTaskIdForCommand({ client, config, cmd, taskIdOrRef: taskArg, org: options.org });
    const result = await client.action(api.integrations.github.trackedIssues.link, { taskId, issue });
    const name = `${issue.owner}/${issue.name}#${issue.number}`;
    printOutput(resolveOutputMode(options), result, (value) => {
      if (value.status === "linked") console.log(chalk.green("✓") + ` Linked ${name} to ${value.refId}`);
      else console.log(`${name} is already tracked as ${value.refId}`);
      console.log();
    });
    // Another task tracks it: the link asked for wasn't made.
    if (result.status === "tracked" && result.taskId !== taskId) process.exitCode = 1;
  });
});
