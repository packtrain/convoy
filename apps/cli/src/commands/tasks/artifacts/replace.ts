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
import { resolveExactReplaceInputs } from "../../../lib/text-input.js";
import { threadAttributionArgs } from "../../../lib/constants.js";

interface ReplaceTaskArtifactOptions extends OutputOptions {
  oldString?: string;
  oldStringFile?: string;
  newString?: string;
  newStringFile?: string;
  replaceAll?: boolean;
}

export const replaceTaskArtifactCommand = addGlobalOptions(
  addOutputOptions(
    new Command("replace")
      .description("Replace an exact string in artifact content")
      .argument("<artifactId>", "Artifact ID")
      .option("--old-string <text>", "Exact existing string to replace")
      .option("--old-string-file <path>", "Read exact existing string from a file")
      .option("--new-string <text>", "Replacement string")
      .option("--new-string-file <path>", "Read replacement string from a file")
      .option("--replace-all", "Replace every occurrence")
  )
).action(async (artifactId: string, options: ReplaceTaskArtifactOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, http }) => {
    const outputMode = resolveOutputMode(options);
    const { oldString, newString } = resolveExactReplaceInputs(options);

    const parsedArtifactId = parseId(artifactId, "artifactId");
    const mutationArgs: Omit<
      FunctionArgs<typeof api.artifacts.artifacts.replaceInTaskArtifact>,
      "apiKey"
    > = {
      artifactId: parsedArtifactId,
      oldString,
      newString,
      replaceAll: options.replaceAll === true,
      ...threadAttributionArgs(),
    };

    const result = await retryOnWriteConflict(() => http.mutation(api.artifacts.artifacts.replaceInTaskArtifact, mutationArgs));
    if (!result.ok) {
      throw new Error(result.message);
    }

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
      console.log();
    });
  });
});
