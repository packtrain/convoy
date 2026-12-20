import { Command } from "commander";
import chalk from "chalk";
import { api } from "../../convex/_generated/api.js";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { addGlobalOptions } from "../../cli.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { printOutput, resolveOutputMode, addOutputOptions, type OutputOptions } from "../../lib/output.js";
import { resolveProjectFromCommand } from "../../lib/project-resolution.js";
import { LIST_OPTION_DESCRIPTION, parseOptionalListIdentifier, parseOptionalTaskStatus } from "./parsers.js";
import { formatExternalLinkLine, formatTaskSummaryLine } from "./formatters.js";
import { fetchListSections, withSections } from "./hydrate.js";
import type { ConvoyClient } from "../../lib/config/index.js";

type ListedTask = FunctionReturnType<typeof api.tasks.core.listByProject>[number];

interface ListTasksOptions extends OutputOptions {
  org?: string;
  archived?: boolean;
  status?: string;
  list?: string;
  includeLinks?: boolean;
  recurring?: boolean;
}

export const listTasksCommand = addGlobalOptions(
  addOutputOptions(
    new Command("list")
      .description("List tasks")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
      .option("--archived", "List archived tasks")
      .option("--list <list>", LIST_OPTION_DESCRIPTION)
      .option("--status <status>", "Filter by task status")
      .option("--include-links", "Print each task's external links in text output")
      .option(
        "--recurring",
        "Only Recurring tasks, from every List unless --list is given. Their subtasks and Occurrences are not listed; see `tasks get` and `tasks occurrences`"
      )
  )
).action(async (options: ListTasksOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const outputMode = resolveOutputMode(options);
    const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);

    const status = parseOptionalTaskStatus(options.status);
    const listId = parseOptionalListIdentifier(options.list);
    const taskQueryArgs = {
      projectId,
      archiveFilter: options.archived ? "archived" : undefined,
      status,
      ...(listId !== undefined && { listId }),
      ...(options.recurring && { recurring: true }),
    } as Omit<FunctionArgs<typeof api.tasks.core.listByProject>, "apiKey">;
    const listed = await client.query(api.tasks.core.listByProject, taskQueryArgs);
    const tasks = outputMode === "json" ? await withSections<ListedTask>(client, listed) : listed;
    // Archived and recurring rows span Lists, so only one List's text output groups by section.
    const groups =
      outputMode === "text" && !options.archived && !options.recurring && listed.length > 0
        ? await groupBySection(client, taskQueryArgs, listed)
        : [];

    printOutput(outputMode, tasks, (rows) => {
      if (rows.length === 0) {
        console.log(chalk.dim("\nNo tasks found."));
        return;
      }

      console.log(chalk.bold(`\nFound ${rows.length} task(s):\n`));
      const printRows = (group: typeof rows, indent: string) => {
        for (const task of group) {
          console.log(`${indent}${formatTaskSummaryLine(task)}`);
          if (options.includeLinks === true) {
            for (const link of task.externalLinks) {
              console.log(`${indent}    ${formatExternalLinkLine(link)}`);
            }
          }
        }
      };
      if (groups.length === 0) {
        printRows(rows, "  ");
      } else {
        for (const group of groups) {
          console.log(`  ${chalk.bold(group.name)}`);
          printRows(group.tasks, "    ");
        }
      }
      console.log();
    });
  });
});

/** Board order: No section first, then sections by rank; a subtask goes with its root. Empty groups are left out. */
async function groupBySection(
  client: ConvoyClient,
  taskQueryArgs: Omit<FunctionArgs<typeof api.tasks.core.listByProject>, "apiKey">,
  tasks: ListedTask[]
): Promise<Array<{ name: string; tasks: ListedTask[] }>> {
  const sections = await fetchListSections(client, taskQueryArgs.projectId, taskQueryArgs.listId);
  if (!sections?.length) return [];
  let byId = new Map(tasks.map((task) => [task._id, task]));
  // --status can filter out a subtask's root; ancestry then comes from one unfiltered read alone.
  if (tasks.some((task) => task.parentId && !byId.has(task.parentId))) {
    const all = await client.query(api.tasks.core.listByProject, { ...taskQueryArgs, status: undefined });
    byId = new Map(all.map((task: ListedTask) => [task._id, task]));
    // A row gone from the second read means the two reads disagree; print flat rather than guess.
    if (tasks.some((task) => !byId.has(task._id))) return [];
  }
  const sectionIds = new Set<string>(sections.map((section) => section._id));
  const rootSectionId = (task: ListedTask): string | null => {
    let root = byId.get(task._id) ?? task;
    for (const seen = new Set([root._id]); root.parentId && byId.has(root.parentId) && !seen.has(root.parentId); seen.add(root._id)) {
      root = byId.get(root.parentId)!;
    }
    return !root.parentId && root.sectionId && sectionIds.has(root.sectionId) ? root.sectionId : null;
  };
  const buckets = new Map<string | null, ListedTask[]>();
  for (const task of tasks) {
    const sectionId = rootSectionId(task);
    const bucket = buckets.get(sectionId);
    if (bucket) bucket.push(task);
    else buckets.set(sectionId, [task]);
  }
  return [{ _id: null, name: "No section" }, ...sections].flatMap((section) => {
    const bucket = buckets.get(section._id);
    if (!bucket) return [];
    return [{ name: section._id ? `${section.name} ${chalk.dim(`(${section._id})`)}` : section.name, tasks: bucket }];
  });
}
