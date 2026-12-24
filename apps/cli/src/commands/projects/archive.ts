import { Command } from "commander";
import chalk from "chalk";
import { api } from "../../convex/_generated/api.js";
import { addGlobalOptions } from "../../cli.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { parseId } from "../../lib/id.js";
import { resolveProjectId, type AccessibleProject } from "../../lib/project-resolution.js";

interface ArchiveProjectOptions extends OutputOptions {
  org?: string;
}

/**
 * `listAccessible` needs a project membership, but org admins may archive without
 * one, so an unlisted ID goes to the server to decide. Aliases are 2-5 chars.
 */
function resolveArchiveTarget(projects: AccessibleProject[], projectRef: string, orgRef?: string): string {
  try {
    return resolveProjectId({ projects, projectRef, orgRef });
  } catch (error) {
    if (projectRef.trim().length <= 5) {
      throw error;
    }
    return projectRef.trim();
  }
}

/** `projects archive` and `projects unarchive`. Spec: docs/specs/project-archive.md */
function setArchivedCommand(name: "archive" | "unarchive", isArchived: boolean) {
  return addGlobalOptions(
    addOutputOptions(
      new Command(name)
        .description(isArchived ? "Hide a project from the sidebar and project pickers, and disconnect its team environments, which fails threads running there" : "Show an archived project again; its team environments stay disconnected")
        .argument("<project>", "Project ID or alias")
        .option("--org <org>", "Organization ID or slug, when the alias exists in several")
    )
  ).action(async (projectRef: string, options: ArchiveProjectOptions, cmd: Command) => {
    await runOneShotCommand(cmd, async ({ client }) => {
      const outputMode = resolveOutputMode(options);
      const projects = await client.query(api.projects.core.listAccessible, {});
      const id = parseId<"projects">(resolveArchiveTarget(projects, projectRef, options.org), "projectId");
      await client.mutation(api.projects.core.setArchived, { id, isArchived });
      // Unarchiving resumes no Recurring task (docs/specs/recurring-tasks.md#archived-project).
      // Undefined when unknown (an older server lacks the query); the line is only a hint.
      const hasPausedRecurringTasks: boolean | undefined = isArchived
        ? undefined
        : await client.query(api.projects.core.hasPausedRecurringTasks, { id }).catch(() => undefined);

      const alias = projects.find((project: AccessibleProject) => project._id === id)?.alias ?? id;
      const result = { projectId: id, isArchived, ...(hasPausedRecurringTasks !== undefined && { hasPausedRecurringTasks }) };
      printOutput(outputMode, result, () => {
        console.log(chalk.green("✓") + ` ${isArchived ? "Archived" : "Unarchived"} ${alias}`);
        if (hasPausedRecurringTasks) {
          console.log("Its Recurring tasks stay paused. Resume them one by one with convoy tasks recurrence resume.");
        }
      });
    });
  });
}

export const archiveProjectCommand = setArchivedCommand("archive", true);
export const unarchiveProjectCommand = setArchivedCommand("unarchive", false);
