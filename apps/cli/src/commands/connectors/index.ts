import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { threadAttributionArgs } from "../../lib/constants.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { resolveProjectFromCommand } from "../../lib/project-resolution.js";

function command(name: string, description: string) {
  return addGlobalOptions(new Command(name).description(`${description}. Ask which account to use if ambiguous. Reuse saved IDs and stop on denial. Never ask for credentials.`).option("--org <org>", "Organization ID or slug"));
}

const list = command("list", "List connection IDs, granted resources and operations as JSON")
  .action(async (options, cmd: Command) => {
    await runOneShotCommand(cmd, async ({ client, config }) => {
      const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
      console.log(JSON.stringify(await client.query(api.integrations.connectors.list, { projectId }), null, 2));
    });
  });

const run = command("run", "Run a connector read and print JSON")
  .requiredOption("--connection <id>", "Connection ID from connectors list")
  .requiredOption("--resource <id>", "Granted resource ID")
  .requiredOption("--operation <name>", "Read operation from connectors list")
  .action(async (options, cmd: Command) => {
    await runOneShotCommand(cmd, async ({ client, config }) => {
      const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
      const result = await client.mutation(api.integrations.connectors.run, {
        projectId, connectionId: options.connection, resourceId: options.resource,
        operation: options.operation, ...threadAttributionArgs(),
      });
      if ("error" in result) throw new Error(result.error);
      console.log(JSON.stringify(result, null, 2));
    });
  });

export const connectorsCommand = new Command("connectors").description("Project connector reads").addCommand(list).addCommand(run);
