import { Command } from "commander";
import { createProjectAgentCommand } from "./create.js";
import { buildAgentFilesCommand } from "./files.js";
import { listProjectAgentsCommand } from "./list.js";
import { updateProjectAgentCommand } from "./update.js";

export const projectAgentsCommand = new Command("project-agents")
  .alias("workspace-agents")
  .description("Project agent commands")
  .addCommand(listProjectAgentsCommand)
  .addCommand(createProjectAgentCommand)
  .addCommand(updateProjectAgentCommand)
  .addCommand(buildAgentFilesCommand(true));
