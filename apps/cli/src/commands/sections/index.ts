import { Command } from "commander";
import { listSectionsCommand } from "./list.js";
import { createSectionCommand } from "./create.js";
import { updateSectionCommand } from "./update.js";
import { deleteSectionCommand } from "./delete.js";

export const sectionsCommand = new Command("sections")
  .alias("section")
  .description("Section commands")
  .addCommand(listSectionsCommand)
  .addCommand(createSectionCommand)
  .addCommand(updateSectionCommand)
  .addCommand(deleteSectionCommand);
