import { spawnSync } from "node:child_process";
import { Command, Option } from "commander";
import chalk from "chalk";
import { readUpdate } from "../service/update.js";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ServiceClient } from "../service/client.js";
import { ServiceCompatibilityError, ServiceUnavailableError } from "../service/errors.js";
import { acquireLock, servicePaths } from "../service/paths.js";
import { installationId, installedVersion, getCliVersion } from "../../lib/version.js";

const shell = process.platform === "win32";

/** Reinstall the CLI from npm `latest`; returns npm's exit code. See docs/specs/cli-update-notice.md. */
function install(release: string): number {
  if (release !== "latest" && !/^\d+\.\d+\.\d+$/.test(release)) throw new Error("Invalid CLI release.");
  const args = ["install", "-g", "@useconvoy/cli@" + release];
  console.log(
    `Updating @useconvoy/cli ${chalk.dim(`(current: ${getCliVersion()})`)}\n` +
      chalk.dim(`  npm ${args.join(" ")}`)
  );
  // ponytail: assumes a global npm install; add package-manager detection if
  // pnpm/bun users report a wrong command.
  const result = spawnSync("npm", args, {
    stdio: "inherit",
    shell,
  });
  if (result.error) {
    console.error(chalk.red(`Could not run npm: ${result.error.message}`));
    return 1;
  }
  return result.status ?? 1;
}

async function applyUpdate(paths: ReturnType<typeof servicePaths>, release: string): Promise<number> {
  let client = await ServiceClient.open(paths.socket).catch((error: unknown) => {
    if (error instanceof ServiceUnavailableError) return undefined;
    if (error instanceof ServiceCompatibilityError) return null;
    throw error;
  });
  try {
    const status = client?.hello?.capabilities?.includes("update-v1") ? await client.request({ op: "status" }) : undefined;
    const online = status?.profiles?.filter(p => p.status === "online").map(p => p.profile);
    if (status?.pendingVersion) {
      console.log(`CLI ${status.pendingVersion} pending restart. See ${join(paths.directory, "update.json")}`);
      return 0;
    }
    const original = client?.hello;
    client?.close();
    const code = install(release);
    if (code || client === undefined) return code;
    if (!original?.capabilities?.includes("update-v1")) {
      throw new Error("This service predates automatic updates. When idle, run convoy service stop then convoy service start -b.");
    }
    const root = spawnSync("npm", ["root", "-g"], { encoding: "utf8", shell });
    if (root.status !== 0 || !root.stdout.trim()) throw new Error("Cannot verify the global npm installation.");
    const destination = join(root.stdout.trim(), "@useconvoy", "cli");
    if (installationId(destination) !== original.installation) {
      throw new Error("npm updated a different installation. When idle, stop the service and start it with the globally installed convoy.");
    }
    const version = installedVersion(destination);
    if (version === "0.0.0" || (release !== "latest" && release !== version)) throw new Error("Cannot verify the installed CLI version.");
    client = await ServiceClient.open(paths.socket);
    if (!client.hello || client.hello.epoch !== original.epoch) throw new Error("Service changed during installation. Check convoy service status.");
    if (client.hello.version === version) return 0;
    const result = await client.request({ op: "update", version, online });
    if (result.pendingVersion !== version) throw new Error("Another update is pending. Check convoy service status.");
    const file = join(paths.directory, "update.json");
    console.log(`Installed ${version}. Service ${client.hello.version} will restart after active runs finish. Result: ${file}`);
    const start = Date.now();
    while (Date.now() - start < 75000) {
      const status = readUpdate(paths.directory);
      if (status.epoch !== client.hello.epoch) throw new Error("Service changed during update. Check convoy service status.");
      if (status.finished) {
        if (status.error) throw new Error(status.error);
        console.log(`Service ${version} ready. All previously online profiles reconnected.`);
        return 0;
      }
      if (!client.isClosed && Date.now() - start >= 3000) return 0;
      await delay(250);
    }
    throw new Error("Service restart timed out. Check convoy service status and " + file);
  } finally { client?.close(); }
}

export async function runUpdate(release = "latest"): Promise<number> {
  try {
    const paths = servicePaths();
    const unlock = acquireLock(join(paths.directory, "update.lock"), "service");
    try { return await applyUpdate(paths, release); } finally { unlock(); }
  }
  catch (error) {
    console.error(chalk.red(error instanceof Error ? error.message : String(error)));
    return 1;
  }
}

export const updateCommand = new Command("update")
  .description("Update the Convoy CLI to the latest npm version")
  .addOption(new Option("--release <version>").hideHelp())
  .action(async ({ release }) => {
    process.exitCode = await runUpdate(release);
  });
