import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { requireAutomation } from "./get.js";

function pauseCommand(name: "pause" | "resume") {
  const paused = name === "pause";
  return addGlobalOptions(
    new Command(name)
      .description(paused ? "Pause an automation: events that arrive while it is paused are not kept" : "Resume a paused automation from the next event")
      .argument("<automationId>", "Automation ID (see `automations list`)")
  ).action(async (automationId: string, _options: unknown, cmd: Command) => {
    await runOneShotCommand(cmd, async ({ client }) => {
      const automation = await requireAutomation(client, automationId);
      await client.mutation(api.automations.core.setPaused, { automationId: automation._id, paused });
      console.log(chalk.green("✓") + ` ${automation.name} ${paused ? "paused" : "resumed"}`);
    });
  });
}

export const pauseAutomationCommand = pauseCommand("pause");
export const resumeAutomationCommand = pauseCommand("resume");
