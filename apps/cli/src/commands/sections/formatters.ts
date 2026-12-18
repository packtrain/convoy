import chalk from "chalk";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api.js";

export type ListSection = FunctionReturnType<typeof api.tasks.sections.list>[number];

export function formatSectionLine(section: ListSection): string {
  const swatch = section.color ? `${chalk.hex(section.color)("●")} ` : "";
  return `${swatch}${section.name} ${chalk.dim(`(${section._id})`)}${section.color ? ` ${chalk.dim(section.color)}` : ""}`;
}
