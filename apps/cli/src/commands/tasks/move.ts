import { Command } from "commander";
import chalk from "chalk";
import { api } from "../../convex/_generated/api.js";
import { addGlobalOptions } from "../../cli.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { resolveProjectIdFromCommand } from "../../lib/project-resolution.js";
import { isTaskRef, parseScopedTaskRef } from "./parsers.js";
import { resolveTaskIdsOrRefs } from "./resolve.js";
import { threadAttributionArgs } from "../../lib/constants.js";

const MAX_TASKS_PER_MOVE = 25;

interface MoveTaskOptions extends OutputOptions {
  org?: string;
  parent?: string;
  topLevel?: boolean;
  after?: string;
  before?: string;
  first?: boolean;
}

export const moveTaskCommand = addGlobalOptions(
  addOutputOptions(
    new Command("move")
      .description("Move tasks to a new parent or to top-level, or place them after or before a task, or first")
      .argument("<tasks...>", "Task IDs or task refs (up to 25), placed in this order")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
      .option("--parent <parent>", "Parent task ID or task ref")
      .option("--top-level", "Move tasks to top-level")
      .option("--after <task>", "Place right after this task, as its siblings")
      .option("--before <task>", "Place right before this task, as its siblings")
      .option("--first", "Place first in the group (--parent, --top-level, or the tasks' current group)")
  )
).action(async (tasks: string[], options: MoveTaskOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const topLevel = options.topLevel === true;
    const first = options.first === true;
    const anchor = options.after ?? options.before;
    const groupCount = Number(options.parent !== undefined) + Number(topLevel);
    const positionCount = Number(options.after !== undefined) + Number(options.before !== undefined) + Number(first);

    if (groupCount + positionCount === 0) {
      throw new Error("Pass --parent, --top-level, --after, --before or --first.");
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

    const result = await client.mutation(api.tasks.core.move.toPosition, {
      taskIds,
      ...(parentId !== undefined && { parentId }),
      ...(afterTaskId !== undefined && { afterTaskId }),
      ...(beforeTaskId !== undefined && { beforeTaskId }),
      ...threadAttributionArgs(),
    });

    printOutput(outputMode, result, (value) => {
      console.log(chalk.green("✓") + (value.taskIds.length === 1 ? " Task moved" : ` ${value.taskIds.length} tasks moved`));
      console.log(`  IDs: ${value.taskIds.join(", ")}`);
      console.log(`  Parent: ${value.parentId ?? "Top-level"}`);
      console.log();
    });
  });
});
