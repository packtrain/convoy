import { Command, Option } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import { readSecret } from "../../lib/config/credentials/prompts.js";
import type { ConvoyClient } from "../../lib/config/index.js";
import { getGlobalProjectOption } from "../../lib/global-options.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { resolveOrganizationId } from "../../lib/organization-resolution.js";

// Organization gateway accounts (docs/specs/connectors.md#gateway-accounts).

const { gateways } = api.integrations;
type Context = { client: ConvoyClient; organizationId: Id<"organizations">; cmd: Command };
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Commander types parsed options this way.
type Options = Record<string, any>;
// The CLI's `api` is untyped on purpose (OS-2982), so these name what it reads.
type Project = { projectId: Id<"projects">; alias: string; connections: number };
type Listed = { accounts: { gatewayAccountId: string; projects: Project[] }[] };
type Stops = { connections: { connectionId: Id<"connectorConnections">; name: string }[]; automations: { name: string; paused: boolean }[] };

function command(name: string, description: string, run: (context: Context, options: Options) => Promise<unknown>) {
  return addGlobalOptions(
    new Command(name).description(`${description} (organization admins only)`).option("--org <org>", "Organization ID or slug")
  ).action(async (options: Options, cmd: Command) => {
    await runOneShotCommand(cmd, async ({ client, config }) => {
      const organizationId = await resolveOrganizationId(client, config, cmd, options.org);
      console.log(JSON.stringify(await run({ client, organizationId, cmd }, options), null, 2));
    });
  });
}

const account = () => new Option("--account <id>", "Gateway account ID from gateways list").makeOptionMandatory();
const keyInput = (cmd: Command) =>
  cmd.option("--stdin", "Read the API key from stdin").option("--from-env <name>", "Read the API key from an environment variable");

async function listProjects({ client, organizationId }: Context, gatewayAccountId: string) {
  const { accounts }: Listed = await client.query(gateways.list, { organizationId });
  const found = accounts.find((item) => item.gatewayAccountId === gatewayAccountId);
  if (!found) throw new Error(`No gateway account "${gatewayAccountId}". Run 'convoy gateways list' to see them.`);
  return found.projects;
}

/** The project `--project` names, which may be one the admin isn't a member of. */
async function namedProject(context: Context, gatewayAccountId: string) {
  const ref = getGlobalProjectOption(context.cmd);
  if (!ref) return null;
  const projects = await listProjects(context, gatewayAccountId);
  const project = projects.find((item) => item.projectId === ref || item.alias.toLowerCase() === ref.toLowerCase());
  if (!project) throw new Error(`No project "${ref}" for that gateway account. Run 'convoy gateways list' to see both.`);
  return project;
}

/** What stops if the project, or every one without it, loses the account. */
async function listStops(context: Context, gatewayAccountId: Id<"gatewayAccounts">, project: Project | null) {
  const { client, organizationId } = context;
  const projects = project ? [project] : (await listProjects(context, gatewayAccountId)).filter((item) => item.connections > 0);
  // One call per project: a project's Automations can be close to what one call may read.
  const found = await Promise.all(
    projects.map(async ({ projectId, alias }) => {
      const stops: Stops = await client.query(gateways.impact, { organizationId, gatewayAccountId, projectId });
      return {
        connections: stops.connections.map((item) => ({ ...item, project: alias })),
        automations: stops.automations.map((item) => ({ ...item, project: alias })),
      };
    })
  );
  return { connections: found.flatMap((item) => item.connections), automations: found.flatMap((item) => item.automations) };
}

/** Prints what stops and refuses without `--yes`. Returns the list, so a confirmed run reports it too. */
async function confirmStops(
  context: Context,
  { gatewayAccountId, project }: { gatewayAccountId: Id<"gatewayAccounts">; project: Project | null },
  yes: boolean | undefined,
  warning: string
) {
  const stopped = await listStops(context, gatewayAccountId, project);
  if (yes) return { stopped, reviewed: stopped.connections.map((item) => item.connectionId) };
  console.log(JSON.stringify(stopped, null, 2));
  throw new Error(`Nothing changed. ${warning} Pass --yes to go ahead.`);
}

/** Convex echoes rejected arguments, so the client learns the key before it is sent. */
async function readKey({ client }: Context, options: Options, message: string) {
  const gatewayKey = await readSecret(options, message);
  client.secrets.push(gatewayKey);
  return gatewayKey;
}

const list = command("list", "List gateway accounts and the projects that may use them", ({ client, organizationId }) =>
  client.query(gateways.list, { organizationId })
);

const add = keyInput(
  command("add", "Add a Composio account. No project can use it until you turn it on", async (context, options) => {
    const gatewayKey = await readKey(context, options, "Composio project API key");
    const { client, organizationId } = context;
    return { gatewayAccountId: await client.action(gateways.add, { organizationId, name: options.name, gatewayKey }) };
  }).requiredOption("--name <name>", "Account name")
);

const rotate = keyInput(
  command("rotate", "Replace an account's API key with another key of the same Composio project", async (context, options) => {
    const gatewayKey = await readKey(context, options, "Replacement Composio project API key");
    const { client, organizationId } = context;
    await client.action(gateways.rotate, { organizationId, gatewayAccountId: options.account, gatewayKey });
    return { gatewayAccountId: options.account, rotated: true };
  }).addOption(account())
);

const rename = command("rename", "Rename a gateway account", async ({ client, organizationId }, options) => {
  await client.mutation(gateways.update, { organizationId, gatewayAccountId: options.account, name: options.name });
  return { gatewayAccountId: options.account, name: options.name };
})
  .addOption(account())
  .requiredOption("--name <name>", "New name");

const impact = command(
  "impact",
  "List the connections and Automations that stop if --project, or everyone without it, loses the account",
  async (context, options) => listStops(context, options.account, await namedProject(context, options.account))
).addOption(account());

const access = command("access", "Turn one project's use of the account on or off", async (context, options) => {
  const { client, organizationId } = context;
  const gatewayAccountId = options.account;
  const project = await namedProject(context, gatewayAccountId);
  if (!project) throw new Error("Pass --project with the project to change.");
  const projectIds = [project.projectId];
  if (options.state === "on") {
    await client.mutation(gateways.update, { organizationId, gatewayAccountId, enable: projectIds });
    return { gatewayAccountId, project: project.alias, enabled: true };
  }
  const warning = "These stop when the project loses access.";
  const { stopped, reviewed } = await confirmStops(context, { gatewayAccountId, project }, options.yes, warning);
  await client.mutation(gateways.update, { organizationId, gatewayAccountId, disable: projectIds, reviewed });
  return { gatewayAccountId, project: project.alias, enabled: false, stopped };
})
  .addOption(account())
  .addOption(new Option("--state <state>").choices(["on", "off"]).makeOptionMandatory())
  .option("-y, --yes", "Turn it off, stopping whatever uses it at that moment");

const disconnect = command("disconnect", "Delete an account's key and block every connection through it, for good", async (context, options) => {
  const { client, organizationId } = context;
  const gatewayAccountId = options.account;
  const warning = "These stop for good, and their sign-ins stay in Composio until you remove them there.";
  const { stopped, reviewed } = await confirmStops(context, { gatewayAccountId, project: null }, options.yes, warning);
  await client.mutation(gateways.disconnect, { organizationId, gatewayAccountId, reviewed });
  return { gatewayAccountId, disconnected: true, stopped };
})
  .addOption(account())
  .option("-y, --yes", "Go ahead, stopping whatever uses it at that moment");

export const gatewaysCommand = new Command("gateways").description("Organization gateway accounts for connections");
for (const item of [list, add, rotate, rename, impact, access, disconnect]) gatewaysCommand.addCommand(item);
