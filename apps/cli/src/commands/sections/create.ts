import { Command } from "commander";
import chalk from "chalk";
import { api } from "../../convex/_generated/api.js";
import { addGlobalOptions } from "../../cli.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { parseOptionalNonEmptyString } from "../../lib/parsers.js";
import { resolveProjectFromCommand } from "../../lib/project-resolution.js";
import { parseOptionalListIdentifier } from "../tasks/parsers.js";

interface CreateSectionOptions extends OutputOptions {
  list?: string;
  name: string;
  color?: string;
  org?: string;
}

export const createSectionCommand = addGlobalOptions(
  addOutputOptions(
    new Command("create")
      .description("Add a section at the end of a List")
      .option("--list <list>", "List ID or bare List ref (default: the project's default List)")
      .requiredOption("--name <name>", "Section name (max 100 chars)")
      .option("--color <hex>", "Section color from the extended palette (default: none)")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (options: CreateSectionOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const outputMode = resolveOutputMode(options);
    const listRef = parseOptionalListIdentifier(options.list);
    const color = parseOptionalNonEmptyString(options.color, "Color");
    const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);

    const sectionId = await client.mutation(api.tasks.sections.create, {
      projectId,
      ...(listRef && { listRef }),
      name: options.name,
      ...(color !== undefined && { color }),
    });

    printOutput(outputMode, { sectionId }, (value) => {
      console.log(chalk.green("✓") + " Section created");
      console.log(`  ${options.name}`);
      console.log(`  ID: ${value.sectionId}`);
      console.log();
    });
  });
});
