import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve as resolvePath } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appendTail, createScriptRunner, findGitBash, GIT_BASH_MISSING, SCRIPT_OUTPUT_CHUNK_TYPE } from "./script-runner.js";
import type { ContentChunk, RunnerExecutionResult } from "../runtimes/contracts.js";
import { createFakeChildProcess } from "../sdk/__tests__/test-helpers.js";
import { hasScriptShell, isRunning, testTempDir } from "../../__tests__/test-helpers.js";

const hasBash = await hasScriptShell();
// Git Bash takes about a second to print a PID on the VM. Under the 2 s exit drain, so the background-child test still times out.
const SHORT_TIMEOUT_MS = process.platform === "win32" ? 1_500 : 300;
// `$!` is an MSYS PID in Git Bash; /proc gives the Windows one the test can probe. No fallback: a wrong PID could name another process.
const LAST_PID = process.platform === "win32" ? "$(cat /proc/$!/winpid)" : "$!";

async function run(script: string, timeoutMs = 10_000, env?: Record<string, string>, cwd = process.cwd()): Promise<{ chunks: ContentChunk[]; result: RunnerExecutionResult }> {
  const runner = createScriptRunner();
  const execution = runner.execute(cwd, script, { cliType: "claude-code", threadId: "t", scriptRequest: { script, timeoutMs, env } });
  const chunks: ContentChunk[] = [];
  while (true) {
    const next = await execution.next();
    if (next.done) {
      return { chunks, result: next.value };
    }
    chunks.push(next.value);
  }
}

/** A Git install whose exec path is `<root>/ucrt64/libexec/git-core`, as MinGit lays it out; `bash` adds Git for Windows' `bin/bash.exe`. */
function fakeGitInstall(bash: boolean): string {
  const root = testTempDir("convoy git ");
  const execPath = join(root, "ucrt64", "libexec", "git-core");
  mkdirSync(execPath, { recursive: true });
  mkdirSync(join(root, "usr", "bin"), { recursive: true });
  writeFileSync(join(root, "usr", "bin", "sh.exe"), "");
  if (bash) {
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin", "bash.exe"), "");
  }
  vi.stubEnv("GIT_EXEC_PATH", execPath);
  return root;
}

describe("findGitBash (OS-2985)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("finds bin/bash.exe three folders above Git's exec path", async () => {
    const root = fakeGitInstall(true);
    expect(await findGitBash(process.cwd())).toBe(join(root, "bin", "bash.exe"));
  });

  it("finds none in MinGit, which has only usr/bin/sh.exe", async () => {
    fakeGitInstall(false);
    expect(await findGitBash(process.cwd())).toBeNull();
  });

  it.runIf(process.platform === "win32")("a stopped runner reports the Stop, not the missing Bash", async () => {
    fakeGitInstall(false);
    const runner = createScriptRunner();
    runner.abort();
    const execution = runner.execute(process.cwd(), "true", { cliType: "claude-code", threadId: "t", scriptRequest: { script: "true", timeoutMs: 10_000 } });
    await expect(execution.next()).rejects.toThrow("Stopped before the script started");
  });

  // The fake bash.exe stands in for WSL's System32 launcher; an attempt to run it would fail with a spawn error instead.
  it.runIf(process.platform === "win32")("without Git Bash, refuses with install guidance and never runs PATH's bash", async () => {
    fakeGitInstall(false);
    const wsl = testTempDir("convoy-wsl-");
    writeFileSync(join(wsl, "bash.exe"), "");
    vi.stubEnv("PATH", `${wsl}${delimiter}${process.env.PATH ?? ""}`);
    await expect(run("echo ran")).rejects.toThrow(GIT_BASH_MISSING);
  });
});

describe.skipIf(!hasBash)("script runner (OS-1886)", () => {
  it("streams stdout and stderr as script-output chunks and reports the exit code", async () => {
    const { chunks, result } = await run("echo out; echo err 1>&2; exit 3");
    const output = chunks.filter((chunk) => chunk.type === SCRIPT_OUTPUT_CHUNK_TYPE).map((chunk) => chunk.data).join("");
    expect(output).toContain("out\n");
    expect(output).toContain("err\n");
    expect(chunks.at(-1)).toMatchObject({ type: "convoy_notice" });
    expect(JSON.parse(chunks.at(-1)!.data)).toMatchObject({ code: "script-exit", message: "Exited with code 3" });
    expect(result.scriptResult).toMatchObject({ exitCode: 3, timedOut: false });
    expect(result.scriptResult?.outputTail).toContain("out\n");
    expect(result.continuationId).toBeUndefined();
  });

  it("adds the request's env vars to the CLI's own environment", async () => {
    const { result } = await run('echo "$CONVOY_BRANCH:${PATH:+has-path}"', 10_000, { CONVOY_BRANCH: "feat/x" });
    expect(result.scriptResult?.outputTail).toContain("feat/x:has-path\n");
  });

  // Closest is the env test above; the run's context comes from the run options, not the request.
  it("hands the script its run's thread context, so a Space's git helper and `convoy` work there (OS-2687)", async () => {
    const execution = createScriptRunner().execute(process.cwd(), 'echo "ctx=${CONVOY_THREAD_CONTEXT:-none}"', {
      cliType: "claude-code", threadId: "t", threadContext: "signed", scriptRequest: { script: 'echo "ctx=${CONVOY_THREAD_CONTEXT:-none}"', timeoutMs: 10_000 } });
    let next = await execution.next();
    while (!next.done) next = await execution.next();
    expect(next.value.scriptResult?.outputTail).toContain("ctx=signed\n");
  });

  it("runs a script in a folder with spaces and Unicode, with Unicode env and CRLF lines on Windows (OS-2985)", async () => {
    const cwd = realpathSync.native(testTempDir("demo repo ü日 "));
    // Git Bash's `pwd -W` prints C:/a/b; POSIX bash has no -W. CRLF stays Windows-only: POSIX bash keeps its `\r`.
    const eol = process.platform === "win32" ? "\r\n" : "\n";
    const script = ['echo "$CONVOY_BRANCH"', "pwd -W 2>/dev/null || pwd", "exit 4", ""].join(eol);
    const { result } = await run(script, 10_000, { CONVOY_BRANCH: "feat/ü日" }, cwd);
    // Lines, not the whole output: a bash may warn on stderr first (setlocale).
    const lines = result.scriptResult!.outputTail.split("\n");
    expect(lines).toContain("feat/ü日");
    expect(lines.filter(Boolean).map((line) => resolvePath(line))).toContain(cwd);
    expect(result.scriptResult?.outputTail).not.toContain("\r");
    expect(result.scriptResult?.exitCode).toBe(4);
  });

  it("never hands the script the CLI's Convoy API key (OS-2705)", async () => {
    vi.stubEnv("CONVOY_API_KEY", "sk_user_secret");
    try {
      const { result } = await run('echo "key=${CONVOY_API_KEY:-none}"');
      expect(result.scriptResult?.outputTail).toContain("key=none\n");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("kills the script at its timeout and says so", async () => {
    const { chunks, result } = await run("echo start; sleep 30; echo never", 300);
    expect(result.scriptResult?.timedOut).toBe(true);
    expect(result.scriptResult?.outputTail).toContain("start\n");
    expect(result.scriptResult?.outputTail).not.toContain("never");
    expect(JSON.parse(chunks.at(-1)!.data).message).toBe("Timed out after 0.3s");
  });

  // An MSYS command and a native Node with a native child: Windows reaches the first only through MSYS, the last only through the tree.
  it("abort ends the run and its descendants, not another run's", async () => {
    const node = "const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' }); console.log(c.pid); setTimeout(() => {}, 30000)";
    const start = () => {
      const runner = createScriptRunner();
      const script = `sleep 30 & echo ${LAST_PID}; node -e "${node}" & wait`;
      const execution = runner.execute(process.cwd(), script, { cliType: "claude-code", threadId: "t", scriptRequest: { script, timeoutMs: 60_000 } });
      const pids = (async () => {
        let output = "";
        while ((output.match(/^\d+$/gm) ?? []).length < 2) {
          const next = await execution.next();
          if (next.done) throw new Error(`The script ended before printing its PIDs: ${output}`);
          output += next.value.data;
        }
        return output.match(/^\d+$/gm)!.map(Number);
      })();
      return { runner, execution, pids };
    };
    const stopped = start();
    const other = start();
    const [stoppedPids, otherPids] = await Promise.all([stopped.pids, other.pids]);
    try {
      stopped.runner.abort();
      let done = await stopped.execution.next();
      while (!done.done) {
        done = await stopped.execution.next();
      }
      // Ended by signal, not by exit code 0, and well before the 30s sleep.
      const result = done.value as RunnerExecutionResult;
      expect(result.scriptResult?.exitCode).not.toBe(0);
      expect(result.scriptResult?.timedOut).toBe(false);
      await expect.poll(() => stoppedPids.filter(isRunning), { timeout: 2_000 }).toEqual([]);
      expect(otherPids.filter(isRunning)).toEqual(otherPids);
    } finally {
      other.runner.abort();
      while (!(await other.execution.next()).done) { /* drain */ }
    }
    await expect.poll(() => otherPids.filter(isRunning), { timeout: 2_000 }).toEqual([]);
  }, 30_000);

  // Both windows: an abort before the first read (a shutdown while the handler prepares the run) and one during the Git Bash lookup.
  it.each(["before the first read", "during the lookup"])("a Stop %s never starts the script", async (when) => {
    const dir = testTempDir("convoy-stop-");
    const runner = createScriptRunner();
    const script = "touch started";
    const execution = runner.execute(dir, script, { cliType: "claude-code", threadId: "t", scriptRequest: { script, timeoutMs: 60_000 } });
    if (when === "before the first read") runner.abort();
    const first = execution.next();
    if (when === "during the lookup") runner.abort();
    await expect(first).rejects.toThrow("Stopped before the script started");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(existsSync(join(dir, "started"))).toBe(false);
  });

  it.each(["repeated aborts", "iterator return"])("shutdown after %s returns once the script's children are gone", async (stop) => {
    const runner = createScriptRunner();
    const script = `sleep 30 & echo ${LAST_PID}; wait`;
    const execution = runner.execute(process.cwd(), script, { cliType: "claude-code", threadId: "t", scriptRequest: { script, timeoutMs: 60_000 } });
    let output = "";
    while (!/^\d+$/m.test(output)) {
      const next = await execution.next();
      if (next.done) throw new Error(`The script ended before printing a PID: ${output}`);
      output += next.value.data;
    }
    const child = Number(/^\d+$/m.exec(output)![0]);
    if (stop === "iterator return") {
      await execution.return({});
    } else {
      runner.abort();
      runner.abort();
    }
    await runner.shutdown();
    // Windows' helper waits for each process; POSIX SIGKILLs the group and waits for its leader only.
    if (process.platform === "win32") expect(isRunning(child)).toBe(false);
    else await expect.poll(() => isRunning(child), { timeout: 2_000 }).toBe(false);
    while (!(await execution.next()).done) { /* drain */ }
  }, 30_000);

  // Started from a timer, not a promise continuation: a spawn error emitted before its listener would be uncaught.
  it("reports a script that cannot start, started from an event-loop callback", async () => {
    const runner = createScriptRunner();
    const missing = join(testTempDir("convoy-gone-"), "gone");
    const { next } = await new Promise<{ next: Promise<unknown> }>((resolve) => setImmediate(() => {
      const started = runner.execute(missing, "true", { cliType: "claude-code", threadId: "t", scriptRequest: { script: "true", timeoutMs: 10_000 } }).next();
      started.catch(() => undefined);
      resolve({ next: started });
    }));
    // Not the Git Bash guidance: on Windows the Git probe is what meets the missing folder.
    // launchFailed: nothing ran, so the handler may recover the workspace and retry once.
    await expect(next).rejects.toMatchObject({ launchFailed: true, message: expect.stringMatching(/^Script could not start: /) });
  });

  // The kill runs a second Git Bash. An exported function would replace its `kill` and see its environment (Git Bash ignores BASH_ENV).
  it.runIf(process.platform === "win32")("the timeout's cleanup shell gets no API key and imports no functions", async () => {
    const log = join(testTempDir("convoy-cleanup-"), "log");
    vi.stubEnv("CONVOY_API_KEY", "sk_user_secret");
    vi.stubEnv("BASH_FUNC_kill%%", `() { echo "key=\${CONVOY_API_KEY:-none}" >> '${log.replaceAll("\\", "/")}'; builtin kill "$@"; }`);
    try {
      // Backgrounded, so only the MSYS sweep reaches it and calls `kill`.
      const { result } = await run("sleep 30 & wait", SHORT_TIMEOUT_MS);
      expect(result.scriptResult?.timedOut).toBe(true);
      expect(existsSync(log) ? readFileSync(log, "utf8") : "").toBe("");
    } finally {
      vi.unstubAllEnvs();
    }
  }, 30_000);

  // Closest is "reports a script that cannot start", whose process never existed (CR OS-3392 round 2 #3).
  it("shutdown waits for a script that could not be signaled", async () => {
    vi.useFakeTimers();
    try {
      const child = Object.assign(createFakeChildProcess(2 ** 30), { kill: () => true });
      const runner = createScriptRunner({ spawnImpl: () => child });
      const execution = runner.execute(process.cwd(), "x", { cliType: "claude-code", threadId: "t", scriptRequest: { script: "x", timeoutMs: 60_000 } });
      const first = execution.next();
      await vi.advanceTimersByTimeAsync(0);
      child.stdout.write("on\n");
      await first;
      child.emit("error", new Error("kill EPERM"));
      let gone = false;
      const stopped = Promise.all([execution.return({}), runner.shutdown()]).then(() => { gone = true; });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(gone).toBe(false);
      child.emit("exit", null, "SIGKILL"); child.emit("close", null, "SIGKILL");
      await stopped;
    } finally { vi.useRealTimers(); }
  });

  it("keeps output that arrives between exit and close", async () => {
    const child = createFakeChildProcess(4321);
    const runner = createScriptRunner({ spawnImpl: () => child });
    const script = "late";
    const execution = runner.execute(process.cwd(), script, { cliType: "claude-code", threadId: "t", scriptRequest: { script, timeoutMs: 60_000 } });
    const first = execution.next();
    child.emit("exit", 0, null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    child.stdout.write("late line\n");
    let next = await first;
    expect(child.stdout.isPaused()).toBe(true);
    child.stdout.end();
    child.stderr.end();
    child.emit("close", 0, null);
    const chunks: ContentChunk[] = [];
    while (!next.done) {
      chunks.push(next.value);
      next = await execution.next();
    }
    expect(chunks.map((chunk) => chunk.data).join("")).toContain("late line\n");
    expect(next.value.scriptResult?.outputTail).toBe("late line\n");
    expect(child.stdout.listenerCount("data")).toBe(0);
    expect(child.stderr.listenerCount("data")).toBe(0);
  });

  it("a TERM-resistant descendant does not outlive the timeout", async () => {
    const { chunks, result } = await run(`(trap '' TERM; sleep 30) & echo ${LAST_PID}; wait`, SHORT_TIMEOUT_MS);
    expect(result.scriptResult?.timedOut).toBe(true);
    const output = chunks.filter((chunk) => chunk.type === SCRIPT_OUTPUT_CHUNK_TYPE).map((chunk) => chunk.data).join("");
    const descendantPid = Number(output.match(/^\d+$/m)?.[0]);
    expect(descendantPid).toBeGreaterThan(0);
    // Signal delivery is asynchronous; give the kernel a moment.
    const deadline = Date.now() + 2_000;
    const isAlive = () => {
      try {
        process.kill(descendantPid, 0);
        return true;
      } catch {
        return false;
      }
    };
    while (isAlive() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(isAlive()).toBe(false);
  }, 15_000);

  // The test above keeps bash alive with `wait`; here the leader has already exited and only its group remains (CR2 #5).
  it("a background child of a script that already exited does not outlive the timeout", async () => {
    const { chunks, result } = await run(`sleep 30 & echo ${LAST_PID}`, SHORT_TIMEOUT_MS);
    expect(result.scriptResult?.timedOut).toBe(true);
    const output = chunks.filter((chunk) => chunk.type === SCRIPT_OUTPUT_CHUNK_TYPE).map((chunk) => chunk.data).join("");
    const pid = Number(output.match(/^\d+$/m)?.[0]);
    expect(pid).toBeGreaterThan(0);
    try {
      await expect.poll(() => isRunning(pid), { timeout: 2_000 }).toBe(false);
    } finally {
      if (isRunning(pid)) process.kill(pid, "SIGKILL");
    }
  }, 15_000);

  it("appendTail keeps the last chars without splitting a surrogate pair", () => {
    expect(appendTail("abc", "def", 4)).toBe("cdef");
    // "a😀b" is 4 UTF-16 units; a cut landing on the low half moves past it.
    expect(appendTail("", "a😀b", 3)).toBe("😀b");
    expect(appendTail("", "a😀b", 2)).toBe("b");
  });
});
