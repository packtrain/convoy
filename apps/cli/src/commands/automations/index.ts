import { Command } from "commander";
import { createAutomationCommand } from "./create.js";
import { automationFieldsCommand } from "./fields.js";
import { deleteAutomationCommand } from "./delete.js";
import { getAutomationCommand } from "./get.js";
import { listAutomationsCommand } from "./list.js";
import { pauseAutomationCommand, resumeAutomationCommand } from "./pause.js";
import { updateAutomationCommand } from "./update.js";
import { runsAutomationCommand } from "./runs.js";
import { limitAutomationsCommand } from "./limit.js";
import { workspaceAutomationsCommand } from "./workspace.js";

export const automationsCommand = new Command("automations")
  .description("Rules that start a thread or create a task when something happens in the project or in a connected service")
  .addCommand(listAutomationsCommand)
  .addCommand(getAutomationCommand)
  .addCommand(createAutomationCommand)
  .addCommand(updateAutomationCommand)
  .addCommand(pauseAutomationCommand)
  .addCommand(resumeAutomationCommand)
  .addCommand(deleteAutomationCommand)
  .addCommand(runsAutomationCommand)
  .addCommand(limitAutomationsCommand)
  .addCommand(automationFieldsCommand)
  .addCommand(workspaceAutomationsCommand);
