import { Command } from "commander";
import { listSectionsCommand } from "./list.js";

export const sectionsCommand = new Command("sections")
  .alias("section")
  .description("Section commands")
  .addCommand(listSectionsCommand);
