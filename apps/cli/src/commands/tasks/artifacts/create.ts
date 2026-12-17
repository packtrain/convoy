import { Command } from "commander";
import chalk from "chalk";
import { api } from "../../../convex/_generated/api.js";
import type { FunctionArgs } from "convex/server";
import { addGlobalOptions } from "../../../cli.js";
import { runOneShotCommand } from "../../../lib/one-shot-command.js";
import {
  addOutputOptions,
  printOutput,
  resolveOutputMode,
  type OutputOptions,
} from "../../../lib/output.js";
import { resolveTaskIdForCommand } from "../resolve.js";
import { resolveArtifactContent, resolveTaskArgument } from "./parsers.js";
import { resolveProjectFromCommand } from "../../../lib/project-resolution.js";
import { threadAttributionArgs } from "../../../lib/constants.js";

const ARTIFACT_CONTENT_TYPES = ["markdown", "html"] as const;
type ArtifactContentType = (typeof ARTIFACT_CONTENT_TYPES)[number];

function parseContentType(value: string | undefined): ArtifactContentType | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!(ARTIFACT_CONTENT_TYPES as readonly string[]).includes(value)) {
    throw new Error(`--content-type must be one of: ${ARTIFACT_CONTENT_TYPES.join(", ")}`);
  }
  return value as ArtifactContentType;
}

interface CreateTaskArtifactOptions extends OutputOptions {
  org?: string;
  task?: string;
  name: string;
  content?: string;
  contentFile?: string;
  contentType?: string;
  preview?: string;
  runId?: string;
}

export const createTaskArtifactCommand = addGlobalOptions(
  addOutputOptions(
    new Command("create")
      .description("Create a document artifact (markdown or html) on a task, or with --project a team artifact of the project")
      .argument("[taskId]", "Task ID or ref (same as --task)")
      .option("--task <ref>", "Task ID or ref")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
      .requiredOption("--name <name>", "Artifact name")
      .option("--content <content>", "Artifact content")
      .option("--content-file <path>", "Read artifact content from a file")
      .option(
        "--content-type <type>",
        "Artifact content type: markdown or html (default: markdown)"
      )
      .option("--preview <text>", "Plain-text card summary, up to 500 characters; html only (Markdown derives its own)")
      .option("--run-id <id>", "Optional run identifier")
      .addHelpText("after", "\nWithout a task, --project (bare, or with a project ID or alias) creates a team artifact owned by the project.")
  ),
  "--project [id]"
).action(async (taskId: string | undefined, options: CreateTaskArtifactOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const outputMode = resolveOutputMode(options);
    const content = resolveArtifactContent(options, false);
    const contentType = parseContentType(options.contentType);
    const taskRef = resolveTaskArgument(taskId, options.task);
    // A bare --project parses as true (docs/specs/project-artifacts.md#cli).
    const projectFlag: unknown = Reflect.get(cmd.optsWithGlobals(), "project");
    if (!taskRef && projectFlag === undefined) {
      throw new Error("Pass a task (<taskId> or --task <ref>), or --project for a project artifact.");
    }
    const target = taskRef
      ? { taskId: await resolveTaskIdForCommand({ client, config, cmd, taskIdOrRef: taskRef, org: options.org }) }
      : { projectId: (await resolveProjectFromCommand(client, config, cmd, options.org)).projectId };
    const createArgs: Omit<
      FunctionArgs<typeof api.artifacts.artifacts.createTaskArtifact>,
      "apiKey"
    > = {
      ...target,
      name: options.name,
    };

    if (content !== undefined) {
      createArgs.content = content;
    }
    if (contentType !== undefined) {
      createArgs.contentType = contentType;
    }
    if (options.preview !== undefined) {
      createArgs.preview = options.preview;
    }
    if (options.runId !== undefined) {
      createArgs.runId = options.runId;
    }

    const artifactId = await client.mutation(
      api.artifacts.artifacts.createTaskArtifact,
      { ...createArgs, ...threadAttributionArgs() }
    );

    const artifact = await client.query(api.artifacts.artifacts.getTaskArtifact, {
      artifactId,
    });

    if (!artifact) {
      throw new Error("Artifact created but could not be reloaded.");
    }

    const payload = {
      artifactId,
      artifact,
    };

    printOutput(outputMode, payload, (value) => {
      console.log(chalk.green("✓") + " Artifact created");
      console.log(`  ${value.artifact.name}`);
      console.log(`  ID: ${value.artifactId}`);
      console.log();
    });
  });
});
