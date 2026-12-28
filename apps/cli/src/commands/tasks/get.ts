import { Command } from "commander";
import chalk from "chalk";
import { addGlobalOptions } from "../../cli.js";
import { resolveTaskIdForCommand } from "./resolve.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import {
  addOutputOptions,
  printOutput,
  resolveOutputMode,
  type OutputOptions,
} from "../../lib/output.js";
import { parseOptionalCommentsLimit } from "./parsers.js";
import { fetchRichTask, withSections } from "./hydrate.js";
import {
  formatAgentThreadWorkLine,
  formatArtifactSummaryLine,
  formatCommentSummaryLine,
  formatExternalLinkLine,
  formatLastRun,
  formatNextSlot,
  formatTargetList,
  formatRecurrence,
  formatRunsOn,
} from "./formatters.js";
import { api } from "../../convex/_generated/api.js";

interface GetTaskOptions extends OutputOptions {
  comments?: string;
  org?: string;
}

export const getTaskCommand = addGlobalOptions(
  addOutputOptions(
    new Command("get")
      .description("Get a task with its Markdown description, artifacts, files, subtasks, and optional comments")
      .argument("<taskId>", "Task ID or ref")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
      .option("--comments <n>", "Include latest comments (1-50)")
  )
).action(async (taskId: string, options: GetTaskOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const outputMode = resolveOutputMode(options);
    const commentLimit = parseOptionalCommentsLimit(options.comments);
    const id = await resolveTaskIdForCommand({ client, config, cmd, taskIdOrRef: taskId, org: options.org });
    const richTask = await fetchRichTask(client, id, {
      commentLimit,
    });
    if (!richTask) {
      throw new Error("Task not found or not accessible.");
    }
    const [task] = await withSections(client, [richTask]);
    // The task carries the rule; the next slot lives on the Recurrence.
    const recurrence = task.recurrence
      ? ((await client.query(api.tasks.recurrences.core.get, { taskId: task._id })) ?? undefined)
      : undefined;

    printOutput(outputMode, { ...task, recurrence }, (value) => {
      console.log(chalk.bold(`\n${value.refId} ${value.name}`));
      console.log(`  ID: ${value._id}`);
      console.log(`  Status: ${value.status}`);
      console.log(`  Priority: ${value.priority}`);
      if (!value.parentId && value.section !== undefined) {
        console.log(`  Section: ${value.section ? `${value.section.name} (${value.section.id})` : "No section"}`);
      }
      console.log(`  Assignee: ${value.assignee?.name ?? "Unassigned"}`);
      if (value.delegatedToAgent) {
        console.log(`  Delegated to: ${value.delegatedToAgent.name}`);
      }
      console.log(`  Due date: ${value.dueDate ? new Date(value.dueDate).toISOString() : "None"}`);
      if (value.recurrence) {
        console.log(`  Repeat: ${formatRecurrence(value.recurrence)}`);
        const targetList = formatTargetList(value.recurrence);
        if (targetList) console.log(`  Create in: ${targetList}`);
        console.log(`  Next: ${formatNextSlot(value.recurrence)}`);
        console.log(`  Last run: ${formatLastRun(value.recurrence)}`);
        for (const lastRun of value.recurrence.recentRuns ?? []) {
          if (lastRun.requestId) console.log(`    ${lastRun.requestId}: ${formatLastRun({ ...value.recurrence, lastRun, skippedSinceSpawn: 0 })}`);
        }
        const runsOn = formatRunsOn(value.recurrence);
        if (runsOn) console.log(`  Runs on: ${runsOn}`);
        if (value.recurrence.checkScript) console.log(`  Bash precheck: ${JSON.stringify(value.recurrence.checkScript)}`);
        if (value.recurrence.checkScript) console.log(`  Timeout: ${value.recurrence.checkTimeoutSeconds ?? 60}s`);
        if (value.recurrence.skipReason) console.log(`  Reason when skipped: ${JSON.stringify(value.recurrence.skipReason)}`);
      }

      if (value.tags.length > 0) {
        console.log(`  Tags: ${value.tags.join(", ")}`);
      }

      console.log(`  Links: ${value.externalLinks.length}`);
      console.log(`  Runs: ${value.agentThreadWork?.length ?? 0}`);
      console.log(`  Artifacts: ${value.artifacts.length}`);
      console.log(`  Files: ${value.files.length}`);
      if (value.cover) {
        const { attachmentId } = value.cover;
        console.log(`  Cover: ${value.files.find((file: { _id: string }) => file._id === attachmentId)?.fileName ?? "image"} (${attachmentId})`);
      }
      if (value.comments !== undefined) {
        const commentsCountSuffix = value.commentsHasMore === true ? "+" : "";
        console.log(`  Comments: ${value.comments.length}${commentsCountSuffix}`);
      }
      console.log(`  Subtasks: ${value.subtasks.length}`);

      if (value.description) {
        console.log("\nDescription:");
        console.log(value.description.replace(/^(?=.)/gm, "  "));
      }

      console.log("\nSubtasks:");
      if (value.subtasks.length === 0) {
        console.log("  (none)");
      } else {
        for (const subtask of value.subtasks) {
          console.log(`  - ${subtask.refId} ${subtask.name} [${subtask.status}]`);
        }
      }

      if (value.externalLinks.length > 0) {
        console.log("\nLinks:");
        for (const link of value.externalLinks) {
          console.log(`  - ${formatExternalLinkLine(link)}`);
        }
      }

      // Every user's CLI runs on the task, newest activity first. Already on the
      // payload, so this costs no extra query.
      const runs = [...(value.agentThreadWork ?? [])].sort((a, b) => b.updatedAt - a.updatedAt);
      if (runs.length > 0) {
        console.log("\nRuns:");
        for (const run of runs) {
          console.log(`  - ${formatAgentThreadWorkLine(run)}`);
        }
      }

      console.log("\nArtifacts:");
      if (value.artifacts.length === 0) {
        console.log("  (none)");
      } else {
        for (const artifact of value.artifacts) {
          console.log(`  - ${formatArtifactSummaryLine(artifact)}`);
        }
      }

      if (value.comments !== undefined) {
        const moreSuffix = value.commentsHasMore === true ? "; more available" : "";
        console.log(`\nComments (showing latest ${value.comments.length}${moreSuffix}):`);
        if (value.comments.length === 0) {
          console.log("  (none)");
        } else {
          for (const comment of value.comments) {
            console.log(`  - ${formatCommentSummaryLine(comment)}`);
          }
        }
      }

      console.log();
    });
  });
});
