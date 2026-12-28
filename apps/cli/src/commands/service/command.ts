import { memoryMessage } from "../../lib/connect-events.js";
import { verifyUpdate } from "./update.js";
import { targetEnvironment, targetCommands } from "../environment/index.js";
import { addServiceClients } from "./attach.js";
import { ServiceRejectedError, ServiceUnavailableError } from "./errors.js";
import { startupFailureSchema } from "./validators.js";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Command, Option } from "commander";
import { isProjectEnvironment, serviceEnv, sharedRuntimeEnv } from "../project/launcher.js";
import { killWindowsTree, spawnOutsideJob } from "../../agent/sdk/runtime/process-group.js";
import { readRegistrationConfig } from "../../lib/config/toml.js";
import { sharedServiceSnapshot } from "./resolution.js";
import { ServiceClient, serviceRequest, serviceEndpoint } from "./client.js";
import { DEFAULT_MAX_CONCURRENT_CHATS } from "../../agent/app/runtime-config.js";
import { parseConcurrencyOption } from "../project/validators.js";
import { setConcurrency } from "../project/workflow.js";
import { ServiceLogs } from "./logs.js";
import { LAUNCH_AGENT_LABEL, loginJobPath, registerWindowsLogin, removeLoginJob, unregisterWindowsLogin, servicePaths, SYSTEMD_UNIT, systemdRunning, lingering, writeLoginJob } from "./paths.js";
import { launchAgentPlist, systemdUserUnit, windowsLoginJob } from "./formatters.js";
import { chooseEnvironmentMode, environmentMode, recordEnvironmentMode, refuseSavedOnWindows } from "../environment/resolution.js";
import type { EnvironmentMode } from "../environment/validators.js";
import { readLocalEnvironment } from "../environment/paths.js";
import { homedir } from "node:os";
import { CredentialStore } from "../../lib/config/credentials/store.js";

async function report(action: () => Promise<void>) {
  try { await action(); } catch (error) {
    console.error(error instanceof Error ? error.message : "Service operation failed.");
    process.exitCode = 1;
  }
}

/**
 * Windows, before the service folders or an enrollment are written: config.toml and the machine record pass their checks,
 * and no registration or record is isolated. No mode record is written. Spec: docs/specs/cli-windows.md#service
 */
export function windowsServiceMode(home = homedir()): EnvironmentMode {
  const config = readRegistrationConfig();
  for (const profile of Object.values(config.profiles)) if (profile.project_mode || profile.project_isolation) refuseSavedOnWindows(profile);
  // The startup read, so a credential store the service can't read refuses here too.
  sharedServiceSnapshot(config, new CredentialStore().read());
  readLocalEnvironment(home);
  return environmentMode(home);
}

type StartWarning = (line: string, unsure?: true) => void;
/** Shared mode keeps the starting PATH for its workers; isolated mode uses a fixed one. `warn`: the TUI holds the console; `unsure` when the service may run after a failed start. Spec: docs/specs/cli-shared-environments.md#execution */
export async function startService(background: boolean, quiet = false, warn: StartWarning = line => console.warn(line)): Promise<void> {
  let replacing = false;
  try {
    while (await startOnce(background, quiet, warn, replacing)) replacing = true;
  } catch (error) {
    if (replacing) await verifyUpdate(servicePaths(), undefined).catch(() => {});
    throw error;
  }
}

async function startOnce(background: boolean, quiet: boolean, warn: StartWarning, replacing: boolean) {
  const windows = process.platform === "win32";
  if (process.getuid?.() === 0) throw new Error("Run convoy service start as your own account, not root.");
  const mode = windows ? windowsServiceMode() : recordEnvironmentMode();
  if (mode === "isolated" && !isProjectEnvironment()) {
    throw new Error("This environment is isolated, but the project launcher registry /etc/convoy-projects.json is missing. Reinstall the launcher; isolated projects never run unsandboxed.");
  }
  const paths = servicePaths();
  try { writeLoginJob(loginJob(), true); } catch { /* a stale login job never blocks a start */ }
  const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
  const entrypoint = fileURLToPath(new URL(`./service-entrypoint.${extension}`, import.meta.url));
  const args = [...process.execArgv, entrypoint, ...(background ? [] : ["--foreground"])], cwd = windows ? paths.directory : "/";
  const env = windows ? { ...serviceEnv(), ...sharedRuntimeEnv() }
    : { HOME: process.env.HOME, PATH: mode === "shared" ? process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin" : "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8",
      ...mode === "shared" ? sharedRuntimeEnv() : {} };
  // Windows -b: outside this terminal's job, which an SSH session kills when it closes. Spec: docs/specs/cli-windows.md#background-start
  const outside = windows && background ? spawnOutsideJob(process.execPath, args, { cwd, env: env as Record<string, string> }) : undefined;
  const child = outside?.helper ?? spawn(process.execPath, args, { cwd, detached: background, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env });
  let exited = false, detached = false, ready = false, reported = false;
  // Outside the job the service isn't our child: its PID comes from the helper, and its end shows as stdout closing.
  let servicePid = outside ? undefined : child.pid, ended = false;
  child.stdout!.once("close", () => { ended = true; });
  const alive = () => !(outside ? ended : exited);
  const exit = new Promise<number>((resolve) => { child.once("exit", (code) => { exited = true; resolve(code ?? 1); }); });
  const reportedPid = outside?.pid.then((pid) => { servicePid = pid; });
  // Read where it matters below; a failure on the timeout path must not surface as an unhandled rejection.
  outside?.started.catch(() => {});
  let stopRequested = false;
  let forced: ReturnType<typeof setTimeout> | undefined;
  // Windows has no TERM, and a plain kill ends the service but not its workers. Until the helper reports the
  // service, only the helper is ours to stop; then the service it started.
  /** True unless a Windows tree kill failed and the service may still run. */
  const kill = async (): Promise<boolean> => {
    if (!windows) { child.kill("SIGTERM"); return true; }
    if (outside && servicePid === undefined) {
      child.kill(); await reportedPid;
      // Killed between creating the service and printing its PID.
      if (servicePid === undefined && alive()) warn("Convoy can't tell whether the service started. Check convoy service status, and stop it if it is running.", true);
    }
    if (!servicePid || !alive()) return true;
    const pid = servicePid;
    return killWindowsTree(pid, Date.now()).then(() => true, () => { warn(`Service process ${pid} may still be running. End it in Task Manager.`, true); return false; });
  };
  // Lets go of a child the CLI could not end, so Node can exit.
  const release = () => { child.stdout!.destroy(); child.stderr!.destroy(); child.unref(); };
  let abandon!: (error: Error) => void;
  const abandoned = new Promise<never>((_, reject) => { abandon = reject; });
  abandoned.catch(() => {});
  child.once("exit", () => clearTimeout(forced));
  let cancelStartup: (() => void) | undefined, stopFailure: Error | undefined, stopTask: Promise<void> | undefined;
  // Windows: before readiness the record may name another service, so a start is only cancelled (and its tree killed
  // below). A ready one is asked to stop on one authenticated connection, and only if it is still the child.
  const stop = () => {
    stopRequested = true;
    if (!windows) { child.kill("SIGTERM"); return; }
    if (!ready) { cancelStartup?.(); return; }
    // Joined after the child's exit, in either order; only the service's own refusal is an error, not a closed pipe.
    stopTask ??= (async () => {
      const client = await ServiceClient.open(paths.socket);
      try {
        if ((await client.request({ op: "status" })).pid === child.pid) await client.request({ op: "stop" });
      } finally { client.close(); }
    })().catch((error: unknown) => { if (error instanceof ServiceRejectedError) stopFailure = error; });
    forced ??= setTimeout(() => {
      void kill().then((stopped) => { if (!stopped && !exited) abandon(new Error(`The service (PID ${child.pid}) could not be stopped. End it in Task Manager.`)); });
    }, 40000);
  };
  if (!background) {
    process.once("SIGINT", stop); process.once("SIGTERM", stop); process.once("SIGHUP", stop);
  }
  try {
    await new Promise<void>((resolve, reject) => {
      // Windows checks the state through PowerShell first, and -b compiles its helper.
      const timer = setTimeout(() => { if (!windows) child.kill("SIGTERM"); reject(new Error("Service startup timed out. Check project list and launcher setup.")); }, windows ? 60000 : 15000);
      let output = "", settled = false;
      const fail = (error: Error) => { settled = true; clearTimeout(timer); reject(error); };
      cancelStartup = () => fail(new Error("Service start cancelled."));
      const failed = () => fail(new Error("Service startup failed. Check project list, config.toml, launcher setup and private HOME permissions."));
      child.once("error", () => fail(new Error("Cannot start service. Check the CLI installation.")));
      // The helper's own failure names the cause better than the closed output that follows it.
      if (outside) child.stdout!.once("end", () => { void outside.started.then(failed, fail); });
      else child.once("exit", failed);
      child.stderr!.resume();
      child.stdout!.on("data", (chunk: Buffer) => {
        if (settled) return;
        output += chunk.toString();
        if (output === "ready\n") { settled = true; clearTimeout(timer); ready = true; resolve(); }
        else if (Buffer.byteLength(output) > 1024) fail(new Error("Invalid service readiness response."));
        else if (output.includes("\n")) {
          try { reported = true; fail(new Error(startupFailureSchema.parse(JSON.parse(output)).error)); }
          catch { reported = false; fail(new Error("Invalid service readiness response.")); }
        }
      });
    });
    if (!quiet) console.log("Service ready. Use convoy service status and convoy service logs --follow.");
    if (outside) {
      const result = await outside.started.catch(() => undefined);
      if (!result?.breakaway) warn(result ? "This terminal's job doesn't let a process leave it, so the service stops when the terminal closes."
        : "Convoy could not confirm that the service left this terminal's job, so it may stop when the terminal closes.");
    }
    if (background) {
      child.stdout!.destroy(); child.stderr!.destroy(); child.unref();
      detached = true;
    } else {
      if (replacing) void verifyUpdate(paths, child.pid).catch(() => console.error("Cannot verify CLI update. Inspect service status."));
      const code = await Promise.race([exit, abandoned]);
      await stopTask;
      if (stopFailure) throw stopFailure;
      if (code === 75 && !stopRequested) return true;
      if (code !== 0 && !stopRequested) throw new Error("Service exited unexpectedly. Inspect convoy service logs.");
    }
  } finally {
    process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop); process.removeListener("SIGHUP", stop);
    // An entrypoint that reported its failure exits by itself; the Windows tree kill costs a 2 s compile.
    if (!detached && alive() && windows && reported) await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 2000);
      const done = () => { clearTimeout(timer); resolve(); };
      child.stdout!.once("close", done); child.once("exit", done);
    });
    if (!detached && alive() && !(await kill())) release();
    // The service, outside the job, may still hold the helper's stdout; the CLI must not wait on it.
    if (outside && !detached) { child.stdout!.destroy(); child.stderr!.destroy(); }
  }
}

/** The login job runs this CLI with the caller's PATH, since launchd and systemd start with a minimal one, and a Run value holds no PATH. */
function loginJob(): string {
  const environment = { ...process.env.PATH ? { PATH: process.env.PATH } : {}, ...sharedRuntimeEnv() };
  const command = [process.execPath, ...process.execArgv, process.argv[1], "service", "start"];
  if (process.platform === "win32") return windowsLoginJob(command, environment);
  return process.platform === "linux" ? systemdUserUnit(command, environment) : launchAgentPlist(LAUNCH_AGENT_LABEL, command, environment);
}

function requireLoginJobs(): void {
  if (targetEnvironment()) throw new Error("A managed Docker environment restarts with Docker. Rebuild one created before CLI 0.141.0.");
  if (process.platform === "linux") {
    if (!systemdRunning()) throw new Error("This machine has no systemd, so nothing can start the service at boot. Run convoy service start -b from its own init.");
  } else if (process.platform !== "darwin" && process.platform !== "win32") throw new Error("Starting at login needs macOS, Windows or Linux.");
}

const systemctl = (action: "enable" | "disable") => spawnSync("systemctl", ["--user", action, SYSTEMD_UNIT], { encoding: "utf8" });

function configureStart(command: Command): Command {
  return command
    .option("-b, --background", "Persist after this terminal closes")
    .addOption(modeOption())
    .action((options: { background?: boolean; mode?: EnvironmentMode }) => report(async () => {
      const target = targetEnvironment();
      if (target) { await targetCommands.start(target); return; }
      await chooseEnvironmentMode(options.mode, Boolean(process.stdin.isTTY));
      await startService(Boolean(options.background));
    }));
}
const modeOption = () => new Option("--mode <mode>", "Environment mode on first Linux setup (default: shared)").choices(["shared", "isolated"]);

export const serviceCommand = new Command("service").description("Start or manage the local project service");
configureStart(serviceCommand.command("start")
  .description("Run registered projects in the background"));
// `remote add` runs this over ssh -t. Spec: docs/specs/cli-shared-environments.md#choosing-the-mode-on-local-and-ssh-targets
serviceCommand.command("mode").description("Print this environment's mode; on first Linux setup, choose it")
  .addOption(modeOption())
  .action((options: { mode?: EnvironmentMode }) => report(async () => {
    if (targetEnvironment()) throw new Error("A managed Docker environment's mode is set when it is created.");
    console.log(`Mode: ${await chooseEnvironmentMode(options.mode, Boolean(process.stdin.isTTY))}`);
  }));
serviceCommand.command("status").option("--json", "Print structured status")
  .action((options: { json?: boolean }) => report(async () => {
    const response = await serviceRequest(serviceEndpoint(), { op: "status" });
    if (options.json) console.log(JSON.stringify(response));
    else {
      if (response.pendingVersion) console.log(`Service ${response.pid} running ${response.version}. CLI ${response.pendingVersion} pending restart.`);
      else console.log(`Service ${response.pid}${response.stopping ? " stopping" : " running"}. Registration changes are reconciled.`);
      if (response.concurrency) console.log(`Threads at once across all projects: ${response.concurrency}.`);
      if (response.configurationError) console.log("Invalid configuration; last valid connections retained. Repair config then run convoy service reload.");
      if (response.profiles?.length) console.table(response.profiles);
      else console.log("No registered projects.");
      for (const worker of response.profiles ?? []) {
        if (worker.memoryPressure) console.log(`[${worker.profile}] ${memoryMessage(worker.memoryPressure)}`);
      }
    }
  }));
serviceCommand.command("set").description("Change this computer's settings; they apply at once and stop no running thread")
  .requiredOption("--concurrency <n|default>", `With Convoy Desktop: max threads at once across all projects, 1-50 (default ${DEFAULT_MAX_CONCURRENT_CHATS})`, parseConcurrencyOption)
  .action((options: { concurrency: number | "default" }) => report(async () => {
    if (targetEnvironment()) throw new Error("This setting is for a computer with Convoy Desktop. In a managed environment use convoy project set.");
    const { applied, desktop } = await setConcurrency(options.concurrency === "default" ? null : options.concurrency);
    console.log(`Threads at once across all projects: ${options.concurrency === "default" ? DEFAULT_MAX_CONCURRENT_CHATS : options.concurrency}.`);
    if (!applied) console.log("The service does not use it yet. Inspect convoy service status, and restart a service older than this CLI.");
    else if (!desktop) console.log("This applies once Convoy Desktop has a project on this computer.");
  }));
serviceCommand.command("pause <profile>").description("Release one project for private runtime setup")
  .option("--interrupt", "Allow stopping the selected connection and active work")
  .action((profile: string, options: { interrupt?: boolean }) => report(async () => {
    await serviceRequest(serviceEndpoint(), { op: "reconcile", profile, interrupt: options.interrupt, pause: true });
    console.log(`Paused ${profile}. Exit its project shell before running convoy service reload --profile ${profile} --interrupt. Service restart also resumes it.`);
  }));
serviceCommand.command("reload").description("Reconcile registrations after configuration changes")
  .option("--profile <key>", "Select a changed project connection")
  .option("--interrupt", "Stop the selected connection to apply its pending change")
  .action((options: { profile?: string; interrupt?: boolean }) => report(async () => {
  const response = await serviceRequest(serviceEndpoint(), { op: "reconcile", profile: options.profile, interrupt: options.interrupt });
  console.log(response.applied ? "Registrations applied." : "Live connections have pending changes. Use convoy service reload --profile <key> --interrupt to apply a pending change.");
}));
serviceCommand.command("stop").action(() => report(async () => {
  if (targetEnvironment()) { await targetCommands.lifecycle(targetEnvironment()!, "stop"); return; }
  await serviceRequest(serviceEndpoint(), { op: "stop" });
  console.log("Service stopped. Project data retained.");
}));
// Spec: docs/specs/cli-shared-environments.md#start-at-boot-on-linux
serviceCommand.command("enable").description("Start the service at each macOS login, Windows sign-in or Linux boot")
  .action(() => report(async () => {
    requireLoginJobs();
    // Windows: the start's own refusals first, then the private service folder that holds the job.
    if (process.platform === "win32") { windowsServiceMode(); servicePaths(); }
    writeLoginJob(loginJob());
    const notStarted = "It is not started now; run convoy service start -b.";
    if (process.platform === "win32") {
      // No rollback: the files may serve an earlier or concurrent enable, and without the Run value they start nothing.
      registerWindowsLogin();
      console.log(`The service starts at each sign-in. ${notStarted}`);
      return;
    }
    if (process.platform !== "linux") { console.log(`The service starts at each login (${loginJobPath()}). ${notStarted}`); return; }
    const enabled = systemctl("enable");
    if (enabled.status !== 0) {
      removeLoginJob();
      throw new Error(`systemctl --user enable ${SYSTEMD_UNIT} failed: ${(enabled.stderr || enabled.error?.message || "").trim()}. Run convoy service enable from an SSH or console login, not su or sudo.`);
    }
    const { linger, user } = lingering();
    console.log(linger ? `The service starts at boot (${loginJobPath()}). ${notStarted}`
      : `Lingering is off, so the service starts only when you log in with no other session open, and stops when you log out (${loginJobPath()}). To start it at boot, run: sudo loginctl enable-linger ${user}. ${notStarted}`);
  }));
serviceCommand.command("disable").description("Stop starting the service at login or boot")
  .action(() => report(async () => {
    requireLoginJobs();
    if (process.platform === "linux") systemctl("disable"); // best effort: systemd ignores a wants link to a deleted unit
    // Windows: the Run value first; files only inside a service folder that passes its check.
    const unregistered = process.platform === "win32" && unregisterWindowsLogin();
    if (process.platform === "win32") servicePaths(undefined, false);
    const when = process.platform === "linux" ? "at boot or login" : process.platform === "win32" ? "at sign-in" : "at login";
    console.log(removeLoginJob() || unregistered ? `The service no longer starts ${when}. A running service keeps running.` : `The service was not set to start ${when}.`);
  }));
serviceCommand.command("logs").option("--follow", "Follow operational events; Ctrl+C detaches")
  .option("--profile <key>", "Filter by profile").option("--json", "Print NDJSON")
  .action((options: { follow?: boolean; profile?: string; json?: boolean }) => report(async () => {
    const target = targetEnvironment();
    if (target && !options.follow) {
      for (const entry of await targetCommands.operationalLogs(target, options.profile)) {
        console.log(options.json ? JSON.stringify(entry) : `${new Date(entry.ts).toISOString()} [${entry.profile}] ${entry.message}`);
      }
      return;
    }
    const paths = target ? undefined : servicePaths(undefined, false);
    let cursor = 0;
    let following = true;
    const stop = () => { following = false; };
    for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(name, stop);
    try {
      do {
        const response = await serviceRequest(serviceEndpoint(), { op: "logs", after: cursor, profile: options.profile })
          .catch((error) => {
            if (!paths || options.follow || !(error instanceof ServiceUnavailableError)) throw error;
            return new ServiceLogs(paths.directory, undefined, "reader").read(cursor, options.profile);
          });
        if (response.gap) console.error("Some operational logs have expired from retention.");
        for (const entry of response.entries ?? []) {
          console.log(options.json ? JSON.stringify(entry) : `${new Date(entry.ts).toISOString()} [${entry.profile}] ${entry.message}`);
        }
        const previous = cursor;
        cursor = response.cursor ?? cursor;
        if (!options.follow && cursor === previous) break;
        if (options.follow) await new Promise((resolve) => setTimeout(resolve, 500));
      } while (following);
    } finally {
      for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.off(name, stop);
    }
  }));

addServiceClients(serviceCommand);
