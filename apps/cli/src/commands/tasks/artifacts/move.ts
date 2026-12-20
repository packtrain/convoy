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

interface MoveTaskArtifactOptions extends OutputOptions {
  org?: string;
  toTask?: string;
  toProject?: boolean;
}

export const moveTaskArtifactCommand = addGlobalOptions(
  addOutputOptions(
    new Command("move")
      .description("Move an artifact to another task in the same project, or to the project")
      .argument("<artifactId>", "Artifact ID")
      .option("--to-task <taskId>", "Target task ID or ref. A private project artifact moved into a task becomes Team")
      .option("--to-project", "Move it out of its task into the project, as a Team artifact")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (artifactId: string, options: MoveTaskArtifactOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const outputMode = resolveOutputMode(options);
    const parsedArtifactId = parseId(artifactId, "artifactId");
    if ((options.toTask === undefined) === (options.toProject !== true)) {
      throw new Error("Pass --to-task <ref> or --to-project, exactly one.");
    }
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
    await client.mutation(api.artifacts.artifacts.moveTaskArtifact, {
      artifactId: parsedArtifactId,
      taskId: targetTaskId,
      ...threadAttributionArgs(),
    });

    const payload = {
      artifactId: parsedArtifactId,
      taskId: targetTaskId,
    };

    printOutput(outputMode, payload, () => {
      console.log(chalk.green("✓") + " Artifact moved");
      console.log(`  ID: ${parsedArtifactId}`);
      console.log(targetTaskId ? `  Task: ${targetTaskId}` : "  Location: project");
      console.log();
    });
  });
});
