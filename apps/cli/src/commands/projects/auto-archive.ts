import { Command } from "commander";
import { api } from "../../convex/_generated/api.js";
import { addGlobalOptions } from "../../cli.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { parseId } from "../../lib/id.js";
import { resolveManagedProjectId, type AccessibleProject } from "../../lib/project-resolution.js";

interface AutoArchiveOptions extends OutputOptions {
  after?: string;
  org?: string;
}

/** Days, or null for `never`. */
function parseAfter(value: string): number | null {
  if (value === "never") return null;
  const days = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(days) || days < 1) {
    throw new Error(`Invalid --after "${value}". Use a whole number of days, or never.`);
  }
  return days;
}

/** Spec: docs/specs/task-auto-archive.md#cli */
export const autoArchiveProjectCommand = addGlobalOptions(
  addOutputOptions(
    new Command("auto-archive")
      .description("Show or set how long closed tasks wait before they are archived")
      .argument("<project>", "Project ID or alias")
      .option("--after <days>", "Days after a task is Done or Canceled, or never")
      .option("--org <org>", "Organization ID or slug, when the alias exists in several")
  )
).action(async (projectRef: string, options: AutoArchiveOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const outputMode = resolveOutputMode(options);
    const after = options.after === undefined ? undefined : parseAfter(options.after);
    const projects = await client.query(api.projects.core.listAccessible, {});
    const id = parseId<"projects">(resolveManagedProjectId(projects, projectRef, options.org), "projectId");

    let days: number | null;
    if (after === undefined) {
      const project = await client.query(api.projects.core.getById, { id });
      if (!project) throw new Error(`Project "${projectRef}" was not found, or you are not a member of it.`);
      days = project.autoArchiveDays ?? null;
    } else {
      await client.mutation(api.projects.core.update, { id, autoArchiveDays: after });
      days = after;
    }

    const alias = projects.find((project: AccessibleProject) => project._id === id)?.alias ?? id;
    printOutput(outputMode, { projectId: id, autoArchiveDays: days }, () => {
      console.log(`${alias}: closed tasks are ${days === null ? "never archived automatically" : `archived after ${days} ${days === 1 ? "day" : "days"}`}`);
    });
  });
});
