import { Command } from "commander";
import { listTaskArtifactsCommand } from "./list.js";
import { getTaskArtifactCommand } from "./get.js";
import { createTaskArtifactCommand } from "./create.js";
import { updateTaskArtifactCommand } from "./update.js";
import { replaceTaskArtifactCommand } from "./replace.js";
import { moveTaskArtifactCommand } from "./move.js";
import { pinArtifactCommand, unpinArtifactCommand } from "./pin.js";
import { artifactVersionsCommand, restoreArtifactCommand } from "./versions.js";
import { deleteTaskArtifactCommand } from "./delete.js";
import { artifactThreadsCommand } from "./threads.js";
import { artifactCommentsCommand } from "./comments/index.js";
import { artifactFoldersCommand } from "./folders.js";
import { uploadArtifactImageCommand } from "./upload-image.js";

/** `convoy artifacts`: task and project artifacts (docs/specs/project-artifacts.md#cli). */
export const artifactsCommand = new Command("artifacts")
  .alias("artifact")
  .description("Artifact commands: documents on a task or owned by the project")
  .addCommand(listTaskArtifactsCommand)
  .addCommand(getTaskArtifactCommand)
  .addCommand(createTaskArtifactCommand)
  .addCommand(updateTaskArtifactCommand)
  .addCommand(replaceTaskArtifactCommand)
  .addCommand(moveTaskArtifactCommand)
  .addCommand(pinArtifactCommand)
  .addCommand(unpinArtifactCommand)
  .addCommand(artifactVersionsCommand)
  .addCommand(restoreArtifactCommand)
  .addCommand(deleteTaskArtifactCommand)
  .addCommand(artifactThreadsCommand)
  .addCommand(uploadArtifactImageCommand)
  .addCommand(artifactFoldersCommand)
  .addCommand(artifactCommentsCommand);

/**
 * `convoy tasks artifacts`, kept for existing scripts: hands its arguments to `convoy artifacts`.
 * Program `preAction` hooks run for this command and again for the forwarded one.
 */
export const taskArtifactsAliasCommand = new Command("artifacts")
  .description("Alias of `convoy artifacts`")
  .helpOption(false)
  .allowUnknownOption()
  .allowExcessArguments()
  .argument("[args...]")
  .action(async (args: string[]) => {
    await artifactsCommand.parseAsync(args, { from: "user" });
  });
