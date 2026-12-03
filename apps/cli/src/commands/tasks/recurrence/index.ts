import { Command } from "commander";
import { setRecurrenceCommand } from "./set.js";
import { pauseRecurrenceCommand, resumeRecurrenceCommand } from "./pause.js";
import { removeRecurrenceCommand } from "./remove.js";
import { runRecurrenceCommand } from "./run.js";

export const taskRecurrenceCommand = new Command("recurrence")
  .description("Make a task repeat on a schedule, and pause, resume, run or remove its Recurrence")
  .addCommand(setRecurrenceCommand)
  .addCommand(pauseRecurrenceCommand)
  .addCommand(resumeRecurrenceCommand)
  .addCommand(runRecurrenceCommand)
  .addCommand(removeRecurrenceCommand);
