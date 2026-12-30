import { Command } from "commander";
import { listProjectsCommand } from "./list.js";
import { archiveProjectCommand, unarchiveProjectCommand } from "./archive.js";
import { autoArchiveProjectCommand } from "./auto-archive.js";

export const projectsCommand = new Command("projects")
  .alias("workspaces")
  .description("Project commands")
  .addCommand(listProjectsCommand)
  .addCommand(archiveProjectCommand)
  .addCommand(unarchiveProjectCommand)
  .addCommand(autoArchiveProjectCommand);
