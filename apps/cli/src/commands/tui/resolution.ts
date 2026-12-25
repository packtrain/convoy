import { NPM_LATEST_URL } from "../../lib/version.js";
import { readUpdate } from "../service/update.js";
import { spawn } from "node:child_process";
import { enrollCommand } from "../environment/enroll.js";
import type { EnvironmentProposal, EnvironmentMaintenance, EnvironmentForm, EnvironmentProgress } from "../environment/validators.js";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ServiceLogs } from "../service/logs.js";
import { startService } from "../service/command.js";
import { ServiceReplyLostError } from "../service/errors.js";
import { addLocalProject, isProjectEnvironment } from "../project/launcher.js";
import type { LogEntry } from "../service/validators.js";
import type { Observation } from "./validators.js";
import { localEndpoint, ServiceClient } from "../service/client.js";
import { servicePaths } from "../service/paths.js";
import { bridge, docker, helperArgs } from "../environment/docker.js";
import { prepareEnvironment, environmentMaintenance, provisionEnvironment, EnvironmentController } from "../environment/workflow.js";
import { containerName, environmentName, type EnvironmentMode, type Prerequisite } from "../environment/validators.js";
import { applyEnvironmentMode, environmentMode, localModeSetup, modeChoiceOpen } from "../environment/resolution.js";
import { environmentDirectory, readEnvironment, withEnvironmentLock } from "../environment/paths.js";
import { targetCommands } from "../environment/index.js";
import { readRemotes, remoteTarget, remoteTransport } from "../remote/index.js";
import { supportsGuidedProject, addTargetProjectGuided } from "../environment/projects.js";
import type { ProjectAddOptions } from "../project/workflow.js";
import { unavailableProjectResult, type LoginRuntime, type ProjectAddResult, type ProjectCheck, type ProjectAccounts } from "../project/validators.js";
import { checkProject, openProjectShell, projectRepos, readProjectAccounts } from "../project/workflow.js";
import type { DiscoveredRepo } from "../../lib/git/index.js";
import { localManagedStatus } from "../keys/workflow.js";
import type { ManagedCredentialStatus } from "../../lib/config/credentials/validators.js";
/** This CLI, again, on the terminal the TUI hands over. */
function runCli(args: string[], signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [...process.execArgv, process.argv[1], ...args], { stdio: "inherit", signal });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(new Error(`convoy ${args.join(" ")} exited with status ${code ?? "unknown"}.`)));
  });
}

/** Starts this machine's service; its warnings come back as text, or join the error, since Ink holds the console. */
async function startLocal(): Promise<string> {
  const warnings: string[] = [];
  let running = false; // It may be, whatever the error says.
  try { await startService(true, true, (line, unsure) => { warnings.push(line); running ||= Boolean(unsure); }); }
  catch (error) {
    const message = [error instanceof Error ? error.message : "Service start failed.", ...warnings].join(" ");
    throw running ? new ServiceReplyLostError(message) : new Error(message);
  }
  return warnings.join(" ");
}

export interface Connection {
  latest?: () => Promise<string>;
  updateResult?: () => ReturnType<typeof readUpdate>;
  update?: (release: string) => Promise<string>;
  /** Local's mode, or a managed Docker record's; a shared target logs in without pausing or reloading its projects. */
  mode?: EnvironmentMode;
  /** Local's first-setup mode choice; `apply` saves the mode, installing the launcher for isolated. */
  chooseMode?: { open(): boolean; checks(): Promise<Prerequisite[]>; apply(mode: EnvironmentMode, log: (line: string) => void): Promise<void> };
  /** Managed runtime credential store of this environment; absent where none exists. */
  credentials?: { status(): Promise<ManagedCredentialStatus>; allowDomain?(host: string): Promise<void> };
  maintenance?: EnvironmentMaintenance;
  checkProject?: () => Promise<boolean>;
  /** Shown by Add project when this target cannot register projects here, or its CLI is too old to. */
  addProjectUnavailable?: string;
  addProject?: (directory: string, options: ProjectAddOptions) => Promise<ProjectAddResult>;
  /** The git repos Add project's review lists for a reused folder. */
  repos?: (directory: string) => Promise<DiscoveredRepo[]>;
  id: string;
  name: string;
  transport: string;
  endpoint: string;
  /** Project shell (private when isolated); with a runtime, only that runtime's login runs in it. */
  shell?: (profile: string, identity?: string, signal?: AbortSignal, login?: LoginRuntime) => Promise<void>;
  /** Read-only `project check` on this target. */
  account?: (profile: string, identity: string) => Promise<ProjectAccounts>;
  check?: (profile: string) => Promise<ProjectCheck>;
  /** Resolves to a warning to show, if any. */
  start?: () => Promise<string | void>;
  startUnavailable?: string;
  /** Runs `convoy environment enroll` for this target in the terminal; this machine or a managed Docker target. */
  enroll?: (signal?: AbortSignal) => Promise<void>;
  /** Runs `convoy environment unenroll --url` for this target in the terminal. */
  unenroll?: (url: string, signal?: AbortSignal) => Promise<void>;
  /** The command the Details pane shows on an unenrolled or deleted environment. */
  enrollCommand?: string;
  savedLogs?: (after: number, profile?: string) => Promise<{ entries: LogEntry[]; cursor: number; gap: boolean }>;
  open(signal: AbortSignal): Promise<ServiceClient>;
}

export const isSsh = (target: Pick<Connection, "transport">) => target.transport.startsWith("ssh");
/** The mode the service last reported; until it does, the target's own record, which an SSH target lacks. */
export const observedMode = (target: Pick<Connection, "mode">, observation: Observation) => observation.snapshot?.mode ?? observation.mode ?? target.mode;
/** An SSH target whose host hasn't answered this connection, so no command of its own can run there either. */
export const unreached = (target: Pick<Connection, "transport">, { health, failure }: Observation) => isSsh(target) && health !== "connected" && health !== "incompatible" && failure !== "stopped";
/** Why no credential can change now: the service makes the change. */
export const credentialBlock = (target: Pick<Connection, "name">, { health, failure }: Observation) => health === "connected" ? undefined
  : failure === "stopped" ? "Start the service to change credentials." : `Credentials can't be changed until ${target.name} connects.`;
/** A service too old for this target's credentials, and how to replace it: Restart and Update CLI exist only on managed targets. */
export const outdatedCredentials = (target: Pick<Connection, "transport" | "name" | "maintenance">, missing?: "shared" | "identity") =>
  `${missing === "shared" ? "This service predates shared-environment credentials." : missing ? "This service can't check which project a key goes to." : "This service cannot change managed credentials."} ${target.maintenance
    ? missing === "shared" ? "Restart it with [t] Restart service in environment Actions." : "Update its CLI from environment Actions."
    : isSsh(target) ? `Update Convoy on ${target.name}, then stop and start its service from environment Actions.` : "Stop and start it from environment Actions."}`;

export function connections(selected?: string, home = homedir()): { targets: Connection[]; selected: number; warnings: string[] } {
  const warnings: string[] = [];
  let mode: EnvironmentMode | undefined;
  if (home === homedir()) {
    try { mode = environmentMode(home); } catch (error) { warnings.push(error instanceof Error ? error.message : "Cannot read the environment record."); }
  }
  // Shared mode registers and starts projects without the launcher. Spec: docs/specs/cli-shared-environments.md
  const isolated = mode === "isolated" && isProjectEnvironment();
  const runnable = mode === "shared" || isolated;
  const windows = process.platform === "win32";
  const targets: Connection[] = [{
    // Windows: a named pipe, renamed at each start; its private record is the stable name. Spec: docs/specs/cli-windows.md#local-in-the-tui
    id: "local", name: "Local", transport: windows ? "pipe" : "unix", endpoint: join(home, ".convoy/service", windows ? "control.json" : "control.sock"),
    latest: async () => {
      const response = await fetch(NPM_LATEST_URL, { signal: AbortSignal.timeout(10000) });
      const { version } = await response.json() as { version?: string };
      if (!response.ok || !version || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Cannot resolve the latest Convoy CLI from npm.");
      return version;
    },
    updateResult: () => readUpdate(servicePaths(home, false).directory),
    update: release => new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [...process.execArgv, process.argv[1], "update", "--release", release], { stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      const append = (data: Buffer) => { output = (output + data.toString()).slice(-8192); };
      child.stdout.on("data", append);
      child.stderr.on("data", append);
      child.once("error", reject);
      child.once("close", code => code === 0 ? resolve(output.trim()) : reject(new Error(output.trim() || "CLI update failed.")));
    }),
    addProject: runnable ? addLocalProject : undefined,
    // An isolated project's folder is private to its account; its worker reports the repos.
    repos: mode === "shared" ? projectRepos : undefined,
    // Not as root on POSIX; Windows has no getuid.
    start: runnable && process.getuid?.() !== 0 ? startLocal : undefined,
    ...(runnable ? { enroll: (signal?: AbortSignal) => runCli(["environment", "enroll"], signal), enrollCommand: enrollCommand(),
      unenroll: (url: string, signal?: AbortSignal) => runCli(["environment", "unenroll", "--url", url], signal) } : {}),
    mode,
    chooseMode: {
      open: () => modeChoiceOpen({ ...localModeSetup(), home }),
      checks: () => localModeSetup().checks(),
      apply: (mode, log) => applyEnvironmentMode(mode, { ...localModeSetup(), home, log }),
    },
    shell: runnable ? async (profile, expectedIdentity, signal, login) => {
      if (!expectedIdentity) throw new Error("Project registration changed. Inspect status before opening its shell.");
      await openProjectShell(profile, expectedIdentity, signal, login);
    } : undefined,
    credentials: runnable ? { status: localManagedStatus } : undefined,
    account: runnable ? readProjectAccounts : undefined,
    check: runnable ? checkProject : undefined,
    startUnavailable: mode === "isolated" ? "Start requires the control account in a configured Linux project environment." : "Start the service as your own account, not root.",
    savedLogs: async (after, profile) => new ServiceLogs(servicePaths(home, false).directory, undefined, "reader").read(after, profile),
    open: async signal => ServiceClient.open(localEndpoint(home), signal),
  }];
  const directory = join(home, ".convoy/environments");
  let names: string[] = [];
  // Windows can't run managed Docker, so records copied there stay hidden.
  try { if (!windows) names = readdirSync(directory); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") warnings.push("Cannot list managed environments. Check directory permissions."); }
  for (const name of names.sort()) {
    if (!environmentName.safeParse(name).success || !existsSync(join(directory, name, "environment.json"))) continue;
    const read = () => {
      const environment = readEnvironment(environmentDirectory(name, home, false));
      if (!environment || environment.name !== name) throw new Error("Invalid environment identity");
      return environment;
    };
    try {
      const environment = read();
      const running = async () => {
        const current = read();
        const container = await new EnvironmentController().container(current).catch(() => {
          throw new Error("Docker host unavailable or environment identity changed. Inspect environment status.");
        });
        if (!container?.State.Running) throw new Error("Container unavailable. Start the environment outside this TUI; the service cannot be inspected here.");
        return current;
      };
      targets.push({
        maintenance: environmentMaintenance(environment, home),
        checkProject: async () => supportsGuidedProject(await running()),
        repos: async directory => targetCommands.repos(await running(), directory),
        mode: environment.mode ?? "isolated",
        enroll: (signal?: AbortSignal) => runCli(["environment", "enroll", "--env", name], signal), enrollCommand: enrollCommand(name),
        unenroll: (url: string, signal?: AbortSignal) => runCli(["environment", "unenroll", "--env", name, "--url", url], signal),
        id: name, name, transport: "docker", endpoint: `docker exec ${containerName(environment)} /home/node/.convoy/service/control.sock`,
        addProject: async (directory, options) => {
          let started = false;
          try {
            return await withEnvironmentLock(environmentDirectory(name, home, false), async () => {
              const current = await running();
              if (current.owner !== environment.owner || current.daemon !== environment.daemon) throw new Error("Environment changed.");
              started = true;
              return addTargetProjectGuided(current, directory, options);
            });
          } catch (error) { if (!started) return unavailableProjectResult(); throw error; }
        },
        start: () => withEnvironmentLock(environmentDirectory(name, home, false), async () => {
          const current = await running();
          await docker(helperArgs(current, "start"), { timeout: 180_000 }).catch(() => {
            throw new ServiceReplyLostError("Docker reported no finished start.");
          });
        }),
        shell: (profile, expectedIdentity, signal, login) => targetCommands.shell(read(), profile, { expectedIdentity, signal, home, login }),
        // Quiet: helper diagnostics written to stderr would tear the Ink frame.
        account: async (profile, identity) => targetCommands.account(await running(), profile, identity),
        check: async profile => targetCommands.check(await running(), profile, false),
        credentials: {
          status: async () => targetCommands.credentialStatus(await running()),
          // Quiet, unlike `keys add`: helper progress written to stderr would tear the Ink frame.
          allowDomain: host => withEnvironmentLock(environmentDirectory(name, home, false), async () => {
            await docker(helperArgs(await running(), "allow-domain", host), { timeout: 180_000 });
          }),
        },
        savedLogs: async (after, profile) => {
          const current = await running();
          const retained = await targetCommands.operationalLogs(current, profile, false).catch(() => {
            throw new Error("Saved service logs unavailable in the running container. Check CLI compatibility and file permissions.");
          });
          const entries = retained.filter(entry => entry.seq > after).slice(0, 100);
          return { entries, cursor: entries.at(-1)?.seq ?? after, gap: after > 0 && after < (retained[0]?.seq ?? 1) - 1 };
        },
        open: async signal => {
          const controller = new EnvironmentController((args, options) => docker(args, { ...options, signal }));
          const current = read();
          const container = await controller.container(current);
          if (!container?.State.Running) throw new Error("Managed environment is stopped.");
          signal.throwIfAborted();
          return ServiceClient.open(bridge(current), signal);
        },
      });
    } catch {
      const warning = `Cannot read managed environment ${name}. Check its private environment.json.`;
      if (name === selected) throw new Error(warning);
      warnings.push(warning);
    }
  }
  try {
    for (const remote of readRemotes(home)) targets.push({
      id: remote.name, name: remote.name, transport: remoteTransport(remote),
      endpoint: `ssh ${remote.host}${remote.container ? ` docker exec ${remote.container}` : ""}`,
      addProjectUnavailable: `Update the CLI on ${remote.name}, restart its service, then retry. Or add projects from a terminal: convoy project add <path> --remote ${remote.name}.`,
      ...remoteTarget(remote),
    });
  } catch (error) { warnings.push(error instanceof Error ? error.message : "Cannot read saved remotes."); }
  const index = selected ? targets.findIndex(target => target.id === selected && target.transport === "docker") : 0;
  if (index < 0) throw new Error("Unknown managed environment. Inspect convoy environment status before attaching.");
  return { targets, selected: index, warnings };
}

export { prepareEnvironment };

export async function createConnection(form: EnvironmentForm, progress: EnvironmentProgress, proposal?: EnvironmentProposal): Promise<Connection> {
  await provisionEnvironment(form, progress, proposal);
  const result = connections(form.name);
  return result.targets[result.selected];
}
