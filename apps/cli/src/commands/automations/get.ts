import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import type { ConvoyClient } from "../../lib/config/index.js";
import { threadAttributionArgs } from "../../lib/constants.js";
import { toUserFacingError } from "../../lib/convex-error.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { printAutomation, type AutomationTools } from "./formatters.js";
import { conditionNamesFor, type AllowedTool, type Automation } from "./parsers.js";

export async function requireAutomation(client: ConvoyClient, automationId: string): Promise<Automation> {
  const automation = await client.query(api.automations.core.get, { automationId });
  if (!automation) throw new Error(`Automation ${automationId} not found.`);
  return automation;
}

/** The tools its threads use without asking, and those an admin has to decide on. Undefined on a server that has neither. */
export async function readTools(client: ConvoyClient, automationId: string): Promise<AutomationTools | undefined> {
  const list = await client.query(api.integrations.automationTools.get, { automationId }).catch(() => null);
  return list ? { allowed: list.tools ?? [], requested: list.requested ?? [], paused: !!list.paused } : undefined;
}

export type ToolRequest = { waiting: boolean; next: string };

/** Asks a project admin for tools, and says how they allow the event it waits for. The automation is stored already, so a refusal is only a warning. `created`: just now, which the card says. */
export async function requestTools(client: ConvoyClient, { _id: automationId, trigger, startBlock, toolsPaused }: Automation, tools: AllowedTool[], created?: boolean): Promise<ToolRequest | undefined> {
  if (tools.length === 0 && !(trigger.source && (startBlock === "waiting" || toolsPaused))) return undefined;
  try {
    return await client.action(api.integrations.automationTools.request, { automationId, tools, created, ...threadAttributionArgs() });
  } catch (error) {
    if (tools.length === 0) {
      console.error(`A project admin has to allow it in Convoy, in the project's settings, under Automations. ${toUserFacingError(error)}`);
      return undefined;
    }
    const flags = tools.map(({ connectionId, operation }) => ` --allow ${connectionId}:${operation}`).join("");
    console.error(`The automation is saved, but its tools weren't asked for: ${toUserFacingError(error)}\nTo try again: convoy automations update ${automationId}${flags}`);
    return undefined;
  }
}

export const getAutomationCommand = addGlobalOptions(
  addOutputOptions(new Command("get").description("Print an automation").argument("<automationId>", "Automation ID (see `automations list`)"))
).action(async (automationId: string, options: OutputOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const automation = await requireAutomation(client, automationId);
    const [names, integrations] = await Promise.all([conditionNamesFor(client, [automation], resolveOutputMode(options)), readTools(client, automationId)]);
    printOutput(resolveOutputMode(options), { ...automation, integrations }, (value) => printAutomation(value, names, integrations));
  });
});
