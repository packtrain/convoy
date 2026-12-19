import { Command } from "commander";
import chalk from "chalk";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api.js";
import { addGlobalOptions } from "../../../cli.js";
import { parseId } from "../../../lib/id.js";
import { runOneShotCommand } from "../../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../../lib/output.js";

type ArtifactThread = FunctionReturnType<typeof api.cli.threads.lists.listByAttachedArtifact>[number];

/** `threads <id>`: the threads about the artifact, newest first (docs/specs/project-artifacts.md#artifact-sidebar). */
export const artifactThreadsCommand = addGlobalOptions(
  addOutputOptions(
    new Command("threads")
      .description("List the threads about an artifact: yours, and teammates' shared ones, newest first")
      .argument("<artifactId>", "Artifact ID")
  )
).action(async (artifactId: string, options: OutputOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const threads: ArtifactThread[] = await client.query(api.cli.threads.lists.listByAttachedArtifact, {
      artifactId: parseId<"artifacts">(artifactId, "artifactId"),
    });
    printOutput(resolveOutputMode(options), threads, (value) => {
      if (value.length === 0) {
        console.log(chalk.dim("\nNo threads about this artifact."));
        return;
      }
      console.log(chalk.bold(`\nThreads (${value.length})`));
      for (const thread of value) {
        const owner = thread.ownerName ? `  ${thread.ownerName}` : "";
        console.log(`  ${chalk.cyan(thread._id)}  ${thread.status.padEnd(13)}${owner}  ${thread.title}`);
      }
      console.log();
    });
  });
});
