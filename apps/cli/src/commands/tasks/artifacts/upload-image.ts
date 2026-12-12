import path from "node:path";
import { readFile, stat } from "node:fs/promises";
import { Command } from "commander";
import chalk from "chalk";
import { api } from "../../../convex/_generated/api.js";
import { addGlobalOptions } from "../../../cli.js";
import { getContentType } from "../../../lib/content-type.js";
import { runOneShotCommand } from "../../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../../lib/output.js";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_MB, uploadToStorage } from "../../../lib/storage-upload.js";
import { resolveTaskIdForCommand } from "../resolve.js";

// The server's isSafeFileName: no separators or control characters, 1–255 characters.
// eslint-disable-next-line no-control-regex -- control characters are what it refuses
const SAFE_FILE_NAME = /^(?!\.{1,2}$)[^/\\\u0000-\u001f\u007f]{1,255}$/;

interface UploadImageOptions extends OutputOptions {
  org?: string;
}

export const uploadArtifactImageCommand = addGlobalOptions(
  addOutputOptions(
    new Command("upload-image")
      .description(
        "Upload an image for a task's Markdown artifacts and print the Markdown that shows it. Anyone with the link can view the image, and deleting the artifact doesn't revoke it."
      )
      .argument("<taskId>", "Task ID or ref; the image belongs to its project")
      .argument("<file>", "Image file (png, jpg, gif, webp, avif, svg)")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (taskId: string, file: string, options: UploadImageOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const outputMode = resolveOutputMode(options);
    const absolutePath = path.resolve(file);
    const fileStat = await stat(absolutePath);
    if (!fileStat.isFile()) throw new Error(`${file} is not a file.`);
    if (fileStat.size > MAX_UPLOAD_BYTES) throw new Error(`${file} exceeds the ${MAX_UPLOAD_MB} MB size limit.`);
    const contentType = getContentType(absolutePath);
    if (!contentType.startsWith("image/")) throw new Error(`${file} is not an image (png, jpg, gif, webp, avif or svg).`);
    const fileName = path.basename(absolutePath);
    if (!SAFE_FILE_NAME.test(fileName)) throw new Error(`${fileName} is not a valid file name. Rename it and try again.`);

    const resolvedTaskId = await resolveTaskIdForCommand({ client, config, cmd, taskIdOrRef: taskId, org: options.org });
    const uploadUrl = await client.mutation(api.projects.files.generateUploadUrl, { taskId: resolvedTaskId });
    const storageId = await uploadToStorage(uploadUrl, await readFile(absolutePath), contentType);
    const result = await client.mutation(api.projects.files.createProjectFile, { taskId: resolvedTaskId, storageId, fileName });
    if (!result.ok) throw new Error(result.error);

    const payload = { fileId: result.fileId, url: result.url, markdown: `![${fileName.replace(/[[\]\\]/g, "\\$&")}](${result.url})` };
    printOutput(outputMode, payload, (value) => {
      console.log(chalk.green("✓") + ` Uploaded ${fileName}`);
      console.log(`  ${value.markdown}`);
      console.log(chalk.dim("  Put this line in the artifact's Markdown to show the image."));
    });
  });
});
