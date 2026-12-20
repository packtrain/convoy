import { Command } from "commander";
import { listTasksCommand } from "./list.js";
import { closedTasksCommand } from "./closed.js";
import { searchTasksCommand } from "./search.js";
import { getTaskCommand } from "./get.js";
import { refsTasksCommand } from "./refs.js";
import { createTaskCommand } from "./create.js";
import { importIssueCommand } from "./import-issue.js";
import { linkIssueCommand } from "./link-issue.js";
import { updateTaskCommand } from "./update.js";
import { replaceDescriptionCommand } from "./replace-description.js";
import { moveTaskCommand } from "./move.js";
import { deleteTaskCommand } from "./delete.js";
import { taskArtifactsAliasCommand } from "./artifacts/index.js";
import { taskLinksCommand } from "./links.js";
import { taskAttachmentsCommand } from "./attachments/index.js";
import { attachTaskCommand } from "./attach.js";
import { taskCommentsCommand } from "./comments/index.js";
import { moveTasksToListCommand } from "./move-to-list.js";
import { taskRecurrenceCommand } from "./recurrence/index.js";
import { occurrencesCommand } from "./occurrences.js";

export const tasksCommand = new Command("tasks")
  .alias("task")
  .description("Task commands")
  .addCommand(listTasksCommand)
  .addCommand(closedTasksCommand)
  .addCommand(searchTasksCommand)
  .addCommand(getTaskCommand)
  .addCommand(refsTasksCommand)
  .addCommand(attachTaskCommand)
  .addCommand(taskArtifactsAliasCommand)
  .addCommand(taskCommentsCommand)
  .addCommand(taskAttachmentsCommand)
  .addCommand(taskLinksCommand)
  .addCommand(createTaskCommand)
  .addCommand(importIssueCommand)
  .addCommand(linkIssueCommand)
  .addCommand(updateTaskCommand)
  .addCommand(replaceDescriptionCommand)
  .addCommand(moveTaskCommand)
  .addCommand(moveTasksToListCommand)
  .addCommand(taskRecurrenceCommand)
  .addCommand(occurrencesCommand)
  .addCommand(deleteTaskCommand);
