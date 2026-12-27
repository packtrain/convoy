import { Command, InvalidArgumentError, Option } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { threadAttributionArgs } from "../../lib/constants.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { resolveOrganizationId } from "../../lib/organization-resolution.js";
import { resolveProjectFromCommand } from "../../lib/project-resolution.js";

function command(name: string, description: string) {
  return addGlobalOptions(
    new Command(name)
      .description(
        `${description}. Ask which account to use if ambiguous. Reuse saved IDs and stop on denial. Never ask for credentials.`
      )
      .option("--org <org>", "Organization ID or slug")
  );
}

const list = command("list", "List connection IDs, granted resources and operations as JSON").action(
  async (options, cmd: Command) => {
    await runOneShotCommand(cmd, async ({ client, config }) => {
      const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
      console.log(JSON.stringify(await client.query(api.integrations.connectors.list, { projectId }), null, 2));
    });
  }
);

function parseInput(value: string): Record<string, string> {
  let input: unknown;
  try {
    input = JSON.parse(value);
  } catch {
    input = null;
  }
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new InvalidArgumentError("Pass a JSON object.");
  const wrong = Object.entries(input).find(([, field]) => typeof field !== "string");
  if (wrong) throw new InvalidArgumentError(`"${wrong[0]}" must be a string.`);
  return input as Record<string, string>;
}

const run = command("run", "Run a connector read and print JSON")
  .requiredOption("--connection <id>", "Connection ID from connectors list")
  .requiredOption("--resource <id>", "Granted resource ID")
  .requiredOption("--operation <name>", "Read operation from connectors list")
  .option("--input <json>", "What the operation needs; its usage in connectors list says", parseInput)
  .action(async (options, cmd: Command) => {
    await runOneShotCommand(cmd, async ({ client, config }) => {
      const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
      const result = await client.action(api.integrations.connectors.execute, {
        projectId,
        connectionId: options.connection,
        resourceId: options.resource,
        operation: options.operation,
        input: options.input,
        ...threadAttributionArgs(),
      });
      if ("error" in result) throw new Error(result.error);
      console.log(JSON.stringify(result, null, 2));
    });
  });

const permissions = command("permissions", "List project accounts and permissions (admin only)").action(
  async (options, cmd: Command) => {
    await runOneShotCommand(cmd, async ({ client, config }) => {
      const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
      const { accounts } = await client.query(api.integrations.connectors.settings, { projectId });
      console.log(JSON.stringify(accounts, null, 2));
    });
  }
);

const access = command("access", "Change one account permission (admin only)")
  .requiredOption("--connection <id>", "Connection ID from connectors permissions")
  .addOption(new Option("--capability <name>").choices(["native", "agent"]).makeOptionMandatory())
  .option("--operation <name...>", "One or more reads of a connection that has several. Needed to turn them on; without it, off means all of them")
  .addOption(new Option("--state <state>").choices(["on", "off"]).makeOptionMandatory())
  .action(async (options, cmd: Command) => {
    await runOneShotCommand(cmd, async ({ client, config }) => {
      const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
      const change = {
        projectId,
        connectionId: options.connection,
        capability: options.capability,
        operations: options.operation,
        enabled: options.state === "on",
      };
      await client.mutation(api.integrations.connectors.setAccess, change);
      console.log(JSON.stringify(change, null, 2));
    });
  });

const refresh = command("refresh", "Read the teams or projects a connection can be granted again, without changing its grant (admin only)")
  .requiredOption("--connection <id>", "Connection ID from connectors permissions")
  .action(async (options, cmd: Command) => {
    await runOneShotCommand(cmd, async ({ client, config }) => {
      const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
      const target = { projectId, connectionId: options.connection };
      const result = await client.action(api.integrations.connectors.refresh, target);
      console.log(JSON.stringify({ connectionId: target.connectionId, ...result }, null, 2));
    });
  });

// Not a `command()`: its guidance is for running reads.
const overview = addGlobalOptions(
  new Command("overview")
    .description("List every project's connections and whether they work, without access to them (organization admins only)")
    .option("--org <org>", "Organization ID or slug")
).action(async (options, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const organizationId = await resolveOrganizationId(client, config, cmd, options.org);
    console.log(JSON.stringify(await client.query(api.integrations.connectors.overview, { organizationId }), null, 2));
  });
});

export const connectorsCommand = new Command("connectors")
  .description("Project connectors")
  .addCommand(list)
  .addCommand(run)
  .addCommand(permissions)
  .addCommand(access)
  .addCommand(refresh)
  .addCommand(overview);
