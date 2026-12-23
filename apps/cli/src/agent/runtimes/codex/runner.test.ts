import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  RunnerExecutionError,
  type ContentChunk,
} from "../contracts.js";
import {
  CODEX_EXECUTABLE_ENV,
  buildCodexExecArgs,
  buildCodexSubprocessEnv,
  codexWritableRootsConfigArgs,
  createCodexRunner,
  extractCodexContinuationId,
} from "./runner.js";
import { detectCodex } from "./detect.js";
import { codexProcesses, isRunning, writeNodeCommand } from "../../../__tests__/test-helpers.js";

// Passes through to the real tree kill; one test delays its completion.
const treeKill = vi.hoisted(() => ({ delay: null as null | ((child: import("node:child_process").ChildProcess, signal: NodeJS.Signals) => Promise<void>) }));
vi.mock("../../sdk/runtime/process-group.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../sdk/runtime/process-group.js")>();
  return { ...actual, signalProcessTree: (child: import("node:child_process").ChildProcess, ...rest: [NodeJS.Signals]) =>
    treeKill.delay ? treeKill.delay(child, rest[0]) : actual.signalProcessTree(child, ...rest) };
});

/** Stops a run and waits for its processes, whatever state the test left it in. */
async function closeRun(runner: ReturnType<typeof createCodexRunner>, run: AsyncGenerator<ContentChunk, unknown, unknown>): Promise<void> {
  runner.abort();
  await run.return({}).catch(() => {});
  await runner.shutdown();
}

// What a test leaves running. afterEach closes it before removing folders: Vitest runs afterEach before onTestFinished.
const leftovers: Array<() => Promise<void> | void> = [];
function openRun<T extends AsyncGenerator<ContentChunk, unknown, unknown>>(runner: ReturnType<typeof createCodexRunner>, run: T): T {
  leftovers.push(() => closeRun(runner, run));
  return run;
}
/** A fixture process outside Codex's tree, which no Stop reaches. */
function killLater(pidFile: string): void {
  leftovers.push(() => {
    const text = existsSync(pidFile) ? readFileSync(pidFile, "utf8") : "";
    // 0 and negative PIDs signal a whole process group, the test's own included.
    if (!/^[1-9]\d*$/.test(text) || Number(text) <= 1) return;
    try { process.kill(Number(text), "SIGKILL"); } catch { /* gone */ }
  });
}
async function closeLeftovers(): Promise<void> {
  await Promise.all(leftovers.splice(0).map((close) => close()));
}

async function collectChunks(
  gen: AsyncGenerator<ContentChunk, unknown, unknown>
): Promise<{ chunks: ContentChunk[]; result: unknown }> {
  const chunks: ContentChunk[] = [];
  let step = await gen.next();
  while (!step.done) {
    chunks.push(step.value);
    step = await gen.next();
  }
  return { chunks, result: step.value };
}

describe("buildCodexExecArgs", () => {
  it("uses full access for agent and unset modes", () => {
    for (const cliMode of [undefined, "agent" as const]) {
      expect(buildCodexExecArgs({ cliMode })).toEqual([
        "exec",
        "--json",
        "--skip-git-repo-check",
        "--dangerously-bypass-approvals-and-sandbox",
        "-",
      ]);
    }
  });

  it("sandboxes every non-agent mode with workspace writes", () => {
    for (const cliMode of ["auto", "default", "plan"] as const) {
      const args = buildCodexExecArgs({ cliMode });
      expect(args).toContain("--sandbox");
      expect(args).toContain("workspace-write");
      expect(args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    }
  });

  it("makes a repo thread's project folder writable in sandboxed modes", () => {
    const args = buildCodexExecArgs({ cliMode: "auto", additionalDirectories: ["/acme"] });
    expect(args).toEqual(expect.arrayContaining(["-c", 'sandbox_workspace_write.writable_roots=["/acme"]']));
    // Isolation's writable roots are the profile paths, which already hold the folder.
    const isolated = buildCodexExecArgs({ cliMode: "auto", additionalDirectories: ["/acme"], sandbox: { writableRoots: ["/acme"] } });
    expect(isolated.filter((arg) => arg.startsWith("sandbox_workspace_write.writable_roots"))).toEqual(['sandbox_workspace_write.writable_roots=["/acme"]']);
  });

  it("passes model, effort, and resume before the stdin prompt marker", () => {
    expect(
      buildCodexExecArgs({
        cliMode: "agent",
        runModel: "gpt-5.5",
        runEffort: "xhigh",
        continuationId: "thread-1",
      })
    ).toEqual([
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--dangerously-bypass-approvals-and-sandbox",
      "--model",
      "gpt-5.5",
      "-c",
      'model_reasoning_effort="xhigh"',
      "resume",
      "thread-1",
      "-",
    ]);
  });

  it("omits the effort override when no run effort is resolved", () => {
    expect(buildCodexExecArgs({ cliMode: "agent" })).not.toContain("-c");
  });

  it("isolation removes the bypass even in agent mode and adds writable roots (OS-1242)", () => {
    for (const cliMode of [undefined, "agent", "auto", "default"] as const) {
      const args = buildCodexExecArgs({
        cliMode,
        sandbox: { writableRoots: ["/repos/a", "/repos/b"] },
      });
      expect(args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
      expect(args).toContain("--sandbox");
      expect(args).toContain("workspace-write");
      expect(args).toContain(
        'sandbox_workspace_write.writable_roots=["/repos/a","/repos/b"]'
      );
    }
  });

  // This exact arg set is verified against codex-cli 0.144.4 to block /tmp
  // writes and allow cwd/writable-root writes on macOS. The overrides only
  // work through the legacy `--sandbox` flag path: explicitly selecting a
  // permissions profile (`-P :workspace` / `default_permissions`) makes
  // codex ignore `sandbox_workspace_write.*` entirely.
  it("emits the verified isolated arg set in order", () => {
    const platformArgs = codexWritableRootsConfigArgs({ writableRoots: ["/repos/a"] });
    expect(
      buildCodexExecArgs({ cliMode: "agent", sandbox: { writableRoots: ["/repos/a"] } })
    ).toEqual([
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--sandbox",
      "workspace-write",
      ...platformArgs,
      "-",
    ]);
  });
});

describe("codexWritableRootsConfigArgs", () => {
  it("excludes /tmp on macOS (workspace-write allows it by default)", () => {
    expect(codexWritableRootsConfigArgs({ writableRoots: ["/repos/a"] }, "darwin")).toEqual([
      "-c",
      'sandbox_workspace_write.writable_roots=["/repos/a"]',
      "-c",
      "sandbox_workspace_write.exclude_slash_tmp=true",
      "-c",
      'approvals_reviewer="user"',
    ]);
  });

  it("keeps /tmp writable on Linux where it is often the only temp dir", () => {
    expect(codexWritableRootsConfigArgs({ writableRoots: ["/repos/a"] }, "linux")).toEqual([
      "-c",
      'sandbox_workspace_write.writable_roots=["/repos/a"]',
      "-c",
      'approvals_reviewer="user"',
    ]);
  });

  // apply_patch runs in the codex process outside the OS sandbox; an
  // auto_review reviewer in the user's codex config would auto-approve
  // out-of-root patches, so isolation must pin the reviewer to the human.
  it("pins approvals_reviewer to user on every platform", () => {
    for (const platform of ["darwin", "linux"] as const) {
      expect(codexWritableRootsConfigArgs({ writableRoots: [] }, platform)).toContain(
        'approvals_reviewer="user"'
      );
    }
  });
});

describe("extractCodexContinuationId", () => {
  it("reads thread_id from thread.started", () => {
    expect(
      extractCodexContinuationId({ type: "thread.started", thread_id: "t-1" })
    ).toBe("t-1");
  });

  it("ignores other events and malformed payloads", () => {
    expect(extractCodexContinuationId({ type: "turn.started" })).toBeNull();
    expect(
      extractCodexContinuationId({ type: "thread.started", thread_id: "" })
    ).toBeNull();
    expect(extractCodexContinuationId("nope")).toBeNull();
  });
});

describe("createCodexRunner (fake codex executable)", () => {
  let tmpDir: string;
  let previousExecutable: string | undefined;

  // npm's real .cmd shim on Windows, so every test here also exercises the resolved command and prefix.
  function writeFakeCodex(script: string, directory = tmpDir): string {
    const file = writeNodeCommand(directory, "codex", script);
    process.env[CODEX_EXECUTABLE_ENV] = file;
    return file;
  }

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "codex-runner-test-"));
    previousExecutable = process.env[CODEX_EXECUTABLE_ENV];
  });

  afterEach(async () => {
    await closeLeftovers();
    if (previousExecutable === undefined) {
      delete process.env[CODEX_EXECUTABLE_ENV];
    } else {
      process.env[CODEX_EXECUTABLE_ENV] = previousExecutable;
    }
    // Windows keeps a folder while a killed tree still has it as its working directory.
    rmSync(tmpDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });

  it("classifies missing-cwd startup failures without emitting output", async () => {
    writeFakeCodex("process.exit(0);");
    const runner = createCodexRunner();
    await expect(runner.execute(join(tmpDir, "missing"), "hello", {
      cliType: "codex", threadId: "thread_test",
    }).next()).rejects.toMatchObject({ launchFailed: true });
    await runner.shutdown();
  });

  it("streams JSONL chunks and returns the continuation id", async () => {
    writeFakeCodex(`
const lines = [
  JSON.stringify({ type: "thread.started", thread_id: "thread-42" }),
  JSON.stringify({ type: "turn.started" }),
  "not-json noise",
  JSON.stringify({ type: "item.completed", item: { id: "item_0", type: "agent_message", text: "hello" } }),
  JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 2 } }),
];
for (const line of lines) console.log(line);
`);

    const runner = createCodexRunner();
    const { chunks, result } = await collectChunks(
      runner.execute(tmpDir, "hi", { threadId: "thread_test", cliType: "codex" })
    );

    expect(chunks.map((chunk) => chunk.type)).toEqual([
      "thread.started",
      "turn.started",
      "item.completed",
      "turn.completed",
    ]);
    expect(result).toEqual({ continuationId: "thread-42" });
  });

  it("delivers the prompt over stdin", async () => {
    writeFakeCodex(`
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  console.log(JSON.stringify({ type: "thread.started", thread_id: "t" }));
  console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: input } }));
});
`);

    const runner = createCodexRunner();
    const { chunks } = await collectChunks(
      runner.execute(tmpDir, "the prompt body", { threadId: "thread_test", cliType: "codex" })
    );

    const message = chunks.find((chunk) => chunk.type === "item.completed");
    expect(message?.data).toContain("the prompt body");
  });

  it("prepends agent instructions to the first message of a fresh session", async () => {
    writeFakeCodex(`
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  console.log(JSON.stringify({ type: "thread.started", thread_id: "t" }));
  console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: input } }));
});
`);

    const runner = createCodexRunner();
    const { chunks } = await collectChunks(
      runner.execute(tmpDir, "the prompt body", {
        threadId: "thread_test",
        cliType: "codex",
        agentPrompt: "You are the Reviewer persona.",
        agentName: "Reviewer",
      })
    );

    const message = chunks.find((chunk) => chunk.type === "item.completed");
    expect(message?.data).toContain('<agent-instructions agent=\\"Reviewer\\">');
    expect(message?.data).toContain("You are the Reviewer persona.");
    expect(message?.data).toContain("the prompt body");
  });

  it("gives a resumed session without the guide the guide alone, once (OS-3292)", async () => {
    writeFakeCodex(`
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  console.log(JSON.stringify({ type: "thread.started", thread_id: "t" }));
  console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: input } }));
});
`);

    const run = async () => {
      const { chunks } = await collectChunks(
        createCodexRunner().execute(tmpDir, "the prompt body", {
          threadId: "thread_upgraded",
          cliType: "codex",
          agentPrompt: "You are the Reviewer persona.",
          agentName: "Reviewer",
          continuationId: "t",
        })
      );
      return chunks.find((chunk) => chunk.type === "item.completed")?.data;
    };

    const first = await run();
    expect(first).not.toContain("agent-instructions");
    expect(first).toContain("<convoy-guide>");
    const second = await run();
    expect(second).not.toContain("convoy-guide");
    expect(second).toContain("the prompt body");
  });

  it("fails with stderr tail and continuation id on non-zero exit", async () => {
    writeFakeCodex(`
console.log(JSON.stringify({ type: "thread.started", thread_id: "t-9" }));
console.error("stream error: quota exceeded");
process.exit(3);
`);

    const runner = createCodexRunner();
    const gen = runner.execute(tmpDir, "hi", { threadId: "thread_test", cliType: "codex" });

    let error: unknown;
    try {
      await collectChunks(gen);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(RunnerExecutionError);
    const runnerError = error as RunnerExecutionError;
    expect(runnerError.message).toContain("exit code 3");
    expect(runnerError.message).toContain("quota exceeded");
    expect(runnerError.continuationId).toBe("t-9");
  });

  it("fails when requireContinuation is set and no thread.started arrived", async () => {
    writeFakeCodex(`
console.log(JSON.stringify({ type: "turn.completed", usage: {} }));
`);

    const runner = createCodexRunner();
    const gen = runner.execute(tmpDir, "hi", {
      threadId: "thread_test",
      cliType: "codex",
      requireContinuation: true,
    });

    await expect(collectChunks(gen)).rejects.toThrow(
      /without thread.started/
    );
  });

  it("aborting kills the subprocess and fails the run", async () => {
    writeFakeCodex(`
console.log(JSON.stringify({ type: "thread.started", thread_id: "t-abort" }));
setInterval(() => {}, 1000); // keep the process alive
`);

    const runner = createCodexRunner();
    const gen = runner.execute(tmpDir, "hi", { threadId: "thread_test", cliType: "codex" });

    const first = await gen.next();
    expect(first.done).toBe(false);
    runner.abort();

    let error: unknown;
    try {
      await collectChunks(gen);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(RunnerExecutionError);
    expect((error as RunnerExecutionError).message).toContain("aborted");
    expect((error as RunnerExecutionError).continuationId).toBe("t-abort");
  });

  // The test above has one process; this one has npm's wrapper, the native binary and a tool call that ignores SIGTERM.
  it("Stop ends the wrapper, Codex and a long tool call, and leaves another thread's run alone", async () => {
    const native = join(tmpDir, "native.js");
    writeFileSync(native, `const g = require("node:child_process").spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "ignore" });
require("node:fs").writeFileSync(require("node:path").join(${JSON.stringify(tmpDir)}, process.env.CONVOY_THREAD_ID + ".pids"), JSON.stringify([process.ppid, process.pid, g.pid]));
console.log(JSON.stringify({ type: "thread.started", thread_id: "t-" + process.env.CONVOY_THREAD_ID }));
setInterval(() => {}, 1000);`);
    // Like npm's codex.js: Node runs the native binary as a child and relays stdio.
    writeFakeCodex(`const c = require("node:child_process").spawn(process.execPath, [${JSON.stringify(native)}, ...process.argv.slice(2)], { stdio: "inherit" });
c.on("exit", (code) => process.exit(code ?? 1));`);
    const pids = (thread: string) => JSON.parse(readFileSync(join(tmpDir, `${thread}.pids`), "utf8")) as number[];
    const stopped = createCodexRunner(), other = createCodexRunner();
    const a = openRun(stopped, stopped.execute(tmpDir, "a", { threadId: "thread_a", cliType: "codex" }));
    const b = openRun(other, other.execute(tmpDir, "b", { threadId: "thread_b", cliType: "codex" }));
    await a.next();
    await b.next();
    stopped.abort();
    await expect(collectChunks(a)).rejects.toThrow("Codex run aborted");
    await expect.poll(() => pids("thread_a").filter(isRunning), { timeout: 20_000, interval: 250 }).toEqual([]);
    expect(pids("thread_b").filter(isRunning)).toEqual(pids("thread_b"));
    await closeRun(other, b);
    await expect.poll(() => pids("thread_b").filter(isRunning), { timeout: 20_000, interval: 250 }).toEqual([]);
  }, 60_000);

  it("shutdown waits for a Stop's tree kill, after the run has returned", async () => {
    writeFakeCodex(`console.log(JSON.stringify({ type: "thread.started", thread_id: "t" }));
setInterval(() => {}, 1000);`);
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const killing = new Promise<void>((resolve) => (entered = resolve));
    // The final SIGKILL (the POSIX group sweep, or the Windows tree kill) is the one that takes time.
    treeKill.delay = async (child, signal) => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      if (signal !== "SIGKILL") return;
      entered();
      await gate;
    };
    onTestFinished(() => { release(); treeKill.delay = null; });
    const runner = createCodexRunner();
    const run = runner.execute(tmpDir, "hi", { threadId: "thread_test", cliType: "codex" });
    await run.next();
    runner.abort();
    await expect(collectChunks(run)).rejects.toThrow("Codex run aborted");
    let done = false;
    const shutdown = runner.shutdown().then(() => { done = true; });
    await killing;
    await new Promise((resolve) => setImmediate(resolve));
    expect(done).toBe(false);
    release();
    await shutdown;
  }, 20_000);

  it("a Stop during executable lookup launches nothing", async () => {
    const marker = join(tmpDir, "launched");
    writeFakeCodex(`require("node:fs").writeFileSync(${JSON.stringify(marker)}, "");
console.log(JSON.stringify({ type: "thread.started", thread_id: "t" }));`);
    const runner = createCodexRunner();
    const first = runner.execute(tmpDir, "hi", { threadId: "thread_test", cliType: "codex", continuationId: "t-0" }).next();
    // execute() is now awaiting the lookup.
    runner.abort();
    await expect(first).rejects.toMatchObject({ message: "Codex run aborted", continuationId: "t-0" });
    await runner.shutdown();
    expect(existsSync(marker)).toBe(false);
  });

  it("a Stop during lookup holds when the runner starts the next run before the lookup ends", async () => {
    const marker = join(tmpDir, "launched");
    writeFakeCodex(`require("node:fs").appendFileSync(${JSON.stringify(marker)}, process.env.CONVOY_THREAD_ID + "\\n");
console.log(JSON.stringify({ type: "thread.started", thread_id: "t" }));`);
    const runner = createCodexRunner();
    const a = runner.execute(tmpDir, "a", { threadId: "thread_a", cliType: "codex", continuationId: "t-0" }).next();
    runner.abort();
    const b = openRun(runner, runner.execute(tmpDir, "b", { threadId: "thread_b", cliType: "codex" })).next();
    await expect(a).rejects.toMatchObject({ message: "Codex run aborted", continuationId: "t-0" });
    await expect(b).resolves.toMatchObject({ done: false });
    expect(readFileSync(marker, "utf8").trim().split(/\r?\n/)).toEqual(["thread_b"]);
  });

  // Windows can't find an exited root's children (docs/specs/cli-windows.md#stop); Stop then drops the pipes instead.
  it("a descendant holding stdout after Codex exits neither keeps the run open nor outlives it", async () => {
    const pidFile = join(tmpDir, "child.pid");
    writeFakeCodex(`const c = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
console.log(JSON.stringify({ type: "thread.started", thread_id: "t" }));
process.exit(0);`);
    const runner = createCodexRunner();
    const run = openRun(runner, runner.execute(tmpDir, "hi", { threadId: "thread_test", cliType: "codex" }));
    await run.next();
    const outcome = collectChunks(run).then(() => "completed", (error: Error) => error.message);
    if (process.platform === "win32") {
      runner.abort();
      await expect(outcome).resolves.toBe("Codex run aborted");
      return;
    }
    await expect(outcome).resolves.toBe("completed");
    // The kill is sent; a busy machine takes a moment to end the process.
    await vi.waitFor(() => expect(isRunning(Number(readFileSync(pidFile, "utf8")))).toBe(false));
  }, 20_000);

  // The test above has a child in Codex's group; this one's tool started its own session, which no group kill reaches.
  it("Stop ends the run when a process outside Codex's tree holds stdout", async () => {
    const pidFile = join(tmpDir, "stray.pid");
    killLater(pidFile);
    writeFakeCodex(`const c = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit", detached: true });
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
console.log(JSON.stringify({ type: "thread.started", thread_id: "t" }));
setInterval(() => {}, 1000);`);
    const runner = createCodexRunner();
    const run = openRun(runner, runner.execute(tmpDir, "hi", { threadId: "thread_test", cliType: "codex" }));
    await run.next();
    runner.abort();
    await expect(collectChunks(run)).rejects.toThrow("Codex run aborted");
  }, 20_000);

  // The test above stops first; a caller that closes the generator first must not leave the pipes open either.
  it("closing the run before shutdown releases pipes a process outside Codex's tree holds", async () => {
    const pidFile = join(tmpDir, "stray.pid");
    killLater(pidFile);
    writeFakeCodex(`const c = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit", detached: true });
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
console.log(JSON.stringify({ type: "thread.started", thread_id: "t" }));
setInterval(() => {}, 1000);`);
    const pipes = () => process.getActiveResourcesInfo().filter((name) => name === "PipeWrap").length;
    const before = pipes();
    const runner = createCodexRunner();
    const run = openRun(runner, runner.execute(tmpDir, "hi", { threadId: "thread_test", cliType: "codex" }));
    await run.next();
    await run.return({});
    await runner.shutdown();
    await expect.poll(pipes, { timeout: 5_000, interval: 50 }).toBe(before);
  }, 20_000);

  it("the idle watchdog ends a run whose exited Codex left a process holding stdout", async () => {
    const pidFile = join(tmpDir, "stray.pid"), wrapperFile = join(tmpDir, "wrapper.pid");
    killLater(pidFile);
    writeFakeCodex(`const c = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit", detached: true });
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
require("node:fs").writeFileSync(${JSON.stringify(wrapperFile)}, String(process.pid));
console.log(JSON.stringify({ type: "thread.started", thread_id: "t" }));
process.exit(0);`);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    leftovers.push(() => { vi.useRealTimers(); });
    const runner = createCodexRunner();
    const run = openRun(runner, runner.execute(tmpDir, "hi", { threadId: "thread_test", cliType: "codex" }));
    await run.next();
    const outcome = collectChunks(run).then(() => "completed", (error: RunnerExecutionError) => error);
    while (isRunning(Number(readFileSync(wrapperFile, "utf8")))) await new Promise((resolve) => setTimeout(resolve, 50));
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    await expect(outcome).resolves.toMatchObject({ message: expect.stringContaining("no output for 10 minutes"), continuationId: "t" });
  }, 20_000);

  // The processor can abandon a run at a yield, so its own finally never runs.
  it("shutdown ends a Stopped run's tree even when its generator was abandoned", async () => {
    const pidFile = join(tmpDir, "child.pid");
    // The child writes its PID once it ignores SIGTERM; only then does Codex start the turn.
    writeFakeCodex(`const fs = require("node:fs");
require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(`process.on("SIGTERM", () => {}); require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`)}], { stdio: "ignore" });
const ready = setInterval(() => { if (fs.existsSync(${JSON.stringify(pidFile)})) { clearInterval(ready); console.log(JSON.stringify({ type: "thread.started", thread_id: "t" })); } }, 20);
setInterval(() => {}, 1000);`);
    const runner = createCodexRunner();
    const run = openRun(runner, runner.execute(tmpDir, "hi", { threadId: "thread_test", cliType: "codex" }));
    await run.next();
    runner.abort();
    await runner.shutdown();
    // POSIX delivers the group's SIGKILL asynchronously.
    await expect.poll(() => isRunning(Number(readFileSync(pidFile, "utf8"))), { timeout: 5_000, interval: 50 }).toBe(false);
  }, 20_000);

  it("passes spaces, Unicode and shell metacharacters to the configured override literally", async () => {
    const folder = join(tmpDir, "codex ü & ^ %PATH%");
    mkdirSync(folder);
    writeFakeCodex(`console.log(JSON.stringify({ type: "thread.started", thread_id: "t" }));
console.log(JSON.stringify({ type: "argv", argv: process.argv.slice(2) }));`, folder);
    const model = 'gpt "5" & | ^ %PATH% ü日';
    const { chunks } = await collectChunks(createCodexRunner().execute(folder, "hi", {
      threadId: "thread_test", cliType: "codex", resolvedCliModel: model, continuationId: "t 1",
    }));
    const argv = chunks.find((chunk) => chunk.type === "argv")?.data;
    expect(JSON.parse(argv ?? "{}").argv).toEqual(buildCodexExecArgs({ runModel: model, continuationId: "t 1" }));
  });

  it("fails before spawning when no Codex can be resolved", async () => {
    process.env[CODEX_EXECUTABLE_ENV] = join(tmpDir, "missing", "codex");
    vi.stubEnv("PATH", join(tmpDir, "empty"));
    try {
      await expect(createCodexRunner().execute(tmpDir, "hi", { threadId: "thread_test", cliType: "codex" }).next())
        .rejects.toThrow("Unable to resolve executable for provider codex");
      // A Stop during that failed lookup still reports the Stop, with the session to resume.
      const runner = createCodexRunner();
      const stopped = runner.execute(tmpDir, "hi", { threadId: "thread_test", cliType: "codex", continuationId: "t-0" }).next();
      runner.abort();
      await expect(stopped).rejects.toMatchObject({ message: "Codex run aborted", continuationId: "t-0" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("fails a runtime command instead of sending it as prose (OS-1582)", async () => {
    // The exec transport has no per-thread RPC channel; delivering
    // "/compact" as prose made the model reply "Context compacted." while
    // nothing was compacted, so it must fail visibly instead.
    writeFakeCodex(`console.log(JSON.stringify({ type: "turn.completed" }));`);

    const runner = createCodexRunner();
    const gen = runner.execute(tmpDir, "/compact", {
      threadId: "thread_test",
      cliType: "codex",
      continuationId: "t-exec",
      runtimeCommand: { command: "compact" },
    });

    let error: unknown;
    try {
      await collectChunks(gen);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(RunnerExecutionError);
    expect((error as RunnerExecutionError).message).toContain("app-server");
    expect((error as RunnerExecutionError).continuationId).toBe("t-exec");
  });

  it.each([
    ["an ordinary prompt", {}],
    ["a runtime command", { runtimeCommand: { command: "compact" } }],
  ])("refuses to branch over the exec transport without claiming the parent's session: %s", async (_label, extra) => {
    writeFakeCodex(`console.log(JSON.stringify({ type: "turn.completed" }));`);

    const runner = createCodexRunner();
    const gen = runner.execute(tmpDir, "hi", {
      threadId: "thread_test",
      cliType: "codex",
      continuationId: "t-parent",
      forkTurnId: "turn-7",
      ...extra,
    });

    let error: unknown;
    try {
      await collectChunks(gen);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(RunnerExecutionError);
    expect((error as RunnerExecutionError).message).toContain("app-server");
    expect((error as RunnerExecutionError).continuationId).toBeUndefined();
  });

  it("detectCodex reports the parsed version", async () => {
    writeFakeCodex(`
if (process.argv.includes("--version")) {
  console.log("codex-cli 9.9.9");
}
`);

    await expect(detectCodex()).resolves.toEqual({
      type: "codex",
      version: "9.9.9",
    });
    // Other keys are names, providers and Regions only, and need a Codex that can fork (OS-2845).
    const codexKeyProviders = { "work-mantle": { provider: "mantle" as const, token: "secret-1", region: "us-east-1" } };
    const detected = await detectCodex({ codexKeyProviders });
    expect(detected?.keys).toEqual([{ name: "work-mantle", provider: "mantle", region: "us-east-1" }]);
    expect(JSON.stringify(detected)).not.toContain("secret-");
    writeFakeCodex(`console.log("codex-cli 0.150.0");`);
    await expect(detectCodex({ codexKeyProviders })).resolves.not.toHaveProperty("keys");
  });

  it("refuses a model@key run over the exec transport instead of running on the machine's config (OS-2845)", async () => {
    writeFakeCodex(`console.log(JSON.stringify({ type: "turn.completed" }));`);
    await expect(collectChunks(createCodexRunner().execute(tmpDir, "hi", { threadId: "thread_test", cliType: "codex", cliModel: "gpt-6-sol@work-mantle" })))
      .rejects.toThrow('Key "work-mantle" needs the codex app-server transport');
  });
});

describe("buildCodexSubprocessEnv", () => {
  it("sets the thread id and strips the Convoy API key", () => {
    process.env.CONVOY_API_KEY = "sk_user_secret";
    try {
      const env = buildCodexSubprocessEnv("thread_test");
      expect(env.CONVOY_THREAD_ID).toBe("thread_test");
      expect(env.CONVOY_API_KEY).toBeUndefined();
    } finally {
      delete process.env.CONVOY_API_KEY;
    }
  });

  it("sets the run's thread context", () => {
    expect(buildCodexSubprocessEnv("thread_test", "signed.context").CONVOY_THREAD_CONTEXT).toBe("signed.context");
  });

  it("keeps the machine's own Bedrock token (OS-2705)", () => {
    vi.stubEnv("AWS_BEARER_TOKEN_BEDROCK", "machine-token");
    try {
      expect(buildCodexSubprocessEnv("thread_test").AWS_BEARER_TOKEN_BEDROCK).toBe("machine-token");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

// A real npm Codex on PATH, not a fixture: CI's Windows job installs one (docs/specs/cli-windows.md#native-ci).
// A local Responses server answers, so no credentials are needed and no model request leaves the machine.
describe.runIf(process.env.REAL_CODEX_TEST)("real Codex exec", () => {
  let server: Server;
  let root: string;
  const prompts: string[] = [];

  beforeEach(async () => {
    prompts.length = 0;
    server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        if (!request.url?.endsWith("/responses")) return void response.writeHead(404).end();
        prompts.push(body);
        response.writeHead(200, { "content-type": "text/event-stream" });
        const send = (event: Record<string, unknown>) => response.write(`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`);
        send({ type: "response.created", response: { id: "resp_1" } });
        // Held open until the client goes, like a long turn.
        if (body.includes("hold the turn")) return;
        send({ type: "response.output_item.done", item: { type: "message", role: "assistant", id: "msg_1", content: [{ type: "output_text", text: `answer ${prompts.length}` }] } });
        send({ type: "response.completed", response: { id: "resp_1", usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } });
        response.end();
      });
    });
    // Codex tries a WebSocket first, then falls back to HTTP.
    server.on("upgrade", (_request, socket) => socket.end("HTTP/1.1 404 Not Found\r\n\r\n"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // On POSIX the suite's disposable profile doesn't own tmpdir(), so this folder is removed here.
    root = mkdtempSync(join(tmpdir(), "real-codex-"));
    const home = join(root, "home");
    mkdirSync(home);
    const { port } = server.address() as { port: number };
    // Plugins and apps sync from GitHub and OpenAI at startup.
    writeFileSync(join(home, "config.toml"), `openai_base_url = "http://127.0.0.1:${port}/v1"\n[features]\nplugins = false\nremote_plugin = false\napps = false\nplugin_sharing = false\n`);
    vi.stubEnv("CODEX_HOME", home);
    for (const name of ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "AWS_BEARER_TOKEN_BEDROCK", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_PROFILE"]) vi.stubEnv(name, undefined);
    // An inherited HTTP(S)_PROXY would otherwise receive the model requests.
    for (const name of ["NO_PROXY", "no_proxy"]) vi.stubEnv(name, [process.env[name], "127.0.0.1"].filter(Boolean).join(","));
  });

  afterEach(async () => {
    await closeLeftovers();
    vi.unstubAllEnvs();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });

  it("detects the npm install, streams an answer, resumes the session and stops a held turn", async () => {
    const before = codexProcesses();
    const folder = join(root, "real codex ü");
    mkdirSync(folder);
    expect((await detectCodex())?.version).toMatch(/^\d+\.\d+\.\d+$/);
    const answers = (chunks: ContentChunk[]) => chunks.filter((chunk) => chunk.type === "item.completed" && chunk.data.includes('"agent_message"'))
      .map((chunk) => (JSON.parse(chunk.data) as { item: { text: string } }).item.text);

    const run = (prompt: string, continuationId?: string) => {
      const runner = createCodexRunner();
      return { runner, execution: openRun(runner, runner.execute(folder, prompt, { threadId: "thread_real", cliType: "codex", continuationId })) };
    };
    const first = await collectChunks(run("first").execution);
    expect(answers(first.chunks)).toEqual(["answer 1"]);
    const { continuationId } = first.result as { continuationId: string };
    const resumed = await collectChunks(run("second", continuationId).execution);
    expect(answers(resumed.chunks)).toEqual(["answer 2"]);
    expect(resumed.result).toEqual({ continuationId });
    expect(prompts[1]).toContain("answer 1");

    const { runner, execution: held } = run("hold the turn");
    const stopped = (async () => {
      for (let step = await held.next(); !step.done; step = await held.next()) {
        if (step.value.type === "turn.started") await expect.poll(() => prompts.length, { timeout: 30_000 }).toBe(3).then(() => runner.abort());
      }
    })();
    await expect(stopped).rejects.toThrow("Codex run aborted");
    await runner.shutdown();
    await expect.poll(codexProcesses, { timeout: 20_000 }).toBe(before);
  }, 120_000);
});
