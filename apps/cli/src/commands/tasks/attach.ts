import { Command } from "commander";
import chalk from "chalk";
import { addGlobalOptions } from "../../cli.js";
import { toUserFacingError } from "../../lib/convex-error.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { formatFileSize } from "./attachments/formatters.js";
import { resolveTaskIdForAttachmentCommand } from "./attachments/resolve.js";
import { uploadTaskAttachmentFile } from "./attachments/transfer.js";

interface AttachTaskOptions extends OutputOptions {
  org?: string;
  cover?: boolean;
}

type UploadedAttachment = Awaited<ReturnType<typeof uploadTaskAttachmentFile>>;

interface FailedAttachmentUpload {
  file: string;
  error: string;
}

export const attachTaskCommand = addGlobalOptions(
  addOutputOptions(
    new Command("attach")
      .description("Upload one or more files to a task")
      .argument("<taskId>", "Task ID or ref")
      .argument("<files...>", "Files to upload")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
      .option("--cover", "Also make the image the task's board card cover (one file only)")
  )
).action(async (taskId: string, files: string[], options: AttachTaskOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    if (options.cover && files.length !== 1) {
      throw new Error("--cover takes exactly one image file.");
    }
    const outputMode = resolveOutputMode(options);
    const resolvedTaskId = await resolveTaskIdForAttachmentCommand({
      client,
      config,
      cmd,
      taskIdOrRef: taskId,
      org: options.org,
    });

    const uploads: UploadedAttachment[] = [];
    const failures: FailedAttachmentUpload[] = [];

    for (const file of files) {
      try {
        uploads.push(await uploadTaskAttachmentFile(client, resolvedTaskId, file, { setAsCover: options.cover }));
      } catch (error) {
        failures.push({
          file,
          error: toUserFacingError(error),
        });
      }
    }

    const payload = {
      taskId: resolvedTaskId,
      attachments: uploads,
      failures,
    };

    printOutput(outputMode, payload, (value) => {
      if (value.failures.length === 0) {
        console.log(chalk.green("✓") + ` Uploaded ${value.attachments.length} attachment(s)`);
      } else {
        console.log(chalk.yellow("!") + ` Uploaded ${value.attachments.length} attachment(s), ${value.failures.length} failed`);
      }

      if (value.attachments.length > 0) {
        console.log("  Uploaded:");
        for (const attachment of value.attachments) {
          console.log(
            `    - ${attachment.fileName} (${attachment.attachmentId}) ${formatFileSize(attachment.fileSize)} ${attachment.contentType}${options.cover ? " cover" : ""}`
          );
        }
      }

      if (value.failures.length > 0) {
        console.log("  Failed:");
        for (const failure of value.failures) {
          console.log(`    - ${failure.file}: ${failure.error}`);
        }
      }
      console.log();
    });

    if (failures.length > 0) {
      process.exitCode = 1;
    }
  });
});
