import { beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Options as ClaudeAgentOptions, Query, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { RunnerExecutionError } from "../contracts.js";
import { buildProviderKeyEnv } from "../../../lib/config/provider-keys.js";
import { isRunning } from "../../../__tests__/test-helpers.js";

const { resolveExecutableMock } = vi.hoisted(() => ({
  resolveExecutableMock: vi.fn(
    async (
      _providerId: string,
      config?: { executablePath?: string }
    ) => ({
      command: config?.executablePath ?? "/mock/claude",
      args: [] as string[],
      source: config?.executablePath ? ("configured" as const) : ("path" as const),
    })
  ),
}));

vi.mock("../../sdk/adapters/executable-resolution.js", () => ({
  resolveExecutable: resolveExecutableMock,
}));

/** Holds settings-folder creation open while `current` is pending, so a test can stop the run meanwhile. */
const privateDirGate = vi.hoisted(() => ({ current: undefined as Promise<void> | undefined, waiting: false, made: undefined as string | undefined }));
vi.mock("../../../lib/paths.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/paths.js")>();
  return {
    ...actual,
    makePrivateTempDir: async (prefix: string) => {
      const dir = await actual.makePrivateTempDir(prefix);
      privateDirGate.made = dir;
      if (privateDirGate.current) {
        privateDirGate.waiting = true;
        await privateDirGate.current;
        privateDirGate.waiting = false;
      }
      return dir;
    },
  };
});

/** Holds a tree kill open while `current` is pending, then ends the root as the helper would. */
const killGate = vi.hoisted(() => ({ current: undefined as Promise<void> | undefined, calls: 0 }));
vi.mock("../../sdk/runtime/process-group.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../sdk/runtime/process-group.js")>();
  return {
    ...actual,
    killProcessGroup: async (...args: Parameters<typeof actual.killProcessGroup>) => {
      killGate.calls += 1;
      if (!killGate.current) return actual.killProcessGroup(...args);
      await killGate.current;
      args[0].kill("SIGKILL");
    },
  };
});

/** Fails the first removal of a settings folder and holds the retry while `current` is pending. */
const removalGate = vi.hoisted(() => ({ failFirst: false, current: undefined as Promise<void> | undefined, retried: false }));
const settingsPath = (target: unknown) => String(target).includes("convoy-claude-settings-");
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const rmSync: typeof actual.rmSync = (target, options) => {
    if (removalGate.failFirst && settingsPath(target)) throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
    return actual.rmSync(target, options);
  };
  return { ...actual, default: { ...actual, rmSync }, rmSync };
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const rm: typeof actual.rm = async (target, options) => {
    if (removalGate.current && settingsPath(target)) {
      removalGate.retried = true;
      await removalGate.current;
      removalGate.failFirst = false;
    }
    return actual.rm(target, options);
  };
  return { ...actual, default: { ...actual, rm }, rm };
});

import { createClaudeCodeRunner } from "./runner.js";
import { PLAN_MODE_SYSTEM_PROMPT } from "./prompts.js";
import { convoyInstructions } from "../agent-instructions.js";

const CONVOY_INSTRUCTIONS = convoyInstructions({ threadId: "thread_test" }, false);
// Windows ignores mode bits; the folder's access rules keep the file private there (paths.test.ts).
const FILE_MODE = process.platform === "win32" ? expect.any(Number) : 0o600;
// Windows reads the temp folder's access rules through PowerShell, about 1 s idle and more under a parallel suite.
const ACL_TIMEOUT = 30_000;
// Every run with settings pays that check, so a test with several runs needs more than the default 5 s there.
if (process.platform === "win32") vi.setConfig({ testTimeout: ACL_TIMEOUT });

type QueryParams = {
  prompt: string | AsyncIterable<SDKUserMessage>;
  options?: ClaudeAgentOptions;
};

type FakeQueryBehavior = {
  accountInfo?: () => Promise<unknown>;
  usage?: () => Promise<unknown>;
  launchInMissingDirectory?: boolean;
  spawnRuntime?: boolean;
  messages?: SDKMessage[];
  /** Error thrown by the stream after yielding `messages`. */
  throwAfterMessages?: Error;
  /** Invoked with the stderr callback before streaming begins. */
  emitStderr?: string[];
  /** get_context_usage control response; absent models an unsupported CLI. */
  getContextUsage?: () => Promise<unknown>;
  /** supportedCommands control response; absent models an unsupported CLI. */
  supportedCommands?: () => Promise<unknown>;
  /** Node script the spawned runtime runs instead of the stdin-bound default. */
  runtimeScript?: string;
  /** Never end the stream after `messages` — models a session gone silent. */
  stallAfterMessages?: boolean;
  /** Spawn with the query's abort signal, as the real SDK does, so abort() terminates the runtime at once. */
  forwardAbort?: boolean;
  /** Messages built from the first prompt frame, streamed after `messages`. */
  messagesForPrompt?: (frame: SDKUserMessage) => SDKMessage[];
};

function makeSdkMessage(value: Record<string, unknown>): SDKMessage {
  return value as unknown as SDKMessage;
}

function createQueryMock(behavior: FakeQueryBehavior = {}) {
  const closeMock = vi.fn();
  const interruptMock = vi.fn().mockResolvedValue(undefined);
  const calls: QueryParams[] = [];
  /** `--settings` file contents and modes, read while the run is live. */
  const settingsFiles: Array<{ path: string; content: string; mode: number }> = [];
  let child: ReturnType<NonNullable<ClaudeAgentOptions["spawnClaudeCodeProcess"]>> | undefined;

  const createQuery = vi.fn((params: QueryParams): Query => {
    calls.push(params);
    for (const file of [params.options?.extraArgs?.settings, params.options?.extraArgs?.["mcp-config"]]) {
      if (typeof file === "string" && existsSync(file))
        settingsFiles.push({ path: file, content: readFileSync(file, "utf8"), mode: statSync(file).mode & 0o777 });
    }

    async function* stream(): AsyncGenerator<SDKMessage, void> {
      if (behavior.launchInMissingDirectory) {
        const child = params.options?.spawnClaudeCodeProcess?.({
          command: process.execPath, args: [], cwd: "/convoy-missing-cwd-test",
          env: process.env, signal: new AbortController().signal,
        });
        if (child) await new Promise((_, reject) => child.once("error", reject));
        throw new Error("SDK startup failed");
      }
      if (behavior.spawnRuntime) {
        child = params.options?.spawnClaudeCodeProcess?.({
          command: process.execPath, args: ["-e", behavior.runtimeScript ?? "process.stdin.resume(); process.stdin.on('end', () => process.exit(0));"],
          cwd: process.cwd(), env: process.env,
          signal: behavior.forwardAbort ? params.options!.abortController!.signal : new AbortController().signal,
        });
      }
      for (const line of behavior.emitStderr ?? []) {
        params.options?.stderr?.(line);
      }
      for (const message of behavior.messages ?? []) {
        yield message;
      }
      if (behavior.messagesForPrompt && typeof params.prompt !== "string") {
        const first = await params.prompt[Symbol.asyncIterator]().next();
        yield* behavior.messagesForPrompt(first.value as SDKUserMessage);
      }
      if (behavior.throwAfterMessages) {
        throw behavior.throwAfterMessages;
      }
      if (behavior.stallAfterMessages) {
        await new Promise<never>(() => {});
      }
    }

    const generator = stream();
    return Object.assign(generator, {
      close: closeMock,
      interrupt: interruptMock,
      accountInfo: behavior.accountInfo,
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: behavior.usage,
      ...(behavior.getContextUsage
        ? { getContextUsage: behavior.getContextUsage }
        : {}),
      ...(behavior.supportedCommands
        ? { supportedCommands: behavior.supportedCommands }
        : {}),
    }) as unknown as Query;
  });

  return { createQuery, closeMock, interruptMock, calls, settingsFiles, child: () => child };
}

async function drain(
  generator: AsyncGenerator<{ type: string; data: string }, { continuationId?: string }, unknown>
): Promise<{
  chunks: Array<{ type: string; data: string }>;
  result?: { continuationId?: string };
}> {
  const chunks: Array<{ type: string; data: string }> = [];
  while (true) {
    const next = await generator.next();
    if (next.done) {
      return { chunks, result: next.value };
    }
    chunks.push(next.value);
  }
}

async function collectAsyncIterable<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of iterable) {
    items.push(item);
  }
  return items;
}

const SESSION_MESSAGE = makeSdkMessage({
  type: "system",
  subtype: "init",
  session_id: "session-123",
});

const SUCCESS_RESULT = makeSdkMessage({
  type: "result",
  subtype: "success",
  is_error: false,
  session_id: "session-123",
  result: "done",
});

describe("createClaudeCodeRunner (agent SDK)", () => {
  it("reads account usage without submitting a prompt or changing continuation", async () => {
    const usage = vi.fn().mockResolvedValue({
      rate_limits_available: true,
      rate_limits: { five_hour: { utilization: 25, resets_at: "2026-10-09T12:00:00Z" } },
    });
    const mock = createQueryMock({
      accountInfo: async () => ({ email: "user@example.com", subscriptionType: "max" }),
      usage,
    });
    const runner = createClaudeCodeRunner({ createQuery: mock.createQuery });
    const { chunks, result } = await drain(runner.execute("/repo", "", {
      cliType: "claude-code", threadId: "thread_test", continuationId: "previous",
      requireContinuation: true, runtimeCommand: { command: "usage" },
    }));
    expect(usage).toHaveBeenCalledWith({ skipBehaviors: true });
    expect(chunks.map(chunk => chunk.type)).toEqual(["convoy.account_usage"]);
    expect(JSON.parse(chunks[0].data)).toMatchObject({
      provider: "claude-code", source: "reported", account: "user@example.com",
      buckets: [{ id: "five_hour", windows: [{ usedPercent: 25 }] }],
    });
    expect(result).toEqual({ continuationId: "previous" });
    expect(mock.calls[0].options?.resume).toBeUndefined();
    expect(mock.calls[0].options?.forkSession).toBeUndefined();
    expect(await collectAsyncIterable(mock.calls[0].prompt as AsyncIterable<SDKUserMessage>)).toEqual([]);
    expect(mock.closeMock).toHaveBeenCalled();
  });

  it("returns an unavailable report for an older CLI instead of generating a reply", async () => {
    const mock = createQueryMock();
    const runner = createClaudeCodeRunner({ createQuery: mock.createQuery });
    const { chunks } = await drain(runner.execute("/repo", "", {
      cliType: "claude-code", threadId: "thread_test", runtimeCommand: { command: "usage" },
    }));
    expect(chunks).toHaveLength(1);
    expect(JSON.parse(chunks[0].data)).toMatchObject({ source: "unavailable", buckets: [] });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.CONVOY_CLAUDE_EXECUTABLE;
  });

  it("shutdown waits for the SDK runtime process to exit", async () => {
    const mock = createQueryMock({ spawnRuntime: true, messages: [SESSION_MESSAGE] });
    const runner = createClaudeCodeRunner({ createQuery: mock.createQuery });
    const execution = runner.execute(process.cwd(), "hello", { cliType: "claude-code", threadId: "thread_test" });
    try {
      await execution.next();
      let stopped = false;
      const shutdown = runner.shutdown().then(() => { stopped = true; });
      await Promise.resolve();
      expect(stopped).toBe(false);
      mock.child()!.stdin.end();
      await shutdown;
      expect(stopped).toBe(true);
    } finally {
      mock.child()?.kill("SIGKILL");
      await execution.return({});
    }
  });

  // Windows has no process groups: Stop must end the tree there too, not skip (OS-2984).
  it("abort ends the runtime's child and grandchild, spares a concurrent run's, and the next run starts", async () => {
    // A minute's lifetime, so a failed test leaves nothing running for long (CR2 #8).
    const tree = (pidFile: string) => `const { spawn } = require('child_process');
      const child = spawn(process.execPath, ['-e', ${JSON.stringify(`const g=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},6e4)'],{stdio:'ignore'});require('fs').writeFileSync(process.argv[1],String(g.pid));setTimeout(()=>{},6e4)`)}, ${JSON.stringify(pidFile + ".grandchild")}], { stdio: 'ignore' });
      require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(child.pid)); setTimeout(() => {}, 6e4);`;
    const pids = async (pidFile: string) => {
      await expect.poll(() => [pidFile, `${pidFile}.grandchild`].every((file) => existsSync(file) && readFileSync(file, "utf8").length > 0), { timeout: 10_000 }).toBe(true);
      return [readFileSync(pidFile, "utf8"), readFileSync(`${pidFile}.grandchild`, "utf8")].map(Number);
    };
    const start = (pidFile: string) => {
      const mock = createQueryMock({ spawnRuntime: true, runtimeScript: tree(pidFile), messages: [SESSION_MESSAGE], stallAfterMessages: true });
      const runner = createClaudeCodeRunner({ createQuery: mock.createQuery });
      const execution = runner.execute(process.cwd(), "hello", { cliType: "claude-code", threadId: "thread_test" });
      return { mock, runner, execution };
    };
    const rootPid = (mock: ReturnType<typeof createQueryMock>) => (mock.child() as unknown as ChildProcess).pid!;
    const folder = mkdtempSync(join(tmpdir(), "cv-claude-tree-"));
    const stopped = start(join(folder, "stopped"));
    const other = start(join(folder, "other"));
    const all: number[] = [];
    try {
      await Promise.all([stopped.execution.next(), other.execution.next()]);
      all.push(rootPid(stopped.mock), rootPid(other.mock));
      const [stoppedPids, otherPids] = await Promise.all([pids(join(folder, "stopped")), pids(join(folder, "other"))]);
      all.push(...stoppedPids, ...otherPids);
      stopped.runner.abort();
      await stopped.execution.return({});
      await expect.poll(() => [...stoppedPids, rootPid(stopped.mock)].some(isRunning), { timeout: 15_000 }).toBe(false);
      expect([...otherPids, rootPid(other.mock)].every(isRunning)).toBe(true);

      const next = createQueryMock({ messages: [SESSION_MESSAGE, SUCCESS_RESULT] });
      const again = createClaudeCodeRunner({ createQuery: next.createQuery });
      await expect(drain(again.execute(process.cwd(), "again", { cliType: "claude-code", threadId: "thread_test" }))).resolves.toMatchObject({ result: { continuationId: "session-123" } });
      other.runner.abort();
      await other.execution.return({});
      await expect.poll(() => otherPids.some(isRunning), { timeout: 15_000 }).toBe(false);
    } finally {
      // PIDs a partial setup recorded too.
      for (const file of readdirSync(folder)) all.push(Number(readFileSync(join(folder, file), "utf8")));
      for (const pid of all) if (pid && isRunning(pid)) process.kill(pid, "SIGKILL");
      rmSync(folder, { recursive: true, force: true });
    }
  }, 60_000);

  // The SDK's abort signal terminates the runtime at once; the tree must be listed before that (CR1 open question).
  it.runIf(process.platform === "win32")("a hard abort ends a child that left the runtime's job before the SDK ends the runtime", async () => {
    const pidFile = join(mkdtempSync(join(tmpdir(), "cv-claude-orphan-")), "pid");
    const runtimeScript = `const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},6e4)'],{stdio:'ignore',detached:true});require('fs').writeFileSync(${JSON.stringify(pidFile)},String(c.pid));setTimeout(()=>{},6e4)`;
    const mock = createQueryMock({ spawnRuntime: true, forwardAbort: true, runtimeScript, messages: [SESSION_MESSAGE], stallAfterMessages: true });
    const runner = createClaudeCodeRunner({ createQuery: mock.createQuery });
    const execution = runner.execute(process.cwd(), "hello", { cliType: "claude-code", threadId: "thread_test" });
    let pid = 0;
    try {
      await execution.next();
      await expect.poll(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").length > 0, { timeout: 10_000 }).toBe(true);
      pid = Number(readFileSync(pidFile, "utf8"));
      runner.abort();
      await expect.poll(() => isRunning(pid), { timeout: 15_000 }).toBe(false);
    } finally {
      if (pid && isRunning(pid)) process.kill(pid, "SIGKILL");
      await execution.return({});
      rmSync(dirname(pidFile), { recursive: true, force: true });
    }
  }, 30_000);

  // The processor's Stop on a lost claim: abort, return the iterator, shut down (thread-processor.ts, CR2 #3).
  it("on Windows, teardown and shutdown wait for one tree kill before ending Claude Code's input", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: "win32" });
    let release!: () => void;
    killGate.current = new Promise<void>((resolve) => { release = resolve; });
    killGate.calls = 0;
    const mock = createQueryMock({ spawnRuntime: true, messages: [SESSION_MESSAGE], stallAfterMessages: true });
    const runner = createClaudeCodeRunner({ createQuery: mock.createQuery });
    const execution = runner.execute(process.cwd(), "hello", { cliType: "claude-code", threadId: "thread_test" });
    try {
      await execution.next();
      runner.abort();
      const returned = execution.return({});
      let stopped = false;
      const shutdown = runner.shutdown().then(() => { stopped = true; });
      runner.abort();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(killGate.calls).toBe(1);
      expect(mock.closeMock).not.toHaveBeenCalled();
      expect(stopped).toBe(false);
      release();
      await Promise.all([returned, shutdown]);
      expect(mock.closeMock).toHaveBeenCalled();
    } finally {
      Object.defineProperty(process, "platform", platform);
      killGate.current = undefined;
      mock.child()?.kill("SIGKILL");
    }
  });

  // An interactive Stop interrupts first; returning the run meanwhile left no kill to wait for (CR3 #3).
  it("on Windows, returning an interactive run before its interrupt ends still kills the tree before ending input", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: "win32" });
    let release!: () => void;
    killGate.current = new Promise<void>((resolve) => { release = resolve; });
    killGate.calls = 0;
    const mock = createQueryMock({ spawnRuntime: true, messages: [SESSION_MESSAGE], stallAfterMessages: true });
    mock.interruptMock.mockReturnValue(new Promise(() => {}));
    const runner = createClaudeCodeRunner({ createQuery: mock.createQuery });
    const execution = runner.execute(process.cwd(), "hello", { cliType: "claude-code", threadId: "thread_test", interactionBridge: { request: vi.fn(), cancel: vi.fn() } });
    try {
      await execution.next();
      runner.abort();
      expect(mock.interruptMock).toHaveBeenCalled();
      const returned = execution.return({});
      let stopped = false;
      const shutdown = runner.shutdown().then(() => { stopped = true; });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(killGate.calls).toBe(1);
      expect(mock.closeMock).not.toHaveBeenCalled();
      expect(stopped).toBe(false);
      release();
      await Promise.all([returned, shutdown]);
      expect(mock.closeMock).toHaveBeenCalled();
    } finally {
      Object.defineProperty(process, "platform", platform);
      killGate.current = undefined;
      mock.child()?.kill("SIGKILL");
    }
  });

  // A steered turn ends the input on its result, which could come while a hard Stop's kill runs (CR3 #4).
  it("on Windows, a steered result during a hard Stop leaves the input open until the tree kill ends", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: "win32" });
    let release!: () => void;
    killGate.current = new Promise<void>((resolve) => { release = resolve; });
    killGate.calls = 0;
    let deliver!: () => void;
    const delivered = new Promise<void>((resolve) => { deliver = resolve; });
    let child: ChildProcess | undefined;
    let inputEnded = false;
    const closeMock = vi.fn();
    const createQuery = vi.fn((params: QueryParams): Query => {
      async function* stream(): AsyncGenerator<SDKMessage, void> {
        child = params.options!.spawnClaudeCodeProcess!({ command: process.execPath, args: ["-e", "setTimeout(() => {}, 6e4)"], cwd: process.cwd(), env: process.env, signal: new AbortController().signal }) as unknown as ChildProcess;
        yield SESSION_MESSAGE;
        await delivered;
        yield SUCCESS_RESULT;
        await new Promise<never>(() => {});
      }
      void (async () => {
        for await (const frame of params.prompt as AsyncIterable<SDKUserMessage>) void frame;
        inputEnded = true;
      })();
      return Object.assign(stream(), { close: closeMock, interrupt: vi.fn().mockRejectedValue(new Error("control channel closed")) }) as unknown as Query;
    });
    const runner = createClaudeCodeRunner({ createQuery });
    const execution = runner.execute(process.cwd(), "hello", { cliType: "claude-code", threadId: "thread_test", steerEnabled: true });
    try {
      await execution.next();
      expect(runner.steer?.({ prompt: "more", inputFormat: "prompt" })).toBe(true);
      runner.abort();
      const run = drain(execution).catch(() => undefined);
      await vi.waitFor(() => expect(killGate.calls).toBe(1));
      deliver();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(inputEnded).toBe(false);
      release();
      await run;
      await vi.waitFor(() => expect(inputEnded).toBe(true));
    } finally {
      Object.defineProperty(process, "platform", platform);
      killGate.current = undefined;
      child?.kill("SIGKILL");
    }
  });

  // A consumer can stop after a yield without returning the iterator, so finally never runs (CR3 #5).
  it("shutdown removes the settings of a stopped run whose iterator was never returned", async () => {
    const mock = createQueryMock({ spawnRuntime: true, messages: [SESSION_MESSAGE], stallAfterMessages: true });
    const runner = createClaudeCodeRunner({ createQuery: mock.createQuery, claudeProviderEnv: { CLAUDE_CODE_USE_BEDROCK: "1" } });
    const execution = runner.execute(process.cwd(), "hello", { cliType: "claude-code", threadId: "thread_test" });
    try {
      await execution.next();
      const dir = dirname(mock.calls[0]!.options!.extraArgs!.settings!);
      runner.abort();
      await runner.shutdown();
      expect(existsSync(dir)).toBe(false);
    } finally {
      mock.child()?.kill("SIGKILL");
    }
  }, ACL_TIMEOUT);

  // The processor runs queued turns on one runner, and the last turn's Claude Code may still be exiting (CR2 #4).
  it("a Stop while the next turn prepares launches nothing and leaves the previous turn's process alone", async () => {
    const mock = createQueryMock({ spawnRuntime: true, runtimeScript: "setTimeout(() => {}, 6e4)", messages: [SESSION_MESSAGE, SUCCESS_RESULT] });
    const runner = createClaudeCodeRunner({ createQuery: mock.createQuery });
    await drain(runner.execute(process.cwd(), "first", { cliType: "claude-code", threadId: "thread_test" }));
    const previous = mock.child() as unknown as ChildProcess;
    let release!: () => void;
    const resolved = new Promise<void>((resolve) => { release = resolve; });
    resolveExecutableMock.mockImplementationOnce(async () => {
      await resolved;
      return { command: "/mock/claude", args: [], source: "path" as const };
    });
    try {
      const next = drain(runner.execute(process.cwd(), "second", { cliType: "claude-code", threadId: "thread_test" }));
      next.catch(() => {});
      await vi.waitFor(() => expect(resolveExecutableMock).toHaveBeenCalledTimes(2));
      runner.abort();
      release();
      await expect(next).rejects.toThrow("stopped before launch");
      expect(mock.createQuery).toHaveBeenCalledTimes(1);
      expect(isRunning(previous.pid!)).toBe(true);
    } finally {
      previous.kill("SIGKILL");
    }
  });

  // Foreground connect exits right after shutdown, which would cut a pending retry short (CR2 #6).
  it("shutdown waits for a settings folder removal retried after Claude Code exits", async () => {
    let release!: () => void;
    removalGate.current = new Promise<void>((resolve) => { release = resolve; });
    removalGate.failFirst = true;
    removalGate.retried = false;
    const mock = createQueryMock({ spawnRuntime: true, messages: [SESSION_MESSAGE, SUCCESS_RESULT] });
    const runner = createClaudeCodeRunner({ createQuery: mock.createQuery, claudeProviderEnv: { CLAUDE_CODE_USE_BEDROCK: "1" } });
    try {
      await drain(runner.execute(process.cwd(), "hello", { cliType: "claude-code", threadId: "thread_test" }));
      const dir = dirname(mock.calls[0]!.options!.extraArgs!.settings!);
      let stopped = false;
      const shutdown = runner.shutdown().then(() => { stopped = true; });
      mock.child()!.stdin.end();
      await vi.waitFor(() => expect(removalGate.retried).toBe(true), { timeout: ACL_TIMEOUT });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(stopped).toBe(false);
      release();
      await shutdown;
      expect(existsSync(dir)).toBe(false);
    } finally {
      removalGate.current = undefined;
      removalGate.failFirst = false;
      mock.child()?.kill("SIGKILL");
    }
  });

  it("preserves a structured launch failure from the SDK process", async () => {
    const { createQuery } = createQueryMock({ launchInMissingDirectory: true });
    const runner = createClaudeCodeRunner({ createQuery });
    await expect(runner.execute("/convoy-missing-cwd-test", "hello", {
      cliType: "claude-code", threadId: "thread_test",
    }).next()).rejects.toMatchObject({ launchFailed: true });
    await runner.shutdown();
  });

  it.each([
    { prompt: "prompt", fallbacks: undefined, readable: false, resume: "session-prev" },
    { prompt: "/compact", fallbacks: ["older-stop", "saved"], readable: false, resume: "saved" },
    { prompt: "follow up", fallbacks: ["saved"], readable: true, resume: "session-prev" },
    { prompt: "first follow up", fallbacks: [null], readable: false, resume: undefined },
  ])("streams SDK messages and resumes $resume for $prompt", async ({ prompt, fallbacks, readable, resume }) => {
    const { createQuery, calls } = createQueryMock({
      messages: [
        SESSION_MESSAGE,
        makeSdkMessage({ type: "assistant", message: { role: "assistant", content: [] } }),
        SUCCESS_RESULT,
      ],
    });

    const hasSession = vi.fn().mockResolvedValue(readable);
    const runner = createClaudeCodeRunner({ createQuery, hasSession });
    const { chunks, result } = await drain(
      runner.execute("/repo", prompt, {
        threadId: "thread_test",
        cliType: "claude-code",
        continuationId: "session-prev",
        claudeResumeFallbacks: fallbacks,
      })
    );

    expect(chunks).toHaveLength(3);
    expect(chunks[0]?.type).toBe("system");
    expect(chunks[0]?.data).toContain('"session_id":"session-123"');
    expect(chunks[1]?.type).toBe("assistant");
    expect(result?.continuationId).toBe("session-123");

    expect(calls).toHaveLength(1);
    expect(calls[0]?.prompt).toBe(prompt);
    expect(calls[0]?.options?.resume).toBe(resume);
    expect(calls[0]?.options?.forkSession).toBe(resume ? true : undefined);
    if (fallbacks) expect(hasSession).toHaveBeenCalledWith("session-prev", "/repo");
    else expect(hasSession).not.toHaveBeenCalled();
    expect(calls[0]?.options).toMatchObject({
      cwd: "/repo",
      pathToClaudeCodeExecutable: "/mock/claude",
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      settingSources: ["user", "project", "local"],
      systemPrompt: { type: "preset", preset: "claude_code" },
      tools: { type: "preset", preset: "claude_code" },
    });
  });

  // Unlike the mocked resume cases, exercise the SDK's empty result on a filesystem error.
  it.each(["missing", "unreadable"])("handles a %s Claude session store after Stop", async (store) => {
    const { createQuery, calls } = createQueryMock({ messages: [SESSION_MESSAGE, SUCCESS_RESULT] });
    const runner = createClaudeCodeRunner({ createQuery });
    const config = mkdtempSync(join(tmpdir(), "convoy-claude-store-"));
    // A file where the projects folder belongs fails with ENOTDIR on every platform.
    if (store === "unreadable") writeFileSync(join(config, "projects"), "");
    vi.stubEnv("CLAUDE_CONFIG_DIR", config);
    try {
      const run = drain(runner.execute(process.cwd(), "follow up", {
        threadId: "thread_test", cliType: "claude-code",
        continuationId: "11111111-1111-4111-8111-111111111111", claudeResumeFallbacks: [null],
      }));
      if (store === "missing") {
        await run;
        expect(calls).toHaveLength(1);
        expect(calls[0].options?.resume).toBeUndefined();
      } else {
        await expect(run).rejects.toThrow(/ENOTDIR/);
        expect(calls).toHaveLength(0);
      }
    } finally {
      vi.unstubAllEnvs();
      rmSync(config, { recursive: true, force: true });
      await runner.shutdown();
    }
  });

  it("drops thinking_tokens frames and empty thinking deltas", async () => {
    const thinkingDelta = (thinking: string) =>
      makeSdkMessage({
        type: "stream_event",
        session_id: "session-123",
        parent_tool_use_id: null,
        event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking, estimated_tokens: 50 } },
      });
    const { createQuery } = createQueryMock({
      messages: [
        SESSION_MESSAGE,
        makeSdkMessage({ type: "system", subtype: "thinking_tokens", estimated_tokens: 50, estimated_tokens_delta: 50, session_id: "session-123" }),
        thinkingDelta(""),
        thinkingDelta("real thought"),
        SUCCESS_RESULT,
      ],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    const { chunks } = await drain(
      runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" })
    );

    const data = chunks.map((chunk) => chunk.data).join("\n");
    expect(data).not.toContain("thinking_tokens");
    expect(chunks.filter((chunk) => chunk.type === "stream_event")).toHaveLength(1);
    expect(data).toContain("real thought");
  });

  it("gives the profile provider env to the Claude child and a private --settings file, never argv (OS-2705)", async () => {
    const providerEnv = {
      CLAUDE_CODE_USE_BEDROCK: "1",
      CLAUDE_CODE_USE_MANTLE: "0",
      AWS_BEARER_TOKEN_BEDROCK: "tok-secret",
    };
    const { createQuery, calls, settingsFiles } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({ createQuery, claudeProviderEnv: providerEnv });
    await drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }));

    expect(calls[0]?.options).toMatchObject({ env: providerEnv });
    expect(calls[0]?.options?.env).not.toHaveProperty("CONVOY_CLAUDE_PROVIDER_ENV");
    const settings = calls[0]?.options?.extraArgs?.settings;
    expect(settings).not.toContain("tok-secret");
    expect(settingsFiles).toEqual([{ path: settings, content: JSON.stringify({ env: providerEnv }), mode: FILE_MODE }]);
    expect(existsSync(settings!)).toBe(false);
  });

  it("runs a model@key message on that key's env, and fails before spawn on a key it was not given (OS-2802)", async () => {
    const keyEnv = { CLAUDE_CODE_USE_BEDROCK: "1", AWS_BEARER_TOKEN_BEDROCK: "key-token" };
    const { createQuery, calls, settingsFiles } = createQueryMock({ messages: [SESSION_MESSAGE, SUCCESS_RESULT] });
    const runner = createClaudeCodeRunner({ createQuery, claudeProviderEnv: { CLAUDE_CODE_USE_BEDROCK: "0" }, claudeKeyEnvs: { "work-bedrock": keyEnv } });
    await drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code", cliModel: "opus-5-5@work-bedrock" }));
    expect(calls[0]?.options).toMatchObject({ env: keyEnv });
    expect(settingsFiles[0]?.content).toBe(JSON.stringify({ env: keyEnv }));

    await expect(drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code", cliModel: "opus-5-5@gone" })))
      .rejects.toThrow('Key "gone" is not available on this connection');
    // Names of inherited object properties are keys like any other, not lookups that hit Object.prototype.
    for (const inherited of ["constructor", "toString"]) {
      await expect(drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code", cliModel: `opus-5-5@${inherited}` })))
        .rejects.toThrow(`Key "${inherited}" is not available`);
    }
    expect(calls).toHaveLength(1);
    // An isolated project's managed binding takes extra keys the same way (OS-2835).
    const managed = createClaudeCodeRunner({ createQuery, claudeAuth: { mode: "mantle", secret: "m", region: "us-east-1" }, claudeKeyEnvs: { "work-bedrock": keyEnv } });
    await drain(managed.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code", cliModel: "opus-5-5@work-bedrock" }));
    expect(calls[1]?.options).toMatchObject({ env: keyEnv });
    await expect(drain(managed.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code", cliModel: "opus-5-5@gone" })))
      .rejects.toThrow('Key "gone" is not available');
    expect(calls).toHaveLength(2);
  });

  // docs/specs/agent-attribution.md#the-convoy-cli-supplies-the-mcp-server-on-every-run
  it("supplies the Convoy MCP server through a private --mcp-config file, never argv or env", async () => {
    const { createQuery, calls, settingsFiles } = createQueryMock({ messages: [SESSION_MESSAGE, SUCCESS_RESULT] });
    const runner = createClaudeCodeRunner({ createQuery, convoyMcp: { url: "https://x.convex.site/api/mcp?project=acme/OS", apiKey: "sk_user_k" } });
    await drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code", threadContext: "ctx.sig" }));

    const options = calls[0]!.options!;
    const mcpConfig = options.extraArgs?.["mcp-config"];
    expect(mcpConfig).toMatch(/mcp\.json$/);
    expect(options.extraArgs?.settings).toBeUndefined();
    expect(JSON.stringify(options.env)).not.toContain("sk_user_k");
    expect(settingsFiles).toEqual([{
      path: mcpConfig,
      content: JSON.stringify({
        mcpServers: {
          convoy: {
            type: "http",
            url: "https://x.convex.site/api/mcp?project=acme/OS",
            headers: { Authorization: "Bearer sk_user_k", "X-Convoy-Thread-Context": "ctx.sig" },
          },
        },
      }),
      mode: FILE_MODE,
    }]);
    expect(existsSync(mcpConfig!)).toBe(false);
  });

  it("names the settings folder after its process and sweeps only folders a dead CLI left behind (OS-2016, OS-2984)", async () => {
    const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
    const base = realpathSync(mkdtempSync(join(tmpdir(), "cv-sweep-")));
    for (const name of ["TMPDIR", "TMP", "TEMP"]) vi.stubEnv(name, base);
    const folder = (name: string, files: string[] = ["settings.json"]) => {
      const dir = join(base, name);
      mkdirSync(dir);
      for (const file of files) writeFileSync(join(dir, file), "{}");
      return dir;
    };
    const dead = folder(`convoy-claude-settings-${deadPid}-a1B2c3`, ["settings.json", "mcp.json"]);
    const live = folder(`convoy-claude-settings-${process.pid}-d4E5f6`);
    const unrelated = folder(`convoy-claude-settings-x${deadPid}-g7H8i9`);
    // A name that only starts like Convoy's (CR2 #7), and one Convoy could have made holding someone's files (CR1 #4).
    const backup = folder(`convoy-claude-settings-${deadPid}-backup-old`);
    const foreign = folder(`convoy-claude-settings-${deadPid}-j1K2l3`, ["settings.json", "notes.txt"]);
    const target = folder("convoy-claude-link-target");
    const linked = join(base, `convoy-claude-settings-${deadPid}-m4N5o6`);
    symlinkSync(target, linked, "junction");
    try {
      const { createQuery, calls } = createQueryMock({ messages: [SESSION_MESSAGE, SUCCESS_RESULT] });
      const runner = createClaudeCodeRunner({ createQuery, claudeProviderEnv: { CLAUDE_CODE_USE_BEDROCK: "1" } });
      await expect.poll(() => existsSync(dead), { timeout: ACL_TIMEOUT }).toBe(false);
      await drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }));
      expect(basename(join(calls[0]!.options!.extraArgs!.settings!, ".."))).toMatch(new RegExp(`^convoy-claude-settings-${process.pid}-`));
      // After the run, so a wrongly removed folder has had time to go.
      expect([live, unrelated, target].map(existsSync)).toEqual([true, true, true]);
      expect(readdirSync(backup)).toEqual(["settings.json"]);
      expect(readdirSync(foreign).sort()).toEqual(["notes.txt", "settings.json"]);
      expect(lstatSync(linked).isSymbolicLink()).toBe(true);
      expect(readdirSync(target)).toEqual(["settings.json"]);
    } finally {
      vi.unstubAllEnvs();
      rmSync(base, { recursive: true, force: true });
    }
  }, ACL_TIMEOUT);

  // The privacy check can take seconds on Windows; a Stop or shutdown then must launch nothing (CR1 #12).
  it("launches nothing and leaves no settings when stopped or shut down while the settings folder is prepared (OS-2984)", async () => {
    for (const stop of ["abort", "shutdown"] as const) {
      let release!: () => void;
      privateDirGate.current = new Promise<void>((resolve) => { release = resolve; });
      const { createQuery } = createQueryMock({ messages: [SESSION_MESSAGE, SUCCESS_RESULT] });
      const runner = createClaudeCodeRunner({ createQuery, claudeProviderEnv: { AWS_BEARER_TOKEN_BEDROCK: "secret" } });
      const run = drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }));
      run.catch(() => {});
      await vi.waitFor(() => expect(privateDirGate.waiting).toBe(true), { timeout: ACL_TIMEOUT });
      const stopped = stop === "abort" ? Promise.resolve(runner.abort()) : runner.shutdown();
      release();
      await stopped;
      await expect(run).rejects.toThrow();
      expect(createQuery).not.toHaveBeenCalled();
      expect(existsSync(privateDirGate.made!)).toBe(false);
      privateDirGate.current = undefined;
    }
  });

  it("keeps each concurrent run's settings apart and removes only its own (OS-2984)", async () => {
    const files: string[] = [];
    const stalled = createQueryMock({ messages: [SESSION_MESSAGE], stallAfterMessages: true });
    const first = createClaudeCodeRunner({ createQuery: stalled.createQuery, claudeProviderEnv: { CLAUDE_CODE_USE_BEDROCK: "1", AWS_BEARER_TOKEN_BEDROCK: "one" } });
    const running = first.execute("/repo", "prompt", { threadId: "thread_a", cliType: "claude-code" });
    await running.next();
    files.push(stalled.calls[0]!.options!.extraArgs!.settings!);
    const done = createQueryMock({ messages: [SESSION_MESSAGE, SUCCESS_RESULT] });
    const second = createClaudeCodeRunner({ createQuery: done.createQuery, claudeProviderEnv: { CLAUDE_CODE_USE_BEDROCK: "1", AWS_BEARER_TOKEN_BEDROCK: "two" } });
    await drain(second.execute("/repo", "prompt", { threadId: "thread_b", cliType: "claude-code" }));
    files.push(done.calls[0]!.options!.extraArgs!.settings!);
    expect(files[0]).not.toBe(files[1]);
    expect(existsSync(files[1]!)).toBe(false);
    expect(readFileSync(files[0]!, "utf8")).toContain('"one"');
    // The mock stream ignores close(); returning the suspended run takes the runner's cleanup path.
    first.abort();
    await running.return({});
    expect(existsSync(files[0]!)).toBe(false);
  }, ACL_TIMEOUT);

  it("refuses to write keys into a temp folder other accounts can open, before launching anything (OS-2984)", async () => {
    const shared = mkdtempSync(join(tmpdir(), "cv-shared-temp-"));
    if (process.platform === "win32") execFileSync("icacls.exe", [shared, "/grant", "*S-1-5-32-545:(OI)(CI)(RX)"], { stdio: "ignore" });
    else chmodSync(shared, 0o777);
    vi.stubEnv("TMPDIR", shared);
    vi.stubEnv("TMP", shared);
    vi.stubEnv("TEMP", shared);
    try {
      const { createQuery } = createQueryMock({ messages: [SESSION_MESSAGE, SUCCESS_RESULT] });
      const runner = createClaudeCodeRunner({ createQuery, claudeProviderEnv: { AWS_BEARER_TOKEN_BEDROCK: "secret" } });
      await expect(drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" })))
        .rejects.toThrow(/Convoy can't keep Claude Code's settings private: .*(writable by other accounts|grants access to S-1-5-32-545)/);
      expect(createQuery).not.toHaveBeenCalled();
      expect(readdirSync(shared)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      rmSync(shared, { recursive: true, force: true });
    }
  }, ACL_TIMEOUT);

  it("runs ultracode as xhigh effort plus the ultracode setting, merged with the provider env", async () => {
    const providerEnv = { CLAUDE_CODE_USE_BEDROCK: "1" };
    const { createQuery, calls, settingsFiles } = createQueryMock({ messages: [SESSION_MESSAGE, SUCCESS_RESULT] });
    const runner = createClaudeCodeRunner({ createQuery, claudeProviderEnv: providerEnv });
    await drain(runner.execute("/repo", "prompt", {
      threadId: "thread_test", cliType: "claude-code", resolvedCliEffort: "ultracode",
    }));

    expect(calls[0]?.options).toMatchObject({ effort: "xhigh" });
    expect(settingsFiles[0]?.content).toBe(JSON.stringify({ env: providerEnv, ultracode: true }));
  });

  it("gives a managed AWS credential to the Claude child only, and refuses a disabled one (OS-2108)", async () => {
    const { createQuery, calls, settingsFiles } = createQueryMock({ messages: [SESSION_MESSAGE, SUCCESS_RESULT] });
    const runner = createClaudeCodeRunner({ createQuery, claudeAuth: { mode: "mantle", secret: "aws-token", region: "us-east-1" } });
    await drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }));
    const env = {
      CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_USE_MANTLE: "1", CLAUDE_CODE_USE_VERTEX: "0", CLAUDE_CODE_USE_FOUNDRY: "0",
      AWS_BEARER_TOKEN_BEDROCK: "aws-token", AWS_REGION: "us-east-1",
    };
    expect(calls[0]?.options).toMatchObject({ env });
    expect(settingsFiles[0]?.content).toBe(JSON.stringify({ env }));
    expect(calls[0]?.options?.extraArgs?.settings).not.toContain("aws-token");
    expect(JSON.stringify(process.env)).not.toContain("aws-token");
    const disabled = createClaudeCodeRunner({ createQuery, claudeAuth: { mode: "disabled" } });
    await expect(drain(disabled.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }))).rejects.toThrow(
      "Claude Code is disabled for this project"
    );
    expect(calls).toHaveLength(1);
  });

  const MANAGED_ANTHROPIC_ACCOUNT = { apiProvider: "firstParty", apiKeySource: "ANTHROPIC_API_KEY" };

  it("selects a managed Anthropic API key over every other credential source (OS-2016)", async () => {
    const { createQuery, calls, settingsFiles } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT], accountInfo: async () => MANAGED_ANTHROPIC_ACCOUNT,
    });
    const runner = createClaudeCodeRunner({ createQuery, claudeAuth: { mode: "anthropic", secret: "sk-ant-managed" } });
    await drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }));
    const env = {
      CLAUDE_CODE_USE_BEDROCK: "0", CLAUDE_CODE_USE_MANTLE: "0", CLAUDE_CODE_USE_VERTEX: "0", CLAUDE_CODE_USE_FOUNDRY: "0",
      ANTHROPIC_AUTH_TOKEN: "", ANTHROPIC_CUSTOM_HEADERS: "", ANTHROPIC_API_KEY: "sk-ant-managed", ANTHROPIC_BASE_URL: "https://api.anthropic.com",
    };
    expect(calls[0]?.options).toMatchObject({ env });
    expect(settingsFiles[0]?.content).toBe(JSON.stringify({ env }));
    expect(JSON.stringify(calls[0]?.options?.extraArgs)).not.toContain("sk-ant-managed");
    expect(JSON.stringify(process.env)).not.toContain("sk-ant-managed");
  });

  it("sends the prompt only after Claude Code confirms it will use the managed Anthropic key (OS-2016)", async () => {
    const firstFrame = async (prompt: QueryParams["prompt"] | undefined) => {
      if (!prompt || typeof prompt === "string") return prompt;
      return Promise.race([prompt[Symbol.asyncIterator]().next().then(() => "sent"), new Promise((r) => setTimeout(() => r("held"), 50))]);
    };
    const gateway = createQueryMock({ messages: [SESSION_MESSAGE, SUCCESS_RESULT], accountInfo: async () => ({ apiProvider: "gateway" }) });
    const blocked = createClaudeCodeRunner({ createQuery: gateway.createQuery, claudeAuth: { mode: "anthropic", secret: "sk-ant-managed" } });
    await expect(drain(blocked.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }))).rejects.toThrow(
      "would not use the assigned Anthropic key"
    );
    expect(await firstFrame(gateway.calls[0]?.prompt)).toBe("held");

    const direct = createQueryMock({ messages: [SESSION_MESSAGE, SUCCESS_RESULT], accountInfo: async () => MANAGED_ANTHROPIC_ACCOUNT });
    const allowed = createClaudeCodeRunner({ createQuery: direct.createQuery, claudeAuth: { mode: "anthropic", secret: "sk-ant-managed" } });
    await drain(allowed.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }));
    expect(await firstFrame(direct.calls[0]?.prompt)).toBe("sent");

    // A config.toml API key picked per message gets the same check (OS-2807).
    const keyed = createQueryMock({ messages: [SESSION_MESSAGE, SUCCESS_RESULT], accountInfo: async () => ({ apiProvider: "firstParty", apiKeySource: "/login managed key" }) });
    const keyedRunner = createClaudeCodeRunner({ createQuery: keyed.createQuery, claudeKeyEnvs: { api: buildProviderKeyEnv({ provider: "anthropic-api", token: "sk-ant-api" }) } });
    await expect(drain(keyedRunner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code", cliModel: "opus-5-5@api" }))).rejects.toThrow(
      "would not use the assigned Anthropic key"
    );
    expect(await firstFrame(keyed.calls[0]?.prompt)).toBe("held");

  });

  it("passes no extraArgs without a provider env marker", async () => {
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    await drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }));

    expect(calls[0]?.options?.extraArgs).toBeUndefined();
  });

  it("omits includePartialMessages by default", async () => {
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    await drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }));

    expect(calls[0]?.options?.includePartialMessages).toBeUndefined();
  });

  it("passes includePartialMessages when partial streaming is enabled", async () => {
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({
      createQuery,
      includePartialMessages: true,
    });
    await drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }));

    expect(calls[0]?.options?.includePartialMessages).toBe(true);
  });

  it("omits sandbox options by default", async () => {
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    await drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }));

    expect(calls[0]?.options?.sandbox).toBeUndefined();
    expect(calls[0]?.options?.additionalDirectories).toBeUndefined();
  });

  it("enables the OS sandbox with the profile paths when isolated (OS-1242)", async () => {
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({
      createQuery,
      sandbox: { writableRoots: ["/repos/a", "/repos/b"] },
    });
    await drain(runner.execute("/repos/a", "prompt", { threadId: "thread_test", cliType: "claude-code" }));

    expect(calls[0]?.options?.sandbox).toEqual({
      enabled: true,
      allowUnsandboxedCommands: false,
      filesystem: { allowWrite: ["/repos/a", "/repos/b"] },
    });
    expect(calls[0]?.options?.additionalDirectories).toEqual(["/repos/a", "/repos/b"]);
  });

  it("adds a repo thread's project folder as an additional directory, isolated or not", async () => {
    const { createQuery, calls } = createQueryMock({ messages: [SESSION_MESSAGE, SUCCESS_RESULT] });
    const open = createClaudeCodeRunner({ createQuery });
    await drain(open.execute("/acme/new-app", "prompt", { threadId: "thread_test", cliType: "claude-code", additionalDirectories: ["/acme"] }));
    const isolated = createClaudeCodeRunner({ createQuery, sandbox: { writableRoots: ["/acme"] } });
    await drain(isolated.execute("/acme/new-app", "prompt", { threadId: "thread_test", cliType: "claude-code", additionalDirectories: ["/acme"] }));

    expect(calls[0]?.options?.additionalDirectories).toEqual(["/acme"]);
    expect(calls[0]?.options?.sandbox).toBeUndefined();
    expect(calls[1]?.options?.additionalDirectories).toEqual(["/acme"]);
  });

  it("omits the file-tool guard hook when not isolated", async () => {
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    await drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }));

    expect(calls[0]?.options?.hooks).toBeUndefined();
  });

  it("blocks file tools outside the sandbox roots via a PreToolUse hook (OS-1242)", async () => {
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({
      createQuery,
      sandbox: { writableRoots: ["/repos/a"] },
    });
    await drain(runner.execute("/worktrees/w1", "prompt", { threadId: "thread_test", cliType: "claude-code" }));

    const matchers = calls[0]?.options?.hooks?.PreToolUse;
    expect(matchers).toHaveLength(1);
    const hook = matchers?.[0]?.hooks[0];
    if (!hook) throw new Error("guard hook missing");

    const invoke = (toolName: string, toolInput: Record<string, unknown>) =>
      hook(
        {
          hook_event_name: "PreToolUse",
          tool_name: toolName,
          tool_input: toolInput,
          tool_use_id: "tu-1",
          session_id: "session-123",
          transcript_path: "/x",
          cwd: "/worktrees/w1",
        } as Parameters<typeof hook>[0],
        "tu-1",
        { signal: new AbortController().signal }
      );

    // Outside every root → blocked.
    await expect(invoke("Write", { file_path: "/tmp/evil.txt" })).resolves.toMatchObject({
      decision: "block",
    });
    // Traversal escape resolved before checking → blocked.
    await expect(
      invoke("Edit", { file_path: "/repos/a/../../etc/hosts" })
    ).resolves.toMatchObject({ decision: "block" });
    await expect(
      invoke("NotebookEdit", { notebook_path: "/home/user/nb.ipynb" })
    ).resolves.toMatchObject({ decision: "block" });

    // Inside a writable root or the cwd (worktrees) → allowed.
    await expect(invoke("Write", { file_path: "/repos/a/src/x.ts" })).resolves.toEqual({});
    await expect(invoke("Edit", { file_path: "relative/inside-cwd.ts" })).resolves.toEqual({});

    // Non-file tools pass through untouched.
    await expect(invoke("Bash", { command: "ls" })).resolves.toEqual({});
  });

  it("passes the resolved Claude model through the model option", async () => {
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    await drain(
      runner.execute("/repo", "prompt", {
        threadId: "thread_test",
        cliType: "claude-code",
        cliModel: "opus",
        resolvedCliModel: "claude-opus-4-6",
      })
    );

    expect(calls[0]?.options?.model).toBe("claude-opus-4-6");
  });

  it.each([undefined, "previous-session"])("forwards Opus 5.5 for continuation %s", async (continuationId) => {
    const { createQuery, calls } = createQueryMock({ messages: [SESSION_MESSAGE, SUCCESS_RESULT] });
    const runner = createClaudeCodeRunner({ createQuery });
    await drain(runner.execute("/repo", "prompt", {
      threadId: "thread_test", cliType: "claude-code", cliModel: "opus-5-5",
      resolvedCliModel: "claude-opus-5-5", resolvedCliEffort: "high", continuationId,
    }));
    expect(calls[0]?.options).toMatchObject({ model: "claude-opus-5-5", effort: "high" });
    expect(calls[0]?.options?.resume).toBe(continuationId);
    expect(calls[0]?.options?.thinking).toBeUndefined();
    if (continuationId) expect(calls[0]?.options?.forkSession).toBe(true);
  });

  it("omits the model option when the default Claude model is selected", async () => {
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    await drain(
      runner.execute("/repo", "prompt", {
        threadId: "thread_test",
        cliType: "claude-code",
        cliModel: "default",
      })
    );

    expect(calls[0]?.options?.model).toBeUndefined();
  });

  it("uses permissionMode=plan with the appended plan system prompt for plan runs", async () => {
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    await drain(
      runner.execute("/repo", "prompt", {
        threadId: "thread_test",
        cliType: "claude-code",
        cliMode: "plan",
      })
    );

    expect(calls[0]?.options).toMatchObject({
      permissionMode: "plan",
      systemPrompt: {
        type: "preset",
        preset: "claude_code",
        append: `${PLAN_MODE_SYSTEM_PROMPT}\n\n${CONVOY_INSTRUCTIONS}`,
      },
    });
    expect(calls[0]?.options?.allowDangerouslySkipPermissions).toBe(true);
  });

  it("does not append the plan system prompt for agent runs", async () => {
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    await drain(
      runner.execute("/repo", "prompt", {
        threadId: "thread_test",
        cliType: "claude-code",
        cliMode: "agent",
      })
    );

    expect(calls[0]?.options?.permissionMode).toBe("bypassPermissions");
    expect(calls[0]?.options?.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      // The thread-identity line (OS-1223) rides the append on every run.
      append: CONVOY_INSTRUCTIONS,
    });
  });

  it("installs canUseTool in bypass/agent mode so AskUserQuestion still waits", async () => {
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    await drain(
      runner.execute("/repo", "prompt", {
        threadId: "thread_test",
        cliType: "claude-code",
        cliMode: "agent",
        interactionBridge: {
          request: async () => JSON.stringify({ answers: {} }),
          cancel: () => {},
        },
      })
    );

    expect(calls[0]?.options?.permissionMode).toBe("bypassPermissions");
    // Without it, tools flagged requiresUserInteraction resolve unanswered.
    expect(calls[0]?.options?.canUseTool).toBeTypeOf("function");
    // The control channel needs streaming input held open for the run.
    expect(typeof calls[0]?.prompt).not.toBe("string");
  });

  it.each(["agent", "plan", "default"] as const)("bridges MCP forms in %s mode with schema and server identity", async (cliMode) => {
    const { createQuery, calls } = createQueryMock({ messages: [SESSION_MESSAGE, SUCCESS_RESULT] });
    const request = vi.fn().mockResolvedValue(JSON.stringify({ action: "accept", content: { count: 2 } }));
    const runner = createClaudeCodeRunner({ createQuery });
    await drain(runner.execute("/repo", "prompt", {
      threadId: "thread_test", cliType: "claude-code", cliMode,
      interactionBridge: { request, cancel: vi.fn() },
    }));
    const callback = calls[0]?.options?.onElicitation;
    expect(callback).toBeTypeOf("function");
    const input = { serverName: "survey", message: "How many?", requestedSchema: {
      type: "object", properties: { count: { type: "integer", minimum: 1 } }, required: ["count"],
    } };
    expect(await callback?.(input, { signal: new AbortController().signal, requestId: "request-1" })).toEqual({ action: "accept", content: { count: 2 } });
    expect(JSON.parse(request.mock.calls[0][0].payloadJson)).toMatchObject({
      ...input, mode: "form", elicitation: true, isBlocking: true,
    });
  });

  it.each([
    [{ api_error_status: 529 }, "overloaded (529)"],
    [{ terminal_reason: "prompt_too_long" }, "context window"],
    // The context window, not a usage limit (OS-2662).
    [{ terminal_reason: "blocking_limit" }, "the conversation reached the context window limit"],
    [{ terminal_reason: "api_error" }, "API errors"],
  ])("fails success-tagged structured errors %j", async (fields, message) => {
    const { createQuery } = createQueryMock({ messages: [SESSION_MESSAGE, makeSdkMessage({ ...SUCCESS_RESULT, result: "", ...fields })] });
    const runner = createClaudeCodeRunner({ createQuery });
    await expect(drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }))).rejects.toThrow(message);
  });

  it("keeps the API error Claude reported next to the terminal reason (OS-2298)", async () => {
    const { createQuery } = createQueryMock({ messages: [SESSION_MESSAGE,
      makeSdkMessage({ type: "assistant", session_id: "session-123", message: {
        model: "<synthetic>", role: "assistant", content: [{ type: "text", text: "API Error: Connection error." }],
      } }),
      makeSdkMessage({ ...SUCCESS_RESULT, is_error: true, terminal_reason: "api_error", result: "API Error: Connection error." }),
    ] });
    const runner = createClaudeCodeRunner({ createQuery });
    await expect(drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" })))
      .rejects.toThrow(/^Claude gave up after repeated API errors\. API Error: Connection error\.$/);
  });

  describe("run failure reason: usage limit (OS-2662), API error (OS-2798)", () => {
    const limitMessages = (rateLimitEvent: boolean) => [
      SESSION_MESSAGE,
      ...(rateLimitEvent
        ? [makeSdkMessage({ type: "rate_limit_event", session_id: "session-123", rate_limit_info: { status: "rejected", resetsAt: 1_800_000_000, rateLimitType: "five_hour" } })]
        : []),
      makeSdkMessage({ type: "assistant", session_id: "session-123", error: "rate_limit", message: {
        model: "<synthetic>", role: "assistant", content: [{ type: "text", text: "You've hit your limit · resets 3pm" }],
      } }),
      makeSdkMessage({ ...SUCCESS_RESULT, is_error: true, terminal_reason: "api_error", result: "You've hit your limit · resets 3pm" }),
    ];
    const failureOf = async (messages: SDKMessage[]) => {
      const { createQuery } = createQueryMock({ messages });
      const runner = createClaudeCodeRunner({ createQuery });
      const error = await drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" })).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(RunnerExecutionError);
      return (error as RunnerExecutionError).failure;
    };

    it("reports a rejected rate_limit_event plus error rate_limit as a usage limit, reset time in ms", async () => {
      expect(await failureOf(limitMessages(true))).toEqual({ reason: "usageLimit", resetsAt: 1_800_000_000_000, limitResetsAt: 1_800_000_000_000, scope: "account" });
    });

    const event = (rateLimitInfo: Record<string, unknown>) =>
      makeSdkMessage({ type: "rate_limit_event", session_id: "session-123", rate_limit_info: rateLimitInfo });
    const [session, , limitError, limitResult] = limitMessages(true);

    it("scopes the limit to the run's model unless its window covers every model (OS-2974)", async () => {
      const scopeOf = async (rateLimitType?: string) =>
        (await failureOf([session!, event({ status: "rejected", ...(rateLimitType ? { rateLimitType } : {}) }), limitError!, limitResult!]) as { scope?: string } | undefined)?.scope;
      expect(await Promise.all(["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "overage", "seven_day_overage_included", undefined].map(scopeOf)))
        .toEqual(["account", "account", "model", "model", "model", "model", "model"]);
    });

    it("decides from the latest rate_limit_event: a later one without a reset drops the old reset, an allowed one clears it", async () => {
      expect(await failureOf([session!, event({ status: "rejected", resetsAt: 1_700_000_000 }), event({ status: "rejected" }), limitError!, limitResult!]))
        .toEqual({ reason: "usageLimit", scope: "model" });
      expect(await failureOf([session!, event({ status: "rejected", resetsAt: 1_700_000_000 }), event({ status: "allowed" }), limitError!, limitResult!]))
        .toEqual({ reason: "apiError" });
    });

    it("treats a rejected window on a run using extra usage as a capacity error", async () => {
      expect(await failureOf([session!, event({ status: "rejected", resetsAt: 1_800_000_000, isUsingOverage: true }), limitError!, limitResult!]))
        .toEqual({ reason: "apiError" });
    });

    it("needs the last top-level assistant message to carry the rate_limit error", async () => {
      const later = makeSdkMessage({ type: "assistant", session_id: "session-123", message: {
        model: "claude", role: "assistant", content: [{ type: "text", text: "Something else broke" }],
      } });
      const subagentError = makeSdkMessage({ ...(limitError as unknown as Record<string, unknown>), parent_tool_use_id: "toolu_1" });
      expect(await failureOf([session!, event({ status: "rejected", resetsAt: 1_800_000_000 }), limitError!, later, limitResult!])).toBeUndefined();
      expect(await failureOf([session!, event({ status: "rejected", resetsAt: 1_800_000_000 }), subagentError, limitResult!])).toBeUndefined();
    });

    it.each([
      ["uncancelled", false, { reason: "usageLimit", resetsAt: 1_800_000_000_000, limitResetsAt: 1_800_000_000_000, scope: "model" }],
      // A graceful abort leaves the hard-abort signal unset until its fallback fires.
      ["gracefully cancelled", true, undefined],
    ] as const)("keeps the usage limit on an SDK throw after the signals: %s run", async (_label, cancel, expected) => {
      const { createQuery } = createQueryMock({
        messages: [session!, event({ status: "rejected", resetsAt: 1_800_000_000 }), limitError!],
        throwAfterMessages: new Error("Claude Code process exited with code 1"),
      });
      const runner = createClaudeCodeRunner({ createQuery });
      const generator = runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code", steerEnabled: true });
      let error: unknown;
      try {
        for (let next = await generator.next(); !next.done; next = await generator.next()) {
          if (cancel && next.value.type === "assistant") runner.abort();
        }
      } catch (caught) {
        error = caught;
      }
      expect((error as RunnerExecutionError).failure).toEqual(expected);
    });

    it("treats a 429 with no rejected rate_limit_event (API key, Bedrock) as a capacity error", async () => {
      expect(await failureOf(limitMessages(false))).toEqual({ reason: "apiError" });
    });

    // OS-2798: the provider's status when Claude reports one, else the assistant message's error code.
    const apiErrorMessages = (assistantError: string | undefined, status?: number) => [
      SESSION_MESSAGE,
      makeSdkMessage({ type: "assistant", session_id: "session-123", ...(assistantError ? { error: assistantError } : {}), message: {
        model: "<synthetic>", role: "assistant", content: [{ type: "text", text: "API Error" }],
      } }),
      makeSdkMessage({ ...SUCCESS_RESULT, is_error: true, terminal_reason: "api_error", result: "API Error", ...(status ? { api_error_status: status } : {}) }),
    ];
    it.each([
      ["a Bedrock 503", "unknown", 503, { reason: "apiError" }],
      ["an overloaded 529", "rate_limit", 529, { reason: "apiError" }],
      ["a dropped connection", "unknown", undefined, { reason: "apiError" }],
      ["a server error", "server_error", undefined, { reason: "apiError" }],
      ["a bad request", "invalid_request", 400, undefined],
      ["a 401 named unknown", "unknown", 401, undefined],
      ["a login failure", "authentication_failed", undefined, undefined],
      ["a billing error", "billing_error", undefined, undefined],
    ] as const)("classifies %s", async (_label, assistantError, status, expected) => {
      expect(await failureOf(apiErrorMessages(assistantError, status))).toEqual(expected);
    });
  });

  it("tells a logged-out user to log in on the machine, not to type /login in the thread (OS-2298)", async () => {
    const messages = [SESSION_MESSAGE,
      makeSdkMessage({ type: "assistant", session_id: "session-123", error: "authentication_failed", message: {
        model: "<synthetic>", role: "assistant", content: [{ type: "text", text: "Not logged in · Please run /login" }],
      } }),
      makeSdkMessage({ ...SUCCESS_RESULT, is_error: true, terminal_reason: "api_error", result: "Not logged in · Please run /login" }),
    ];
    const { createQuery } = createQueryMock({ messages });
    const runner = createClaudeCodeRunner({ createQuery });
    const failure = drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }));
    await expect(failure).rejects.toThrow("not in this chat, run claude auth login");
    await expect(failure).rejects.not.toThrow("/login");
    await expect(failure).rejects.toThrow("or add a managed key to the profile.");
    // A connection with other keys points at them as the quicker way out (OS-2802).
    const withKeys = createClaudeCodeRunner({ createQuery: createQueryMock({ messages }).createQuery, claudeKeyEnvs: { "laptop": {}, "work-bedrock": {} } });
    await expect(drain(withKeys.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" })))
      .rejects.toThrow("Pick another key of this connection in the model menu (laptop, work-bedrock), or run claude auth login");

  });

  it.each(["aborted_tools", "aborted_streaming"])("does not fail explicit provider interruption %s", async (terminal_reason) => {
    const { createQuery } = createQueryMock({ messages: [SESSION_MESSAGE, makeSdkMessage({
      type: "result", subtype: "error_during_execution", is_error: true, terminal_reason, errors: [],
    })] });
    const runner = createClaudeCodeRunner({ createQuery });
    await expect(drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }))).resolves.toMatchObject({ result: { continuationId: "session-123" } });
  });

  it("appends the agent prompt to the system prompt preset on every run", async () => {
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    await drain(
      runner.execute("/repo", "prompt", {
        threadId: "thread_test",
        cliType: "claude-code",
        cliMode: "agent",
        agentPrompt: "You are a meticulous reviewer.",
        agentName: "Reviewer",
        workspaceNotice: "Working directory recovered to /workspace.",
        // Resumed run: appends do not survive resume, so it must re-appear.
        continuationId: "session-prev",
      })
    );

    expect(calls[0]?.options?.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append: `You are a meticulous reviewer.\n\n${CONVOY_INSTRUCTIONS}\n\nWorking directory recovered to /workspace.`,
    });
  });

  it("appends the tagged agent block with memory when the thread has a files snapshot", async () => {
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    await drain(
      runner.execute("/repo", "prompt", {
        threadId: "thread_test",
        cliType: "claude-code",
        cliMode: "agent",
        agentPrompt: "You are a meticulous reviewer.",
        agentName: "Reviewer",
        agentFiles: { agentName: "Reviewer", memory: "- Ana owns billing" },
        threadContext: "signed.context",
      })
    );

    const append = (calls[0]?.options?.systemPrompt as { append: string }).append;
    expect(append.startsWith('<agent-instructions agent="Reviewer">\nYou are a meticulous reviewer.\n</agent-instructions>\n\n<agent-memory agent="Reviewer">\n- Ana owns billing\n</agent-memory>\n\n')).toBe(true);
    expect(append).toContain("convoy agent files");
    expect(append.endsWith(convoyInstructions({ threadId: "thread_test", threadContext: "signed.context" }, false))).toBe(true);
  });

  it("composes agent prompt first, then plan instructions, for plan runs", async () => {
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    await drain(
      runner.execute("/repo", "prompt", {
        threadId: "thread_test",
        cliType: "claude-code",
        cliMode: "plan",
        agentPrompt: "You are a meticulous reviewer.",
      })
    );

    expect(calls[0]?.options?.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append: `You are a meticulous reviewer.\n\n${PLAN_MODE_SYSTEM_PROMPT}\n\n${CONVOY_INSTRUCTIONS}`,
    });
  });

  it("strips the Convoy API key from the subprocess environment", async () => {
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    await drain(runner.execute("/repo", "prompt", { threadId: "thread_test", threadContext: "signed.context", cliType: "claude-code" }));

    const env = calls[0]?.options?.env;
    expect(env).toBeDefined();
    expect(env).toHaveProperty("CONVOY_API_KEY", undefined);
    expect(env?.CONVOY_THREAD_ID).toBe("thread_test");
    expect(env?.CONVOY_THREAD_CONTEXT).toBe("signed.context");
    expect(typeof env?.HOME).toBe("string");
  });

  it("honors the CONVOY_CLAUDE_EXECUTABLE override", async () => {
    process.env.CONVOY_CLAUDE_EXECUTABLE = "/custom/claude";
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    await drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }));

    expect(resolveExecutableMock).toHaveBeenCalledWith("claude", {
      executablePath: "/custom/claude",
    });
    expect(calls[0]?.options?.pathToClaudeCodeExecutable).toBe("/custom/claude");
  });

  it("converts stream-json bootstrap frames into SDK user messages", async () => {
    const { createQuery, calls } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const content = [
      { type: "text", text: "hello" },
      {
        type: "image",
        source: { type: "base64", media_type: "image/png", data: "aaaa" },
      },
    ];

    const runner = createClaudeCodeRunner({ createQuery });
    await drain(
      runner.execute("/repo", "prompt", {
        threadId: "thread_test",
        cliType: "claude-code",
        inputFormat: "stream-json",
        bootstrapInput: [{ type: "user", message: { role: "user", content } }],
      })
    );

    const promptInput = calls[0]?.prompt;
    expect(typeof promptInput).not.toBe("string");
    const messages = await collectAsyncIterable(
      promptInput as AsyncIterable<SDKUserMessage>
    );
    expect(messages).toEqual([
      {
        type: "user",
        message: { role: "user", content },
        parent_tool_use_id: null,
        uuid: expect.any(String),
      },
    ]);
  });

  it("fails stream-json runs without valid bootstrap frames", async () => {
    const { createQuery } = createQueryMock();

    const runner = createClaudeCodeRunner({ createQuery });
    const generator = runner.execute("/repo", "prompt", {
      threadId: "thread_test",
      cliType: "claude-code",
      inputFormat: "stream-json",
      bootstrapInput: [],
    });

    await expect(generator.next()).rejects.toThrow(
      "Claude stream-json input requires bootstrapInput frames"
    );
    expect(createQuery).not.toHaveBeenCalled();
  });

  it("fails when a completed run does not emit a continuation id", async () => {
    const { createQuery } = createQueryMock({
      messages: [
        makeSdkMessage({ type: "assistant", message: { role: "assistant", content: [] } }),
      ],
    });

    const runner = createClaudeCodeRunner({ createQuery });

    await expect(
      drain(
        runner.execute("/repo", "prompt", {
          threadId: "thread_test",
          cliType: "claude-code",
          requireContinuation: true,
        })
      )
    ).rejects.toThrow(
      "Claude run completed without session_id/sessionId in stream-json output"
    );
  });

  it("allows completed runs without continuation when continuation is not required", async () => {
    const { createQuery } = createQueryMock({
      messages: [
        makeSdkMessage({ type: "assistant", message: { role: "assistant", content: [] } }),
      ],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    await expect(
      drain(
        runner.execute("/repo", "prompt", {
          threadId: "thread_test",
          cliType: "claude-code",
          requireContinuation: false,
        })
      )
    ).resolves.toMatchObject({ result: {} });
  });

  it("fails runs whose result message reports an error subtype", async () => {
    const { createQuery } = createQueryMock({
      messages: [
        SESSION_MESSAGE,
        makeSdkMessage({
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          session_id: "session-123",
          errors: ["boom"],
        }),
      ],
    });

    const runner = createClaudeCodeRunner({ createQuery });

    let thrown: unknown;
    try {
      await drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }));
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(RunnerExecutionError);
    if (!(thrown instanceof RunnerExecutionError)) return;
    // Diagnostic field names stay out of the failure card (OS-2840).
    expect(thrown.message).toBe("boom");
    expect(thrown.continuationId).toBe("session-123");
  });

  // OS-1807: an API error reaches the SDK as a synthetic assistant message and a
  // `success` result with `is_error`, carrying no `errors[]` — so the failure read
  // "reason=result_success" with nothing to act on.
  it("reports the synthetic assistant text for an errored success result", async () => {
    const { createQuery } = createQueryMock({
      messages: [
        SESSION_MESSAGE,
        makeSdkMessage({
          type: "assistant",
          session_id: "session-123",
          message: {
            model: "<synthetic>",
            role: "assistant",
            stop_reason: "stop_sequence",
            content: [{ type: "text", text: "API Error: 429 rate limit exceeded" }],
          },
        }),
        makeSdkMessage({
          type: "result",
          subtype: "success",
          is_error: true,
          session_id: "session-123",
        }),
      ],
    });

    const runner = createClaudeCodeRunner({ createQuery });

    let thrown: unknown;
    try {
      await drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" }));
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(RunnerExecutionError);
    if (!(thrown instanceof RunnerExecutionError)) return;
    expect(thrown.message).toBe("API Error: 429 rate limit exceeded");
  });

  const SECRET = "token-secret-123";
  it.each([
    ["a key split across stderr reads", { emitStderr: ["Claude auth missing for token-sec", "ret-123\nexiting\n"], throwAfterMessages: new Error("Claude Code process exited with code 1") },
      "Claude Code process exited with code 1", "reason=sdk_error\ndetail=Claude Code process exited with code 1\nstderr:\nClaude auth missing for [redacted]\nexiting"],
    ["a key the SDK error echoes past the truncation point", { throwAfterMessages: new Error(`${"x".repeat(390)} ${SECRET}`) },
      `${"x".repeat(390)} [redacted...`, undefined],
    // Claude's own diagnostic entries stay out of the card but keep their place in the diagnostics.
    ["a key an error result echoes", { messages: [makeSdkMessage({ type: "result", subtype: "error_during_execution", is_error: true, session_id: "session-123",
      errors: ["[session_crash] error_name=APIError", `rejected ${SECRET}`] })] },
      "rejected [redacted]", "reason=result_error_during_execution\ndetail=rejected [redacted]\nerrors=[session_crash] error_name=APIError"],
    // The cleared buffer must skip the rest of the line, which holds all but the key's first character.
    ["a key that straddles a stderr overflow", { emitStderr: [`${"x".repeat(8192)}t`, "oken-secret-123\nsafe line\n"], throwAfterMessages: new Error("exit 1") },
      "exit 1", "reason=sdk_error\ndetail=exit 1\nstderr:\nsafe line"],
    ["a key the child inherits from the machine", { emitStderr: [`using ${SECRET}\n`], throwAfterMessages: new Error(`auth ${SECRET}`), native: true },
      "auth [redacted]", "reason=sdk_error\ndetail=auth [redacted]\nstderr:\nusing [redacted]"],
    ["the Convoy MCP key an MCP error echoes", { emitStderr: ["Authorization: Bearer token-se", "cret-123\n"], throwAfterMessages: new Error(`MCP refused Bearer ${SECRET}`), native: true, mcp: true },
      "MCP refused Bearer [redacted]", "reason=sdk_error\ndetail=MCP refused Bearer [redacted]\nstderr:\nAuthorization: Bearer [redacted]"],
    // The run failed before the rest of the key arrived.
    ["a key's start at the end of unfinished stderr", { emitStderr: ["Auth: token-secret-12"], throwAfterMessages: new Error("exit 1") },
      "exit 1", "reason=sdk_error\ndetail=exit 1\nstderr:\nAuth: [redacted]"],
    ["an unfinished stderr line with no key", { emitStderr: ["fatal: boom"], throwAfterMessages: new Error("exit 1") },
      "exit 1", "reason=sdk_error\ndetail=exit 1\nstderr:\nfatal: boom"],
    ["a last line that fits the tail exactly", { emitStderr: [`previous\n${"a".repeat(8191)}\n`], throwAfterMessages: new Error("exit 1") },
      "exit 1", `reason=sdk_error\ndetail=exit 1\nstderr:\n${"a".repeat(240)}...`],
  ])("keeps the run's key out of the card and diagnostics: %s (OS-2840)", async (_case, { native, mcp, ...behavior }: FakeQueryBehavior & { native?: boolean; mcp?: boolean }, message, diagnostics) => {
    const { createQuery } = createQueryMock({ ...behavior, messages: [SESSION_MESSAGE, ...(behavior.messages ?? [])] });
    if (native && !mcp) vi.stubEnv("ANTHROPIC_API_KEY", SECRET);
    const runner = createClaudeCodeRunner({
      createQuery,
      ...(native ? {} : { claudeProviderEnv: { AWS_BEARER_TOKEN_BEDROCK: SECRET } }),
      ...(mcp ? { convoyMcp: { url: "https://x.convex.site/api/mcp?project=acme/OS", apiKey: SECRET } } : {}),
    });

    const thrown = await drain(runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" })).catch((error: unknown) => error);
    vi.unstubAllEnvs();

    expect(thrown).toBeInstanceOf(RunnerExecutionError);
    if (!(thrown instanceof RunnerExecutionError)) return;
    expect(thrown.message).toBe(message);
    if (diagnostics) expect(thrown.diagnostics).toBe(diagnostics);
    expect(thrown.continuationId).toBe("session-123");
    for (const fragment of ["token-se", "ret-123"]) {
      expect(thrown.message).not.toContain(fragment);
      expect(thrown.diagnostics).not.toContain(fragment);
    }
  });

  it.each([
    [{ messages: [], stallAfterMessages: true },
      "Claude Code did not respond within 2 minutes of starting. Check that it is logged in and configured on this machine, then retry."],
    [{ messages: [SESSION_MESSAGE], stallAfterMessages: true },
      "Claude Code stopped responding: no output for 10 minutes. Continue or retry the run."],
    [{ messages: [SESSION_MESSAGE, makeSdkMessage({ type: "result", subtype: "error_during_execution", is_error: true, session_id: "session-123" })] },
      "Claude Code ended the run with an error but gave no details."],
    [{ messages: [SESSION_MESSAGE], throwAfterMessages: new Error("") },
      "Claude Code exited unexpectedly without an error message. Retry the run."],
    [{ messages: [SESSION_MESSAGE, makeSdkMessage({ type: "result", subtype: "error_max_turns", is_error: true, session_id: "session-123", errors: [] })] },
      "Claude Code stopped at its turn limit. Continue to let it keep going."],
    [{ messages: [SESSION_MESSAGE, makeSdkMessage({ type: "result", subtype: "error_max_budget_usd", is_error: true, session_id: "session-123", errors: [] })] },
      "Claude Code stopped at its spending limit for this run."],
    [{ messages: [SESSION_MESSAGE, makeSdkMessage({ type: "result", subtype: "error_max_structured_output_retries", is_error: true, session_id: "session-123" })] },
      "Claude Code could not produce the requested structured output."],
    // Blank and diagnostic errors[] entries are no cause: the synthetic text, else the fallback.
    [{ messages: [SESSION_MESSAGE, makeSdkMessage({ type: "result", subtype: "success", is_error: true, session_id: "session-123", terminal_reason: "api_error",
      errors: ["[ede_diagnostic] result_type=assistant last_content_type=text stop_reason=end_turn", "Unable to connect"] })] },
      "Claude gave up after repeated API errors. Unable to connect"],
    [{ messages: [SESSION_MESSAGE, makeSdkMessage({ type: "result", subtype: "error_during_execution", is_error: true, session_id: "session-123",
      errors: ["[ede_diagnostic] result_type=assistant last_content_type=text stop_reason=end_turn", "Unable to connect"] })] },
      "Unable to connect"],
    [{ messages: [SESSION_MESSAGE, makeSdkMessage({ type: "result", subtype: "error_during_execution", is_error: true, session_id: "session-123",
      errors: ["[ede_diagnostic] result_type=assistant last_content_type=text stop_reason=end_turn"] })] },
      "Claude Code ended the run with an error but gave no details."],
    [{ messages: [SESSION_MESSAGE, makeSdkMessage({ type: "result", subtype: "error_during_execution", is_error: true, session_id: "session-123", errors: [" ", ""] })] },
      "Claude Code ended the run with an error but gave no details."],
    [{ messages: [SESSION_MESSAGE,
      makeSdkMessage({ type: "assistant", session_id: "session-123", message: { model: "<synthetic>", role: "assistant", content: [{ type: "text", text: "API Error: 500" }] } }),
      makeSdkMessage({ type: "result", subtype: "success", is_error: true, session_id: "session-123", errors: [" "] })] },
      "API Error: 500"],
  ])("explains a failure without detail in plain language %#", async (behavior, message) => {
    const { createQuery } = createQueryMock(behavior);
    const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void) => {
      queueMicrotask(fn); return 0 as unknown as NodeJS.Timeout;
    }) as unknown as typeof setTimeout);
    try {
      await expect(drain(createClaudeCodeRunner({ createQuery }).execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" })))
        .rejects.toMatchObject({ message });
    } finally {
      timer.mockRestore();
    }
  });

  it("rejects unsupported cli types", async () => {
    const { createQuery } = createQueryMock();
    const runner = createClaudeCodeRunner({ createQuery });
    const generator = runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "codex" });

    await expect(generator.next()).rejects.toThrow(
      'Unsupported cliType "codex" for SDK runner. Only "claude-code" is supported.'
    );
    expect(createQuery).not.toHaveBeenCalled();
  });

  it("closes the active query when aborted", async () => {
    const { createQuery, closeMock } = createQueryMock({
      messages: [SESSION_MESSAGE, SUCCESS_RESULT],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    const generator = runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" });

    // Start the run so the query is active.
    await generator.next();
    runner.abort();
    expect(closeMock).toHaveBeenCalled();

    // Drain remaining output; the mocked stream ends normally.
    await drain(generator);
  });

  it("refuses new executions after shutdown", async () => {
    const { createQuery } = createQueryMock();
    const runner = createClaudeCodeRunner({ createQuery });

    await runner.shutdown();
    await runner.shutdown();

    const generator = runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" });
    await expect(generator.next()).rejects.toThrow("Claude runner is shut down");
    expect(createQuery).not.toHaveBeenCalled();
  });

  it.each(["plan", "elicitation"])("does not idle-time-out while %s waits on the user", async (kind) => {
    vi.useFakeTimers();
    try {
      let answerRequest: ((responseJson: string) => void) | undefined;
      const createQuery = vi.fn((params: QueryParams): Query => {
        async function* stream(): AsyncGenerator<SDKMessage, void> {
          yield SESSION_MESSAGE;
          if (kind === "elicitation") {
            await params.options?.onElicitation?.({ serverName: "survey", message: "Answer", mode: "form", requestedSchema: { type: "object", properties: {} } }, { signal: new AbortController().signal, requestId: "request-1" });
          } else await params.options?.canUseTool?.(
            "ExitPlanMode",
            { plan: "# Plan" },
            { signal: new AbortController().signal } as Parameters<
              NonNullable<ClaudeAgentOptions["canUseTool"]>
            >[2]
          );
          yield SUCCESS_RESULT;
        }

        return Object.assign(stream(), {
          close: vi.fn(),
          interrupt: vi.fn().mockResolvedValue(undefined),
        }) as unknown as Query;
      });

      const runner = createClaudeCodeRunner({ createQuery });
      const drainPromise = drain(
        runner.execute("/repo", "prompt", {
          threadId: "thread_test",
          cliType: "claude-code",
          cliMode: "plan",
          interactionBridge: {
            request: () =>
              new Promise<string>((resolve) => {
                answerRequest = resolve;
              }),
            cancel: () => {},
          },
        })
      );

      // Well past IDLE_TIMEOUT_MS (10 min) — the user is still deciding.
      await vi.advanceTimersByTimeAsync(25 * 60_000);
      expect(answerRequest).toBeTypeOf("function");

      answerRequest?.(JSON.stringify({ decision: "deny" }));
      await vi.advanceTimersByTimeAsync(0);

      const { chunks } = await drainPromise;
      expect(chunks.map((chunk) => chunk.type)).toEqual(["system", "result"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["plan", "elicitation"])("does not fail a %s wait interrupted by the user", async (kind) => {
    // Gracefully stopping a run parked on a plan approval interrupts a turn
    // with an unresolved tool_use; the CLI then ends the turn with an
    // error_during_execution result ("[ede_diagnostic] … stop_reason=tool_use").
    // Self-inflicted: the run must wind down cleanly, not read as failed.
    let interrupted = false;
    // interrupt() aborts the parked canUseTool's signal, like the real SDK.
    const toolAbort = new AbortController();
    const createQuery = vi.fn((params: QueryParams): Query => {
      async function* stream(): AsyncGenerator<SDKMessage, void> {
        yield SESSION_MESSAGE;
        if (kind === "elicitation") {
          await params.options?.onElicitation?.({ serverName: "survey", message: "Answer", requestedSchema: { type: "object", properties: {} } }, { signal: toolAbort.signal, requestId: "request-1" });
        } else await params.options?.canUseTool?.(
          "ExitPlanMode",
          { plan: "# Plan" },
          { signal: toolAbort.signal } as Parameters<
            NonNullable<ClaudeAgentOptions["canUseTool"]>
          >[2]
        );
        yield makeSdkMessage({
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          session_id: "session-123",
          errors: [
            "[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use",
          ],
          result: null,
        });
      }

      return Object.assign(stream(), {
        close: vi.fn(),
        interrupt: vi.fn().mockImplementation(async () => {
          interrupted = true;
          toolAbort.abort();
        }),
      }) as unknown as Query;
    });

    const runner = createClaudeCodeRunner({ createQuery });
    const generator = runner.execute("/repo", "prompt", {
      threadId: "thread_test",
      cliType: "claude-code",
      cliMode: "plan",
      interactionBridge: {
        request: (_input, signal) =>
          new Promise<string>((_resolve, reject) => {
            // Mirror the real bridge: an already-aborted signal rejects
            // immediately (abort() can land before the request is created).
            if (signal.aborted) {
              reject(new Error("Approval request aborted"));
              return;
            }
            signal.addEventListener("abort", () => {
              reject(new Error("Approval request aborted"));
            });
          }),
        cancel: () => {},
      },
    });

    // Start the run and let it park on the plan gate.
    const first = await generator.next();
    expect(first.done).toBe(false);

    // Graceful stop while parked (the canUseTool deny unblocks the stream,
    // which then emits the self-inflicted error result).
    runner.abort();

    const { chunks, result } = await drain(generator);
    expect(interrupted).toBe(true);
    expect(chunks.some((chunk) => chunk.type === "result")).toBe(true);
    expect(result?.continuationId).toBe("session-123");
  });

  it("still fails on an error result the run produced on its own", async () => {
    const { createQuery } = createQueryMock({
      messages: [
        SESSION_MESSAGE,
        makeSdkMessage({
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          session_id: "session-123",
          errors: ["genuine failure"],
          result: null,
        }),
      ],
    });

    const runner = createClaudeCodeRunner({ createQuery });
    let thrown: unknown;
    try {
      await drain(
        runner.execute("/repo", "prompt", {
          threadId: "thread_test",
          cliType: "claude-code",
        })
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(RunnerExecutionError);
    expect((thrown as RunnerExecutionError).message).toBe("genuine failure");
  });

  describe("context usage snapshot", () => {
    /** Cumulative run usage far above the actual live context size. */
    const AGGREGATE_RESULT = makeSdkMessage({
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: "session-123",
      result: "done",
      total_cost_usd: 1.25,
      usage: {
        input_tokens: 4_870,
        cache_creation_input_tokens: 44_000,
        cache_read_input_tokens: 780_000,
        output_tokens: 20_000,
        total_tokens: 848_870,
      },
      modelUsage: {
        "claude-opus-4-6": { contextWindow: 1_000_000 },
      },
    });

    it("emits a snapshot chunk from the SDK control response, not result usage", async () => {
      const { createQuery } = createQueryMock({
        messages: [SESSION_MESSAGE, AGGREGATE_RESULT],
        getContextUsage: () =>
          Promise.resolve({
            totalTokens: 33_729,
            maxTokens: 1_000_000,
            rawMaxTokens: 1_100_000,
            percentage: 3.4,
          }),
      });

      const runner = createClaudeCodeRunner({ createQuery });
      const { chunks } = await drain(
        runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" })
      );

      expect(chunks.map((chunk) => chunk.type)).toEqual([
        "system",
        "result",
        "convoy.context_usage",
      ]);
      // The result chunk stays byte-equivalent to the SDK message.
      expect(chunks[1]?.data).toBe(JSON.stringify(AGGREGATE_RESULT));
      expect(JSON.parse(chunks[2]?.data ?? "{}")).toEqual({
        type: "convoy.context_usage",
        usedTokens: 33_729,
        maxTokens: 1_000_000,
      });
    });

    it("completes without a snapshot when the control request rejects", async () => {
      const { createQuery } = createQueryMock({
        messages: [SESSION_MESSAGE, SUCCESS_RESULT],
        getContextUsage: () =>
          Promise.reject(new Error("control request not supported")),
      });

      const runner = createClaudeCodeRunner({ createQuery });
      const { chunks, result } = await drain(
        runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" })
      );

      expect(chunks.map((chunk) => chunk.type)).toEqual(["system", "result"]);
      expect(result?.continuationId).toBe("session-123");
    });

    it("completes without a snapshot when the query lacks getContextUsage", async () => {
      const { createQuery } = createQueryMock({
        messages: [SESSION_MESSAGE, SUCCESS_RESULT],
      });

      const runner = createClaudeCodeRunner({ createQuery });
      const { chunks, result } = await drain(
        runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" })
      );

      expect(chunks.map((chunk) => chunk.type)).toEqual(["system", "result"]);
      expect(result?.continuationId).toBe("session-123");
    });

    it("waits for a slow context usage control response", async () => {
      vi.useFakeTimers();
      try {
        const { createQuery } = createQueryMock({
          messages: [SESSION_MESSAGE, SUCCESS_RESULT],
          getContextUsage: () =>
            new Promise((resolve) => {
              setTimeout(
                () => resolve({ totalTokens: 34_784, maxTokens: 1_000_000 }),
                7_500
              );
            }),
        });

        const runner = createClaudeCodeRunner({ createQuery });
        const drainPromise = drain(
          runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" })
        );
        await vi.advanceTimersByTimeAsync(7_500);
        const { chunks, result } = await drainPromise;

        expect(chunks.map((chunk) => chunk.type)).toEqual([
          "system",
          "result",
          "convoy.context_usage",
        ]);
        expect(JSON.parse(chunks[2]?.data ?? "{}")).toEqual({
          type: "convoy.context_usage",
          usedTokens: 34_784,
          maxTokens: 1_000_000,
        });
        expect(result?.continuationId).toBe("session-123");
      } finally {
        vi.useRealTimers();
      }
    });

    it("skips snapshots with non-positive token values", async () => {
      const { createQuery } = createQueryMock({
        messages: [SESSION_MESSAGE, SUCCESS_RESULT],
        getContextUsage: () =>
          Promise.resolve({ totalTokens: 0, maxTokens: -1 }),
      });

      const runner = createClaudeCodeRunner({ createQuery });
      const { chunks } = await drain(
        runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" })
      );

      expect(chunks.map((chunk) => chunk.type)).toEqual(["system", "result"]);
    });
  });

  // OS-1806: the init event advertises names only, so the descriptions and
  // argument hints the composer menu shows come from a control request.
  describe("slash command inventory", () => {
    it("reports the inventory as a convoy.commands chunk", async () => {
      const { createQuery } = createQueryMock({
        messages: [SESSION_MESSAGE, SUCCESS_RESULT],
        supportedCommands: () =>
          Promise.resolve([
            { name: "compact", description: "Compact the conversation", argumentHint: "" },
            { name: "review", description: "Review a PR", argumentHint: "[pr-number]" },
          ]),
      });

      const runner = createClaudeCodeRunner({ createQuery });
      const { chunks } = await drain(
        runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" })
      );

      const inventory = chunks.find((chunk) => chunk.type === "convoy.commands");
      expect(JSON.parse(inventory?.data ?? "{}")).toEqual({
        commands: [
          // An empty hint is dropped rather than rendered as an empty label.
          { name: "compact", description: "Compact the conversation" },
          { name: "review", description: "Review a PR", argumentHint: "[pr-number]" },
        ],
      });
    });

    it("completes without an inventory when the control request rejects", async () => {
      const { createQuery } = createQueryMock({
        messages: [SESSION_MESSAGE, SUCCESS_RESULT],
        supportedCommands: () => Promise.reject(new Error("not supported")),
      });

      const runner = createClaudeCodeRunner({ createQuery });
      const { chunks, result } = await drain(
        runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" })
      );

      expect(chunks.map((chunk) => chunk.type)).toEqual(["system", "result"]);
      expect(result?.continuationId).toBe("session-123");
    });
  });

  describe("steering", () => {
    /**
     * A fake SDK query that consumes the streaming input and emits one
     * assistant + result pair per user message — the shape of a steer that
     * lands after the turn finalized (queued turn, drained after input EOF).
     * Mid-turn absorption is modeled separately below.
     */
    function createSteeringQueryMock(behavior: {
      getContextUsage?: () => Promise<unknown>;
    } = {}) {
      const closeMock = vi.fn();
      const interruptMock = vi.fn().mockResolvedValue(undefined);
      const calls: QueryParams[] = [];
      const receivedUserMessages: SDKUserMessage[] = [];
      const setPermissionModeMock = vi.fn().mockResolvedValue(undefined);

      const createQuery = vi.fn((params: QueryParams): Query => {
        calls.push(params);

        async function* stream(): AsyncGenerator<SDKMessage, void> {
          yield SESSION_MESSAGE;
          const input = params.prompt;
          if (typeof input === "string") {
            throw new Error("steering mock requires streaming input");
          }
          for await (const userMessage of input) {
            receivedUserMessages.push(userMessage);
            yield makeSdkMessage({
              type: "assistant",
              message: { role: "assistant", content: [] },
            });
            yield makeSdkMessage({
              type: "result",
              subtype: "success",
              is_error: false,
              session_id: "session-123",
            });
          }
        }

        const generator = stream();
        return Object.assign(generator, {
          close: closeMock,
          interrupt: interruptMock,
          setPermissionMode: setPermissionModeMock,
          ...(behavior.getContextUsage
            ? { getContextUsage: behavior.getContextUsage }
            : {}),
        }) as unknown as Query;
      });

      return { createQuery, closeMock, interruptMock, calls, receivedUserMessages, setPermissionModeMock };
    }

    it("opens streaming input for steer-enabled bypass runs and ends after the first result", async () => {
      const { createQuery, calls } = createSteeringQueryMock();

      const runner = createClaudeCodeRunner({ createQuery });
      const { chunks, result } = await drain(
        runner.execute("/repo", "prompt", {
          threadId: "thread_test",
          cliType: "claude-code",
          cliMode: "agent",
          steerEnabled: true,
        })
      );

      expect(typeof calls[0]?.prompt).not.toBe("string");
      expect(chunks.filter((chunk) => chunk.type === "result")).toHaveLength(1);
      expect(result?.continuationId).toBe("session-123");
    });

    it("drains a queued steered turn after ending the input", async () => {
      const { createQuery, receivedUserMessages } = createSteeringQueryMock();

      const runner = createClaudeCodeRunner({ createQuery });
      const generator = runner.execute("/repo", "prompt", {
        threadId: "thread_test",
        cliType: "claude-code",
        cliMode: "agent",
        steerEnabled: true,
      });

      // Pull the first chunk so the run is active, then steer.
      const first = await generator.next();
      expect(first.done).toBe(false);
      expect(runner.steer?.({ prompt: "steer prompt", inputFormat: "prompt" })).toBe(true);

      const { chunks } = await drain(generator);
      expect(chunks.filter((chunk) => chunk.type === "result")).toHaveLength(2);
      expect(receivedUserMessages).toHaveLength(2);
      expect(receivedUserMessages[1]?.message.content).toBe("steer prompt");
    });

    it("completes when a mid-turn steer is absorbed without an extra result", async () => {
      // Claude Code injects mid-turn pushes into the running turn: the frame
      // is consumed from the input but produces no additional result.
      const receivedUserMessages: SDKUserMessage[] = [];
      const createQuery = vi.fn((params: QueryParams): Query => {
        async function* stream(): AsyncGenerator<SDKMessage, void> {
          yield SESSION_MESSAGE;
          const input = params.prompt as AsyncIterable<SDKUserMessage>;
          let turnEmitted = false;
          for await (const userMessage of input) {
            receivedUserMessages.push(userMessage);
            if (!turnEmitted) {
              turnEmitted = true;
              yield makeSdkMessage({
                type: "assistant",
                message: { role: "assistant", content: [] },
              });
              yield SUCCESS_RESULT;
            }
            // Later frames are absorbed silently; the stream only ends once
            // the runner closes the input.
          }
        }
        const generator = stream();
        return Object.assign(generator, {
          close: vi.fn(),
          interrupt: vi.fn().mockResolvedValue(undefined),
        }) as unknown as Query;
      });

      const runner = createClaudeCodeRunner({ createQuery });
      const generator = runner.execute("/repo", "prompt", {
        threadId: "thread_test",
        cliType: "claude-code",
        cliMode: "agent",
        steerEnabled: true,
      });

      const first = await generator.next();
      expect(first.done).toBe(false);
      expect(runner.steer?.({ prompt: "absorbed steer", inputFormat: "prompt" })).toBe(true);

      const { chunks, result } = await drain(generator);
      expect(chunks.filter((chunk) => chunk.type === "result")).toHaveLength(1);
      expect(receivedUserMessages).toHaveLength(2);
      expect(result?.continuationId).toBe("session-123");
    });

    it("emits one context usage snapshot after each completed turn", async () => {
      let snapshotCalls = 0;
      const { createQuery } = createSteeringQueryMock({
        getContextUsage: () => {
          snapshotCalls += 1;
          return Promise.resolve({
            totalTokens: 30_000 + snapshotCalls,
            maxTokens: 1_000_000,
          });
        },
      });

      const runner = createClaudeCodeRunner({ createQuery });
      const generator = runner.execute("/repo", "prompt", {
        threadId: "thread_test",
        cliType: "claude-code",
        cliMode: "agent",
        steerEnabled: true,
      });

      const first = await generator.next();
      expect(first.done).toBe(false);
      expect(runner.steer?.({ prompt: "steer prompt", inputFormat: "prompt" })).toBe(true);

      const { chunks } = await drain(generator);
      const types = chunks.map((chunk) => chunk.type);
      expect(types.filter((type) => type === "result")).toHaveLength(2);
      expect(types.filter((type) => type === "convoy.context_usage")).toHaveLength(2);
      // Each snapshot directly follows its result.
      for (const [index, type] of types.entries()) {
        if (type === "convoy.context_usage") {
          expect(types[index - 1]).toBe("result");
        }
      }
    });

    it("switches the session to the steered message's mode before injecting it", async () => {
      const { createQuery, calls, receivedUserMessages, setPermissionModeMock } = createSteeringQueryMock();

      const runner = createClaudeCodeRunner({ createQuery });
      const generator = runner.execute("/repo", "prompt", {
        threadId: "thread_test",
        cliType: "claude-code",
        cliMode: "default",
        steerEnabled: true,
      });

      const first = await generator.next();
      expect(first.done).toBe(false);
      expect(await runner.steer?.({ prompt: "now act", inputFormat: "prompt" }, "agent")).toBe(true);

      await drain(generator);
      // Bypass is only reachable mid-run when the session opted into it at start.
      expect(calls[0]?.options?.allowDangerouslySkipPermissions).toBe(true);
      expect(setPermissionModeMock).toHaveBeenCalledWith("bypassPermissions");
      expect(receivedUserMessages[1]?.message.content).toBe("now act");
    });

    it("injects stream-json steer frames with their content blocks", async () => {
      const { createQuery, receivedUserMessages } = createSteeringQueryMock();
      const content = [
        { type: "text", text: "look at this" },
        {
          type: "image",
          source: { type: "base64", media_type: "image/png", data: "bbbb" },
        },
      ];

      const runner = createClaudeCodeRunner({ createQuery });
      const generator = runner.execute("/repo", "prompt", {
        threadId: "thread_test",
        cliType: "claude-code",
        cliMode: "agent",
        steerEnabled: true,
      });

      await generator.next();
      expect(
        runner.steer?.({
          prompt: "unused",
          inputFormat: "stream-json",
          bootstrapInput: [{ type: "user", message: { role: "user", content } }],
        })
      ).toBe(true);

      await drain(generator);
      expect(receivedUserMessages[1]).toEqual({
        type: "user",
        message: { role: "user", content },
        parent_tool_use_id: null,
        uuid: expect.any(String),
      });
    });

    it("returns false from steer once the run has ended", async () => {
      const { createQuery } = createSteeringQueryMock();

      const runner = createClaudeCodeRunner({ createQuery });
      await drain(
        runner.execute("/repo", "prompt", {
          threadId: "thread_test",
          cliType: "claude-code",
          cliMode: "agent",
          steerEnabled: true,
        })
      );

      expect(runner.steer?.({ prompt: "too late", inputFormat: "prompt" })).toBe(false);
    });

    it("returns false from steer for runs without steering enabled", async () => {
      const { createQuery } = createQueryMock({
        messages: [SESSION_MESSAGE, SUCCESS_RESULT],
      });

      const runner = createClaudeCodeRunner({ createQuery });
      const generator = runner.execute("/repo", "prompt", { threadId: "thread_test", cliType: "claude-code" });
      await generator.next();

      expect(runner.steer?.({ prompt: "nope", inputFormat: "prompt" })).toBe(false);

      await drain(generator);
    });
  });

  /**
   * Background agents run in-process, so ending the turn at the first result killed
   * them — losing their output, and making the next resume synthesize a "was running
   * when the previous process exited" failure (OS-1661).
   */
  describe("live background agents", () => {
    const TIMEOUT_CHUNK_TYPE = "convoy.background_wait_timeout";

    const backgroundTasksChanged = (
      tasks: Array<{ task_id: string; task_type?: string }>
    ): SDKMessage =>
      makeSdkMessage({
        type: "system",
        subtype: "background_tasks_changed",
        session_id: "session-123",
        tasks,
      });

    /** The edge event that marks a task as spawned by *this* turn's tool call. */
    const taskStarted = (taskId: string, taskType = "local_agent"): SDKMessage =>
      makeSdkMessage({
        type: "system",
        subtype: "task_started",
        session_id: "session-123",
        task_id: taskId,
        tool_use_id: `toolu_${taskId}`,
        task_type: taskType,
      });

    const AGENT_DONE = makeSdkMessage({
      type: "system",
      subtype: "task_notification",
      session_id: "session-123",
      task_id: "agent-1",
      status: "completed",
      summary: "agent finished",
    });

    const spawnAgentMessages = [
      SESSION_MESSAGE,
      taskStarted("agent-1"),
      backgroundTasksChanged([{ task_id: "agent-1", task_type: "local_agent" }]),
    ];

    const runToCompletion = (createQuery: ReturnType<typeof createQueryMock>["createQuery"]) =>
      drain(
        createClaudeCodeRunner({ createQuery }).execute("/repo", "prompt", {
          threadId: "thread_test",
          cliType: "claude-code",
          cliMode: "agent",
          steerEnabled: true,
        })
      );

    it("holds the spawning turn open so the agent's own result lands after it", async () => {
      const { createQuery } = createQueryMock({
        messages: [
          ...spawnAgentMessages,
          // The turn that spawned the agent finishes here; the old code stopped reading.
          SUCCESS_RESULT,
          AGENT_DONE,
          backgroundTasksChanged([]),
          SUCCESS_RESULT,
        ],
      });

      const { chunks } = await runToCompletion(createQuery);

      // Ordering is the guarantee: the agent's completion has to fall *between* the two
      // results. A count alone passes for any code that merely reads past the first one.
      const types = chunks.map((chunk) => chunk.type);
      const resultIndexes = types.flatMap((type, index) => (type === "result" ? [index] : []));
      const noticeIndex = chunks.findIndex((chunk) => chunk.data.includes("agent finished"));
      expect(resultIndexes).toHaveLength(2);
      expect(noticeIndex).toBeGreaterThan(resultIndexes[0] as number);
      expect(noticeIndex).toBeLessThan(resultIndexes[1] as number);
    });

    it("keeps spawned background shell jobs alive after the foreground answer", async () => {
      const { createQuery } = createQueryMock({
        messages: [
          SESSION_MESSAGE,
          taskStarted("bash-1", "local_bash"),
          backgroundTasksChanged([{ task_id: "bash-1", task_type: "local_bash" }]),
          SUCCESS_RESULT,
          makeSdkMessage({
            type: "system",
            subtype: "task_notification",
            task_id: "bash-1",
            status: "completed",
            summary: "Background shell finished",
          }),
          backgroundTasksChanged([]),
          SUCCESS_RESULT,
        ],
      });

      const { chunks } = await runToCompletion(createQuery);

      expect(chunks.map((chunk) => chunk.data).join("\n")).toContain("Background shell finished");
      expect(chunks.filter((chunk) => chunk.type === "result")).toHaveLength(2);
    });

    it("does not hold for remote jobs or shell jobs this turn did not spawn", async () => {
      const { createQuery } = createQueryMock({
        messages: [
          SESSION_MESSAGE,
          taskStarted("remote-1", "remote_agent"),
          backgroundTasksChanged([
            { task_id: "remote-1", task_type: "remote_agent" },
            { task_id: "unowned-shell", task_type: "local_bash" },
          ]),
          SUCCESS_RESULT,
          makeSdkMessage({ type: "assistant", message: { role: "assistant", content: [] } }),
        ],
      });
      const { chunks } = await runToCompletion(createQuery);
      expect(chunks.filter((chunk) => chunk.type === "result")).toHaveLength(1);
      expect(chunks.some((chunk) => chunk.type === "assistant")).toBe(false);
    });

    /**
     * The registry also holds entries this turn never spawned — the CLI registers its own
     * backgrounded main session as a `local_agent`. Holding for those could never clear.
     */
    it("ignores live entries the turn never spawned via a tool call", async () => {
      const { createQuery } = createQueryMock({
        messages: [
          SESSION_MESSAGE,
          backgroundTasksChanged([{ task_id: "main-session", task_type: "local_agent" }]),
          SUCCESS_RESULT,
          makeSdkMessage({ type: "assistant", message: { role: "assistant", content: [] } }),
        ],
      });

      const { chunks } = await runToCompletion(createQuery);

      expect(chunks.filter((chunk) => chunk.type === "result")).toHaveLength(1);
      expect(chunks.some((chunk) => chunk.type === "assistant")).toBe(false);
    });

    /**
     * A resume after a killed background job replays its orphan `task_notification` as its
     * own no-model turn ahead of the prompt. Ending at that `result` dropped the prompt.
     */
    describe("orphan notification turn on resume", () => {
      const ORPHAN_NOTICE = makeSdkMessage({
        type: "system",
        subtype: "task_notification",
        session_id: "session-123",
        task_id: "previous-shell",
        status: "stopped",
        summary: "Background shell command didn't finish before the previous session ended",
      });
      const ORPHAN_RESULT = makeSdkMessage({ ...SUCCESS_RESULT, num_turns: 0, result: "" });
      const REPLY = makeSdkMessage({
        type: "assistant",
        session_id: "session-123",
        message: { role: "assistant", content: [{ type: "text", text: "the answer" }] },
      });
      const LATE = makeSdkMessage({ type: "assistant", message: { role: "assistant", content: [] } });

      it("keeps reading past the orphan's result to answer the prompt", async () => {
        const { createQuery } = createQueryMock({
          messages: [ORPHAN_NOTICE, SESSION_MESSAGE, ORPHAN_RESULT, SESSION_MESSAGE, REPLY, SUCCESS_RESULT, LATE],
        });

        const { chunks } = await runToCompletion(createQuery);

        expect(chunks.map((chunk) => chunk.data).join("\n")).toContain("the answer");
        expect(chunks.filter((chunk) => chunk.type === "result")).toHaveLength(2);
        expect(chunks.filter((chunk) => chunk.type === "assistant")).toHaveLength(1);
      });

      it("ends at a result stamped with the prompt's uuid even after an orphan notice", async () => {
        const { createQuery } = createQueryMock({
          messages: [ORPHAN_NOTICE, SESSION_MESSAGE, REPLY],
          messagesForPrompt: (frame) => [
            makeSdkMessage({ ...SUCCESS_RESULT, user_message_uuids: [frame.uuid] }),
            LATE,
          ],
        });

        const { chunks } = await runToCompletion(createQuery);

        expect(chunks.filter((chunk) => chunk.type === "result")).toHaveLength(1);
        expect(chunks.filter((chunk) => chunk.type === "assistant")).toHaveLength(1);
      });
    });

    it("keeps holding when a snapshot arrives malformed rather than clearing the gate", async () => {
      const { createQuery } = createQueryMock({
        messages: [
          ...spawnAgentMessages,
          // `tasks` keyed by id instead of an array: unusable, so prior state must stand.
          makeSdkMessage({
            type: "system",
            subtype: "background_tasks_changed",
            session_id: "session-123",
            tasks: { "agent-1": { task_type: "local_agent" } },
          }),
          SUCCESS_RESULT,
          AGENT_DONE,
          backgroundTasksChanged([]),
          SUCCESS_RESULT,
        ],
      });

      const { chunks } = await runToCompletion(createQuery);

      expect(chunks.filter((chunk) => chunk.type === "result")).toHaveLength(2);
      expect(chunks.map((chunk) => chunk.data).join("\n")).toContain("agent finished");
    });

    /**
     * The normal shape: a running agent emits `task_progress`, which keeps the loop busy —
     * so a deadline consulted only at a `result` never fires and the ceiling does not exist.
     */
    it("ends the turn at the ceiling while an agent keeps emitting progress", async () => {
      const progress = Array.from({ length: 8 }, () =>
        makeSdkMessage({
          type: "system",
          subtype: "task_progress",
          session_id: "session-123",
          task_id: "agent-1",
        })
      );
      const { createQuery } = createQueryMock({
        messages: [...spawnAgentMessages, SUCCESS_RESULT, ...progress],
      });

      // The clock advances 10 simulated minutes per progress message, so the 1-hour
      // ceiling passes mid-stream rather than after a fixed number of next() calls.
      let now = 1_000_000;
      const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        const runner = createClaudeCodeRunner({ createQuery });
        const generator = runner.execute("/repo", "prompt", {
          threadId: "thread_test",
          cliType: "claude-code",
          cliMode: "agent",
          steerEnabled: true,
        });

        const chunks: Array<{ type: string; data: string }> = [];
        while (true) {
          const next = await generator.next();
          if (next.done) break;
          chunks.push(next.value);
          if (next.value.data.includes("task_progress")) {
            now += 600_000;
          }
        }

        // The ceiling fires mid-progress instead of draining all 8.
        const notices = chunks.filter((chunk) => chunk.type === TIMEOUT_CHUNK_TYPE);
        expect(notices).toHaveLength(1);
        expect(JSON.parse(notices[0]!.data)).toMatchObject({ waitedMs: 3_600_000 });
        expect(chunks.filter((chunk) => chunk.data.includes("task_progress")).length).toBeLessThan(
          progress.length
        );
        // The notice is the last thing the turn emits.
        expect(chunks[chunks.length - 1]?.type).toBe(TIMEOUT_CHUNK_TYPE);
      } finally {
        nowSpy.mockRestore();
      }
    });

    /** A silent hold must end with the notice, not a generic `timeout_idle` failure. */
    it.each([false, true])("limits shell-only holds to thirty minutes, silent=%s", async (silent) => {
      const progress = Array.from({ length: 8 }, () => makeSdkMessage({ type: "system", subtype: "task_progress", task_id: "shell" }));
      const { createQuery } = createQueryMock({
        messages: [SESSION_MESSAGE, taskStarted("shell", "local_bash"),
          backgroundTasksChanged([{ task_id: "shell", task_type: "local_bash" }]), SUCCESS_RESULT,
          ...(silent ? [] : progress)],
        stallAfterMessages: silent,
      });
      let now = 1_000_000;
      const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
      const timer = silent ? vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
        now += ms ?? 0; queueMicrotask(fn); return 0 as unknown as NodeJS.Timeout;
      }) as unknown as typeof setTimeout) : undefined;
      try {
        const chunks = [];
        let holdStart = now;
        for await (const chunk of createClaudeCodeRunner({ createQuery }).execute("/repo", "prompt", {
          threadId: "thread_test", cliType: "claude-code", cliMode: "agent", steerEnabled: true,
        })) {
          chunks.push(chunk);
          if (chunk.type === "result") holdStart = now;
          if (chunk.data.includes("task_progress")) now += 600_000;
        }
        const notice = chunks.find(c => c.type === TIMEOUT_CHUNK_TYPE);
        expect(notice).toBeDefined();
        expect(JSON.parse(notice!.data)).toMatchObject({ waitedMs: 1_800_000, taskKind: "shell", taskCount: 1 });
        expect(now - holdStart).toBeGreaterThanOrEqual(1_800_000);
        expect(now - holdStart).toBeLessThanOrEqual(2_400_000);
      } finally { timer?.mockRestore(); clock.mockRestore(); }
    });

    /** The shell ceiling bounds a hold, not a resumed turn: it killed a pending AskUserQuestion. */
    it("restarts the shell ceiling when the foreground resumes after a result", async () => {
      const progress = () => makeSdkMessage({ type: "system", subtype: "task_progress", task_id: "shell" });
      const foreground = (text: string) => makeSdkMessage({ type: "assistant", parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "text", text }] } });
      const { createQuery } = createQueryMock({
        messages: [SESSION_MESSAGE, taskStarted("shell", "local_bash"),
          backgroundTasksChanged([{ task_id: "shell", task_type: "local_bash" }]), SUCCESS_RESULT,
          progress(), progress(), foreground("resumed"), progress(), progress(), foreground("asking now")],
      });
      let now = 1_000_000;
      const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        const chunks = [];
        for await (const chunk of createClaudeCodeRunner({ createQuery }).execute("/repo", "prompt", {
          threadId: "thread_test", cliType: "claude-code", cliMode: "agent", steerEnabled: true,
        })) {
          chunks.push(chunk);
          if (chunk.data.includes("task_progress")) now += 600_000;
        }
        expect(chunks.find((c) => c.type === TIMEOUT_CHUNK_TYPE)).toBeUndefined();
        expect(chunks.map((c) => c.data).join("\n")).toContain("asking now");
      } finally { clock.mockRestore(); }
    });

    it("reports the ceiling instead of an idle timeout when the agent goes silent", async () => {
      const { createQuery } = createQueryMock({
        messages: [...spawnAgentMessages, SUCCESS_RESULT],
        // Nothing ever arrives after the result: the hold is silent.
        stallAfterMessages: true,
      });

      let now = 1_000_000;
      const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
      const timeoutSpy = vi
        .spyOn(globalThis, "setTimeout")
        .mockImplementation(((fn: () => void, ms?: number) => {
          // Fire the idle race immediately, advancing the clock by what it waited.
          now += ms ?? 0;
          queueMicrotask(fn);
          return 0 as unknown as NodeJS.Timeout;
        }) as unknown as typeof setTimeout);

      try {
        const { chunks } = await drain(
          createClaudeCodeRunner({ createQuery }).execute("/repo", "prompt", {
            threadId: "thread_test",
            cliType: "claude-code",
            cliMode: "agent",
            steerEnabled: true,
          })
        );

        expect(chunks.filter((chunk) => chunk.type === TIMEOUT_CHUNK_TYPE)).toHaveLength(1);
      } finally {
        timeoutSpy.mockRestore();
        nowSpy.mockRestore();
      }
    });

    /**
     * Abort must not be held hostage by a running agent: waiting past the graceful
     * interrupt's result strands it and loses the continuation id (OS-1463).
     */
    it("ends at the next result once abort is requested, without waiting for the agent", async () => {
      const { createQuery } = createQueryMock({
        messages: [
          ...spawnAgentMessages,
          SUCCESS_RESULT,
          makeSdkMessage({ type: "assistant", message: { role: "assistant", content: [] } }),
        ],
      });

      const runner = createClaudeCodeRunner({ createQuery });
      const generator = runner.execute("/repo", "prompt", {
        threadId: "thread_test",
        cliType: "claude-code",
        cliMode: "agent",
        steerEnabled: true,
      });

      // Drain up to and including the snapshot, then cancel mid-hold.
      await generator.next();
      await generator.next();
      await generator.next();
      runner.abort();

      const { chunks, result } = await drain(generator);

      expect(chunks.filter((chunk) => chunk.type === "result")).toHaveLength(1);
      expect(chunks.some((chunk) => chunk.type === "assistant")).toBe(false);
      // The graceful path still preserved the continuation id.
      expect(result?.continuationId).toBe("session-123");
    });
  });

  it("logs a query_started debug line when CONVOY_CLI_DEBUG is enabled", async () => {
    const previousDebug = process.env.CONVOY_CLI_DEBUG;
    process.env.CONVOY_CLI_DEBUG = "1";
    const consoleLogSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    try {
      const { createQuery } = createQueryMock({
        messages: [SESSION_MESSAGE, SUCCESS_RESULT],
      });

      const runner = createClaudeCodeRunner({ createQuery });
      await drain(
        runner.execute("/repo", "prompt", {
          threadId: "thread_test",
          cliType: "claude-code",
          continuationId: "session-prev",
        })
      );

      const queryStartedLine = consoleLogSpy.mock.calls
        .map((call) => call[0])
        .find(
          (line): line is string =>
            typeof line === "string" && line.startsWith("[SDK:query_started]")
        );
      expect(queryStartedLine).toBeDefined();
      expect(queryStartedLine).toContain('"executable":"/mock/claude"');
      expect(queryStartedLine).toContain('"permissionMode":"bypassPermissions"');
      expect(queryStartedLine).toContain('"resumeSessionId":"session-prev"');
    } finally {
      consoleLogSpy.mockRestore();
      if (previousDebug === undefined) {
        delete process.env.CONVOY_CLI_DEBUG;
      } else {
        process.env.CONVOY_CLI_DEBUG = previousDebug;
      }
    }
  });
});
