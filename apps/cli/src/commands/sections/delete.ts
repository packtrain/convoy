import { Command } from "commander";
import chalk from "chalk";
import { api } from "../../convex/_generated/api.js";
import { addGlobalOptions } from "../../cli.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { resolveProjectFromCommand } from "../../lib/project-resolution.js";
import { parseOptionalListIdentifier } from "../tasks/parsers.js";
import { matchSection } from "./resolve.js";

interface DeleteSectionOptions extends OutputOptions {
  list?: string;
  org?: string;
}

export const deleteSectionCommand = addGlobalOptions(
  addOutputOptions(
    new Command("delete")
      .description("Delete a section; its tasks move to No section")
      .argument("<section>", "Section ID or exact name")
      .option("--list <list>", "The section's List: ID or bare List ref (default: the project's default List)")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (section: string, options: DeleteSectionOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const outputMode = resolveOutputMode(options);
    const listRef = parseOptionalListIdentifier(options.list);
    const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
    const sections = await client.query(api.tasks.sections.list, { projectId, ...(listRef && { listRef }) });
    const { _id: sectionId, name } = matchSection(sections, listRef, section);

    await client.mutation(api.tasks.sections.remove, { sectionId });

    printOutput(outputMode, { sectionId }, (value) => {
      console.log(chalk.green("✓") + ` Section deleted: ${name}`);
      console.log(`  ID: ${value.sectionId}`);
      console.log("  Its tasks are now in No section.");
      console.log();
    });
  });
});
