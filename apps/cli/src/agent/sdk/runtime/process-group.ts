import { promisify } from "util";
import { execFile } from "child_process";
import { randomUUID } from "crypto";
import { writeFileSync } from "fs";
import { readdir, readFile } from "fs/promises";
import path from "path";

import { ENV_THREAD_CONTEXT, ENV_THREAD_ID, ENV_WORKER_ID } from "../../../lib/constants.js";

import type { ChildProcess } from "child_process";

const execFileAsync = promisify(execFile);

export interface KillProcessGroupOptions {
  platform?: NodeJS.Platform;
  terminateGraceMs: number;
  forceKillGraceMs: number;
  killImpl?: (pid: number, signal: NodeJS.Signals) => void;
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let finished = false;

    const done = (value: boolean) => {
      if (finished) return;
      finished = true;
      resolve(value);
    };

    const timer = setTimeout(() => {
      child.removeListener("exit", onExit);
      done(false);
    }, timeoutMs);

    const onExit = () => {
      clearTimeout(timer);
      done(true);
    };

    child.once("exit", onExit);
  });
}

// taskkill and WMI are denied to a standard user over SSH. One NtQuerySystemInformation call lists each
// process's PID, parent and creation time together; each kill goes through a handle with that creation time.
// Exit 0: every process found is gone. 1: one couldn't be read, ended or waited for. 3: the root had already exited.
// Spec: docs/specs/cli-windows.md#stop
const WINDOWS_TREE_KILL = String.raw`
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class ConvoyTree {
  [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int infoClass, IntPtr info, int length, out int returned);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  const uint QUERY = 0x1000, TERMINATE = 0x0001, SYNCHRONIZE = 0x00100000;
  // PID -> { parent PID, creation time }, all from one call, so a row never mixes two processes.
  static Dictionary<long, long[]> Snapshot() {
    int pidOffset = 56 + (IntPtr.Size == 8 ? 24 : 12);
    for (int length = 1 << 20; ; ) {
      IntPtr buffer = Marshal.AllocHGlobal(length);
      try {
        int returned;
        int status = NtQuerySystemInformation(5, buffer, length, out returned);
        if (status == unchecked((int)0xC0000004)) { length = Math.Max(length * 2, returned + 65536); continue; }
        if (status != 0) return null;
        var rows = new Dictionary<long, long[]>();
        for (int offset = 0; ; ) {
          IntPtr entry = buffer + offset;
          rows[Marshal.ReadIntPtr(entry, pidOffset).ToInt64()] = new long[] { Marshal.ReadIntPtr(entry, pidOffset + IntPtr.Size).ToInt64(), Marshal.ReadInt64(entry, 32) };
          int next = Marshal.ReadInt32(entry, 0);
          if (next == 0) return rows;
          offset += next;
        }
      } finally { Marshal.FreeHGlobal(buffer); }
    }
  }
  public static int Kill(long root, long requestedAt) {
    var tree = new Dictionary<long, long>();
    var ended = new HashSet<long>();
    var handles = new List<IntPtr>();
    // PIDs we hold a handle to: Windows never reuses a PID while a handle is open.
    var pinned = new HashSet<long>();
    bool complete = true;
    for (int pass = 0; pass < 5; pass++) {
      var rows = Snapshot();
      if (rows == null) { complete = false; break; }
      if (pass == 0) {
        long[] own;
        if (!rows.TryGetValue(root, out own)) return 3;
        // Created after the request: the run's process is gone and its PID belongs to a newer one.
        if (own[1] > requestedAt) return 0;
        tree[root] = own[1];
      }
      for (bool grew = true; grew; ) {
        grew = false;
        foreach (var row in rows) {
          long parentCreated; long[] parent;
          if (tree.ContainsKey(row.Key) || ended.Contains(row.Key) || !tree.TryGetValue(row.Value[0], out parentCreated)) continue;
          // The parent PID now names a newer process, or the "child" predates its parent: not ours.
          if (rows.TryGetValue(row.Value[0], out parent) ? parent[1] != parentCreated : !pinned.Contains(row.Value[0])) continue;
          if (row.Value[1] >= parentCreated) { tree[row.Key] = row.Value[1]; grew = true; }
        }
      }
      int fresh = 0;
      foreach (var process in new List<KeyValuePair<long, long>>(tree)) {
        if (!ended.Add(process.Key)) continue;
        fresh++;
        IntPtr handle = OpenProcess(QUERY | TERMINATE | SYNCHRONIZE, false, (uint)process.Key);
        // Unpinned, it can't vouch for children in a later pass: its PID may be reused.
        if (handle == IntPtr.Zero) { if (Marshal.GetLastWin32Error() != 87) complete = false; tree.Remove(process.Key); continue; } // 87: gone
        long created, exited, kernel, user;
        if (!GetProcessTimes(handle, out created, out exited, out kernel, out user)) { complete = false; CloseHandle(handle); tree.Remove(process.Key); continue; }
        if (created != process.Value) { CloseHandle(handle); tree.Remove(process.Key); continue; } // a newer process took the PID
        TerminateProcess(handle, 1);
        handles.Add(handle);
        pinned.Add(process.Key);
      }
      if (fresh == 0) break;
    }
    // TerminateProcess returns before the process is gone: wait for each, against one deadline.
    int deadline = Environment.TickCount + 10000;
    foreach (IntPtr handle in handles) {
      if (WaitForSingleObject(handle, (uint)Math.Max(0, deadline - Environment.TickCount)) != 0) complete = false;
      CloseHandle(handle);
    }
    return complete ? 0 : 1;
  }
}`;

const WINDOWS_TREE_KILL_EXITS: Record<string, string> = { 1: "a process could not be read, ended or waited for" };

/** Unix ms as a Windows FILETIME (100 ns since 1601), exactly. */
const fileTime = (ms: number) => ((BigInt(ms) + 11_644_473_600_000n) * 10_000n).toString();

/**
 * Terminates `pid` and its descendants and waits until they are gone, unless `pid` now names a process newer
 * than `requestedAt`. Rejects when one may survive.
 * ponytail: compiles the helper on every call, ~2 s at each Codex run end and Stop; compile once per bridge if that cost matters.
 */
export async function killWindowsTree(pid: number, requestedAt: number): Promise<void> {
  await runPowerShell(`Add-Type -TypeDefinition @'\n${WINDOWS_TREE_KILL}\n'@\nexit [ConvoyTree]::Kill(${pid}, ${fileTime(requestedAt)})`);
}

/**
 * Runs a fixed `script` in Windows PowerShell 5.1, found by absolute path, with `input` as its stdin; resolves stdout.
 * Rejects with execFile's error (`code`, `killed`). Data goes on stdin, never into the script.
 */
export function runPowerShell(script: string, input = ""): Promise<string> {
  const powershell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // A pwsh 7 parent's module path makes 5.1 load 7's modules, and Get-Acl fails; 5.1 rebuilds its default.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== "psmodulepath"));
  return new Promise((resolve, reject) => {
    const child = execFile(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { timeout: 30_000, windowsHide: true, env }, (error, stdout) => (error ? reject(error) : resolve(String(stdout))));
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

const hasExited = (child: ChildProcess) => (child.exitCode ?? null) !== null || (child.signalCode ?? null) !== null;

/**
 * Signals `child` and its descendants: the POSIX process group, or on Windows, where any signal terminates, the whole tree.
 * An exited child's own PID is never signalled (it may be someone else's now); its POSIX group still is.
 */
export async function signalProcessTree(child: ChildProcess, signal: NodeJS.Signals, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (!child.pid) return;
  if (platform !== "win32") {
    sendPosixGroupSignal(child, signal, process.kill);
    return;
  }
  if (hasExited(child)) return;
  await killWindowsTree(child.pid, Date.now()).catch((error: { code?: unknown; killed?: boolean }) => {
    // 3: the root ended on its own while the helper compiled; what it left behind is the documented ceiling.
    if (error.code === 3) return;
    const reason = error.killed ? "the helper timed out" : WINDOWS_TREE_KILL_EXITS[String(error.code)] ?? `the helper failed (${String(error.code)})`;
    console.warn(`[Stop] Process ${child.pid} or one of its children may still run: ${reason}.`);
    if (!hasExited(child)) child.kill(signal);
  });
}

function sendPosixGroupSignal(
  child: ChildProcess,
  signal: NodeJS.Signals,
  killImpl: (pid: number, signal: NodeJS.Signals) => void
): void {
  if (!child.pid) return;

  try {
    killImpl(-child.pid, signal);
    return;
  } catch {
    // fall through
  }

  if (hasExited(child)) return;
  try {
    child.kill(signal);
  } catch {
    // ignore
  }
}

export async function killProcessGroup(
  child: ChildProcess,
  options: KillProcessGroupOptions
): Promise<void> {
  if (!child.pid) return;

  const platform = options.platform ?? process.platform;
  const killImpl = options.killImpl ?? process.kill;

  if (platform === "win32") {
    await signalProcessTree(child, "SIGKILL", platform);
    // The helper waited for the tree; only a root it could not end is still running.
    if (!hasExited(child) && !await waitForExit(child, options.forceKillGraceMs)) console.warn(`[Stop] Process ${child.pid} did not exit after its tree was killed.`);
    return;
  }

  if (hasExited(child)) {
    // The leader is gone but its group may not be.
    sendPosixGroupSignal(child, "SIGKILL", killImpl);
    return;
  }
  sendPosixGroupSignal(child, "SIGTERM", killImpl);
  const exited = await waitForExit(child, options.terminateGraceMs);
  if (exited) {
    // The parent is gone; sweep descendants that ignored TERM.
    sendPosixGroupSignal(child, "SIGKILL", killImpl);
    return;
  }

  sendPosixGroupSignal(child, "SIGKILL", killImpl);
  await waitForExit(child, options.forceKillGraceMs).catch(() => undefined);
}

/** Tags every process this worker spawns, so a sweep never reaches another worker's run of the same thread. */
const workerId = randomUUID();

/** SIGKILLs every process this worker started, except itself, whose environment tags it with one of these threads. Spec: docs/specs/cli-sdk-integration.md#stop-and-process-cleanup */
export async function killThreadProcesses(threadIds: Iterable<string>, platform: NodeJS.Platform = process.platform): Promise<void> {
  const tags = new Set([...threadIds].map((id) => `${ENV_THREAD_ID}=${id}`));
  if (tags.size === 0) return;
  const owner = `${ENV_WORKER_ID}=${workerId}`;
  const envs = platform === "linux" ? await readLinuxEnvs() : platform === "darwin" ? await readDarwinEnvs() : new Map<number, string[]>();
  for (const [pid, env] of envs) {
    if (pid === process.pid || !env.includes(owner) || !env.some((pair) => tags.has(pair))) continue;
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
}

async function readLinuxEnvs(): Promise<Map<number, string[]>> {
  const entries = await readdir("/proc").catch(() => []);
  const envs = await Promise.all(entries.filter((entry) => /^\d+$/.test(entry)).map(async (entry) =>
    [Number(entry), (await readFile(`/proc/${entry}/environ`, "utf8").catch(() => "")).split("\0")] as const));
  return new Map(envs);
}

async function readDarwinEnvs(): Promise<Map<number, string[]>> {
  // -x includes processes without a terminal, which every setsid daemon is.
  const ps = (flags: string) => execFileAsync("ps", [flags, "-o", "pid=,command="], { maxBuffer: 64 * 1024 * 1024 })
    .then(({ stdout }) => stdout, () => "");
  const [argv, withEnv] = await Promise.all([ps("-xww"), ps("-xEww")]);
  return parseDarwinPsEnvs(argv, withEnv);
}

/** `ps -E` appends the environment to the command line; the plain listing tells where argv ends. */
export function parseDarwinPsEnvs(argv: string, withEnv: string): Map<number, string[]> {
  const parse = (output: string) => new Map(output.split("\n").flatMap((line) => {
    const match = /^\s*(\d+) (.*)$/.exec(line);
    return match ? [[Number(match[1]), match[2]] as const] : [];
  }));
  const commands = parse(argv);
  const envs = new Map<number, string[]>();
  for (const [pid, line] of parse(withEnv)) {
    const command = commands.get(pid);
    if (command !== undefined && line.startsWith(`${command} `)) envs.set(pid, line.slice(command.length + 1).split(" ").filter(Boolean));
  }
  return envs;
}

/** Worker start: tags the environment every runtime and tool inherits, drops a parent run's thread context, and on Linux makes the OOM killer pick them before the service or sshd. */
export function prepareWorkerProcess(platform: NodeJS.Platform = process.platform): void {
  process.env[ENV_WORKER_ID] = workerId;
  // A worker started inside a thread must not hand that run's attribution to its own runs.
  delete process.env[ENV_THREAD_CONTEXT];
  if (platform !== "linux") return;
  try {
    writeFileSync("/proc/self/oom_score_adj", "300");
  } catch {
    // best effort
  }
}
