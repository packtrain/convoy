import { Command } from "commander";
import chalk from "chalk";
import { api } from "../../../convex/_generated/api.js";
import type { FunctionArgs } from "convex/server";
import { addGlobalOptions } from "../../../cli.js";
import { parseId } from "../../../lib/id.js";
import { runOneShotCommand } from "../../../lib/one-shot-command.js";
import { retryOnWriteConflict } from "../../../lib/convex-error.js";
import {
  addOutputOptions,
  printOutput,
  resolveOutputMode,
  type OutputOptions,
} from "../../../lib/output.js";
import { resolveArtifactContent, resolveVisibility, validateRunIdOptions, type ArtifactVisibilityOptions } from "./parsers.js";
import { threadAttributionArgs } from "../../../lib/constants.js";
import { formatArtifactPlacement } from "../formatters.js";

interface UpdateTaskArtifactOptions extends OutputOptions, ArtifactVisibilityOptions {
  name?: string;
  content?: string;
  contentFile?: string;
  clearContent?: boolean;
  preview?: string;
  runId?: string;
  clearRunId?: boolean;
}

export const updateTaskArtifactCommand = addGlobalOptions(
  addOutputOptions(
    new Command("update")
      .description("Update artifact fields")
      .argument("<artifactId>", "Artifact ID")
      .option("--name <name>", "Artifact name")
      .option("--content <content>", "Whole artifact content; for part of it, use replace")
      .option("--content-file <path>", "Read the whole artifact content from a file")
      .option("--clear-content", "Clear artifact content")
      .option("--preview <text>", "New plain-text card summary, up to 500 characters; html only")
      .option("--private", "Make a project artifact you own visible only to you and your agents")
      .option("--team", "Make a project artifact you own visible to every project member")
      .option("--run-id <id>", "Optional run identifier")
      .option("--clear-run-id", "Clear run identifier")
  )
).action(async (artifactId: string, options: UpdateTaskArtifactOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, http }) => {
    const outputMode = resolveOutputMode(options);
    const content = resolveArtifactContent(options, true);
    validateRunIdOptions(options);
    const visibility = resolveVisibility(options);

    const updates = {
      ...(options.name !== undefined && { name: options.name }),
      ...(content !== undefined && { content }),
      ...(options.preview !== undefined && { preview: options.preview }),
      ...(visibility !== undefined && { visibility }),
      ...(options.runId !== undefined && { runId: options.runId }),
      ...(options.clearRunId === true && { runId: null }),
    };

    if (Object.keys(updates).length === 0) {
      throw new Error("No updates provided. Pass at least one field to change.");
    }

    const parsedArtifactId = parseId(artifactId, "artifactId");
    const mutationArgs: Omit<
      FunctionArgs<typeof api.artifacts.artifacts.updateTaskArtifact>,
      "apiKey"
    > = {
      artifactId: parsedArtifactId,
      ...updates,
      ...threadAttributionArgs(),
    };

    await retryOnWriteConflict(() => http.mutation(api.artifacts.artifacts.updateTaskArtifact, mutationArgs));

    const artifact = await client.query(api.artifacts.artifacts.getTaskArtifact, {
      artifactId: parsedArtifactId,
    });

    if (!artifact) {
      throw new Error("Artifact updated but could not be reloaded.");
    }

    const payload = {
      artifactId: parsedArtifactId,
      artifact,
    };

    printOutput(outputMode, payload, (value) => {
      console.log(chalk.green("✓") + " Artifact updated");
      console.log(`  ${value.artifact.name}`);
      console.log(`  ID: ${value.artifactId}`);
      console.log(`  ${formatArtifactPlacement(value.artifact)}`);
      console.log();
    });
  });
});
