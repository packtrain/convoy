import { Command } from "commander";
import chalk from "chalk";
import { api } from "../../convex/_generated/api.js";
import { addGlobalOptions } from "../../cli.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { parseOptionalNonEmptyString } from "../../lib/parsers.js";
import { resolveProjectFromCommand } from "../../lib/project-resolution.js";
import { parseOptionalListIdentifier } from "../tasks/parsers.js";
import { matchSection } from "./resolve.js";

interface UpdateSectionOptions extends OutputOptions {
  list?: string;
  name?: string;
  color?: string;
  clearColor?: boolean;
  after?: string;
  before?: string;
  first?: boolean;
  org?: string;
}

export const updateSectionCommand = addGlobalOptions(
  addOutputOptions(
    new Command("update")
      .description("Rename, recolor or move a section within its List")
      .argument("<section>", "Section ID or exact name")
      .option("--list <list>", "The section's List: ID or bare List ref (default: the project's default List)")
      .option("--name <name>", "New section name")
      .option("--color <hex>", "New section color from the extended palette")
      .option("--clear-color", "Remove the section's color")
      .option("--after <section>", "Move after this section")
      .option("--before <section>", "Move before this section")
      .option("--first", "Move to the top of the List")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (section: string, options: UpdateSectionOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const outputMode = resolveOutputMode(options);
    const listRef = parseOptionalListIdentifier(options.list);
    const name = parseOptionalNonEmptyString(options.name, "Name");
    const color = options.clearColor ? null : parseOptionalNonEmptyString(options.color, "Color");
    if (options.clearColor && options.color !== undefined) throw new Error("Pass --color or --clear-color, not both.");
    const positions = [options.after, options.before, options.first].filter((value) => value !== undefined).length;
    if (positions > 1) throw new Error("Pass only one of --after, --before and --first.");
    if (name === undefined && color === undefined && positions === 0) {
      throw new Error("No updates provided. Pass --name, --color, --clear-color, --after, --before or --first.");
    }

    const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
    // One read resolves the section and its neighbor before any write.
    const sections = await client.query(api.tasks.sections.list, { projectId, ...(listRef && { listRef }) });
    const sectionId = matchSection(sections, listRef, section)._id;
    const position = options.first
      ? { afterSectionId: null }
      : options.after !== undefined
        ? { afterSectionId: matchSection(sections, listRef, options.after)._id }
        : options.before !== undefined
          ? { beforeSectionId: matchSection(sections, listRef, options.before)._id }
          : null;
    const anchorId = position && ("beforeSectionId" in position ? position.beforeSectionId : position.afterSectionId);
    if (anchorId === sectionId) throw new Error("A section can't be placed next to itself.");

    if (name !== undefined || color !== undefined) {
      await client.mutation(api.tasks.sections.update, {
        sectionId,
        ...(name !== undefined && { name }),
        ...(color !== undefined && { color }),
      });
    }
    if (position) await client.mutation(api.tasks.sections.reorder, { sectionId, ...position });

    printOutput(outputMode, { sectionId }, (value) => {
      console.log(chalk.green("✓") + " Section updated");
      console.log(`  ID: ${value.sectionId}`);
      console.log();
    });
  });
});
