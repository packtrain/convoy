import { isDeepStrictEqual } from "node:util";
import { Command, Option } from "commander";
import { compareVersions } from "../../agent/sdk/versioning/provider-version.js";
import type { EnvironmentMode } from "../environment/validators.js";
import { configureServiceTransport } from "../service/client.js";
import { readRemote, readRemotes, saveRemotes } from "./paths.js";
import { remoteVersion, sshBridge, sshForward } from "./ssh.js";
import { remoteSchema, type Remote } from "./validators.js";
import { remoteTransport, setTargetRemote, targetOption } from "./resolution.js";
import { environmentExists } from "../environment/paths.js";
import { alignColumns, plain } from "../tui/formatters.js";
import { commandPath } from "../../lib/argv.js";

const ROOTS = ["attach", "service", "project", "keys"];
// Run on the host over the bridge; everything else under ROOTS runs on the remote CLI.
// Keep in sync with the protocol clients in service/command.ts and addServiceClients.
const PROTOCOL = ["attach", "service status", "service pause", "service reload", "service stop", "service outcome", "service runs"];

async function report(action: () => Promise<void>) {
  try { await action(); }
  catch (error) { console.error(error instanceof Error ? error.message : "Remote command failed."); process.exitCode = 1; }
}

/** Rebuild the explicitly given arguments, minus the target, for the remote CLI. */
export function forwardedArgs(action: Command) {
  const given = (command: Command) => command.options.flatMap(option => {
    const key = option.attributeName();
    // `--workspace` shares its value with `--project`, which carries it.
    if (key === "remote" || key === "target" || option.long === "--workspace" || command.getOptionValueSource(key) !== "cli") return [];
    const value: unknown = command.getOptionValue(key);
    return typeof value === "boolean" ? [option.long!] : [value].flat().flatMap(item => [option.long!, String(item)]);
  });
  const options: string[] = [];
  let current = action;
  for (; current.parent; current = current.parent) options.unshift(...given(current));
  // Root options must precede the command path for the remote parser.
  return [...given(current), ...commandPath(action), ...options, "--", ...action.args];
}

export function registerRemoteCommands(program: Command) {
  const command = program.command("remote").description("Manage saved SSH targets running a Convoy service");
  command.command("add <name>").description("Save an SSH target after checking its Convoy installation")
    .requiredOption("--host <destination>", "SSH destination or ~/.ssh/config host alias")
    .option("--container <name>", "Run Convoy inside this existing container on the remote host")
    .option("--command <path>", "Absolute path of the remote convoy executable")
    .addOption(new Option("--mode <mode>", "Environment mode on a fresh Linux target (default: shared)").choices(["shared", "isolated"]))
    .action((name: string, { mode, ...options }: { host: string; container?: string; command?: string; mode?: EnvironmentMode }) => report(async () => {
      const remote = remoteSchema.parse({ name, ...options });
      const refuseTaken = (remotes: Remote[]) => {
        const taken = remotes.find(value => value.name === name);
        if (taken) throw new Error(`${name} is already saved, for ${taken.host}. Choose another name, or run convoy remote remove ${name} first.`);
        if (environmentExists(name)) throw new Error(`Environment ${name} already uses this name, so --target ${name} would be ambiguous. Choose another name.`);
      };
      refuseTaken(readRemotes());
      console.error(`Checking ${name} over SSH…`);
      const { version, command } = await remoteVersion(remote).catch((error: Error) => { throw new Error(`${error.message} ${name} was not saved.`); });
      const saved = command ? { ...remote, command } : remote;
      // Checked again on the list it extends: another command may have saved this name since.
      saveRemotes(remotes => { refuseTaken(remotes); return [...remotes, saved]; });
      console.log(`Saved remote ${name}: Convoy ${plain(version)} on ${remote.host}${remote.container ? ` in ${remote.container}` : ""}${command ? ` at ${plain(command)}` : ""}. Use --target ${name}.`);
      // The remote CLI asks only while its mode is open; sudo prompts over ssh -t. Spec: docs/specs/cli-shared-environments.md#choosing-the-mode-on-local-and-ssh-targets
      if (!mode && !(process.stdin.isTTY && process.stdout.isTTY)) return;
      if (compareVersions(version, "0.140.0") < 0) {
        if (mode) throw new Error(`Remote ${name} is saved, but Convoy ${plain(version)} there predates --mode, so its mode was not set. Update it to 0.140.0 or later, then run convoy service mode --mode ${mode} --remote ${name}.`);
        console.log(`Convoy ${plain(version)} on ${name} cannot choose its mode from here. Update it to 0.140.0 or later to choose.`);
        return;
      }
      if (!mode) console.log(`If ${name} asks how to separate projects, the answer applies to ${name}, not to this computer.`);
      if (await sshForward(saved, ["service", "mode", ...(mode ? ["--mode", mode] : [])], undefined, true)) throw new Error(`Remote ${name} is saved, but its mode was not set. Retry with convoy service mode --remote ${name}.`);
      console.log(`Next: open ${name} in convoy tui.`);
    }));
  command.command("list").option("--json", "Print JSON").action((options: { json?: boolean }) => report(async () => {
    const remotes = readRemotes().map(remote => ({ ...remote, transport: remoteTransport(remote) }));
    if (options.json) console.log(JSON.stringify(remotes));
    else if (remotes.length) {
      // A column with no value in any row is left out.
      const columns = ([["NAME", "name"], ["HOST", "host"], ["CONTAINER", "container"], ["COMMAND", "command"], ["TRANSPORT", "transport"]] as const).filter(([, key]) => remotes.some(remote => remote[key]));
      console.log(alignColumns([columns.map(([title]) => title), ...remotes.map(remote => columns.map(([, key]) => plain(remote[key] ?? "")))]).join("\n"));
    }
    else console.log("No remotes. Add one with convoy remote add <name> --host <ssh-destination>.");
  }));
  command.command("remove <name>").description("Forget a saved target; the remote is unchanged")
    .action((name: string) => report(async () => {
      const target = readRemote(name);
      saveRemotes(remotes => {
        const kept = remotes.filter(value => !isDeepStrictEqual(value, target));
        if (kept.length === remotes.length) throw new Error(`Remote ${name} changed while it was being removed. Check convoy remote list, then try again.`);
        return kept;
      });
      console.log(`Removed remote ${name}. Nothing on the remote host was changed.`);
    }));

  for (const root of program.commands.filter(c => ROOTS.includes(c.name()))) {
    const visit = (c: Command) => {
      c.option("--target <name>", "Target a managed environment or saved SSH remote by name").option("--remote <name>", "Target a saved SSH remote");
      c.commands.forEach(visit);
    };
    visit(root);
  }
  program.hook("preAction", async (_root, action) => {
    let options = action.optsWithGlobals();
    const path = commandPath(action);
    if (options.target && ROOTS.includes(path[0])) {
      if (options.remote || options.environment) throw new Error("Use one of --target, --remote or --environment.");
      // The Docker hook registered after this one reads the same option.
      action.setOptionValue(targetOption(options.target), options.target);
      options = action.optsWithGlobals();
    }
    if (!options.remote || !ROOTS.includes(path[0])) return;
    if (options.environment) throw new Error("Use either --remote or --environment, not both.");
    if (path.join(" ") === "service bridge") throw new Error("The internal bridge runs inside the execution environment.");
    const remote = readRemote(options.remote);
    // Keys run here: secret input stays on this host and mutations use the bridge. Spec: docs/specs/cli-remote.md#managed-credentials-cli-01190-os-2020
    if (path[0] === "keys") {
      console.error(`Remote ${remote.name}: ${remote.host}${remote.container ? ` in ${remote.container}` : ""}.`);
      setTargetRemote(remote);
      configureServiceTransport(() => sshBridge(remote));
      return;
    }
    if (!PROTOCOL.some(prefix => prefix.split(" ").every((name, index) => path[index] === name))) process.exit(await sshForward(remote, forwardedArgs(action)));
    configureServiceTransport(() => sshBridge(remote));
  });
}
