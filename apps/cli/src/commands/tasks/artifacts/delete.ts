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
import { threadAttributionArgs } from "../../../lib/constants.js";
import { printBatchResult } from "./formatters.js";

type DeleteTaskArtifactOptions = OutputOptions;

export const deleteTaskArtifactCommand = addGlobalOptions(
  addOutputOptions(
    new Command("delete")
      .description("Delete artifacts")
      .argument("<artifactIds...>", "Artifact IDs (up to 100). With several, one that can't be deleted stays and the rest go through")
  )
).action(async (artifactIds: string[], options: DeleteTaskArtifactOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const outputMode = resolveOutputMode(options);
    const [parsedArtifactId, ...others] = artifactIds.map((id) => parseId<"artifacts">(id, "artifactId"));
    if (others.length > 0) {
      const items = [parsedArtifactId, ...others].map((id) => ({ kind: "artifact" as const, id }));
      printBatchResult(outputMode, await client.mutation(api.artifacts.batch.remove, { items, ...threadAttributionArgs() }));
      return;
    }
    await client.mutation(api.artifacts.artifacts.deleteTaskArtifact, {
      artifactId: parsedArtifactId,
      ...threadAttributionArgs(),
    });

    const payload = {
      artifactId: parsedArtifactId,
    };

    printOutput(outputMode, payload, () => {
      console.log(chalk.green("✓") + " Artifact deleted");
      console.log(`  ID: ${parsedArtifactId}`);
      console.log();
    });
  });
});
