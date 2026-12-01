import { promisify } from "util";
import { execFile } from "child_process";
import { randomUUID } from "crypto";
import { writeFileSync } from "fs";
import { readdir, readFile } from "fs/promises";

import { ENV_THREAD_CONTEXT, ENV_THREAD_ID, ENV_WORKER_ID } from "../../../lib/constants.js";

import type { ChildProcess } from "child_process";

const execFileAsync = promisify(execFile);

export interface KillProcessGroupOptions {
  platform?: NodeJS.Platform;
  terminateGraceMs: number;
  forceKillGraceMs: number;
  killImpl?: (pid: number, signal: NodeJS.Signals) => void;
  taskkillImpl?: (pid: number, force: boolean) => Promise<void>;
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

async function defaultTaskkill(pid: number, force: boolean): Promise<void> {
  const args = ["/PID", String(pid), "/T"];
  if (force) args.push("/F");
  await execFileAsync("taskkill", args);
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
  const taskkillImpl = options.taskkillImpl ?? defaultTaskkill;

  if (platform === "win32") {
    await taskkillImpl(child.pid, false).catch(() => undefined);
    const exited = await waitForExit(child, options.terminateGraceMs);
    if (exited) return;
    await taskkillImpl(child.pid, true).catch(() => undefined);
    await waitForExit(child, options.forceKillGraceMs).catch(() => undefined);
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
