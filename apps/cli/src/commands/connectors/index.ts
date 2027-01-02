import { Command, InvalidArgumentError, Option } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { threadAttributionArgs } from "../../lib/constants.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { resolveOrganizationId } from "../../lib/organization-resolution.js";
import { resolveProjectFromCommand } from "../../lib/project-resolution.js";
import { describeEvent, findEvent, findEvents, flagName, listValues, readEvents } from "../automations/events.js";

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

/** Convoy checks the fields where the read runs, against the operation's own input. */
function parseInput(value: string): string {
  let input: unknown;
  try {
    input = JSON.parse(value);
  } catch {
    input = null;
  }
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new InvalidArgumentError("Pass a JSON object.");
  return value;
}

const run = command("run", "Run a connector operation and print JSON. One that changes data asks first, unless the user allowed it in this thread or a project admin always allows it (in a thread that an automation started: allows it for that automation). The user approves it in Convoy, then --approval runs it once")
  .option("--connection <id>", "Connection ID from connectors list")
  .option("--resource <id>", "Granted resource ID")
  .option("--operation <name>", "Operation from connectors list or connectors tools")
  .option("--input <json>", "What the operation needs, as a JSON object; connectors list or connectors tools says", parseInput)
  .addOption(new Option("--approval <id>", "Run one approved change, exactly as it was approved. Only a person can approve, in Convoy").conflicts(["connection", "resource", "operation", "input"]))
  .action(async (options, cmd: Command) => {
    const missing = options.approval ? [] : ["connection", "resource", "operation"].filter((name) => !options[name]);
    if (missing.length > 0) cmd.error(`error: missing ${missing.map((name) => `--${name}`).join(", ")}`);
    await runOneShotCommand(cmd, async ({ client, config }) => {
      const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
      const result = options.approval
        ? await client.action(api.integrations.approvals.run, { projectId, approvalId: options.approval, ...threadAttributionArgs() })
        : await client.action(api.integrations.connectors.execute, {
            projectId,
            connectionId: options.connection,
            resourceId: options.resource,
            operation: options.operation,
            input: options.input,
            ...threadAttributionArgs(),
          });
      if ("error" in result) throw new Error(result.error);
      if (!("result" in result)) return console.log(JSON.stringify(result, null, 2));
      // A tool's answer is JSON text, whole unless there is a note. Not indented: that could make it several times longer than its limit.
      console.log(JSON.stringify(result.note === null ? { ...result, result: JSON.parse(result.result) } : result));
    });
  });

const tools = command("tools", "Search a connection's tools that are on, or read one tool's input")
  .requiredOption("--connection <id>", "Connection ID from connectors list")
  .option("--query <words>", "Words to look for in names and descriptions; at most 20 tools are printed")
  .option("--operation <name>", "One tool's exact name, to print its input as JSON Schema")
  .addOption(new Option("--all", "Every tool that can be turned on, and which ones are (admin only)").conflicts(["operation"]))
  .action(async (options, cmd: Command) => {
    await runOneShotCommand(cmd, async ({ client, config }) => {
      const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
      const target = { projectId, connectionId: options.connection };
      if (!options.all) {
        const { input, ...found } = await client.action(api.integrations.tools.find, { ...target, query: options.query, operation: options.operation });
        console.log(JSON.stringify({ ...found, input: input === null ? undefined : JSON.parse(input) }, null, 2));
        return;
      }
      const account = await connection(client, target);
      const { tools: offered, review, ...versions }: { tools: Tool[]; version: string; latest: string; review: string; locked: number } = await client.action(api.integrations.tools.list, target);
      const matching = offered.filter((tool) => matches(options.query, tool.operation, tool.name, tool.description));
      // `review` accepts the whole list, so not with a part of it.
      console.log(JSON.stringify({ ...versions, review: options.query ? undefined : review, tools: matching.map((tool) => ({ ...tool, on: account.operations.includes(tool.operation), needsApproval: !tool.always && (tool.effect !== "read" || account.writes.includes(tool.operation)) })) }, null, 2));
    });
  });

const events = command("events", "List what can start an automation, by connection, or one event with its settings and fields, for automations create --on <connection>:<event>")
  .option("--connection <connection>", "One connection, by ID, name or service")
  .option("--event <event>", "One event, to print its settings, the values they can have, and the fields that --where can test")
  .option("--values <setting>", "With --event: print what one setting can be, such as the boards, as IDs with names")
  .option("--set <setting=value>", "With --values: a setting that it depends on, repeatable, e.g. board=Roadmap for the lists of that board", (value: string, previous: string[] = []) => [...previous, value])
  .option("--query <words>", "Words to look for in the names")
  .action(async (options, cmd: Command) => {
    if (options.event && !options.connection) cmd.error("error: --event needs --connection");
    if (options.values && !options.event) cmd.error("error: --values needs --event");
    if (options.set && !options.values) cmd.error("error: --set needs --values");
    await runOneShotCommand(cmd, async ({ client, config }) => {
      const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
      const all = await readEvents(client, projectId);
      const found = options.connection ? [findEvents(all, options.connection)] : all;
      if (options.event) {
        const [{ connectionId, name, outsiders, events: own }] = found;
        const event = findEvent({ name, events: own ?? [] }, options.event);
        const target = { projectId, connectionId };
        if (options.values) return console.log(JSON.stringify(await listValues(client, target, event, options.values, options.set ?? []), null, 2));
        return console.log(JSON.stringify({ connectionId, connection: name, outsideText: outsiders, ...(await describeEvent(client, target, event)) }, null, 2));
      }
      const shown = found.map(({ connectionId, name, service, outsiders, events: own }) => ({
        connectionId, connection: name, service, outsideText: outsiders,
        events: own?.filter((item) => matches(options.query, item.name)).map((item) => ({ event: flagName(item.name), name: item.name })) ?? null,
      }));
      console.log(JSON.stringify(options.query ? shown.filter((row) => row.events === null || row.events.length > 0) : shown, null, 2));
    });
  });

function matches(query: string | undefined, ...fields: string[]) {
  const text = fields.join(" ").toLowerCase();
  return (query ?? "").toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

type Client = Parameters<typeof resolveProjectFromCommand>[0];
type Account = { connectionId: string; operations: string[]; writes: string[]; access: object | null };
type Tool = { operation: string; name: string; description: string; effect: "read" | "write" | "destructive"; always?: boolean };
type Service = { slug: string; name: string; category: string; keywords: string; description: string; signIn: boolean };
type Gateway = { gatewayAccountId: string; name: string };

async function connection(client: Client, { projectId, connectionId }: { projectId: string; connectionId: string }) {
  const { accounts }: { accounts: Account[] } = await client.query(api.integrations.connectors.settings, { projectId });
  const account = accounts.find((item) => item.connectionId === connectionId);
  if (!account) throw new Error("Connection unavailable");
  return account;
}

const services = command("services", "Search the services this project can connect (admin only)")
  .option("--query <words>", "Words to look for in names, categories and descriptions")
  .action(async (options, cmd: Command) => {
    await runOneShotCommand(cmd, async ({ client, config }) => {
      const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
      const { services: all, complete }: { services: Service[]; complete: boolean } = await client.action(api.integrations.catalog.list, { projectId });
      if (!complete) console.error("One of this project's gateway accounts didn't answer, so services may be missing. Try again.");
      const found = all.filter((item) => matches(options.query, item.slug, item.name, item.category, item.keywords, item.description));
      console.log(JSON.stringify(found.map(({ slug, name, category, signIn }) => ({ service: slug, name, category, signIn })), null, 2));
    });
  });

const connect = command("connect", "Connect a service as a whole account, with every tool off (admin only)")
  .requiredOption("--service <name>", "Service from connectors services")
  .option("--gateway <id>", "Gateway account ID, needed when the project may use several")
  .option("--write", "Sign in with access that can also change data. Without it the sign-in only reads where the service has that. Use it only when the user asked for it")
  .option("--name <name>", "Connection name, for a service that needs no sign-in. Default: the service's name")
  .action(async (options, cmd: Command) => {
    await runOneShotCommand(cmd, async ({ client, config }) => {
      const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
      const { gateways } = await client.query(api.integrations.connectors.settings, { projectId });
      const usable: Gateway[] = gateways ?? [];
      const gateway = usable.find((item) => (options.gateway ? item.gatewayAccountId === options.gateway : usable.length === 1));
      if (!gateway) {
        const choices = usable.map((item) => `${item.gatewayAccountId} (${item.name})`).join(", ");
        throw new Error(choices ? `Choose a gateway account with --gateway: ${choices}` : "No gateway account is on for this project");
      }
      const target = { projectId, gatewayAccountId: gateway.gatewayAccountId, service: options.service };
      const { name, readOnly, limited, scopes } = await client.action(api.integrations.catalog.describe, target);
      const { setupId, url } = await client.action(api.integrations.setups.begin, { ...target, ...(options.write ? { write: true } : { shown: { readOnly, scopes } }) });
      if (url === null) {
        const connectionId = await client.mutation(api.integrations.setups.create, { projectId, setupId, name: options.name ?? name, resourceId: "account", operations: [] });
        console.log(JSON.stringify({ connectionId, resourceId: "account", next: "List its tools with connectors tools --all, then turn them on by name with connectors access" }, null, 2));
        return;
      }
      const warnings = [
        `Agents can read everything this ${name} account can. If possible, sign in with a separate account that has access only to what agents need.`,
      ];
      if (!options.write && limited && !readOnly) {
        warnings.push(`Convoy asks for read access, and ${name} can add more to every sign-in. This connection still only reads. Use --write for one that can also change data.`);
      } else if (options.write || !readOnly) {
        const what = limited ? "This sign-in" : `${name} has no read-only sign-in that covers most of its tools, so this one`;
        warnings.push(`${what} can also change data. Tools that do start off, and each change needs the user's approval in Convoy, unless a project admin always allows that tool there.`);
      }
      console.log(JSON.stringify({ url, warnings, next: "Open the URL in the browser where this project's admin is signed in to Convoy, and finish there within 30 minutes. For now this works only with the Connections preview on in that browser (User settings, Developer)" }, null, 2));
    });
  });

const update = command("update-tools", "Show what the newest version of a connection's tools changes, or move to it (admin only)")
  .requiredOption("--connection <id>", "Connection ID from connectors permissions")
  .option("--accept <review>", "Move to the newest version: the `review` value from this command's output, once an admin has read the changes")
  .action(async (options, cmd: Command) => {
    await runOneShotCommand(cmd, async ({ client, config }) => {
      const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
      const target = { projectId, connectionId: options.connection, accept: options.accept };
      console.log(JSON.stringify(await client.action(api.integrations.tools.update, target), null, 2));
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
  .option("--operation <name...>", "One or more reads or tools of a connection that has several. Turn on one that changes data only when the user named it: it asks for each change, and only a project admin in Convoy's web app can always allow it. Needed to turn them on; without it, off means all of them")
  .addOption(new Option("--state <state>", "on and off change the named ones. On a whole-account connection, read-only turns on every tool that only reads and turns off the others, and all turns on every tool. Use all only when the user asked for it").choices(["on", "off", "read-only", "all"]).makeOptionMandatory())
  .option("--tools-version <version>", "Needed to turn on a whole-account connection's tools: the `version` that connectors tools --all printed with them")
  .option("--review <review>", "Needed for read-only and all: the `review` that connectors tools --all printed, without --query")
  .action(async (options, cmd: Command) => {
    await runOneShotCommand(cmd, async ({ client, config }) => {
      const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
      if (options.state === "read-only" || options.state === "all") {
        if (options.capability !== "agent" || options.operation) throw new Error(`Use --state ${options.state} with --capability agent and without --operation`);
        if (!options.review) throw new Error("Pass --review, the review that connectors tools --all printed");
        const preset = { projectId, connectionId: options.connection, preset: options.state === "all" ? "all" : "readOnly" };
        await client.action(api.integrations.tools.preset, { ...preset, review: options.review });
        return console.log(JSON.stringify(preset, null, 2));
      }
      const change = {
        projectId,
        connectionId: options.connection,
        capability: options.capability,
        operations: options.operation,
        enabled: options.state === "on",
      };
      // Turning on a catalog tool first checks with the gateway what it does. One that changes data then asks each time: only the web app can change that.
      const checked = change.capability === "agent" && change.enabled && change.operations && (await connection(client, change)).access;
      if (checked) {
        if (!options.toolsVersion) throw new Error("Pass --tools-version, the version that connectors tools --all printed with these tools");
        await client.action(api.integrations.tools.allow, { projectId, connectionId: change.connectionId, version: options.toolsVersion, operations: change.operations });
      } else await client.mutation(api.integrations.connectors.setAccess, change);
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

// Not a `command()`: its guidance is for running operations.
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
  .addCommand(tools)
  .addCommand(events)
  .addCommand(services)
  .addCommand(connect)
  .addCommand(update)
  .addCommand(permissions)
  .addCommand(access)
  .addCommand(refresh)
  .addCommand(overview);
