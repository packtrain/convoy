import { Command } from "commander";
import chalk from "chalk";
import { api } from "../../../convex/_generated/api.js";
import { addGlobalOptions } from "../../../cli.js";
import { parseId } from "../../../lib/id.js";
import { runOneShotCommand } from "../../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../../lib/output.js";

/** `pin` / `unpin`: the project sidebar's team-wide pins; no MCP tool (docs/specs/project-artifacts.md#mcp). */
function pinCommand(pinned: boolean) {
  return addGlobalOptions(
    addOutputOptions(
      new Command(pinned ? "pin" : "unpin")
        .description(
          pinned
            ? "Pin a project's Team artifact to the project sidebar, for everyone in the project"
            : "Unpin an artifact from the project sidebar"
        )
        .argument("<artifactId>", "Artifact ID")
    )
  ).action(async (artifactId: string, options: OutputOptions, cmd: Command) => {
    await runOneShotCommand(cmd, async ({ client }) => {
      const parsedArtifactId = parseId(artifactId, "artifactId");
      await client.mutation(pinned ? api.artifacts.artifacts.pinArtifact : api.artifacts.artifacts.unpinArtifact, {
        artifactId: parsedArtifactId,
      });
      printOutput(resolveOutputMode(options), { artifactId: parsedArtifactId, pinned }, () => {
        console.log(chalk.green("✓") + (pinned ? " Artifact pinned" : " Artifact unpinned"));
        console.log(`  ID: ${parsedArtifactId}`);
        console.log();
      });
    });
  });
}

export const pinArtifactCommand = pinCommand(true);
export const unpinArtifactCommand = pinCommand(false);
