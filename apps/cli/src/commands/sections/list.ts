import { Command } from "commander";
import chalk from "chalk";
import { api } from "../../convex/_generated/api.js";
import { addGlobalOptions } from "../../cli.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { resolveProjectFromCommand } from "../../lib/project-resolution.js";
import { parseOptionalListIdentifier } from "../tasks/parsers.js";
import { formatSectionLine } from "./formatters.js";

interface ListSectionsOptions extends OutputOptions {
  org?: string;
  list?: string;
}

export const listSectionsCommand = addGlobalOptions(
  addOutputOptions(
    new Command("list")
      .description("List a List's sections in board order")
      .option("--list <list>", "List ID or bare List ref (default: the project's default List)")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (options: ListSectionsOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const outputMode = resolveOutputMode(options);
    const listRef = parseOptionalListIdentifier(options.list);
    const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);

    const sections = await client.query(api.tasks.sections.list, { projectId, ...(listRef && { listRef }) });

    printOutput(outputMode, sections, (value) => {
      if (value.length === 0) {
        console.log(chalk.dim("\nNo sections in this List."));
        return;
      }
      console.log(chalk.bold(`\nFound ${value.length} section(s):\n`));
      for (const section of value) {
        console.log(`  ${formatSectionLine(section)}`);
      }
      console.log();
    });
  });
});
