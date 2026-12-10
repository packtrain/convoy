import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { resolveProjectFromCommand } from "../../lib/project-resolution.js";
import { parseIssue, parsePullRequestOf } from "../tasks/parsers.js";

interface LinkPrOptions extends OutputOptions {
  org?: string;
}

/** Linked pull requests (docs/specs/github-issues.md#linked-pull-requests). */
export const linkPrCommand = addGlobalOptions(
  addOutputOptions(
    new Command("link-pr")
      .description("Link a pull request to a GitHub issue of a connected repository; the issue's row in Convoy shows it with its state")
      .argument("<issue>", "owner/repo#number, or a github.com issue URL")
      .argument("<pr>", "The PR's number, or owner/repo#number or a github.com PR URL in the issue's repository")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (issueArg: string, prArg: string, options: LinkPrOptions, cmd: Command) => {
  const issue = parseIssue(issueArg);
  const pullRequestNumber = parsePullRequestOf(issue, prArg);
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
    const result = await client.action(api.integrations.github.issues.linkPullRequest, { projectId, issue, pullRequestNumber });
    const name = `${issue.owner}/${issue.name}#${issue.number}`;
    printOutput(resolveOutputMode(options), result, (value) => {
      if (value.status === "linked") console.log(chalk.green("✓") + ` Linked #${value.pullRequest.number} to ${name}`);
      else console.log(`#${value.pullRequest.number} is already linked to ${name}`);
      console.log();
    });
  });
});
