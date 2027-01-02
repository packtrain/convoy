import { Command } from "commander";
import chalk from "chalk";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api.js";
import type { Id } from "../../../convex/_generated/dataModel.js";
import { addGlobalOptions } from "../../../cli.js";
import type { ConvoyClient } from "../../../lib/config/index.js";
import { parseId } from "../../../lib/id.js";
import { runOneShotCommand } from "../../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../../lib/output.js";
import { parseOptionalNonEmptyString } from "../../../lib/parsers.js";
import { resolveProjectFromCommand } from "../../../lib/project-resolution.js";
import { plain } from "../../tui/formatters.js";
import { printBatchResult } from "./formatters.js";

// `convoy artifacts folders` (docs/specs/project-artifacts.md#cli). Names can repeat, so every command takes IDs.

type FolderPath = { name: string }[];
type ArtifactFolder = FunctionReturnType<typeof api.artifacts.artifactFolders.list>[number] & { path?: FolderPath };

interface ParentOptions extends OutputOptions {
  org?: string;
  parent?: string;
}

/** The list queries answer a missing folder with nothing, which would read as an empty one. */
export async function requireListedFolder(client: Pick<ConvoyClient, "query">, projectId: Id<"projects">, folderId: Id<"artifactFolders">): Promise<void> {
  if (!(await client.query(api.artifacts.artifactFolders.getPath, { projectId, folderId }))) throw new Error("Folder not found");
}

const parentArgs = (parent: string | undefined): { parentId?: Id<"artifactFolders"> } => (parent === undefined ? {} : { parentId: parseId<"artifactFolders">(parent, "parentId") });

/** Where a found folder is: " in Design / Q3". */
const location = (path: FolderPath | undefined) => (path ? (path.length > 0 ? ` in ${path.map(({ name }) => plain(name)).join(" / ")}` : " at the root") : "");

const listCommand = addGlobalOptions(
  addOutputOptions(
    new Command("list")
      .description("List the team's folders and your private ones directly in a folder, or at the project's root, by name; or find them by name in every folder")
      .option("--parent <folderId>", "Folder to look in (default: the root)")
      .option("--search <text>", "Find folders anywhere in the project by words of their name; the last one can be just its start. Shows up to 25 team and 25 private folders, each with where it is. Not with --parent")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (options: ParentOptions & { search?: string }, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const parent = parentArgs(options.parent);
    const search = parseOptionalNonEmptyString(options.search, "Search");
    if (search !== undefined && parent.parentId) throw new Error("Pass either --parent or --search, not both: a search covers every folder.");
    const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
    if (parent.parentId) await requireListedFolder(client, projectId, parent.parentId);
    const folders: ArtifactFolder[] =
      search === undefined
        ? await client.query(api.artifacts.artifactFolders.list, { projectId, ...parent })
        : await client.query(api.artifacts.artifactFolders.search, { projectId, search });
    printOutput(resolveOutputMode(options), folders, (value) => {
      console.log(chalk.bold(options.parent ? `\nFolders in ${options.parent}` : search === undefined ? "\nFolders" : `\nFolders matching "${plain(search)}"`));
      if (value.length === 0) console.log("  (none)");
      for (const folder of value) console.log(`  - ${plain(folder.name)} (${folder._id})${folder.visibility === "private" ? " private" : ""}${folder.color ? ` ${folder.color}` : ""}${location(folder.path)}`);
      console.log();
    });
  });
});

const createCommand = addGlobalOptions(
  addOutputOptions(
    new Command("create")
      .description("Create a folder for project artifacts: Team, which every project member sees, or private. In another folder it has that folder's visibility")
      .requiredOption("--name <name>", "Folder name")
      .option("--parent <folderId>", "Folder to create it in (default: the root)")
      .option("--color <hex>", "Folder icon color from the extended palette, e.g. '#3b82f6' (default: none)")
      .option("--private", "A folder only you and your agents see, and everything in it. At the root or in another private folder")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (options: ParentOptions & { name: string; color?: string; private?: boolean }, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const parent = parentArgs(options.parent);
    const color = parseOptionalNonEmptyString(options.color, "Color");
    const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
    const folderId: string = await client.mutation(api.artifacts.artifactFolders.create, {
      projectId,
      name: options.name,
      ...parent,
      ...(color !== undefined && { color }),
      ...(options.private && { visibility: "private" as const }),
    });
    printOutput(resolveOutputMode(options), { folderId }, () => {
      console.log(chalk.green("✓") + " Folder created");
      console.log(`  ID: ${folderId}`);
      console.log();
    });
  });
});

const updateCommand = addGlobalOptions(
  addOutputOptions(
    new Command("update")
      .description("Rename a folder or change its icon color, for everyone who sees it")
      .argument("<folderId>", "Folder ID")
      .option("--name <name>", "New folder name")
      .option("--color <hex>", "New folder icon color from the extended palette, e.g. '#3b82f6'")
      .option("--clear-color", "Remove the folder's color")
  )
).action(async (id: string, options: OutputOptions & { name?: string; color?: string; clearColor?: boolean }, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const folderId = parseId<"artifactFolders">(id, "folderId");
    const name = parseOptionalNonEmptyString(options.name, "Name");
    if (options.clearColor && options.color !== undefined) throw new Error("Pass either --color or --clear-color, not both.");
    const color = options.clearColor ? null : parseOptionalNonEmptyString(options.color, "Color");
    if (name === undefined && color === undefined) throw new Error("No updates provided. Pass --name, --color, or --clear-color.");
    await client.mutation(api.artifacts.artifactFolders.update, { folderId, ...(name !== undefined && { name }), ...(color !== undefined && { color }) });
    printOutput(resolveOutputMode(options), { folderId }, () => {
      console.log(chalk.green("✓") + " Folder updated");
      console.log(`  ID: ${folderId}`);
      console.log();
    });
  });
});

const moveCommand = addGlobalOptions(
  addOutputOptions(
    new Command("move")
      .description("Move folders, with everything in them, into another folder or to the project's root. They stay Team or private, so a folder of the other kind refuses them")
      .argument("<folderIds...>", "Folder IDs (up to 100). With several, one that can't move stays and the rest go through")
      .option("--to-folder <folderId>", "Folder to move them into; not itself or one inside it")
      .option("--to-root", "Move them to the project's root")
  )
).action(async (ids: string[], options: OutputOptions & { toFolder?: string; toRoot?: boolean }, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const [folderId, ...others] = ids.map((id) => parseId<"artifactFolders">(id, "folderId"));
    if ((options.toFolder === undefined) === (options.toRoot !== true)) throw new Error("Pass --to-folder <folderId> or --to-root, exactly one.");
    const parentId = options.toFolder === undefined ? null : parseId<"artifactFolders">(options.toFolder, "folderId");
    if (others.length > 0) {
      const items = [folderId, ...others].map((id) => ({ kind: "folder" as const, id }));
      printBatchResult(resolveOutputMode(options), await client.mutation(api.artifacts.batch.move, { items, taskId: null, folderId: parentId }));
      return;
    }
    await client.mutation(api.artifacts.artifactFolders.move, { folderId, parentId });
    printOutput(resolveOutputMode(options), { folderId, parentId }, () => {
      console.log(chalk.green("✓") + " Folder moved");
      console.log(`  ID: ${folderId}`);
      console.log(parentId ? `  Folder: ${parentId}` : "  Location: project root");
      console.log();
    });
  });
});

const deleteCommand = addGlobalOptions(
  addOutputOptions(
    new Command("delete")
      .description("Delete empty folders; one that holds a folder or an artifact is refused. Private files of former members don't count: they move to the root, still private")
      .argument("<folderIds...>", "Folder IDs (up to 100), deleted in this order: put a folder before the one it is in. With several, one that can't be deleted stays and the rest go through")
  )
).action(async (ids: string[], options: OutputOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const [folderId, ...others] = ids.map((id) => parseId<"artifactFolders">(id, "folderId"));
    if (others.length > 0) {
      const items = [folderId, ...others].map((id) => ({ kind: "folder" as const, id }));
      printBatchResult(resolveOutputMode(options), await client.mutation(api.artifacts.batch.remove, { items }));
      return;
    }
    await client.mutation(api.artifacts.artifactFolders.remove, { folderId });
    printOutput(resolveOutputMode(options), { folderId, deleted: true }, () => {
      console.log(chalk.green("✓") + " Folder deleted");
      console.log(`  ID: ${folderId}`);
      console.log();
    });
  });
});

export const artifactFoldersCommand = new Command("folders")
  .alias("folder")
  .description("Folders of project artifacts")
  .addCommand(listCommand)
  .addCommand(createCommand)
  .addCommand(updateCommand)
  .addCommand(moveCommand)
  .addCommand(deleteCommand);
