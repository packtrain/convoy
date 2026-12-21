import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { resolveProjectFromCommand } from "../../lib/project-resolution.js";

type ProjectWorkspace = { environmentName: string; state: "ready" | "setting_up" | "waiting" | "failed"; error?: string } | null;

const STATES = {
  ready: (workspace) => `Runs in the project's workspace on ${workspace.environmentName}`,
  setting_up: () => "Setting up…",
  waiting: (workspace) => `Waiting for ${workspace.environmentName}`,
  // The error is a project admin's alone, as is Retry; without one the hint names who can.
  failed: (workspace) =>
    workspace.error !== undefined
      ? `Setup failed: ${workspace.error}. Retry with \`convoy automations workspace --retry\``
      : "Setup failed. A project admin can retry with `convoy automations workspace --retry`",
} satisfies Record<NonNullable<ProjectWorkspace>["state"], (workspace: NonNullable<ProjectWorkspace>) => string>;

/** Prints the project's Space, where Run as Project automations run (docs/specs/automations.md#run-as-project). */
export const workspaceAutomationsCommand = addGlobalOptions(
  addOutputOptions(
    new Command("workspace")
      .description("Print the project's workspace, where automations that run as the project start their threads")
      .option("--retry", "Set up a failed workspace again")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (options: OutputOptions & { org?: string; retry?: boolean }, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
    if (options.retry) await client.mutation(api.automations.core.retryProjectWorkspace, { projectId });
    const workspace: ProjectWorkspace = await client.query(api.automations.core.projectWorkspace, { projectId });
    printOutput(resolveOutputMode(options), workspace, (value) => {
      if (!value) console.log(chalk.dim("No project workspace yet. Saving an automation that runs as the project sets one up."));
      else console.log(value.state === "failed" ? chalk.red(STATES.failed(value)) : STATES[value.state](value));
    });
  });
});
