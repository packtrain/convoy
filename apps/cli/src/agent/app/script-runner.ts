import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { GitCommandError, runGit } from "../../lib/git/exec.js";
import { killProcessGroup } from "../sdk/runtime/process-group.js";
import { ENV_THREAD_CONTEXT } from "../../lib/constants.js";
import {
  RunnerExecutionError,
  type CliRuntimeRunner,
  type ContentChunk,
  type RunnerExecutionOptions,
  type RunnerExecutionResult,
  type ScriptResult,
} from "../runtimes/contracts.js";

/** Runtime-agnostic transcript chunk for script output; the web renders it as text. */
export const SCRIPT_OUTPUT_CHUNK_TYPE = "convoy_script_output";
/** Mirrors `SCRIPT_OUTPUT_TAIL_MAX_CHARS` server-side, which clamps again on write. */
export const SCRIPT_OUTPUT_TAIL_MAX_CHARS = 8_000;

const TERMINATE_GRACE_MS = 5_000;
const FORCE_KILL_GRACE_MS = 2_000;
// After `exit`, how long to wait for stdio to close before giving up on a
// grandchild that still holds the pipe.
const EXIT_DRAIN_GRACE_MS = 2_000;

export const GIT_BASH_MISSING =
  "Scripts run in Git Bash on Windows, and the Git on PATH has none (MinGit has no Bash). " +
  "Install Git for Windows from https://git-scm.com/download/win, make its git the first on PATH, then restart convoy connect in a new terminal.";

export interface ScriptRunnerOptions {
  spawnImpl?: (script: string, cwd: string, env?: Record<string, string>) => ChildProcess;
}

interface SpawnedScript {
  child: ChildProcess;
  /** Windows: kills the run's MSYS processes, which have no live Windows parent once a command execs. */
  killMsys?: () => Promise<void>;
  /** The one kill of this run; abort, timeout and shutdown all share it. */
  cleanup?: Promise<void>;
}

/** Tags every process of one Windows script run, so Stop finds them in MSYS's /proc. */
const SCRIPT_RUN_ENV = "CONVOY_SCRIPT_RUN";
// Kills every MSYS process carrying "$1", in up to five passes; exits 1 if one survives.
// Builtins except `sleep`: each MSYS spawn costs ~100 ms. Spec: docs/specs/cli-windows.md#scripts
const KILL_TAGGED = [
  "for pass in 1 2 3 4 5; do found=",
  "  for p in /proc/[0-9]*; do while IFS= read -r -d '' kv; do [ \"$kv\" = \"$1\" ] && { found=1; kill -9 \"${p#/proc/}\"; break; }; done < \"$p/environ\"; done 2>/dev/null",
  "  [ -z \"$found\" ] && exit 0; sleep 0.2",
  "done; exit 1",
].join("\n");

/**
 * Git for Windows' `bin\bash.exe`, three folders above `git --exec-path` (`<root>\ucrt64\libexec\git-core`); null without one.
 * Never PATH's `bash`, which may be WSL's launcher. Spec: docs/specs/cli-windows.md#scripts
 */
export async function findGitBash(cwd: string): Promise<string | null> {
  const execPath = await runGit(cwd, ["--exec-path"]).then(({ stdout }) => stdout.trim(), (error: unknown) => {
    // Only a missing git means "install Git"; a vanished folder or a timeout is its own error.
    if (error instanceof GitCommandError && error.message.includes("ENOENT") && existsSync(cwd)) return "";
    throw error;
  });
  if (!execPath) return null;
  const bash = path.resolve(execPath, "..", "..", "..", "bin", "bash.exe");
  return existsSync(bash) ? bash : null;
}

async function resolveBash(cwd: string): Promise<string> {
  if (process.platform !== "win32") return "bash";
  const bash = await findGitBash(cwd).catch((error: unknown) => {
    throw new RunnerExecutionError(`Script could not start: ${error instanceof Error ? error.message : String(error)}`, { launchFailed: true });
  });
  if (!bash) throw new RunnerExecutionError(GIT_BASH_MISSING);
  return bash;
}

/** Synchronous, so the caller attaches its listeners before a spawn error can be emitted. */
function spawnScript(bash: string, script: string, cwd: string, env?: Record<string, string>): SpawnedScript {
  // The API key must never reach the script, nor the shell that cleans up after it: both take this one environment.
  const keyless = { ...process.env, CONVOY_API_KEY: undefined };
  const scriptEnv = { ...keyless, ...env };
  if (process.platform !== "win32") {
    // Its own process group, so a timeout or Stop takes the script's children too.
    return { child: spawn(bash, ["-c", script], { cwd, env: scriptEnv, stdio: ["ignore", "pipe", "pipe"], detached: true }) };
  }
  const runId = randomUUID();
  // A script saved from a CRLF checkout would otherwise fail on every `\r`.
  const child = spawn(bash, ["-c", script.replace(/\r\n/g, "\n")], {
    cwd, env: { ...scriptEnv, [SCRIPT_RUN_ENV]: runId }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  // -p: no BASH_ENV file and no functions imported from the environment, which could redefine `kill` or `read`.
  const killMsys = () => new Promise<void>((resolve) => {
    execFile(bash, ["-p", "-c", KILL_TAGGED, "kill", `${SCRIPT_RUN_ENV}=${runId}`], { env: keyless, windowsHide: true, timeout: 15_000 }, (error) => {
      if (error) console.warn(`[Stop] Some of the script's processes may still run: ${error.code === 1 ? "one survived five kills" : error.message}`);
      resolve();
    });
  });
  return { child, killMsys };
}

function formatSeconds(ms: number): string {
  const seconds = ms / 1000;
  return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
}

/** Keep the last `max` chars, never starting on the low half of a surrogate pair. */
export function appendTail(tail: string, data: string, max = SCRIPT_OUTPUT_TAIL_MAX_CHARS): string {
  const joined = tail + data;
  if (joined.length <= max) {
    return joined;
  }
  let start = joined.length - max;
  const code = joined.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff) {
    start += 1;
  }
  return joined.slice(start);
}

/**
 * Runs a Workflow Bash step's or worktree setup script (OS-1886) in place of an agent runtime:
 * `bash -c` (Git Bash on Windows) in the run's working directory, stdout/stderr streamed as
 * transcript chunks, killed at the step's timeout or on Stop. Never touches
 * the thread's agent session — the run engine decides what the agent hears.
 */
export function createScriptRunner(options: ScriptRunnerOptions = {}): CliRuntimeRunner {
  const { spawnImpl } = options;
  let active: SpawnedScript | null = null;
  /** Resolves when the last script's process is gone, also after the kill gave up on it. */
  let exited: Promise<unknown> | undefined;
  // Latched for the runner's life: a Stop before the first read or during the Git Bash lookup means the script never starts.
  let stopped = false;

  // The tree first, while its native parents still link their children; then MSYS's orphans.
  const kill = (spawned: SpawnedScript) => {
    spawned.cleanup ??= killProcessGroup(spawned.child, { terminateGraceMs: TERMINATE_GRACE_MS, forceKillGraceMs: FORCE_KILL_GRACE_MS })
      .then(() => spawned.killMsys?.())
      .catch(() => undefined);
    return spawned.cleanup;
  };

  return {
    async *execute(
      workingDirectory: string,
      _prompt: string,
      runOptions: RunnerExecutionOptions
    ): AsyncGenerator<ContentChunk, RunnerExecutionResult, unknown> {
      const request = runOptions.scriptRequest;
      if (!request) {
        throw new RunnerExecutionError("Script runner needs a script request");
      }

      const queue: { stream: Readable; data: string }[] = [];
      let wake: (() => void) | null = null;
      let exit: { code: number | null; signal: NodeJS.Signals | null } | null = null;
      let closed = false;
      let drainTimer: NodeJS.Timeout | undefined;
      let spawnError: Error | null = null;
      let timedOut = false;
      let outputTail = "";
      const notify = () => {
        wake?.();
        wake = null;
      };
      const pump = (stream: Readable | null) => {
        if (!stream) return;
        stream.setEncoding("utf8");
        const receive = (data: string) => {
          stream.pause();
          queue.push({ stream, data });
          notify();
        };
        stream.on("data", receive);
        return () => {
          stream.off("data", receive);
          stream.destroy();
        };
      };

      // The run's context: a Space's git credential helper and `convoy` need it (docs/specs/cli-team-environments.md#git-in-a-space).
      const env = { ...request.env, ...(runOptions.threadContext && { [ENV_THREAD_CONTEXT]: runOptions.threadContext }) };
      const notStarted = () => new RunnerExecutionError("Stopped before the script started");
      if (stopped) throw notStarted();
      // A Stop during a failed lookup still reads as the Stop.
      const bash = spawnImpl ? "" : await resolveBash(workingDirectory).catch((error: unknown) => {
        throw stopped ? notStarted() : error;
      });
      if (stopped) throw notStarted();
      const spawned = spawnImpl
        ? { child: spawnImpl(request.script, workingDirectory, env) }
        : spawnScript(bash, request.script, workingDirectory, env);
      const { child } = spawned;
      active = spawned;
      const closeOutput = pump(child.stdout);
      const closeError = pump(child.stderr);
      child.on("error", (error) => {
        // With a PID this is a failed signal, and the process lives on.
        if (child.pid !== undefined) return;
        spawnError = error;
        notify();
      });
      exited = new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        child.on("error", () => { if (child.pid === undefined) resolve(); });
      });
      // `exit` can fire while stdout/stderr still hold data; `close` means drained.
      child.on("exit", (code, signal) => {
        exit = { code, signal };
        drainTimer = setTimeout(() => {
          closed = true;
          notify();
        }, EXIT_DRAIN_GRACE_MS);
      });
      child.on("close", () => {
        closed = true;
        notify();
      });
      const timer = setTimeout(() => {
        timedOut = true;
        void kill(spawned);
      }, request.timeoutMs);

      try {
        while (true) {
          while (queue.length > 0) {
            const { stream, data } = queue.shift()!;
            outputTail = appendTail(outputTail, data);
            yield { type: SCRIPT_OUTPUT_CHUNK_TYPE, data };
            stream.resume();
          }
          if ((exit && closed) || spawnError) {
            break;
          }
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
        if (spawnError) {
          throw new RunnerExecutionError(`Script could not start: ${(spawnError as Error).message}`, { launchFailed: true });
        }
        const ended = exit!;
        const exitCode = ended.code ?? 128 + (ended.signal ? os.constants.signals[ended.signal] ?? 0 : 0);
        const message = timedOut ? `Timed out after ${formatSeconds(request.timeoutMs)}` : `Exited with code ${exitCode}`;
        yield { type: "convoy_notice", data: JSON.stringify({ code: "script-exit", title: "Script", message }) };
        const scriptResult: ScriptResult = { exitCode, timedOut, outputTail };
        return { scriptResult };
      } finally {
        clearTimeout(timer);
        if (!closed && !spawnError) await kill(spawned);
        closeOutput?.();
        closeError?.();
        // The run ends only once its kill has finished, so a stopped script leaves nothing holding its folder.
        await spawned.cleanup;
        clearTimeout(drainTimer);
        active = null;
      }
    },
    abort(): void {
      stopped = true;
      if (active) {
        void kill(active);
      }
    },
    async shutdown(): Promise<void> {
      this.abort();
      await active?.cleanup;
      await exited;
    },
  };
}
