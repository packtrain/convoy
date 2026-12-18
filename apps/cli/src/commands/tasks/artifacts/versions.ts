import { Command } from "commander";
import chalk from "chalk";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api.js";
import { addGlobalOptions } from "../../../cli.js";
import { parseId } from "../../../lib/id.js";
import { runOneShotCommand } from "../../../lib/one-shot-command.js";
import { retryOnWriteConflict } from "../../../lib/convex-error.js";
import { threadAttributionArgs } from "../../../lib/constants.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../../lib/output.js";

type VersionPage = FunctionReturnType<typeof api.artifacts.artifacts.listArtifactVersions>;
const PAGE_SIZE = 100;

/** `versions <id>`: every version, newest (the current content) first (docs/specs/project-artifacts.md#versions). */
export const artifactVersionsCommand = addGlobalOptions(
  addOutputOptions(
    new Command("versions")
      .description("List an artifact's versions, newest first; the first is the current content")
      .argument("<artifactId>", "Artifact ID")
  )
).action(async (artifactId: string, options: OutputOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const id = parseId<"artifacts">(artifactId, "artifactId");
    const versions: VersionPage["page"] = [];
    let cursor: string | null = null;
    for (;;) {
      const result: VersionPage = await client.query(api.artifacts.artifacts.listArtifactVersions, {
        artifactId: id,
        paginationOpts: { numItems: PAGE_SIZE, cursor },
      });
      versions.push(...result.page);
      if (result.isDone) break;
      cursor = result.continueCursor;
    }
    if (versions.length === 0) {
      throw new Error("Artifact not found, not accessible, or saved before versions existed.");
    }
    printOutput(resolveOutputMode(options), versions, (value) => {
      console.log(chalk.bold(`\nVersions (${value.length})`));
      value.forEach((version: VersionPage["page"][number], index: number) => {
        const current = index === 0 ? chalk.green(" current") : "";
        console.log(`  ${version._id}  ${new Date(version.createdAt).toISOString()}  ${version.reason.padEnd(7)}  ${version.authorName}${current}`);
      });
      console.log();
    });
  });
});

interface RestoreOptions extends OutputOptions {
  version: string;
}

/** `restore <id> --version`: the version's content becomes the current content, as a new version. No MCP tool. */
export const restoreArtifactCommand = addGlobalOptions(
  addOutputOptions(
    new Command("restore")
      .description("Make an earlier version's content the current content; history is kept")
      .argument("<artifactId>", "Artifact ID")
      .requiredOption("--version <versionId>", "Version ID, from `convoy artifacts versions`")
  )
).action(async (artifactId: string, options: RestoreOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ http }) => {
    const id = parseId<"artifacts">(artifactId, "artifactId");
    const versionId = parseId<"artifactVersions">(options.version, "versionId");
    const restored = await retryOnWriteConflict(() =>
      http.mutation(api.artifacts.artifacts.restoreArtifactVersion, { artifactId: id, versionId, ...threadAttributionArgs() })
    );
    printOutput(resolveOutputMode(options), { artifactId: id, versionId, restored }, () => {
      console.log(restored ? chalk.green("✓") + " Version restored" : "Content already matches; nothing changed");
      console.log(`  ID: ${id}`);
      console.log(`  Version: ${versionId}`);
      console.log();
    });
  });
});
