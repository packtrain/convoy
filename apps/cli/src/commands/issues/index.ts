import { Command } from "commander";
import { linkPrCommand } from "./link-pr.js";

export const issuesCommand = new Command("issues").alias("issue").description("GitHub issue commands").addCommand(linkPrCommand);
