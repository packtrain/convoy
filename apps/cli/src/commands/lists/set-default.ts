import { Command } from "commander";
import chalk from "chalk";
import { api } from "../../convex/_generated/api.js";
import { addGlobalOptions } from "../../cli.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { resolveProjectFromCommand } from "../../lib/project-resolution.js";
import { BACKLOG } from "./constants.js";
import { resolveTaskList } from "./resolve.js";

interface SetDefaultTaskListOptions extends OutputOptions {
  tasks?: boolean;
  view?: boolean;
  org?: string;
}

export const setDefaultTaskListCommand = addGlobalOptions(
  addOutputOptions(
    new Command("set-default")
      .description("Set the List new tasks go to, the List the project opens on, or both")
      .argument("<list>", "List ID, bare List ref (e.g. SPRINT-1), or BACKLOG")
      .option("--tasks", "New tasks go to this List when no List is chosen")
      .option("--view", "The project opens on this List in the web app")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (list: string, options: SetDefaultTaskListOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const outputMode = resolveOutputMode(options);
    if (!options.tasks && !options.view) throw new Error("Pass --tasks, --view, or both.");

    const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
    const isBacklog = list.trim().toUpperCase() === BACKLOG.ref;
    const target = isBacklog ? { id: BACKLOG.key, name: BACKLOG.name } : await resolveTaskList(client, projectId, list).then(({ _id, name }) => ({ id: _id, name }));

    await client.mutation(api.tasks.lists.setDefaults, {
      projectId,
      ...(options.tasks && { defaultListId: target.id }),
      ...(options.view && { defaultViewListId: target.id }),
    });

    printOutput(outputMode, { listId: isBacklog ? BACKLOG.ref : target.id, tasks: options.tasks === true, view: options.view === true }, () => {
      if (options.tasks) console.log(`${chalk.green("✓")} New tasks go to ${target.name} when no List is chosen`);
      if (options.view) console.log(`${chalk.green("✓")} The project opens on ${target.name}`);
      console.log();
    });
  });
});
