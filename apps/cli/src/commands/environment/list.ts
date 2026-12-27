import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { resolveProjectFromCommand } from "../../lib/project-resolution.js";
import { plain } from "../tui/formatters.js";
import type { LoadLevel, LoadTotals } from "../service/load/index.js";

/** Spelled out, since `api` is untyped here. Source of truth: `listByProject` in apps/web/convex/cli/environmentLoad.ts. */
interface ListedEnvironment {
  _id: string;
  name: string;
  mode: "shared" | "isolated";
  scope: "user" | "team";
  isOnline: boolean;
  level?: LoadLevel;
  running: number;
  queued: number;
  totals?: LoadTotals;
  sampledAt?: number;
}

const LEVEL_COLOR = { calm: chalk.green, busy: chalk.yellow, overloaded: chalk.red };
const gigabytes = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);

function formatEnvironment({ _id, name, mode, scope, isOnline, level, running, queued, totals }: ListedEnvironment): string {
  const state = !isOnline ? chalk.dim("offline") : level ? LEVEL_COLOR[level](level) : `${chalk.green("online")} ${chalk.dim("(load not measured)")}`;
  // An offline machine's last sample says nothing about now.
  const { cpu, memory } = (isOnline ? totals?.environment : undefined) ?? {};
  const facts = [
    scope === "team" ? "team" : mode, `${running} running`, ...(queued > 0 ? [`${queued} queued`] : []),
    ...(cpu ? [`CPU ${Math.round((cpu.used / cpu.total) * 100)}%`] : []),
    ...(memory ? [`memory ${gigabytes(memory.used)} of ${gigabytes(memory.total)} GB`] : []),
  ];
  // An admin chose a team environment's name.
  return `${chalk.cyan(plain(name))} ${chalk.dim(`(${_id})`)} ${state} ${chalk.dim(facts.join(", "))}`;
}

export const listEnvironmentsCommand = addGlobalOptions(
  addOutputOptions(
    new Command("list")
      .description("List the environments you can use in a project, with their load and running threads")
      .option("--org <org>", "Organization ID or slug (used with --project alias)")
  )
).action(async (options: OutputOptions & { org?: string }, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client, config }) => {
    const outputMode = resolveOutputMode(options);
    const { projectId } = await resolveProjectFromCommand(client, config, cmd, options.org);
    const environments: ListedEnvironment[] = await client.query(api.cli.environmentLoad.listByProject, { projectId });
    printOutput(outputMode, environments, (value) => {
      if (value.length === 0) {
        console.log(chalk.dim("\nNo environments found."));
        return;
      }
      console.log(chalk.bold(`\nFound ${value.length} environment(s):\n`));
      for (const environment of value) console.log(`  ${formatEnvironment(environment)}`);
      console.log();
    });
  });
});
