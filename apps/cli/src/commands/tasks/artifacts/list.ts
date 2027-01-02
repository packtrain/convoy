import { Command } from "commander";
import chalk from "chalk";
import { api } from "../../../convex/_generated/api.js";
import { addGlobalOptions } from "../../../cli.js";
import { parseId } from "../../../lib/id.js";
import { requireListedFolder } from "./folders.js";
import { runOneShotCommand } from "../../../lib/one-shot-command.js";
import {
  addOutputOptions,
  printOutput,
  resolveOutputMode,
  type OutputOptions,
} from "../../../lib/output.js";
import { formatArtifactSummaryLine, type TaskArtifactSummary } from "../formatters.js";
import { resolveTaskIdForCommand } from "../resolve.js";
import { resolveProjectFromCommand } from "../../../lib/project-resolution.js";
import { resolveTaskArgument, resolveVisibility, type ArtifactVisibilityOptions } from "./parsers.js";

interface ListTaskArtifactsOptions extends OutputOptions, ArtifactVisibilityOptions {
  org?: string;
  task?: string;
  folder?: string;
}

const PROJECT_PAGE_SIZE = 100;

export const listTaskArtifactsCommand = addGlobalOptions(
  addOutputOptions(
    new Command("list")
      .description("List a task's artifacts, or without a task the project's own artifacts you can see (the team's and your private ones)")
      .argument("[taskId]", "Task ID or ref (same as --task)")
      .option("--task <ref>", "Task ID or ref")
      .option("--folder <folderId>", "Only the project artifacts directly in this folder (default: every folder)")
      .option("--private", "Only your private project artifacts")
      .option("--team", "Only the project's team artifacts")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (taskId: string | undefined, options: ListTaskArtifactsOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const outputMode = resolveOutputMode(options);
    const taskRef = resolveTaskArgument(taskId, options.task);
    const visibility = resolveVisibility(options);
    // Task artifacts are always Team, so a visibility only filters the project list.
    if (taskRef && visibility) throw new Error("--private and --team filter project artifacts; leave out the task.");
    const folderId = options.folder === undefined ? undefined : parseId<"artifactFolders">(options.folder, "folderId");
    if (taskRef && folderId) throw new Error("--folder filters project artifacts; leave out the task.");
    let artifacts: TaskArtifactSummary[];
    let title: string;
    if (taskRef) {
      const resolvedTaskId = await resolveTaskIdForCommand({ client, config, cmd, taskIdOrRef: taskRef, org: options.org });
      artifacts = await client.query(api.artifacts.artifacts.listTaskArtifactsByTask, { taskId: resolvedTaskId });
      title = `Artifacts for ${taskRef}`;
    } else {
      const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
      if (folderId) await requireListedFolder(client, projectId, folderId);
      artifacts = [];
      let cursor: string | null = null;
      for (;;) {
        const result: { page: TaskArtifactSummary[]; isDone: boolean; continueCursor: string } = await client.query(
          api.artifacts.artifacts.listProjectArtifacts,
          { projectId, ...(visibility && { owner: visibility }), ...(folderId && { folderId }), paginationOpts: { numItems: PROJECT_PAGE_SIZE, cursor } }
        );
        artifacts.push(...result.page);
        if (result.isDone) break;
        cursor = result.continueCursor;
      }
      title = folderId ? `Project artifacts in folder ${folderId}` : "Project artifacts";
    }

    printOutput(outputMode, artifacts, (value) => {
      console.log(chalk.bold(`\n${title}`));
      if (value.length === 0) {
        console.log("  (none)");
        console.log();
        return;
      }

      for (const artifact of value) {
        console.log(`  - ${formatArtifactSummaryLine(artifact)}`);
      }
      console.log();
    });
  });
});
