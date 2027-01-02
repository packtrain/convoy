import { Command } from "commander";
import chalk from "chalk";
import { api } from "../../../convex/_generated/api.js";
import { addGlobalOptions } from "../../../cli.js";
import { parseId } from "../../../lib/id.js";
import { runOneShotCommand } from "../../../lib/one-shot-command.js";
import {
  addOutputOptions,
  printOutput,
  resolveOutputMode,
  type OutputOptions,
} from "../../../lib/output.js";
import { resolveTaskIdForCommand } from "../resolve.js";
import { threadAttributionArgs } from "../../../lib/constants.js";
import { printBatchResult } from "./formatters.js";

interface MoveTaskArtifactOptions extends OutputOptions {
  org?: string;
  toTask?: string;
  toProject?: boolean;
  toFolder?: string;
  toRoot?: boolean;
}

export const moveTaskArtifactCommand = addGlobalOptions(
  addOutputOptions(
    new Command("move")
      .description("Move artifacts to another task in the same project, to the project, or to one of its folders")
      .argument("<artifactIds...>", "Artifact IDs (up to 100). With several, one that can't move stays and the rest go through")
      .option("--to-task <taskId>", "Target task ID or ref. A private project artifact moved into a task becomes Team")
      .option("--to-project", "Move it out of its task into the project, as a Team artifact. One already in the project stays in its folder")
      .option("--to-folder <folderId>", "Move it into this project folder, from `convoy artifacts folders list`. A private artifact stays private. A private folder takes only your own artifacts, makes them private and unpins them")
      .option("--to-root", "Move it out of its folder (or task) to the project's root")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (artifactIds: string[], options: MoveTaskArtifactOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const outputMode = resolveOutputMode(options);
    const [parsedArtifactId, ...others] = artifactIds.map((id) => parseId<"artifacts">(id, "artifactId"));
    const targets = [options.toTask !== undefined, options.toProject, options.toFolder !== undefined, options.toRoot];
    if (targets.filter(Boolean).length !== 1) {
      throw new Error("Pass exactly one of --to-task <ref>, --to-project, --to-folder <folderId> or --to-root.");
    }
    // Absent for --to-project, which leaves a project artifact in its folder; null is the root.
    const folder = options.toRoot
      ? { folderId: null }
      : options.toFolder !== undefined
        ? { folderId: parseId<"artifactFolders">(options.toFolder, "folderId") }
        : {};
    const targetTaskId =
      options.toTask === undefined
        ? null
        : await resolveTaskIdForCommand({
            client,
            config,
            cmd,
            taskIdOrRef: options.toTask,
            org: options.org,
          });
    if (others.length > 0) {
      const items = [parsedArtifactId, ...others].map((id) => ({ kind: "artifact" as const, id }));
      printBatchResult(outputMode, await client.mutation(api.artifacts.batch.move, { items, taskId: targetTaskId, ...folder, ...threadAttributionArgs() }));
      return;
    }
    await client.mutation(api.artifacts.artifacts.moveTaskArtifact, {
      artifactId: parsedArtifactId,
      taskId: targetTaskId,
      ...folder,
      ...threadAttributionArgs(),
    });

    const payload = {
      artifactId: parsedArtifactId,
      taskId: targetTaskId,
      ...folder,
    };

    printOutput(outputMode, payload, () => {
      console.log(chalk.green("✓") + " Artifact moved");
      console.log(`  ID: ${parsedArtifactId}`);
      console.log(targetTaskId ? `  Task: ${targetTaskId}` : folder.folderId ? `  Folder: ${folder.folderId}` : options.toRoot ? "  Location: project root" : "  Location: project");
      console.log();
    });
  });
});
