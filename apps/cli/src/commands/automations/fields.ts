import { Command } from "commander";
import chalk from "chalk";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import type { ConvoyClient } from "../../lib/config/index.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { resolveProjectFromCommand } from "../../lib/project-resolution.js";
import { findEvent, findEvents, readEvents } from "./events.js";
import { TRIGGER_FLAGS, parseTrigger } from "./parsers.js";

const variable = (name: string) => `{{event.${name}}}`;

/** What `--on` names, as `automations.core.variables` takes it. */
async function resolveEvent(client: ConvoyClient, projectId: Id<"projects">, on: string) {
  // An event's name has no colon. A connection's can.
  const at = on.lastIndexOf(":");
  if (at < 0) return { kind: parseTrigger(on).kind };
  const connection = findEvents(await readEvents(client, projectId), on.slice(0, at));
  return { kind: "connection.event" as const, source: { connectionId: connection.connectionId, event: findEvent(connection, on.slice(at + 1)).slug } };
}

/** The fields of an event that a prompt and a created task's texts can name (docs/specs/automations.md#variables). */
export const automationFieldsCommand = addGlobalOptions(
  addOutputOptions(
    new Command("fields")
      .description("List the fields of a trigger's event that --prompt, --title and --description can name, such as {{event.title}}")
      .option("--on <trigger>", `Trigger: ${Object.keys(TRIGGER_FLAGS).join(", ")}, or an event of a connection as connection:event from \`connectors events\``)
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (options: OutputOptions & { on?: string; org?: string }, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const { on } = options;
    if (!on) throw new Error("--on is required.");
    const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
    const fields: { name: string; label: string }[] = await client.query(api.automations.core.variables, { projectId, ...(await resolveEvent(client, projectId, on)) });
    const rows = fields.map(({ name, label }) => ({ variable: variable(name), label }));
    const width = Math.max(...rows.map((row) => row.variable.length));
    printOutput(resolveOutputMode(options), rows, () => console.log(rows.map((row) => `${row.variable.padEnd(width)}  ${row.label}`).join("\n")));
  });
});

/** Says on stderr which names the saved automation's event doesn't have. It is saved already, so nothing here can fail the command. */
export async function warnUnknownVariables(client: ConvoyClient, automationId: string): Promise<void> {
  const names: string[] = await client.query(api.automations.core.unknownVariables, { automationId }).catch(() => []);
  if (names.length > 0) console.error(chalk.yellow(`The trigger has no ${names.map(variable).join(", ")}, so that stays empty. \`convoy automations fields --on <trigger>\` lists what it has.`));
}
