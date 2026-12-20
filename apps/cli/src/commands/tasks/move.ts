import { Command } from "commander";
import chalk from "chalk";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import type { ConvoyClient } from "../../lib/config/index.js";
import { addGlobalOptions } from "../../cli.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { resolveProjectIdFromCommand } from "../../lib/project-resolution.js";
import { isTaskRef, parseScopedTaskRef } from "./parsers.js";
import { resolveTaskIdsOrRefs } from "./resolve.js";
import { threadAttributionArgs } from "../../lib/constants.js";
import { isNoSection, resolveSectionId } from "../sections/resolve.js";

const MAX_TASKS_PER_MOVE = 25;

interface MoveTaskOptions extends OutputOptions {
  org?: string;
  parent?: string;
  topLevel?: boolean;
  after?: string;
  before?: string;
  first?: boolean;
  section?: string;
}

export const moveTaskCommand = addGlobalOptions(
  addOutputOptions(
    new Command("move")
      .description("Move tasks to a new parent or to top-level, place them after or before a task or first, or into a section")
      .argument("<tasks...>", "Task IDs or task refs (up to 25), placed in this order")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
      .option("--parent <parent>", "Parent task ID or task ref")
      .option("--top-level", "Move tasks to top-level")
      .option("--after <task>", "Place right after this task, as its siblings")
      .option("--before <task>", "Place right before this task, as its siblings")
      .option("--first", "Place first in the group (--parent, --top-level, or the tasks' current group), or the section's top")
      .option("--section <section>", "Move top-level to the end of this section: ID or exact name in the tasks' List, or none")
  )
).action(async (tasks: string[], options: MoveTaskOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const topLevel = options.topLevel === true;
    const first = options.first === true;
    const anchor = options.after ?? options.before;
    const groupCount = Number(options.parent !== undefined) + Number(topLevel);
    const positionCount = Number(options.after !== undefined) + Number(options.before !== undefined) + Number(first);

    if (groupCount + positionCount === 0 && options.section === undefined) {
      throw new Error("Pass --parent, --top-level, --after, --before, --first or --section.");
    }
    if (options.section !== undefined && (groupCount > 0 || anchor !== undefined)) {
      throw new Error("--section takes only --first: the section sets the parent and the place.");
    }
    if (groupCount > 1) {
      throw new Error("Pass only one of --parent or --top-level.");
    }
    if (positionCount > 1) {
      throw new Error("Pass only one of --after, --before or --first.");
    }
    if (anchor !== undefined && groupCount > 0) {
      throw new Error("--after and --before take the anchor task's parent; drop --parent and --top-level.");
    }
    if (tasks.length > MAX_TASKS_PER_MOVE) {
      throw new Error(`Move at most ${MAX_TASKS_PER_MOVE} tasks at once.`);
    }

    const outputMode = resolveOutputMode(options);
    const identifiers = [...tasks, options.parent, anchor].filter((value): value is string => value !== undefined);
    const needsAccessibleProjects = identifiers.some((value) => isTaskRef(value) || parseScopedTaskRef(value) !== undefined);
    const accessibleProjects = needsAccessibleProjects ? await client.query(api.projects.core.listAccessible, {}) : undefined;
    const projectId = identifiers.some(isTaskRef)
      ? resolveProjectIdFromCommand(accessibleProjects ?? [], config, cmd, options.org)
      : undefined;
    const anchorLabel = options.after !== undefined ? "after" : "before";
    const ids = await resolveTaskIdsOrRefs(client, {
      values: [
        ...tasks.map((value) => ({ value, label: "task" })),
        ...(options.parent !== undefined ? [{ value: options.parent, label: "parent" }] : []),
        ...(anchor !== undefined ? [{ value: anchor, label: anchorLabel }] : []),
      ],
      projectId,
      projects: accessibleProjects,
    });
    const taskIds = ids.slice(0, tasks.length);
    const parentId = topLevel ? null : options.parent !== undefined ? ids[tasks.length] : undefined;
    const anchorId = anchor !== undefined ? ids[ids.length - 1] : undefined;
    const afterTaskId = first ? null : options.after !== undefined ? anchorId : undefined;
    const beforeTaskId = options.before !== undefined ? anchorId : undefined;
    const section = options.section === undefined ? undefined : await resolveMoveSection(client, taskIds[0], options.section);

    const result = await client.mutation(api.tasks.core.move.toPosition, {
      taskIds,
      ...(section !== undefined && { sectionId: section?.id ?? null }),
      ...(parentId !== undefined && { parentId }),
      ...(afterTaskId !== undefined && { afterTaskId }),
      ...(beforeTaskId !== undefined && { beforeTaskId }),
      ...threadAttributionArgs(),
    });

    printOutput(outputMode, result, (value) => {
      console.log(chalk.green("✓") + (value.taskIds.length === 1 ? " Task moved" : ` ${value.taskIds.length} tasks moved`));
      console.log(`  IDs: ${value.taskIds.join(", ")}`);
      console.log(`  Parent: ${value.parentId ?? "Top-level"}`);
      if (section !== undefined) console.log(`  Section: ${section?.name ?? "No section"}`);
      console.log();
    });
  });
});

/** The section in the List of `taskId`, which the moved tasks share; null for `none`. */
async function resolveMoveSection(client: ConvoyClient, taskId: Id<"tasks">, identifier: string) {
  if (isNoSection(identifier)) return null;
  const task = await client.query(api.tasks.core.getById, { id: taskId });
  if (!task) throw new Error(`Task "${taskId}" was not found.`);
  if (task.list?.type === "removed") throw new Error("The task's List was deleted.");
  const listRef = task.list ? (task.list.type === "list" ? task.list.id : task.list.ref) : undefined;
  return resolveSectionId(client, task.projectId, listRef, identifier);
}
