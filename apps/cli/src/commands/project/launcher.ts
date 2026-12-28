import { spawn, spawnSync, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { homedir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ProjectAddOptions } from "./workflow.js";
import type { ServiceProfile } from "../service/validators.js";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync, realpathSync, statSync, watch } from "node:fs";
import { projectEnvironmentSchema, projectRegistrationSchema, type WorkerLaunchConfig, projectAddResultSchema, unavailableProjectResult, type LoginRuntime, launcherCheckSchema, projectAccountsSchema, loginRuntimeSchema, loginRuntimeLabels, LOGIN_COMMANDS, windowsLoginCommand, type SharedRuntimeStates } from "./validators.js";
import { findCommand } from "../../agent/sdk/adapters/executable-resolution.js";
import { signalProcessTree } from "../../agent/sdk/runtime/process-group.js";
import type { ResolvedExecutable, Spawnable } from "../../agent/sdk/types.js";
import { RUNTIME_BINARIES } from "../environment/resolution.js";
import { USER_INSTALLS } from "./formatters.js";
import { compareVersions } from "../../agent/sdk/versioning/provider-version.js";
import type { ConnectEvent } from "../../lib/connect-events.js";
import { launchAuth, launchCapabilities } from "../../lib/config/credentials/resolution.js";
import { cliPackageRoot } from "../../lib/version.js";
import { buildProviderKeyEnv } from "../../lib/config/provider-keys.js";
import type { LauncherFacts } from "../environment/validators.js";

export const PROJECT_LAUNCHER = "/usr/local/libexec/convoy-project-launcher";

export function isProjectEnvironment(): boolean {
  return process.platform === "linux" && existsSync("/etc/convoy-projects.json");
}

/** The workspace root `installLauncher` creates; projects register as its children. */
export const ISOLATED_WORKSPACE = "/srv/convoy-workspaces";

/** The path and every parent are root-owned without group or world writes, as install.py requires. */
function rootOwned(path: string) {
  for (let item = path; ; item = dirname(item)) {
    const info = statSync(item);
    if (info.uid !== 0 || info.mode & 0o022) return false;
    if (item === "/") return true;
  }
}

/** Reads what isolated mode needs from this machine, changing nothing. Spec: docs/specs/cli-shared-environments.md#choosing-the-mode-on-local-and-ssh-targets */
export async function launcherFacts(): Promise<LauncherFacts> {
  const bwrap = (await findCommand("bwrap"))?.command;
  const probe = bwrap ? spawnSync(bwrap, ["--unshare-user", "--ro-bind", "/", "/", "true"], { encoding: "utf8", timeout: 10_000 }) : undefined;
  let apparmor = false;
  try { apparmor = readFileSync("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "utf8").trim() === "1"; } catch { /* Kernel without the AppArmor restriction. */ }
  const node = realpathSync(process.execPath), cli = realpathSync(cliPackageRoot() ?? ".");
  return {
    bwrap, apparmor, node, nodeRootOwned: rootOwned(node), cli, cliRootOwned: rootOwned(cli),
    userns: probe && probe.status !== 0 ? probe.stderr?.trim().split("\n").at(-1) || probe.error?.message || "bwrap failed" : undefined,
  };
}

/** Creates the workspace and runs install.py with sudo, which prompts on the terminal. Returns their combined output. */
export function installLauncher(): { ok: boolean; output: string } {
  const { uid, gid, username } = userInfo();
  const root = realpathSync(cliPackageRoot() ?? ".");
  const steps = [
    ["install", "-d", "-m", "0755", "-o", String(uid), "-g", String(gid), ISOLATED_WORKSPACE],
    ["python3", "-I", join(root, "dist/templates/project-isolation/install.py"), "--control-user", username,
      "--workspace", ISOLATED_WORKSPACE, "--package-root", root, "--node", realpathSync(process.execPath)],
  ];
  let output = "";
  for (const args of steps) {
    const result = spawnSync("sudo", args, { stdio: ["inherit", "pipe", "pipe"], encoding: "utf8" });
    output += `${result.stdout ?? ""}${result.stderr ?? ""}`;
    if (result.status !== 0) return { ok: false, output: output.trim() };
  }
  return { ok: true, output: output.trim() };
}

export function projectRequest(request: Record<string, unknown>): unknown {
  if (process.platform !== "linux") throw new Error("Project isolation requires the configured Linux execution environment.");
  const result = spawnSync("sudo", ["-n", PROJECT_LAUNCHER], {
    input: JSON.stringify(request), encoding: "utf8", maxBuffer: 1024 * 1024,
    env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" },
  });
  if (result.error || result.status !== 0) {
    throw new Error(result.stderr?.trim() || "Linux project launcher unavailable. Follow the project-isolation setup instructions.");
  }
  return JSON.parse(result.stdout);
}

/** One launcher request off the calling thread; rejects with the launcher's own message when it gives one. */
function launcherRequestAsync(request: Record<string, unknown>, timeout: number, fallback: string): Promise<unknown> {
  const child = spawn("sudo", ["-n", PROJECT_LAUNCHER], {
    stdio: "pipe", env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" },
  });
  let output = "", errors = "";
  child.stdin.on("error", () => {});
  child.stderr.on("data", (chunk: Buffer) => { errors = (errors + chunk.toString("utf8")).slice(-4096); });
  child.stdin.end(JSON.stringify(request) + "\n");
  return new Promise((resolve, reject) => {
    const fail = (message = fallback) => { clearTimeout(deadline); child.kill("SIGKILL"); reject(new Error(message)); };
    const deadline = setTimeout(() => fail(), timeout);
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); if (Buffer.byteLength(output) > 1024 * 1024) fail(); });
    child.once("error", () => fail());
    child.once("close", (code) => {
      clearTimeout(deadline);
      if (code !== 0) { fail(errors.trim() || fallback); return; }
      try { resolve(JSON.parse(output)); } catch { fail(); }
    });
  });
}

/** Poll without blocking control requests while the registry is locked. */
export async function inspectProjectEnvironmentAsync() {
  const fallback = "Cannot inspect project registry. Check launcher setup and registry lock.";
  const result = await launcherRequestAsync({ action: "list" }, 12000, fallback).catch(() => { throw new Error(fallback); });
  try { return projectEnvironmentSchema.parse(result); } catch { throw new Error(fallback); }
}

/** The launcher's read-only preconditions for one project, including the boundary probes. */
export async function checkLauncher(identity: string) {
  const result = await launcherRequestAsync({ action: "check", identity }, 90_000, "Project check failed in the launcher. Check launcher setup.").catch((error: Error) => {
    throw new Error(error.message === "Unsupported operation" ? "The project launcher predates project check. Rerun install.py with the same arguments to update it." : error.message);
  });
  return launcherCheckSchema.parse(result);
}

export function inspectProjectEnvironment() {
  return projectEnvironmentSchema.parse(projectRequest({ action: "list" }));
}

/** Off the calling thread, so a service clone keeps its heartbeats; the launcher bounds each clone at 300 s. */
export async function prepareProject(request: Record<string, unknown>) {
  // The launcher starts no clone after 50 minutes, when a team setup's tokens near their hour.
  const clones = Array.isArray(request.repositories) ? request.repositories.length : 1;
  const timeoutMs = Math.min(30_000 + 300_000 * Math.max(1, clones), 56 * 60_000);
  return projectRegistrationSchema.parse(await launcherRequestAsync({ ...request, action: "add" }, timeoutMs, "Linux project launcher unavailable. Follow the project-isolation setup instructions."));
}

/** Shared invocation; callers choose output routing and own the control pipe. */
export function spawnProjectLauncher(identity: string, config: WorkerLaunchConfig, output: "pipe" | "inherit", capabilityChecked = false) {
  const capabilities = launchCapabilities(config);
  const supported = capabilities.length && !capabilityChecked ? inspectProjectEnvironment().capabilities ?? [] : capabilities;
  if (capabilities.some((c) => !supported.includes(c))) throw new Error("Managed credentials require an updated project launcher. Reinstall it before connecting.");
  const child = spawn("sudo", ["-n", PROJECT_LAUNCHER], {
    stdio: ["pipe", output, output], cwd: "/",
    env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" },
  });
  child.stdin!.on("error", () => {});
  // The launcher records who holds the lease; only a service connection gets launcher failure events.
  child.stdin!.write(`${JSON.stringify({ action: "connect", identity, config, holder: output === "pipe" ? "service" : "connect" })}\n`);
  return child;
}

/** Runtime config homes and executable overrides a shared service and its workers keep, so they run what a foreground connect runs. */
export const SHARED_RUNTIME_ENV = ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "CONVOY_ANTIGRAVITY_EXECUTABLE", "CONVOY_CLAUDE_EXECUTABLE", "CONVOY_CODEX_EXECUTABLE",
  "COPILOT_HOME", "CONVOY_COPILOT_EXECUTABLE"];

/** The SHARED_RUNTIME_ENV values set here; executable overrides and Copilot's home made absolute, since the service and its workers run in /. */
export function sharedRuntimeEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of SHARED_RUNTIME_ENV) {
    const value = name.endsWith("_EXECUTABLE") ? process.env[name]?.trim() : process.env[name];
    if (value) env[name] = name.endsWith("_EXECUTABLE") || name === "COPILOT_HOME" ? resolve(value) : value;
  }
  return env;
}

// Profile, app data, system folders, temp, the shell, PATH and PATHEXT: what Windows programs expect to find.
const WINDOWS_SERVICE_ENV = ["HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "USERNAME", "USERDOMAIN", "COMPUTERNAME", "APPDATA", "LOCALAPPDATA",
  "ProgramData", "ALLUSERSPROFILE", "PUBLIC", "SystemRoot", "SystemDrive", "windir", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432",
  "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "OS",
  "TEMP", "TMP", "ComSpec", "PATH", "PATHEXT", "NoDefaultCurrentDirectoryInExePath"];

/** Windows: the allowlisted variables the service and its workers keep; never the whole environment. Spec: docs/specs/cli-windows.md#service */
export function serviceEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of WINDOWS_SERVICE_ENV) { const value = process.env[name]; if (value) env[name] = value; }
  return env;
}

const WORKER = fileURLToPath(new URL(`./worker.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`, import.meta.url));

/** Shared mode: the service runs the worker itself, with the PATH it was started with. Spec: docs/specs/cli-shared-environments.md#execution */
export function spawnSharedWorker(entry: ServiceProfile, worker = WORKER, execArgv = process.execArgv, detectOnly = false) {
  if (!entry.path || entry.config.mode !== "shared") throw new Error("Not a shared registration.");
  const windows = process.platform === "win32";
  const env: Record<string, string> = windows ? { ...serviceEnv(), ...sharedRuntimeEnv() } : sharedRuntimeEnv();
  if (!windows) for (const name of ["HOME", "PATH", "LANG", "TERM"]) if (process.env[name]) env[name] = process.env[name]!;
  // Windows: the profile, not the service's private folder, where a stray entry would fail the state check.
  // `detect` only tells the two apart in a process list.
  const child = spawn(process.execPath, [...execArgv, worker, ...(detectOnly ? ["detect"] : [])], { stdio: ["pipe", "pipe", "pipe"], cwd: windows ? homedir() : "/", env, windowsHide: true });
  child.stdin.on("error", () => {});
  child.stdin.write(`${JSON.stringify({ ...entry.config, paths: [entry.path], projectIdentity: entry.identity, ...(detectOnly && { detectOnly }) })}\n`);
  return child;
}

const DETECT_TIMEOUT_MS = 90_000;
const DETECT_STOP_MS = 2_000;
/** Model catalogs make this event far larger than the service's own frames. */
const DETECT_LIMIT = 8 * 1024 * 1024;

/** The runtimes a shared project would register, and their logins. */
export type Detection = Omit<Extract<ConnectEvent, { event: "runtimes" }>, "event">;

/**
 * Asks a short-lived worker that opens no session: the service itself never loads the runtime SDKs. Undefined when it
 * could not tell. `signal` ends the worker.
 */
export async function detectSharedRuntimes(entry: ServiceProfile, signal: AbortSignal, spawnWorker = (item: ServiceProfile) => spawnSharedWorker(item, WORKER, process.execArgv, true)): Promise<Detection | undefined> {
  if (signal.aborted) return undefined;
  const child = spawnWorker({ ...entry, config: { ...entry.config, ...launchAuth(entry.identity, entry.auth) } });
  let output = "";
  child.stderr.resume();
  return new Promise((resolve) => {
    const settle = (detection?: Detection) => { clearTimeout(deadline); signal.removeEventListener("abort", giveUp); child.stdin.end(); resolve(detection); };
    // The end of its input stops it, with what it started; one that doesn't listen is killed.
    const giveUp = () => { settle(); setTimeout(() => child.kill("SIGKILL"), DETECT_STOP_MS).unref(); };
    const deadline = setTimeout(giveUp, DETECT_TIMEOUT_MS);
    signal.addEventListener("abort", giveUp);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { if (output.length > DETECT_LIMIT) return; output += chunk; if (output.length > DETECT_LIMIT) giveUp(); });
    child.once("error", () => settle());
    child.once("close", () => {
      for (const line of output.split("\n")) {
        try {
          const { v, event, availableClis, loggedOut, logins } = JSON.parse(line) as Detection & { v?: number; event?: string };
          if (v === 1 && event === "runtimes" && Array.isArray(availableClis)) return settle({ availableClis, loggedOut, logins });
        } catch { /* not an event */ }
      }
      settle();
    });
  });
}

/** The root launcher owns the lease and watches this control process's pipe. */
export async function launchProject(identity: string, payload: { config: WorkerLaunchConfig }): Promise<void> {
  const child = spawnProjectLauncher(identity, payload.config, "inherit");
  const stop = () => child.stdin!.end();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  process.once("SIGHUP", stop);
  try {
    const status = await new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => resolve(code ?? 1));
    });
    if (status !== 0) throw new Error(`Project connection ended with status ${status}. Files were retained. If another connection or service owns this project, check 'convoy service status' and stop that owner before retrying.`);
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    process.removeListener("SIGHUP", stop);
  }
}

/** Open the private shell, or with a runtime run only that runtime's login in it. */
export async function projectShell(identity: string, signal?: AbortSignal, login?: LoginRuntime): Promise<void> {
  signal?.throwIfAborted();
  const code = await terminalExit(spawn("sudo", ["-n", PROJECT_LAUNCHER, ...(login ? ["login", identity, login] : ["shell", identity])], {
    stdio: "inherit", env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" },
  }), signal);
  if (code !== 0) throw new Error(login
    ? `Runtime login exited with status ${code}. If the launcher reported unsupported arguments, rerun install.py to update it.`
    : `Project shell exited with status ${code}.`);
}

/** Shared mode: `$SHELL` (Windows: `ComSpec`) in the project folder, or the runtime's own login in HOME. Spec: docs/specs/cli-shared-environments.md#runtimes-and-logins */
export async function sharedShell(folder: string, signal?: AbortSignal, login?: LoginRuntime): Promise<void> {
  signal?.throwIfAborted();
  if (!login && !existsSync(folder)) throw new Error(`Project folder ${folder} is missing.`);
  // agy, Codex and Claude Code sign in through the executable their status check found, never a shell's.
  const directArgs = login && DIRECT_LOGINS[login];
  const direct = directArgs ? await (login === "antigravity" ? resolveAgy() : resolveRuntime(login!).catch(() => undefined)) : undefined;
  signal?.throwIfAborted();
  if (directArgs && !direct) throw new Error(`${loginRuntimeLabels[login!]} is not installed on this account. Install it: ${USER_INSTALLS[login!]}.`);
  // Windows has neither /bin/sh nor /usr/bin/env. Spec: docs/specs/cli-windows.md#projects
  const windows = process.platform === "win32";
  if (windows && login && !directArgs) throw new Error(`Signing in to ${loginRuntimeLabels[login]} from Convoy is unsupported on Windows. Run ${windowsLoginCommand(login)} yourself on this account.`);
  const code = await terminalExit(direct && directArgs ? spawn(direct.command, [...direct.args, ...directArgs], { cwd: homedir(), stdio: "inherit" }) : login
    // exec /usr/bin/env: the runtime takes the spawned PID, so abort's SIGTERM reaches it, env prefix included.
    ? spawn("/bin/sh", ["-c", `exec /usr/bin/env ${LOGIN_COMMANDS[login]}`], { cwd: homedir(), stdio: "inherit" })
    : spawn(windows ? process.env.ComSpec || "cmd.exe" : process.env.SHELL || "/bin/sh", [], { cwd: folder, stdio: "inherit" }), signal);
  // A shell's status is its last command's, so only a login's counts.
  if (login && code !== 0) throw new Error(`Runtime login exited with status ${code}.`);
}

/** Waits for a terminal child; abort and service signals stop it first. */
async function terminalExit(child: ChildProcess, signal?: AbortSignal): Promise<number> {
  const stop = () => child.kill("SIGTERM");
  signal?.addEventListener("abort", stop, { once: true });
  for (const name of ["SIGTERM", "SIGHUP"] as const) process.once(name, stop);
  try {
    const code = await new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", value => resolve(value ?? 1));
    });
    signal?.throwIfAborted();
    return code;
  } finally {
    signal?.removeEventListener("abort", stop);
    for (const name of ["SIGTERM", "SIGHUP"] as const) process.off(name, stop);
  }
}

/** Run preparation off the renderer thread; credentials travel only on stdin. */
export async function addLocalProject(directory: string, options: ProjectAddOptions) {
  const entry = new URL(`../environment/setup-entrypoint.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`, import.meta.url);
  let child: ChildProcessWithoutNullStreams;
  try { child = spawn(process.execPath, [...process.execArgv, fileURLToPath(entry)], { stdio: "pipe" }); }
  catch { return unavailableProjectResult(); }
  let output = "", started = false;
  child.once("spawn", () => { started = true; });
  child.stdin.on("error", () => {});
  child.stdin.end(JSON.stringify({ guided: true, directory, options }));
  child.stderr.resume();
  return new Promise<ReturnType<typeof projectAddResultSchema.parse>>((resolve, reject) => {
    const timeout = setTimeout(() => { child.kill("SIGKILL"); }, 360_000);
    child.stdout.on("data", chunk => { output += chunk.toString(); if (Buffer.byteLength(output) > 32768) child.kill("SIGKILL"); });
    child.once("error", () => { clearTimeout(timeout); if (!started) resolve(unavailableProjectResult()); else reject(new Error("Registration outcome unknown. Inspect saved projects before retrying.")); });
    child.once("close", code => {
      clearTimeout(timeout);
      try { if (code !== 0) throw new Error(); resolve(projectAddResultSchema.parse(JSON.parse(output))); }
      catch { reject(new Error("Registration outcome unknown. Inspect saved projects before retrying.")); }
    });
  });
}

/** Native runtime account report from the private project sandbox. */
export async function projectAccounts(identity: string) {
  return projectAccountsSchema.parse(await launcherRequestAsync({ action: "account", identity }, 20_000, "Cannot check account. Update the project launcher and retry."));
}

const STATUS_COMMANDS: Partial<Record<LoginRuntime, string[]>> = { codex: ["login", "status"], "claude-code": ["auth", "status", "--json"] };
/** Sign-in argv for runtimes launched by their resolved executable; the rest run `LOGIN_COMMANDS` through /bin/sh. */
const DIRECT_LOGINS: Partial<Record<LoginRuntime, string[]>> = { codex: ["login", "--device-auth"], "claude-code": ["auth", "login"], antigravity: ["acp", "--login"] };

/** Runtimes on PATH and their own login status; `unknown` unless the status command answers clearly. Spec: docs/specs/cli-shared-environments.md#runtimes-and-logins */
export async function sharedRuntimeStates(): Promise<SharedRuntimeStates> {
  const entries = await Promise.all(loginRuntimeSchema.options.map(async runtime => {
    if (runtime === "antigravity") return [runtime, await agyState()] as const;
    // Codex and Claude Code through their runners' resolvers, so the override wins as at launch.
    const binary = await resolveRuntime(runtime).catch(() => null);
    const args = STATUS_COMMANDS[runtime];
    if (!binary || !args) return [runtime, { installed: Boolean(binary), login: "unknown" }] as const;
    const { code, stdout, output } = await statusOutput(binary, args);
    return [runtime, { installed: true, login: runtime === "codex" ? codexLogin(code, output) : claudeLogin(code, stdout) }] as const;
  }));
  return Object.fromEntries(entries) as SharedRuntimeStates;
}

/**
 * Whether this account's Claude Code holds a Claude.ai login, not only Bedrock or an API key (OS-2835).
 * Asked with the cloud flags off, in env and `--settings` as the key's run sends them, so Bedrock settings cannot mask it.
 */
export async function claudeSubscriptionSignedIn(): Promise<boolean> {
  const binary = await resolveRuntime("claude-code").catch(() => null);
  if (!binary) return false;
  const env = buildProviderKeyEnv({ provider: "anthropic" });
  const { code, stdout } = await statusOutput(binary, ["--settings", JSON.stringify({ env }), ...STATUS_COMMANDS["claude-code"]!], { ...process.env, ...env });
  try {
    const status = JSON.parse(stdout) as { loggedIn?: unknown; authMethod?: unknown; storedClaudeAiLogin?: unknown };
    return code === 0 && status.loggedIn === true && (status.storedClaudeAiLogin === true || status.authMethod === "claude.ai");
  } catch { return false; }
}

/**
 * Rechecks logins when a credentials file changes, every 30 s while one of `runtimes` is logged out, and every 5 min.
 * Calls `report` with the logged-out list on change. Spec: docs/specs/cli-shared-environments.md#runtimes-and-logins
 */
export function watchSharedLogins(signedOut: LoginRuntime[], report: (signedOut: LoginRuntime[]) => void, runtimes: readonly LoginRuntime[] = loginRuntimeSchema.options): () => void {
  // ponytail: each worker probes on its own; one service-level probe if a machine runs many projects.
  let current = [...signedOut].sort(), probing = false, ticks = 0, debounce: NodeJS.Timeout | undefined;
  const probe = async () => {
    if (probing) return;
    probing = true;
    try {
      const states = await sharedRuntimeStates();
      const next = runtimes.filter(runtime => states[runtime].login === "signed-out").sort();
      if (next.join() !== current.join()) report(current = next);
    } catch { /* next tick retries */ } finally { probing = false; }
  };
  const interval = setInterval(() => { if (current.length > 0 || ++ticks % 10 === 0) void probe(); }, 30_000);
  // A missing folder has nothing to watch; the timer still covers it (and macOS Keychain logins).
  const watchers = ([[process.env.CODEX_HOME ?? join(homedir(), ".codex"), "auth.json"], [process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), ".credentials.json"]] as const)
    .flatMap(([dir, file]) => {
      try {
        return [watch(dir, (_, name) => {
          if (name !== file) return;
          clearTimeout(debounce);
          debounce = setTimeout(() => void probe(), 250);
        })];
      } catch { return []; }
    });
  return () => { clearInterval(interval); clearTimeout(debounce); for (const watcher of watchers) watcher.close(); };
}

// Lazy: detect.ts loads child_process at import, which launcher tests mock.
const antigravity = () => import("../../agent/runtimes/antigravity/detect.js");
const codexRunner = () => import("../../agent/runtimes/codex/runner.js");
const claudeDetect = () => import("../../agent/runtimes/claudeCode/detect.js");

/** The executable a run of `runtime` launches; agy has its own lookup (`resolveAgy`). */
async function resolveRuntime(runtime: LoginRuntime): Promise<Spawnable | null> {
  if (runtime === "codex") return (await codexRunner()).resolveCodexExecutablePath();
  if (runtime === "claude-code") return (await claudeDetect()).resolveClaudeExecutablePath();
  return findCommand(RUNTIME_BINARIES[runtime]);
}

/** The agy the worker would run: the override, then `agy`, then `antigravity`; undefined when none resolves. */
async function resolveAgy(): Promise<ResolvedExecutable | undefined> {
  return await (await antigravity()).resolveAntigravityExecutablePath().catch(() => undefined);
}

/** agy has no status command; it is usable when `--version` succeeds at or above the worker's floor. */
async function agyState(): Promise<SharedRuntimeStates["antigravity"]> {
  const binary = await resolveAgy();
  if (!binary) return { installed: false, login: "unknown" };
  const { MIN_ANTIGRAVITY_VERSION } = await antigravity();
  const { code, stdout } = await statusOutput(binary, ["--version"]);
  const version = code === 0 ? /\d+\.\d+\.\d+/.exec(stdout)?.[0] : undefined;
  if (!version) return { installed: true, login: "unknown", unusable: "did not report its version" };
  return compareVersions(version, MIN_ANTIGRAVITY_VERSION) < 0 ? { installed: true, login: "unknown", unusable: `${version} is older than Convoy supports` } : { installed: true, login: "unknown" };
}

// Same answers the launcher's account_result recognizes.
function codexLogin(code: number | null, output: string) {
  const lines = output.trim().split(/\r?\n/);
  if (code === 0 && lines.some(line => line === "Logged in using ChatGPT" || line.startsWith("Logged in using an API key"))) return "signed-in";
  return code === 1 && lines.at(-1) === "Not logged in" ? "signed-out" : "unknown";
}

function claudeLogin(code: number | null, stdout: string) {
  try {
    const { loggedIn } = JSON.parse(stdout) as { loggedIn?: unknown };
    if (code === 0 && loggedIn === true) return "signed-in";
    if ((code === 0 || code === 1) && loggedIn === false) return "signed-out";
  } catch { /* not JSON */ }
  return "unknown";
}

/** Runs one status command; its process group is killed after 8 s or 16 KiB, like the launcher's. */
function statusOutput(binary: Spawnable, args: string[], env?: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string; output: string }> {
  return new Promise(resolve => {
    const windows = process.platform === "win32";
    const child = spawn(binary.command, [...binary.args, ...args], { stdio: ["ignore", "pipe", "pipe"], detached: !windows, windowsHide: true, env });
    let stdout = "", output = "", done = false;
    const finish = (code: number | null) => {
      if (done) return;
      done = true; clearTimeout(timer);
      // POSIX sweeps the group; Windows kills only a status command still running.
      if (!windows || child.exitCode === null) signalProcessTree(child, "SIGKILL");
      resolve({ code, stdout, output });
    };
    const timer = setTimeout(() => finish(null), 8000);
    const read = (out: boolean) => (chunk: Buffer) => {
      if (out) stdout += chunk;
      output += chunk;
      if (output.length > 16384) finish(null);
    };
    child.stdout.on("data", read(true)); child.stderr.on("data", read(false));
    child.once("error", () => finish(null));
    child.once("close", code => finish(code));
  });
}
