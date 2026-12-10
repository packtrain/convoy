import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { threadAttributionArgs } from "../../lib/constants.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { resolveProjectFromCommand } from "../../lib/project-resolution.js";
import { LIST_OPTION_DESCRIPTION, parseOptionalListIdentifier } from "./parsers.js";

interface ImportIssueOptions extends OutputOptions {
  org?: string;
  list?: string;
}

const ISSUE_REF = /^([\w.-]+)\/([\w.-]+)#(\d+)$/;
/** A copied link may end in `/`, `?…` or `#issuecomment-…`. */
const ISSUE_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)(?:[/?#].*)?$/;

/** `owner/repo#n` or a github.com issue URL. */
function parseIssue(value: string) {
  const match = ISSUE_REF.exec(value.trim()) ?? ISSUE_URL.exec(value.trim());
  if (!match) throw new Error(`Expected owner/repo#number or a GitHub issue URL, got "${value}"`);
  return { owner: match[1], name: match[2], number: Number(match[3]) };
}

/** Import as task (docs/specs/github-issues.md#import-as-task). */
export const importIssueCommand = addGlobalOptions(
  addOutputOptions(
    new Command("import-issue")
      .description("Import a GitHub issue of a connected repository as a task: its title, body, labels as tags, and a type from its labels")
      .argument("<issue>", "owner/repo#number, or a github.com issue URL")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
      .option("--list <list>", `${LIST_OPTION_DESCRIPTION}; the project's default List without it`)
  )
).action(async (issueArg: string, options: ImportIssueOptions, cmd: Command) => {
  const issue = parseIssue(issueArg);
  const listId = parseOptionalListIdentifier(options.list);
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
    const result = await client.action(api.integrations.github.trackedIssues.importAsTasks, {
      projectId,
      issues: [issue],
      ...(listId !== undefined && { listId }),
      ...threadAttributionArgs(),
    });
    const name = `${issue.owner}/${issue.name}#${issue.number}`;
    printOutput(resolveOutputMode(options), result, (value) => {
      const [imported] = value.imported;
      const [tracked] = value.tracked;
      if (imported) console.log(chalk.green("✓") + ` Imported ${name} as ${imported.refId}`);
      if (tracked) console.log(`${name} is already tracked as ${tracked.refId}`);
      console.log();
    });
  });
});
