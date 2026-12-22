import { spawnSync } from "node:child_process";
import { Command } from "commander";
import chalk from "chalk";
import { hasReceipt, installAcpPackage, installedVersion, keylessEnv, readReceipt, removeAcpPackage, resolveAcpExecutable, withAgentLock } from "../../agent/runtimes/acp/install.js";
import { pinnedVersion, readAcpRegistry, refreshAcpRegistry, type AcpPackage, type AcpRegistry } from "../../agent/runtimes/acp/registry.js";
import { COPILOT_PACKAGE } from "../../agent/runtimes/githubCopilot/detect.js";
import type { ResolvedExecutable } from "../../agent/sdk/types.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";

/** The registry entries this CLI has a runtime for. Spec: docs/specs/cli-acp-runtime.md#installing-from-the-registry */
const AGENTS: AcpPackage[] = [COPILOT_PACKAGE];

const RECONNECT = `Reconnect so the web app sees the change: restart \`convoy connect\`.
  For the Convoy service, run \`convoy service reload --profile <key> --interrupt\`; it stops that connection's active runs.`;
const SOURCES: Record<ResolvedExecutable["source"], string> = { configured: "your executable override", bundled: "installed by Convoy", path: "found on PATH" };

function findAgent(name: string): AcpPackage {
  const agent = AGENTS.find(({ cliType, registryId }) => name === cliType || name === registryId);
  if (!agent) throw new Error(`Convoy can't run "${name}" yet: an ACP registry agent needs support in Convoy first. This version supports ${AGENTS.map(({ cliType }) => cliType).join(", ")}.`);
  return agent;
}

/** Undefined with a reason when the registry's entry isn't one Convoy installs. */
function available(registry: AcpRegistry, agent: AcpPackage): { available?: string; problem?: string } {
  try {
    return { available: pinnedVersion(registry, agent) };
  } catch (error) {
    return { problem: (error as Error).message };
  }
}

/** What a run would start; `version` is null when it doesn't run or is another tool with the agent's name. */
async function used(agent: AcpPackage) {
  const executable = await resolveAcpExecutable(agent).catch(() => undefined);
  return executable ? { version: await agent.readVersion(executable) ?? null, source: executable.source, command: [executable.command, ...executable.args] } : null;
}

async function agentStatus(agent: AcpPackage, registry: AcpRegistry | undefined) {
  const receipt = readReceipt(agent);
  const uses = await used(agent);
  const runs = receipt && (uses?.source === "bundled" ? uses.version : await installedVersion(agent, receipt.directory));
  return {
    agent: agent.cliType,
    registryId: agent.registryId,
    // No version: Convoy installed one, but its receipt can't be read.
    installed: receipt ? { version: receipt.version, installedAt: receipt.installedAt, works: runs === receipt.version }
      : hasReceipt(agent) ? { version: null, installedAt: null, works: false } : null,
    ...(registry ? available(registry, agent) : {}),
    uses,
  };
}

function printStatus(label: string, { agent, installed, available, problem, uses }: Awaited<ReturnType<typeof agentStatus>>): void {
  const outdated = installed?.version && available && installed.version !== available;
  const broken = ` (${installed?.version ? "doesn't run" : "its receipt can't be read"}; ${outdated ? "replace it with convoy acp update" : "reinstall it with convoy acp install"} ${agent})`;
  console.log(`${chalk.cyan(label)} ${chalk.dim(`(${agent})`)}`);
  console.log(`  Installed by Convoy: ${installed ? `${installed.version ?? "yes"}${installed.works ? "" : chalk.red(broken)}` : "no"}`);
  console.log(`  In the registry:     ${available ?? problem ?? "unknown (run convoy acp refresh)"}`);
  console.log(`  Threads run:         ${uses ? `${uses.version ?? "an executable that isn't this agent"}, ${SOURCES[uses.source]} ${chalk.dim(uses.command.join(" "))}` : `nothing${installed ? "" : ", it isn't installed"}`}`);
  if (outdated && installed.works) console.log(chalk.yellow(`  Update with convoy acp update ${agent}`));
}

async function printAgents(registry: AcpRegistry | undefined, options: OutputOptions): Promise<void> {
  const statuses = await Promise.all(AGENTS.map((agent) => agentStatus(agent, registry)));
  printOutput(resolveOutputMode(options), { registryFetchedAt: registry?.fetchedAt ?? null, agents: statuses }, ({ agents }) => {
    agents.forEach((status, index) => printStatus(AGENTS[index]!.label, status));
    if (registry) console.log(chalk.dim(`Registry read ${new Date(registry.fetchedAt).toLocaleString()}`));
  });
}

/** One lock over the reads, the decision and npm, so nothing changes the install in between. */
async function change(agent: AcpPackage, options: OutputOptions, update: boolean): Promise<void> {
  const mode = resolveOutputMode(options);
  const { version, previousVersion, changed } = await withAgentLock(agent, async () => {
    const receipt = readReceipt(agent);
    if (update && !hasReceipt(agent)) throw new Error(`Convoy hasn't installed ${agent.label}. Run convoy acp install ${agent.cliType}.`);
    const version = pinnedVersion(await refreshAcpRegistry(), agent);
    if (!update && receipt && receipt.version !== version) throw new Error(`${agent.label} ${receipt.version} is already installed, and the registry lists ${version}. Run convoy acp update ${agent.cliType}.`);
    const changed = receipt?.version !== version || await installedVersion(agent, receipt.directory) !== version;
    if (changed) {
      console.error(chalk.dim(`Installing ${agent.npmPackage}@${version}…`));
      await installAcpPackage(agent, version);
    }
    return { version, previousVersion: receipt?.version ?? null, changed };
  });
  printOutput(mode, { agent: agent.cliType, version, previousVersion, changed }, () => {
    if (!changed) return console.log(`${agent.label} ${version} is already installed and up to date.`);
    console.log(`${chalk.green("✓")} ${agent.label} ${previousVersion && previousVersion !== version ? `${previousVersion} → ` : ""}${version} installed`);
    console.log(`  ${RECONNECT}`);
    if (!previousVersion) console.log(`  Not signed in on this machine yet? Run convoy acp login ${agent.cliType}.`);
  });
}

async function report(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    console.error(chalk.red(`Error: ${error instanceof Error ? error.message : String(error)}`));
    process.exitCode = 1;
  }
}

const AGENT_ARGUMENT = "Agent, as Convoy or the ACP registry names it (github-copilot)";

export const acpCommand = new Command("acp")
  .description("Install and update coding agents from the ACP registry")
  .addCommand(addOutputOptions(new Command("refresh").description("Read the ACP registry again and show the versions it lists"))
    .action((options: OutputOptions) => report(async () => printAgents(await refreshAcpRegistry(), options))))
  .addCommand(addOutputOptions(new Command("status").description("Show what is installed, what the registry last listed and what threads run"))
    .action((options: OutputOptions) => report(() => printAgents(readAcpRegistry(), options))))
  .addCommand(addOutputOptions(new Command("install").description("Install the version the ACP registry lists").argument("<agent>", AGENT_ARGUMENT))
    .action((name: string, options: OutputOptions) => report(() => change(findAgent(name), options, false))))
  .addCommand(addOutputOptions(new Command("update").description("Replace the installed version with the one the ACP registry lists").argument("<agent>", AGENT_ARGUMENT))
    .action((name: string, options: OutputOptions) => report(() => change(findAgent(name), options, true))))
  .addCommand(addOutputOptions(new Command("remove").description("Remove what Convoy installed; threads and sign-in stay").argument("<agent>", AGENT_ARGUMENT))
    .action((name: string, options: OutputOptions) => report(async () => {
      const agent = findAgent(name);
      const removed = await removeAcpPackage(agent);
      const uses = await used(agent);
      printOutput(resolveOutputMode(options), { agent: agent.cliType, removed, uses }, () => {
        console.log(removed ? `${chalk.green("✓")} ${agent.label} removed` : `Convoy hasn't installed ${agent.label}, so there is nothing to remove.`);
        if (uses?.version) console.log(`  Threads still run the ${agent.label} ${SOURCES[uses.source]}: ${uses.command.join(" ")}`);
        if (removed) console.log(`  ${RECONNECT}`);
      });
    })))
  .addCommand(new Command("login").description("Sign in to the agent that threads run").argument("<agent>", AGENT_ARGUMENT)
    .action((name: string) => report(async () => {
      const agent = findAgent(name);
      const uses = await used(agent);
      if (!uses) throw new Error(`${agent.label} is not installed, or its files are damaged. Run convoy acp install ${agent.cliType}.`);
      const [command, ...args] = uses.command as [string, ...string[]];
      if (!uses.version) throw new Error(`${uses.command.join(" ")} isn't ${agent.label}, or it doesn't run. See convoy acp status.`);
      const { status, error } = spawnSync(command, [...args, ...agent.loginArgs], { stdio: "inherit", env: keylessEnv() });
      if (error) throw error;
      process.exitCode = status ?? 1;
    })));
