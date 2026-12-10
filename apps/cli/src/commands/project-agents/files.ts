import { readFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
import chalk from "chalk";
import { Command } from "commander";
import type { FunctionArgs } from "convex/server";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import type { ConvoyClient } from "../../lib/config/index.js";
import { threadAttributionArgs } from "../../lib/constants.js";
import { parseId } from "../../lib/id.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";

type AgentFileEdit = FunctionArgs<typeof api.agents.agentFiles.editOwn>["edits"][number];

export const AGENT_FILES_NEED_AGENT_THREAD = "Agent files work only in a thread bound to an agent";

/** The agent's own files (thread context, no id) or a named Project agent's (docs/specs/agent-files.md#cli). */
function agentFileCalls(client: ConvoyClient, projectAgentId: string | undefined) {
  const context = threadAttributionArgs();
  if (projectAgentId === undefined) {
    if (!context.attributionToken) throw new Error(AGENT_FILES_NEED_AGENT_THREAD);
    return {
      list: () => client.query(api.agents.agentFiles.listOwn, context),
      read: (path: string) => client.query(api.agents.agentFiles.readOwn, { ...context, path }),
      edit: (edits: AgentFileEdit[]) => client.mutation(api.agents.agentFiles.editOwn, { ...context, edits }),
    };
  }
  const id = parseId<"projectAgents">(projectAgentId, "projectAgentId");
  const found = <T>(value: T | null): T => {
    if (value === null) throw new Error("Project agent not found or not accessible.");
    return value;
  };
  return {
    list: async () => found(await client.query(api.agents.agentFiles.listForProjectAgent, { projectAgentId: id })),
    read: async (path: string) => found(await client.query(api.agents.agentFiles.readForProjectAgent, { projectAgentId: id, path })),
    edit: (edits: AgentFileEdit[]) => client.mutation(api.agents.agentFiles.editForProjectAgent, { projectAgentId: id, edits, ...context }),
  };
}

type Calls = ReturnType<typeof agentFileCalls>;

/** Commander passes positionals, then options, then the command; `withAgentId` puts the Project agent ID first. */
function action<O extends OutputOptions>(withAgentId: boolean, run: (calls: Calls, args: string[], options: O) => Promise<void>) {
  return async (...received: unknown[]) => {
    const cmd = received.at(-1) as Command;
    const options = received.at(-2) as O;
    const positionals = received.slice(0, -2) as string[];
    await runOneShotCommand(cmd, async ({ client }) => {
      const calls = agentFileCalls(client, withAgentId ? positionals[0] : undefined);
      await run(calls, withAgentId ? positionals.slice(1) : positionals, options);
    });
  };
}

type ContentOptions = OutputOptions & { text?: string; file?: string };

/** `--text`, `--file`, or piped stdin; never a terminal, and empty stdin is a mistake, not a clear. */
async function readContent(options: ContentOptions): Promise<string> {
  if (options.text !== undefined) return options.text;
  if (options.file) return readFile(options.file, "utf8");
  const stdin = process.stdin;
  if (stdin.isTTY) throw new Error("No content piped on stdin; pass --text or --file");
  const content = await text(stdin);
  if (content === "") throw new Error("No content on stdin; pass --text or --file");
  return content;
}

async function saveEdit(calls: Calls, edit: AgentFileEdit, options: OutputOptions, done = `${edit.path} saved`) {
  const result = await calls.edit([edit]);
  if (!result.ok) throw new Error(result.message);
  printOutput(resolveOutputMode(options), result, () => console.log(chalk.green("✓") + ` ${done}`));
}

/** `files list|show|write|replace|append|move|delete`, shared by `convoy agent` and `convoy project-agents`. */
export function buildAgentFilesCommand(withAgentId: boolean): Command {
  const subcommand = (name: string, description: string) => {
    const command = addGlobalOptions(addOutputOptions(new Command(name).description(description)));
    return withAgentId ? command.argument("<projectAgentId>", "Project-agent ID") : command;
  };

  const list = subcommand("list", "List the agent's files").action(
    action(withAgentId, async (calls, _args, options: OutputOptions) => {
      const files = await calls.list();
      printOutput(resolveOutputMode(options), files, (value) => {
        for (const file of value) console.log(`${file.path}  ${chalk.dim(`${file.bytes} bytes`)}${file.heading ? `  ${file.heading}` : ""}`);
      });
    })
  );

  const show = subcommand("show", "Print a file")
    .argument("<path>", "SOUL.md, MEMORY.md or another file's path")
    .action(
      action(withAgentId, async (calls, [path], options: OutputOptions) => {
        const file = await calls.read(path);
        printOutput(resolveOutputMode(options), file, (value) => console.log(value.content));
      })
    );

  const withContent = (command: Command) =>
    command
      .option("--text <text>", "The content (may start with '-')")
      .option("--file <file>", "Read the content from a local file")
      .addHelpText("after", "\nWithout --text or --file, the content is read from piped stdin.");

  const write = withContent(subcommand("write", "Overwrite a file; --text \"\" clears it").argument("<path>", "SOUL.md, MEMORY.md or another file's path")).action(
    action(withAgentId, async (calls, [path], options: ContentOptions) => {
      await saveEdit(calls, { op: "write", path, content: await readContent(options) }, options);
    })
  );

  const replace = subcommand("replace", "Replace one exact string in a file")
    .argument("<path>", "SOUL.md, MEMORY.md or another file's path")
    .requiredOption("--old <text>", "Exact existing text")
    .requiredOption("--new <text>", "Replacement text")
    .option("--all", "Replace every occurrence")
    .action(
      action(withAgentId, async (calls, [path], options: OutputOptions & { old: string; new: string; all?: boolean }) => {
        await saveEdit(calls, { op: "replace", path, oldString: options.old, newString: options.new, replaceAll: options.all === true }, options);
      })
    );

  const append = withContent(subcommand("append", "Add text to the end of a file, on a new line").argument("<path>", "SOUL.md, MEMORY.md or another file's path")).action(
    action(withAgentId, async (calls, [path], options: ContentOptions) => {
      await saveEdit(calls, { op: "append", path, content: await readContent(options) }, options);
    })
  );

  const move = subcommand("move", "Rename a file; never SOUL.md or MEMORY.md")
    .argument("<path>", "The file's path")
    .argument("<newPath>", "Its new path")
    .action(
      action(withAgentId, async (calls, [path, newPath], options: OutputOptions) => {
        await saveEdit(calls, { op: "move", path, newPath }, options, `${path} moved to ${newPath}`);
      })
    );

  const remove = subcommand("delete", "Delete a file; never SOUL.md or MEMORY.md")
    .argument("<path>", "The file's path")
    .action(
      action(withAgentId, async (calls, [path], options: OutputOptions) => {
        await saveEdit(calls, { op: "delete", path }, options, `${path} deleted`);
      })
    );

  return new Command("files")
    .description(withAgentId ? "A Project agent's soul, memory and files" : "Your soul, memory and files, in a thread bound to an agent")
    .addCommand(list)
    .addCommand(show)
    .addCommand(write)
    .addCommand(replace)
    .addCommand(append)
    .addCommand(move)
    .addCommand(remove);
}
