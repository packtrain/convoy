import { constants, existsSync, fstatSync, ftruncateSync, linkSync, lstatSync, mkdirSync, openSync, closeSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { homedir, userInfo } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { readWindowsSecuritySync, publishFile, replaceFile, windowsAccessProblem, windowsWriteProblem } from "../../lib/paths.js";
import { runPowerShellSync } from "../../agent/sdk/runtime/process-group.js";
import { pipeEndpointSchema, type PipeEndpoint } from "./validators.js";

const STATE_ERROR = "Service state requires canonical, private control-account directories under HOME.";

type Rule = "ancestor" | "home" | "folder" | "file";
/** Throws unless each target passes its rule; one PowerShell call reads every descriptor. */
function verifyWindows(home: string, targets: Array<[string, Rule]>): void {
  const { user, paths: security } = readWindowsSecuritySync(targets.map(([target]) => target), home);
  targets.forEach(([target, rule], index) => {
    const descriptor = security[index];
    // A file the running service rotated away between the listing and the read is gone, not unsafe.
    if (!descriptor && rule === "file" && !existsSync(target)) return;
    const problem = !descriptor ? "could not be read"
      : rule === "ancestor" || rule === "home" ? windowsWriteProblem(descriptor, user, rule === "home")
      : windowsAccessProblem(descriptor, user, rule === "folder");
    if (problem) throw new Error(`Unsafe service state: ${target} ${problem}. Allow only your account, SYSTEM and Administrators to ${rule === "ancestor" || rule === "home" ? "change" : "open"} it. Help: https://docs.convoy.build/docs/cli/project-service#windows`);
  });
}

/** HOMEs this process checked; each check costs a PowerShell call. */
const verifiedHomes = new Set<string>();
// Windows refuses to follow a junction a standard user made, so existsSync misses one, and a path through it fails to lstat.
export const present = (target: string) => { try { return lstatSync(target, { throwIfNoEntry: false }) !== undefined; } catch { return true; } };
/** A real folder at its own native path: a junction reads as a link, and realpath catches one above HOME. Case is spelling only. */
export function realFolder(target: string): void {
  let info, native: string | undefined;
  try { info = lstatSync(target); native = realpathSync.native(target); } catch { /* reported below */ }
  if (!info?.isDirectory() || info.isSymbolicLink() || native?.toLowerCase() !== target.toLowerCase()) {
    throw new Error(`${STATE_ERROR} ${target}${native && native !== target ? ` resolves to ${native}` : " is not a real folder Convoy can resolve"}.`);
  }
}
/** A regular, singly linked file; false when it is gone. `fix` replaces the service folder's wording. */
function realFile(target: string, fix?: string): boolean {
  const info = lstatSync(target, { throwIfNoEntry: false });
  if (info && (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1)) {
    throw new Error(fix ? `Unsafe file ${target}: it must be a regular file with one link. ${fix}` : `Unsafe service file ${target}. Only regular files with one link belong in ${dirname(target)}.`);
  }
  return Boolean(info);
}

/**
 * Windows: no other account may rename, replace or re-permission the profile or a folder above it, or create in the
 * profile; the service folders and everything in them are private, real and singly linked. What exists is checked
 * before anything is created, and created folders after, once per process. Spec: docs/specs/cli-windows.md#service-state
 */
function windowsServicePaths(home: string, create: boolean) {
  const convoy = join(home, ".convoy"), directory = join(convoy, "service"), leases = join(directory, "leases");
  const folders = [convoy, directory, leases];
  const paths = { directory, socket: join(directory, "control.json"), lock: join(directory, "owner.lock") };
  const asRule = (rule: Rule) => (target: string): [string, Rule] => [target, rule];
  if (verifiedHomes.has(home) && folders.every(present)) return paths;
  // Nothing private exists yet, and a client finds no endpoint record.
  if (!create && !present(directory)) return paths;
  const ancestors = homeAncestors(home);
  /** Every folder present and every entry in it, in one call; true when all three folders were there. */
  const check = () => {
    const existing = folders.filter(present);
    for (const folder of [home, ...existing]) realFolder(folder);
    const files = [directory, leases].filter(folder => existing.includes(folder)).flatMap(folder => readdirSync(folder).map(name => join(folder, name)))
      .filter(entry => entry !== leases && realFile(entry));
    verifyWindows(home, [...ancestors.map(asRule("ancestor")), [home, "home"], ...existing.map(asRule("folder")), ...files.map(asRule("file"))]);
    return existing.length === folders.length;
  };
  // Remembered only after a check that found every folder: an incomplete one proves nothing about what appears later.
  verifiedHomes.delete(home);
  let complete = check();
  if (create && !complete) {
    // A concurrent start may create one first: EEXIST is fine, and the whole state is checked again, contents too.
    for (const folder of folders) {
      try { mkdirSync(folder); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }
    complete = check();
  }
  if (complete) verifiedHomes.add(home);
  return paths;
}

/** Every folder above HOME, up to the drive root. */
function homeAncestors(home: string): string[] {
  const ancestors: string[] = [];
  for (let parent = dirname(home); ; parent = dirname(parent)) { ancestors.push(parent); if (parent === dirname(parent)) break; }
  return ancestors;
}

/** Path → identity of what passed its rule, shared by every record, so HOME and its ancestors are read once. */
const verifiedRecords = new Map<string, bigint>();
/** Each record's last failed check, kept a minute so a 2 s reconcile doesn't rerun PowerShell. */
const recordFailures = new Map<string, { key: string; error: Error; at: number }>();
const identity = (target: string) => { try { return lstatSync(target, { bigint: true }).ino; } catch { return undefined; } };

/**
 * Windows: a record under HOME that holds keys (`environment.json`, `config.toml`, `credentials-v1.json`) gets the service
 * state's rules: HOME and its ancestors, each folder below HOME private and real, the record regular, singly linked and
 * private. A path is read again when what sits there changes. Returns the record's checked file ID, undefined when absent.
 * Spec: docs/specs/cli-windows.md#private-records
 */
export function verifyPrivateRecord(file: string, home = homedir(), { fresh = false } = {}): bigint | undefined {
  const step = relative(home, dirname(file));
  if (step === ".." || step.startsWith(`..${sep}`) || isAbsolute(step)) throw new Error(`Convoy keeps ${file} under your profile, but it is outside ${home}.`);
  const folders = step ? step.split(sep).map((_, index, parts) => join(home, ...parts.slice(0, index + 1))) : [];
  // What sits on the chain afterwards must be what was checked: something that appeared or was replaced meanwhile is checked again.
  const chain = () => [...folders, file].map(identity);
  for (let attempt = 0; ; attempt++) {
    const before = chain();
    checkRecord(file, home, folders, fresh);
    const after = chain();
    // The record's file ID, so a reader can tell the file it opens is this one (OS-2784).
    if (after.every((id, index) => id === before[index])) return after.at(-1);
    if (attempt === 2) throw new Error(`${file} kept changing while Convoy checked it. Retry once nothing else writes to it.`);
  }
}

/** `fresh` reads every descriptor again, cached or not, as a writer does before a secret goes in. */
function checkRecord(file: string, home: string, folders: string[], fresh: boolean): void {
  // A folder below a missing one can't exist yet.
  const missing = folders.findIndex(folder => !present(folder));
  const existing = missing < 0 ? folders : folders.slice(0, missing);
  for (const folder of [home, ...existing]) realFolder(folder);
  const targets: Array<[string, Rule]> = [...homeAncestors(home).map((target): [string, Rule] => [target, "ancestor"]), [home, "home"],
    ...existing.map((target): [string, Rule] => [target, "folder"]), ...realFile(file, "Delete the extra link, or recreate the file.") ? [[file, "file"] as [string, Rule]] : []];
  const pending = targets.map(([target, rule]) => ({ target, rule, id: identity(target) })).filter(({ target, id }) => fresh || id === undefined || verifiedRecords.get(target) !== id);
  if (!pending.length) return;
  const key = pending.map(({ target, id }) => `${target}:${id}`).join("|"), failed = recordFailures.get(file);
  if (!fresh && failed?.key === key && Date.now() - failed.at < 60_000) throw failed.error;
  try { verifyWindows(home, pending.map(({ target, rule }) => [target, rule])); }
  catch (error) {
    // A refusal withdraws what this batch approved before, so no reader keeps using it (OS-2784 CR3 #1).
    for (const { target } of pending) verifiedRecords.delete(target);
    recordFailures.set(file, { key, error: error as Error, at: Date.now() });
    throw error;
  }
  recordFailures.delete(file);
  for (const { target, id } of pending) if (id !== undefined) verifiedRecords.set(target, id);
}

/** `socket` is the Unix socket, or on Windows the private record naming the pipe and its key. */
export function servicePaths(home = homedir(), create = true) {
  if (process.platform === "win32") return windowsServicePaths(home, create);
  for (let parent = dirname(home); ; parent = dirname(parent)) {
    const info = lstatSync(parent);
    const trustedOwner = info.uid === 0 || info.uid === process.getuid?.();
    const protectedStickyDirectory = Boolean(info.mode & 0o1000) && trustedOwner;
    if (!info.isDirectory() || !trustedOwner || ((info.mode & 0o022) && !protectedStickyDirectory)) {
      throw new Error("Unsafe service HOME ancestor permissions.");
    }
    if (parent === dirname(parent)) break;
  }
  const directory = join(home, ".convoy", "service");
  for (const target of [home, join(home, ".convoy"), directory]) {
    if (!existsSync(target)) {
      if (!create) continue;
      // recursive: a concurrent start may create it first. It is checked below either way.
      mkdirSync(target, { mode: 0o700, recursive: true });
    }
    const info = lstatSync(target);
    if (!info.isDirectory() || realpathSync(target) !== target || info.uid !== process.getuid?.() ||
        (info.mode & (target === home ? 0o022 : 0o077))) {
      throw new Error(STATE_ERROR);
    }
  }
  const socket = join(directory, "control.sock");
  if (Buffer.byteLength(socket) > 100) throw new Error("HOME is too long for the service Unix socket.");
  return { directory, socket, lock: join(directory, "owner.lock") };
}

export function privateFile(file: string): void {
  const fd = openSync(file, constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  closeSync(fd);
  validatePrivateFile(file);
}

/** On Windows the owner and access rules are `servicePaths`' check; files made after it inherit its private folder's rules. */
export function validatePrivateFile(file: string): void {
  const info = lstatSync(file);
  if (process.platform === "win32") {
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new Error(`Unsafe service file in ${dirname(file)}.`);
    return;
  }
  if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o077)) {
    throw new Error(`Unsafe service file in ${dirname(file)}.`);
  }
}

/** Per-project execution lease of a shared registration. Spec: docs/specs/cli-shared-environments.md#locks */
export function leasePath(identity: string, home = homedir(), create = true): string {
  const directory = join(servicePaths(home, create).directory, "leases");
  if (!existsSync(directory)) {
    if (!create) return join(directory, `${identity}.lease`);
    mkdirSync(directory, { mode: 0o700, recursive: true });
  }
  const info = lstatSync(directory);
  const unsafe = process.platform === "win32" ? info.isSymbolicLink() : info.uid !== process.getuid?.() || (info.mode & 0o077);
  if (!info.isDirectory() || unsafe) throw new Error(STATE_ERROR);
  return join(directory, `${identity}.lease`);
}

export const LAUNCH_AGENT_LABEL = "build.convoy.service";
export const SYSTEMD_UNIT = "convoy.service";
/** The LaunchAgent on macOS, the systemd user unit on Linux, the sign-in launcher's command file on Windows. */
export const loginJobPath = (home = homedir(), platform = process.platform) => platform === "linux"
  ? join(home, ".config", "systemd", "user", SYSTEMD_UNIT)
  : platform === "win32" ? join(home, ".convoy", "service", "login.txt")
  : join(home, "Library", "LaunchAgents", `${LAUNCH_AGENT_LABEL}.plist`);

/** Writes the login job when its content differs; with `refresh`, only one that already exists. */
export function writeLoginJob(content: string, refresh = false, file = loginJobPath()): boolean {
  const current = existsSync(file) ? readFileSync(file, "utf8") : undefined;
  if (current === content || (refresh && current === undefined)) return false;
  mkdirSync(dirname(file), { recursive: true });
  publishFile(file, content, 0o644);
  return true;
}

export const systemdRunning = () => existsSync("/run/systemd/system");
/** Whether systemd starts this user's manager at boot. `userInfo` throws for a uid without a passwd entry. */
export function lingering() {
  const user = process.env.USER || userInfo().username;
  return { linger: existsSync(join("/var/lib/systemd/linger", user)), user };
}

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_VALUE = "Convoy";
// .NET's registry API, not reg.exe: paths compare as Unicode, and input and output travel as base64 UTF-8 whatever the
// console code page. GetValue and DeleteValue hide some errors, so presence comes from GetValueNames (which throws) and
// each change is read back. Failures return as `error`, not PowerShell's CLIXML stderr. StartupApproved is Task Manager's off switch.
const RUN_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$step = 'read input'
$out = try {
  $in = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json
  $step = 'open Run'; $run = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Software\Microsoft\Windows\CurrentVersion\Run')
  $step = 'read Run'; $present = @($run.GetValueNames()) -contains $in.name
  $ours = $present -and [string]$run.GetValue($in.name, $null, 'DoNotExpandEnvironmentNames') -eq $in.command
  if ($in.register -and $present -and -not $ours) { @{ foreign = $true } }
  else {
    if ($in.register) { $step = 'write Run'; $run.SetValue($in.name, $in.command)
      if ([string]$run.GetValue($in.name, $null, 'DoNotExpandEnvironmentNames') -ne $in.command) { throw 'the value did not change' } }
    elseif ($ours) { $step = 'delete Run'; $run.DeleteValue($in.name, $false)
      if (@($run.GetValueNames()) -contains $in.name) { throw 'the value is still there' } }
    if ($in.register -or $ours) {
      $step = 'delete StartupApproved'
      $approved = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run', $true)
      if ($approved) { $approved.DeleteValue($in.name, $false); if (@($approved.GetValueNames()) -contains $in.name) { throw 'the value is still there' } }
    }
    @{ changed = [bool]($in.register -or $ours) }
  }
} catch { @{ error = "$($step): $($_.Exception.Message)" } }
[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($out | ConvertTo-Json -Compress)))`;
/** Registers (or removes, only if it starts this launcher) the Run value, clearing its off switch. */
function updateRunValue(register: boolean, file: string, name: string): { foreign?: boolean; changed?: boolean } {
  let result: { foreign?: boolean; changed?: boolean; error?: string };
  try {
    const output = runPowerShellSync(RUN_SCRIPT, Buffer.from(JSON.stringify({ register, name, command: `"${launcherPath(file)}"` }), "utf8").toString("base64"));
    result = JSON.parse(Buffer.from(output.trim(), "base64").toString("utf8")) as typeof result;
  } catch { result = { error: "Windows PowerShell 5.1 did not run; Convoy needs it in Full Language mode" }; }
  if (result.error) throw new Error(`Convoy could not update ${RUN_KEY}\\${name}: ${result.error}`);
  return result;
}
const launcherPath = (file: string) => join(dirname(file), "login.exe");
// A GUI program, so sign-in opens no console; it starts the command file's program with no window. Any argument: exit 0.
const LAUNCHER = String.raw`
using System; using System.Diagnostics; using System.IO; using System.Reflection;
[assembly: AssemblyTitle("Convoy service")] [assembly: AssemblyProduct("Convoy")]
public static class ConvoyLogin {
  public static int Main(string[] args) {
    if (args.Length > 0) return 0;
    try {
      var lines = File.ReadAllLines(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "login.txt"));
      if (lines.Length < 2) return 1;
      var start = new ProcessStartInfo(lines[0], lines[1]) { UseShellExecute = false, CreateNoWindow = true };
      for (var i = 2; i < lines.Length; i++) { var at = lines[i].IndexOf('='); if (at > 0) start.Environment[lines[i].Substring(0, at)] = lines[i].Substring(at + 1); }
      Process.Start(start);
      return 0;
    } catch (Exception) { return 1; }
  }
}`;

/** Windows: compiles the launcher beside the command file and proves Windows lets it run, then puts it in place. */
export function buildWindowsLauncher(file = loginJobPath()): void {
  const staged = join(dirname(file), `login.${randomBytes(4).toString("hex")}.exe`);
  try {
    try {
      // The path goes as base64: PowerShell 5.1 reads stdin in the console code page.
      runPowerShellSync(`$ErrorActionPreference = 'Stop'; Add-Type -OutputType WindowsApplication -OutputAssembly ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))) -TypeDefinition @'\n${LAUNCHER}\n'@`,
        Buffer.from(staged, "utf8").toString("base64"));
    } catch { throw new Error("Windows PowerShell 5.1 could not build the sign-in launcher; Convoy needs it in Full Language mode. Run convoy service start -b after you sign in instead."); }
    // An AppLocker or Smart App Control policy may refuse a program in the profile: say so now, not silently at sign-in.
    if (spawnSync(staged, ["--check"], { windowsHide: true, timeout: 10000 }).status !== 0) {
      throw new Error("Windows did not let the sign-in launcher run; a policy such as AppLocker or Smart App Control may block programs in your profile. Run convoy service start -b after you sign in instead.");
    }
    replaceFile(staged, launcherPath(file));
  } finally { rmSync(staged, { force: true }); }
}

/**
 * Windows: builds the launcher, then points the per-user Run value at it. A `name` value holding another program is left alone.
 * Spec: docs/specs/cli-shared-environments.md#start-at-login-on-windows
 */
export function registerWindowsLogin(file = loginJobPath(), name = RUN_VALUE): void {
  const command = `"${launcherPath(file)}"`;
  if (command.length > 260) {
    throw new Error(`A Run value holds at most 260 characters, and the launcher path ${command} has ${command.length}. Use a shorter profile path, or run convoy service start -b after you sign in.`);
  }
  buildWindowsLauncher(file);
  // Its command isn't printed: it may hold another program's arguments.
  if (updateRunValue(true, file, name).foreign) throw new Error(`${RUN_KEY}\\${name} already starts another program. Remove or rename that entry, then run convoy service enable again.`);
}

/** Windows: deletes the Run value if it starts this launcher, and its off switch; true when it did. */
export function unregisterWindowsLogin(file = loginJobPath(), name = RUN_VALUE): boolean {
  return Boolean(updateRunValue(false, file, name).changed);
}

/** Deletes the login job's files; on Windows the launcher too, after `unregisterWindowsLogin`. */
export function removeLoginJob(file = loginJobPath()): boolean {
  if (process.platform === "win32") rmSync(launcherPath(file), { force: true });
  if (!existsSync(file)) return false;
  unlinkSync(file);
  return true;
}

export type LockHolder = "service" | "connect" | "shell" | "login" | "acp" | "settings";
export class LockHeldError extends Error {
  constructor(readonly holder: string) { super(`Lock held by ${holder}.`); }
}

/** A start-time token, so a PID reused after a reboot or container restart reads as a different process. */
function processStart(pid: number): string | undefined {
  try {
    if (process.platform === "linux") {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    }
    const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { PATH: "/bin:/usr/bin", LC_ALL: "C" } });
    return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : undefined;
  } catch { return undefined; }
}

function liveHolder(content: string): string | undefined {
  let entry: { pid?: unknown; start?: unknown; holder?: unknown };
  try { entry = JSON.parse(content); } catch { return undefined; }
  if (!Number.isSafeInteger(entry.pid) || (entry.pid as number) <= 0) return undefined;
  const pid = entry.pid as number, start = processStart(pid);
  if (start !== undefined && typeof entry.start === "string") { if (start !== entry.start) return undefined; }
  else {
    try { process.kill(pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EPERM") return undefined; }
  }
  return typeof entry.holder === "string" ? entry.holder : "unknown";
}

// libuv's UV_FS_O_EXLOCK: a handle that shares nothing, so no other process can open, read or delete the file.
const EXCLUSIVE = 0x10000000;
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const holderFile = (file: string) => `${file}.holder`;
/** The role and PID beside a held lock; undefined once released, or when its process is gone. */
function liveHolderOf(file: string): string | undefined {
  let entry: { pid?: unknown; holder?: unknown };
  try { entry = JSON.parse(readFileSync(holderFile(file), "utf8")); } catch { return undefined; }
  if (typeof entry.holder !== "string" || !Number.isSafeInteger(entry.pid)) return undefined;
  try { process.kill(entry.pid as number, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EPERM") return undefined; }
  return entry.holder;
}

/**
 * Windows: the lock is an open handle that shares nothing, so the kernel releases it when its process ends and a
 * reused PID never holds it. The role goes beside it, since no one else can read the locked file. Another program's
 * brief open (a scanner, an indexer, lockHolder) also refuses the handle, so a busy file whose role names no live
 * process is retried for 2 s before it counts as held. Spec: docs/specs/cli-windows.md#locks
 */
function acquireWindowsLock(file: string, holder: LockHolder): () => void {
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`Unsafe service file ${file}.`);
  let fd: number | undefined;
  for (let attempt = 0; fd === undefined; attempt++) {
    try { fd = openSync(file, constants.O_CREAT | constants.O_RDWR | EXCLUSIVE, 0o600); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EBUSY") throw error;
      const live = liveHolderOf(file);
      if ((live && attempt >= 4) || attempt >= 80) throw new LockHeldError(live ?? "unknown");
      pause(25);
    }
  }
  const content = JSON.stringify({ pid: process.pid, holder }) + "\n";
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1) throw new Error(`Unsafe service file ${file}.`);
    ftruncateSync(fd, 0); writeSync(fd, content, 0);
    writeFileSync(holderFile(file), content);
  } catch (error) { closeSync(fd); throw error; }
  const release = () => {
    process.off("exit", release);
    // The lock file stays: deleting it after the close could delete the next holder's. Its role goes first.
    try { writeFileSync(holderFile(file), ""); } catch { /* best effort; a dead PID reads as released */ }
    try { closeSync(fd); } catch { /* already closed */ }
  };
  process.once("exit", release);
  return release;
}

/** The live holder of a lock file; undefined when it is free or stale. */
export function lockHolder(file: string): string | undefined {
  if (process.platform === "win32") {
    try { closeSync(openSync(file, "r")); return undefined; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return undefined;
      // Busy with no live role beside it: another program's brief open, not a holder.
      if (code === "EBUSY") return liveHolderOf(file);
      throw error;
    }
  }
  try { return liveHolder(readFileSync(file, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

/**
 * Deletes a stale lock only while holding the claim for its inode, so no two contenders reclaim it and a
 * contender that read it earlier never removes the next owner's file.
 */
function reclaim(file: string, inode: number, stale: string, claimant: string): void {
  const claim = `${file}.${inode}.reclaim`, candidate = `${claim}-${process.pid}-${randomBytes(6).toString("hex")}`;
  writeFileSync(candidate, claimant, { mode: 0o600, flag: "wx" });
  try { linkSync(candidate, claim); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    let holder = "";
    try { holder = readFileSync(claim, "utf8"); } catch { return; }
    if (!liveHolder(holder)) throw new Error(`A crashed process left ${claim}. Check that no convoy process is running, then delete it.`);
    return;
  } finally { unlinkSync(candidate); }
  try {
    // Only this claim's holder may delete this inode; the content check also rules out a reused inode.
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (info?.ino === inode && readFileSync(file, "utf8") === stale) unlinkSync(file);
  } finally { unlinkSync(claim); }
}

/** Exclusive lock file holding the holder's PID and role; a dead holder's lock is taken over. Returns release. */
export function acquireLock(file: string, holder: LockHolder): () => void {
  if (process.platform === "win32") return acquireWindowsLock(file, holder);
  const content = JSON.stringify({ pid: process.pid, start: processStart(process.pid), holder }) + "\n";
  const temporary = (kind: string) => `${file}.${kind}-${process.pid}-${randomBytes(6).toString("hex")}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    // Linking a complete file is atomic, so readers never see a half-written holder.
    const candidate = temporary("new");
    writeFileSync(candidate, content, { mode: 0o600, flag: "wx" });
    let linked = false;
    try { linkSync(candidate, file); linked = true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    finally { unlinkSync(candidate); }
    if (linked) {
      const release = () => {
        process.off("exit", release);
        try { if (readFileSync(file, "utf8") === content) unlinkSync(file); } catch { /* already gone */ }
      };
      process.once("exit", release);
      return release;
    }
    let current: string, inode: number;
    try { inode = lstatSync(file).ino; current = readFileSync(file, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
    const live = liveHolder(current);
    if (live) throw new LockHeldError(live);
    reclaim(file, inode, current, content);
  }
  throw new LockHeldError("unknown");
}

/** The folders one connection works in, for as long as its process runs. */
export type FolderUse = { profile?: string; url: string; project_id: string; folders: string[] };

/** Says so to `foldersInUse` until the returned call, or until this process ends. Spec: docs/specs/cli-user-environments.md#folders-in-use */
export function holdFolders(use: FolderUse, home = homedir()): () => void {
  const file = leasePath(`folders-${process.pid}`, home);
  publishFile(file, JSON.stringify({ pid: process.pid, start: processStart(process.pid), holder: "connect", use }));
  const release = () => { process.off("exit", release); rmSync(file, { force: true }); };
  process.once("exit", release);
  return release;
}

/** What the connections on this computer hold now. A crashed one's record counts for nothing and is removed. */
export function foldersInUse(home = homedir()): FolderUse[] {
  const directory = dirname(leasePath("folders", home, false));
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter(name => /^folders-\d+\.lease$/.test(name)).flatMap(name => {
    const file = join(directory, name);
    let content: string;
    try { content = readFileSync(file, "utf8"); } catch { return []; /* it ended just now */ }
    if (liveHolder(content)) return [(JSON.parse(content) as { use: FolderUse }).use];
    rmSync(file, { force: true });
    return [];
  });
}

const RECORD_WAIT_MS = 10_000;

/**
 * Runs one read-change-write of a settings file, waiting out another command's, so neither loses the other's change.
 * The caller has checked the folder. Spec: docs/specs/cli-windows.md#private-records
 */
export function withRecordLock<T>(file: string, action: () => T): T {
  let release: (() => void) | undefined;
  for (const deadline = Date.now() + RECORD_WAIT_MS; !release;) if (!(release = tryRecordLock(file, deadline))) pause(25);
  try { return action(); } finally { release(); }
}

/** The same lock for a change that waits for the service in between, up to that request's own limit. Returns release. */
export async function holdRecordLock(file: string): Promise<() => void> {
  for (const deadline = Date.now() + 4 * RECORD_WAIT_MS;;) {
    const release = tryRecordLock(file, deadline);
    if (release) return release;
    await delay(25);
  }
}

function tryRecordLock(file: string, deadline: number) {
  try { return acquireLock(`${file}.lock`, "settings"); }
  catch (error) {
    if (!(error instanceof LockHeldError)) throw error;
    if (Date.now() >= deadline) throw new Error(`Another convoy command is still saving ${file}. Wait for it to finish, then retry.`);
    return undefined;
  }
}

/** Windows: writes the pipe's endpoint record whole, then checks it, so a reader never sees half of one. */
export function writePipeEndpoint(file: string, endpoint: PipeEndpoint): void {
  publishFile(file, JSON.stringify(endpoint) + "\n");
  validatePrivateFile(file);
}

/** The endpoint record, or undefined when there is none. */
export function readPipeEndpoint(file: string): PipeEndpoint | undefined {
  try {
    validatePrivateFile(file);
    return pipeEndpointSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch (error) {
    // Gone, also when a stopping service removed it between the two reads.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
