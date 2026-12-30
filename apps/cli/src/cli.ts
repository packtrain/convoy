// First: the command modules below call addGlobalOptions, which uses it, while this file still loads.
import { workspaceOption } from "./lib/argv.js";
import { registerEnvironmentCommands } from "./commands/environment/index.js";
import { registerRemoteCommands } from "./commands/remote/index.js";
import { Command, InvalidArgumentError, Option } from "commander";
import { attachCommand } from "./commands/service/attach.js";
import { tuiCommand } from "./commands/tui/index.js";
import { configCommand } from "./commands/config/command.js";
import { setupCommand } from "./commands/setup/command.js";
import { loginCommand } from "./commands/login/command.js";
import { connectCommand } from "./commands/connect/command.js";
import { statusCommand } from "./commands/status/command.js";
import { pathsCommand } from "./commands/paths/command.js";
import { keysCommand } from "./commands/keys/command.js";
import { projectsCommand } from "./commands/projects/index.js";
import { artifactsCommand } from "./commands/tasks/artifacts/index.js";
import { projectCommand } from "./commands/project/command.js";
import { initCommand } from "./commands/init.js";
import { devcontainerCommand } from "./commands/devcontainer/command.js";
import { orgsCommand } from "./commands/orgs/index.js";
import { tasksCommand } from "./commands/tasks/index.js";
import { issuesCommand } from "./commands/issues/index.js";
import { listsCommand } from "./commands/lists/index.js";
import { labelsCommand } from "./commands/labels/index.js";
import { sectionsCommand } from "./commands/sections/index.js";
import { taskTypesCommand } from "./commands/task-types/index.js";
import { projectAgentsCommand } from "./commands/project-agents/index.js";
import { connectorsCommand } from "./commands/connectors/index.js";
import { gatewaysCommand } from "./commands/gateways/index.js";
import { agentCommand } from "./commands/agent/index.js";
import { worktreeSetupsCommand } from "./commands/worktree-setups/index.js";
import { automationsCommand } from "./commands/automations/index.js";
import { promptsCommand } from "./commands/prompts/index.js";
import { skillsCommand } from "./commands/skills/index.js";
import { threadsCommand } from "./commands/threads/index.js";
import { workflowsCommand } from "./commands/workflows/index.js";
import { profilesCommand } from "./commands/profiles/index.js";
import { updateCommand } from "./commands/update/command.js";
import { acpCommand } from "./commands/acp/command.js";
import { serviceCommand } from "./commands/service/command.js";
import { gitCredentialCommand } from "./commands/git-credential/command.js";

/**
 * Add global CLI options (--profile, --url, --api-key, --project and its other name, --workspace) to a command.
 * These mirror the root program options so they can be placed after subcommands.
 * Only `artifacts create` takes a bare `--project` (docs/specs/project-artifacts.md#cli).
 */
export function addGlobalOptions<T extends Command>(cmd: T, project: "--project <id>" | "--project [id]" = "--project <id>"): T {
  const withGlobals = cmd
    .option("--profile <name>", "Profile key (for profile lookup)")
    .option("--url <url>", "Convex backend URL (overrides config)")
    .option("--api-key <key>", "API key (overrides config)");
  if (project === "--project <id>") return withGlobals.option(project, "Project ID (overrides config)").addOption(workspaceOption()) as T;
  // Bare means "the project named so far": it never replaces a named one, and an empty value is an error.
  for (const option of [new Option(project, "Project ID (overrides config)"), workspaceOption("--workspace [id]")]) {
    withGlobals.addOption(
      option.preset(true).argParser((value: string | true, previous?: string | true) => {
        if (value === "") throw new InvalidArgumentError("Pass a project ID or alias, or --project alone for the configured project.");
        return value === true && typeof previous === "string" ? previous : value;
      })
    );
  }
  return withGlobals as T;
}

export function registerCommands(program: Command): void {
  // Setup and config commands
  program.addCommand(setupCommand);
  program.addCommand(loginCommand);
  program.addCommand(configCommand);
  program.addCommand(statusCommand);
  program.addCommand(pathsCommand);
  program.addCommand(keysCommand);
  program.addCommand(updateCommand);
  program.addCommand(acpCommand);

  // Agent commands
  program.addCommand(connectCommand);
  program.addCommand(serviceCommand);
  program.addCommand(attachCommand);
  program.addCommand(tuiCommand);
  // Hidden: git runs it in a team Space (docs/specs/cli-team-environments.md#git-in-a-space).
  program.addCommand(gitCredentialCommand, { hidden: true });

  // Integration commands
  program.addCommand(initCommand);
  program.addCommand(devcontainerCommand);

  // Nested commands
  program.addCommand(orgsCommand);
  program.addCommand(projectsCommand);
  program.addCommand(projectCommand);
  program.addCommand(listsCommand);
  program.addCommand(labelsCommand);
  program.addCommand(sectionsCommand);
  program.addCommand(taskTypesCommand);
  program.addCommand(projectAgentsCommand);
  program.addCommand(connectorsCommand);
  program.addCommand(gatewaysCommand);
  program.addCommand(agentCommand);
  program.addCommand(worktreeSetupsCommand);
  program.addCommand(automationsCommand);
  program.addCommand(promptsCommand);
  program.addCommand(skillsCommand);
  program.addCommand(threadsCommand);
  program.addCommand(workflowsCommand);
  program.addCommand(profilesCommand);

  program.addCommand(tasksCommand);
  program.addCommand(artifactsCommand);
  program.addCommand(issuesCommand);
  // Remote first: its preAction rejects --remote with --environment before Docker is touched.
  registerRemoteCommands(program);
  registerEnvironmentCommands(program);
}
