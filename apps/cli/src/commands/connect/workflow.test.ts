import * as fs from "node:fs";
import * as os from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubPlatform } from "../../__tests__/test-helpers.js";

vi.mock("@inquirer/prompts", () => ({ confirm: vi.fn().mockRejectedValue(new Error("stdin is closed")) }));

vi.mock("ora", () => ({
  default: vi.fn(() => ({
    start() {
      return this;
    },
    succeed: vi.fn(),
    fail: vi.fn(),
  })),
}));

const { createAgentRunnerMock, offerUpdateMock, profiles, promptUnmatchedFolderMock } = vi.hoisted(() => ({
  createAgentRunnerMock: vi.fn(),
  offerUpdateMock: vi.fn(),
  profiles: new Map<string, { name: string; url: string; api_key: string; project_id: string; paths: string[] }>(),
  promptUnmatchedFolderMock: vi.fn(),
}));

vi.mock("../../lib/config/toml.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/config/toml.js")>()),
  getProfileByKey: (key: string) => profiles.get(key),
  listAllProfiles: () => [...profiles].map(([key, profile]) => ({ key, profile })),
  getDefaultProfileKey: () => undefined,
  addPathToProfile: (key: string, folder: string) => {
    const profile = profiles.get(key);
    if (profile) profiles.set(key, { ...profile, paths: [...profile.paths, folder] });
  },
}));

vi.mock("../setup/prompts.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../setup/prompts.js")>()),
  promptUnmatchedFolder: promptUnmatchedFolderMock,
}));

vi.mock("../environment/resolution.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../environment/resolution.js")>()),
  environmentMode: () => "shared",
}));

vi.mock("../update/prompts.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../update/prompts.js")>()),
  offerUpdate: offerUpdateMock,
}));

vi.mock("../../agent/app/runner.js", () => ({
  createAgentRunner: createAgentRunnerMock,
  ConnectDiagnosticError: class ConnectDiagnosticError extends Error {
    constructor(message: string, public readonly reason?: string) { super(message); }
  },
  SessionConflictError: class SessionConflictError extends Error {
    public readonly activeSessionCount: number;

    constructor(message: string, activeSessionCount: number) {
      super(message);
      this.activeSessionCount = activeSessionCount;
    }
  },
}));

import { foldersInUse } from "../service/paths.js";
import { connectCommand } from "./command.js";
import {
  connectUsingProfile,
  DEFAULT_CONNECT_CONCURRENCY,
  logConnectConfigSummary,
  parseConnectConcurrencyOption,
  resolveCodexAppServer,
  resolveConnectConcurrency,
  resolveIsolated,
  resolvePartialStreaming,
  runConnect,
  runConnectCommandAction,
} from "./workflow.js";
import type { Command } from "commander";
import { MAX_MAX_CONCURRENT_CHATS } from "../../agent/app/runtime-config.js";
import { buildProviderKeyEnv } from "../../lib/config/provider-keys.js";

describe("connect command concurrency", () => {
  let tmpDirs: string[] = [];

  // Each runConnect installs its own signal handlers; a real process only ever
  // calls it once, so the default cap of 10 is a test-only artifact.
  process.setMaxListeners(50);

  beforeEach(() => {
    tmpDirs = [];
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    // Keep the update check off the network: an old version means no notice.
    stubNpmLatest("0.0.1");
    createAgentRunnerMock.mockResolvedValue({
      run: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const tmpDir of tmpDirs) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  function stubNpmLatest(version: string): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ version }) }))
    );
  }

  function loggedLines(): string {
    return vi.mocked(console.log).mock.calls.flat().join("\n");
  }

  function makeTmpDir(): string {
    const tmpDir = fs.mkdtempSync(path.join(import.meta.dirname, ".tmp-connect-"));
    tmpDirs.push(tmpDir);
    return tmpDir;
  }

  it("parses undefined as default concurrency", () => {
    expect(parseConnectConcurrencyOption(undefined)).toBe(
      DEFAULT_CONNECT_CONCURRENCY
    );
  });

  it("reports a noninteractive session conflict with explicit force recovery", async () => {
    const { SessionConflictError } = await import("../../agent/app/runner.js");
    createAgentRunnerMock.mockRejectedValue(new SessionConflictError("conflict", 1));
    await expect(runConnect({ convexUrl: "https://example.com", apiKey: "secret", projectId: "a", nonInteractive: true })).rejects.toThrow(/--force/);
  });
  it("shows an intentional isolated diagnostic without its credentials", async () => {
    const { ConnectDiagnosticError } = await import("../../agent/app/runner.js");
    createAgentRunnerMock.mockResolvedValue({ run: vi.fn().mockRejectedValue(new ConnectDiagnosticError("No runtime for key secret-key.", "runtime-missing")), stop: vi.fn() });
    const failure = await runConnect({ convexUrl: "https://example.com", apiKey: "secret-key", projectId: "a", nonInteractive: true }).then(() => new Error("resolved"), (error: Error) => error);
    expect(failure.message).toContain("No runtime for key [redacted].");
  });
  it("keeps unexpected isolated errors generic", async () => {
    createAgentRunnerMock.mockResolvedValue({ run: vi.fn().mockRejectedValue(new Error("raw backend detail")), stop: vi.fn() });
    const failure = await runConnect({ convexUrl: "https://example.com", apiKey: "secret", projectId: "a", nonInteractive: true }).then(() => new Error("resolved"), (error: Error) => error);
    expect(failure.message).toMatch(/^Isolated connection failed\./); expect(failure.message).not.toContain("raw backend detail");
  });
  it("sends the diagnostic reason to a JSON supervisor", async () => {
    const { ConnectDiagnosticError } = await import("../../agent/app/runner.js");
    const { disableConnectEvents } = await import("../../lib/connect-events.js");
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    createAgentRunnerMock.mockResolvedValue({ run: vi.fn().mockRejectedValue(new ConnectDiagnosticError("No runtime.", "runtime-missing")), stop: vi.fn() });
    vi.stubEnv("CONVOY_PROJECT_RUNTIMES", "codex,claude-code");
    try {
      await runConnect({ convexUrl: "https://example.com", apiKey: "secret", projectId: "a", nonInteractive: true, jsonEvents: true }).catch(() => {});
      const events = write.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
      expect(events).toContainEqual(expect.objectContaining({ event: "status", status: "failed", reason: "runtime-missing", runtimes: ["codex", "claude-code"] }));
      // Reported at start too, so a paused project still knows which logins exist.
      expect(events).toContainEqual(expect.objectContaining({ event: "status", status: "connecting", runtimes: ["codex", "claude-code"] }));
    } finally { write.mockRestore(); disableConnectEvents(); vi.unstubAllEnvs(); }
  });
  it("reports skipped and logged-out runtimes at start, minus managed ones", async () => {
    const { disableConnectEvents } = await import("../../lib/connect-events.js");
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    createAgentRunnerMock.mockResolvedValue({ run: vi.fn().mockRejectedValue(new Error("stop")), stop: vi.fn() });
    vi.stubEnv("CONVOY_PROJECT_RUNTIMES", "codex,claude-code");
    vi.stubEnv("CONVOY_PROJECT_UNTRUSTED", "");
    vi.stubEnv("CONVOY_PROJECT_LOGGED_OUT", "codex,claude-code");
    try {
      await runConnect({ convexUrl: "https://example.com", apiKey: "secret", projectId: "a", nonInteractive: true, jsonEvents: true,
        claudeAuth: { mode: "bedrock", secret: "s", region: "us-east-1" } }).catch(() => {});
      const events = write.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
      expect(events).toContainEqual(expect.objectContaining({ status: "connecting", untrusted: [], loggedOut: ["codex"] }));
      // The login map keeps a managed runtime's native state; the credential is shown beside it.
      expect(events).toContainEqual(expect.objectContaining({ status: "connecting", logins: { codex: "signed-out", "claude-code": "signed-out" } }));
    } finally { write.mockRestore(); disableConnectEvents(); vi.unstubAllEnvs(); }
  });
  it("does not claim registration before the runner registers", async () => {
    createAgentRunnerMock.mockResolvedValue({ run: vi.fn().mockRejectedValue(new Error("failed")), stop: vi.fn() });
    await runConnect({ convexUrl: "https://example.com", apiKey: "secret", projectId: "a", nonInteractive: true }).catch(() => {});
    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).not.toContain("Agent registered");
  });
  it("stops the runner gracefully on the isolated control signal", async () => {
    const controller = new AbortController();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const run = vi.fn(() => pending);
    const stop = vi.fn(async () => { finish(); });
    createAgentRunnerMock.mockResolvedValue({ run, stop });
    const running = runConnect({ convexUrl: "https://example.com", apiKey: "secret", projectId: "a", shutdownSignal: controller.signal });
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    controller.abort();
    try { await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce()); }
    finally { finish(); await running; }
  });
  // Closest is the one above: a service's worker has its own way out (OS-3358).
  it("in a terminal, leaves once its runs ended without the project's folder", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    const stop = vi.fn().mockResolvedValue(undefined);
    let drained: (() => void) | undefined;
    createAgentRunnerMock.mockImplementationOnce(async (options: { onDrained?: () => void }) => { drained = options.onDrained; return { run: vi.fn(async () => drained!()), stop }; });
    try {
      await runConnect({ convexUrl: "https://example.com", apiKey: "secret", projectId: "a" });
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
      expect(stop).toHaveBeenCalledOnce();
    } finally { exit.mockRestore(); }
  });
  // Closest is the one above, where the runner itself asks to leave (OS-3415).
  it.each([["was disconnected here", true], ["has another folder now", false]])("under Desktop, lets its runs end and leaves once its workspace %s", async (_, disconnects) => {
    const workflow = await import("../project/workflow.js");
    const { disableConnectEvents } = await import("../../lib/connect-events.js");
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never), write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    let held = false;
    const disconnected = vi.spyOn(workflow, "isDisconnected").mockImplementation(() => held && disconnects);
    const mark = vi.spyOn(workflow, "markDisconnected").mockImplementation(() => {});
    const watch = vi.spyOn(workflow, "folderWatch").mockReturnValue(() => () => held && !disconnects ? "The project moved to another folder." : undefined);
    vi.useFakeTimers();
    try {
      let options!: { drainSignal: AbortSignal; onDrained: () => void; folderProblem: () => string | undefined }, finish!: () => void;
      const inUse = () => foldersInUse().filter(({ profile }) => profile === "older").map(({ folders }) => folders);
      createAgentRunnerMock.mockImplementationOnce(async (given) => { expect(inUse()).toEqual([["/code/a"]]); options = given; return { run: () => new Promise<void>(resolve => { finish = resolve; }), stop: vi.fn(async () => finish()) }; });
      const running = runConnect({ convexUrl: "https://example.com", apiKey: "secret", projectId: "a", profileKey: "older", paths: ["/code/a"], jsonEvents: true });
      await vi.waitFor(() => expect(options).toBeDefined());
      await vi.advanceTimersByTimeAsync(10_000);
      expect([options.drainSignal.aborted, options.folderProblem()]).toEqual([false, undefined]);
      held = true;
      // Before each turn, so nothing starts until the next look.
      expect(options.folderProblem()).toMatch(disconnects ? /convoy project reconnect older/ : /moved/);
      await vi.advanceTimersByTimeAsync(10_000);
      expect([options.drainSignal.aborted, exit.mock.calls]).toEqual([true, []]);
      // Its folder stays its own until then (CR OS-3415 round 2 #5).
      expect(inUse()).toEqual([["/code/a"]]);
      options.onDrained();
      await running;
      // Desktop looks what its workspace is now, which may have changed again since, and starts it or doesn't.
      expect([exit.mock.calls, inUse()]).toEqual([[[4]], []]);

      if (!disconnects) return;
      createAgentRunnerMock.mockClear();
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      await runConnect({ convexUrl: "https://example.com", apiKey: "secret", projectId: "a", profileKey: "older" });
      await vi.advanceTimersByTimeAsync(1000);
      expect([error.mock.calls.flat().join(), exit.mock.lastCall]).toEqual([expect.stringContaining("convoy project reconnect older"), [1]]);
      await runConnect({ convexUrl: "https://example.com", apiKey: "secret", projectId: "a", profileKey: "older", jsonEvents: true });
      await vi.advanceTimersByTimeAsync(1000);
      expect([exit.mock.lastCall, createAgentRunnerMock.mock.calls]).toEqual([[4], []]);
      // Saved under this name as well, where Desktop looks. Unsaved, Desktop waits before it tries again.
      expect(mark).toHaveBeenLastCalledWith("older");
      mark.mockImplementationOnce(() => { throw new Error("config.toml is busy"); });
      await runConnect({ convexUrl: "https://example.com", apiKey: "secret", projectId: "a", profileKey: "older", jsonEvents: true });
      await vi.advanceTimersByTimeAsync(1000);
      expect(exit.mock.lastCall).toEqual([1]);
      // A service that can't read its configuration sends no drain, so its workers look themselves (CR OS-3415 round 2 #6).
      await expect(runConnect({ convexUrl: "https://example.com", apiKey: "secret", projectId: "a", profileKey: "older", serviceInstanceId: "svc", jsonEvents: true, nonInteractive: true })).rejects.toThrow(/disconnected/);
      expect(createAgentRunnerMock).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); exit.mockRestore(); write.mockRestore(); disableConnectEvents(); disconnected.mockRestore(); watch.mockRestore(); mark.mockRestore(); }
  });
  it("parses positive integer concurrency", () => {
    expect(parseConnectConcurrencyOption("7")).toBe(7);
  });

  it("resolves concurrency from flag, profile, then default", () => {
    expect(resolveConnectConcurrency(9, 7)).toBe(9);
    expect(resolveConnectConcurrency(undefined, 7)).toBe(7);
    expect(resolveConnectConcurrency(undefined, undefined)).toBe(
      DEFAULT_CONNECT_CONCURRENCY
    );
  });

  it("rejects invalid concurrency values", () => {
    expect(() => parseConnectConcurrencyOption("0")).toThrow(
      /Invalid concurrency/
    );
    expect(() => parseConnectConcurrencyOption("-1")).toThrow(
      /Invalid concurrency/
    );
    expect(() => parseConnectConcurrencyOption("1.5")).toThrow(
      /Invalid concurrency/
    );
    expect(() => parseConnectConcurrencyOption("abc")).toThrow(
      /Invalid concurrency/
    );
    expect(() =>
      parseConnectConcurrencyOption(String(MAX_MAX_CONCURRENT_CHATS + 1))
    ).toThrow(/Maximum supported value/);
  });

  it("exposes an explicit force option", () => {
    expect(connectCommand.options.find((option) => option.long === "--force")).toBeDefined();
  });

  it("registers short and long concurrency flags in connect command", () => {
    const option = connectCommand.options.find(
      (candidate) => candidate.long === "--concurrency"
    );

    expect(option).toBeDefined();
    expect(option?.short).toBe("-c");
    expect(option?.attributeName()).toBe("concurrency");
  });

  it("passes explicit concurrency to agent runner", async () => {
    await runConnect({
      convexUrl: "https://example.convex.cloud",
      apiKey: "sk_test",
      projectId: "proj_test",
      paths: ["/tmp/repo"],
      concurrency: 8,
    });

    expect(createAgentRunnerMock).toHaveBeenCalledWith(
      expect.objectContaining({ maxConcurrentChats: 8 })
    );
  });

  it("exports the bridge's profile to agent subprocesses over a stale CONVOY_PROFILE", async () => {
    const before = process.env.CONVOY_PROFILE;
    process.env.CONVOY_PROFILE = "stale-host-profile";
    let profileAtRunnerStart: string | undefined;
    createAgentRunnerMock.mockImplementationOnce(async () => {
      profileAtRunnerStart = process.env.CONVOY_PROFILE;
      return { run: vi.fn().mockResolvedValue(undefined), stop: vi.fn().mockResolvedValue(undefined) };
    });
    try {
      await runConnect({
        convexUrl: "https://example.convex.cloud",
        apiKey: "sk_test",
        projectId: "proj_test",
        paths: ["/tmp/repo"],
        profileKey: "bridge-profile",
      });
    } finally {
      if (before === undefined) delete process.env.CONVOY_PROFILE;
      else process.env.CONVOY_PROFILE = before;
    }

    expect(profileAtRunnerStart).toBe("bridge-profile");
  });

  it("puts a `convoy` on agent PATH that re-runs this bridge's own entry, arguments literal", async () => {
    // Windows reads a .cmd in the console code page, so the folder tests Unicode and cmd metacharacters too.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "convoy-entry-ü日 a%PATH%b^c&d!e "));
    const entry = path.join(dir, "it's convoy.mjs");
    fs.writeFileSync(entry, "console.log(JSON.stringify(process.argv.slice(2)));\n");
    const [beforeArgv, beforePath] = [process.argv[1], process.env.PATH];
    process.argv[1] = entry;
    process.env.PATH = process.platform === "win32" ? path.join(process.env.SystemRoot!, "System32") : "/usr/bin:/bin";
    // No %VAR% argument: the caller's cmd expands it before any .cmd runs (docs/specs/cli-windows.md#agent-convoy).
    const args = ["threads", "attach", "a b", "x&y|z", "c^d", "ü日"];
    let output = "";
    createAgentRunnerMock.mockImplementationOnce(async () => {
      try { output = runAgentConvoy(args); } catch (error) { output = String(error); }
      return { run: vi.fn().mockResolvedValue(undefined), stop: vi.fn().mockResolvedValue(undefined) };
    });
    try {
      await runConnect({ convexUrl: "https://example.convex.cloud", apiKey: "sk_test", projectId: "proj_test", paths: ["/tmp/repo"] });
    } finally {
      process.argv[1] = beforeArgv;
      process.env.PATH = beforePath;
    }

    expect(output.trim()).toBe(JSON.stringify(args));
  });

  // The literal-arguments test above needs a quote-free command line; a `"` would end cmd's quoting early (CR1 #14).
  it("writes no Windows convoy.cmd when a Node flag holds a double quote", async () => {
    stubPlatform("win32");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const [beforeArgv, beforeExecArgv] = [process.argv[1], [...process.execArgv]];
    process.argv[1] = path.join(os.tmpdir(), "convoy.mjs");
    process.execArgv.push('--title="bridge"');
    // An installed convoy.cmd may be on PATH; the bridge must just not put its own folder in front.
    delete process.env.CONVOY_SELF_COMMAND;
    const pathBefore = process.env.PATH;
    let pathAtRun: string | undefined, selfCommand: string | undefined;
    createAgentRunnerMock.mockImplementationOnce(async () => {
      [pathAtRun, selfCommand] = [process.env.PATH, process.env.CONVOY_SELF_COMMAND];
      return { run: vi.fn().mockResolvedValue(undefined), stop: vi.fn().mockResolvedValue(undefined) };
    });
    try {
      await runConnect({ convexUrl: "https://example.convex.cloud", apiKey: "sk_test", projectId: "proj_test", paths: ["/tmp/repo"] });
    } finally {
      process.argv[1] = beforeArgv;
      process.execArgv.splice(0, process.execArgv.length, ...beforeExecArgv);
      delete process.env.CONVOY_SELF_COMMAND;
    }

    expect(pathAtRun).toBe(pathBefore);
    expect(selfCommand).toBeUndefined();
    expect(warn.mock.calls.flat().join(" ")).toMatch(/double quote/);
  });

  // Closest is the test above; its bridge entry is the CLI itself.
  it("an isolated worker's agent gets the CLI entry it names, not the worker's own (CR round 2 #1)", async () => {
    if (process.platform === "win32") return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "convoy-entry-"));
    const worker = path.join(dir, "worker.mjs");
    const cli = path.join(dir, "convoy.mjs");
    fs.writeFileSync(worker, "console.log('worker');\n");
    fs.writeFileSync(cli, "console.log(JSON.stringify(process.argv.slice(2)));\n");
    const [beforeArgv, beforePath] = [process.argv[1], process.env.PATH];
    process.argv[1] = worker;
    process.env.PATH = "/usr/bin:/bin";
    let output = "";
    createAgentRunnerMock.mockImplementationOnce(async () => {
      try { output = execFileSync("convoy", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); } catch (error) { output = String(error); }
      return { run: vi.fn().mockResolvedValue(undefined), stop: vi.fn().mockResolvedValue(undefined) };
    });
    try {
      await runConnect({ convexUrl: "https://example.convex.cloud", apiKey: "sk_test", projectId: "proj_test", paths: ["/tmp/repo"], cliEntry: cli });
    } finally {
      process.argv[1] = beforeArgv;
      process.env.PATH = beforePath;
    }

    expect(output.trim()).toBe(JSON.stringify(["--version"]));
  });

  // Closest is the test above, which a team worker extends with git's environment.
  it("a team worker's runs get git credentials from `convoy git-credential`, and a personal worker's don't (OS-2687)", async () => {
    if (process.platform === "win32") return;
    const before = { ...process.env };
    // Git config the bridge inherits stays first; the helper entries follow it (CR round 2 #7).
    for (const inherited of [0, 1]) {
      const seen: string[] = [];
      createAgentRunnerMock.mockImplementation(async () => {
        const helper = process.env[`GIT_CONFIG_VALUE_${inherited + 1}`];
        seen.push(`${process.env.GIT_CONFIG_COUNT} ${process.env.GIT_CONFIG_VALUE_0} ${process.env.GIT_TERMINAL_PROMPT} ${helper}`);
        return { run: vi.fn().mockResolvedValue(undefined), stop: vi.fn().mockResolvedValue(undefined) };
      });
      try {
        for (const team of [false, true]) {
          for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];
          if (inherited) Object.assign(process.env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.autocrlf", GIT_CONFIG_VALUE_0: "false" });
          await runConnect({ convexUrl: "https://example.convex.cloud", apiKey: "sk_test", projectId: "proj_test", paths: ["/tmp/repo"], team });
        }
      } finally {
        createAgentRunnerMock.mockReset();
        for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
        Object.assign(process.env, before);
      }
      const kept = inherited ? "1 false" : "undefined undefined";
      expect(seen[0]).toBe(`${kept} undefined undefined`);
      // With nothing inherited, slot 0 is the empty value that resets github.com's helpers.
      expect(seen[1]).toMatch(new RegExp(`^${inherited + 3} ${inherited ? "false" : ""} 0 !'.*convoy-bin-[^/]+/convoy' git-credential$`));
    }
  });

  it("the agent's `convoy` finds a source bridge's tsconfig from any folder", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "convoy-entry-"));
    const entry = path.join(dir, "convoy.mjs");
    fs.writeFileSync(entry, "console.log(process.env.TSX_TSCONFIG_PATH);\n");
    const [beforeArgv, beforePath, beforeTsconfig] = [process.argv[1], process.env.PATH, process.env.TSX_TSCONFIG_PATH];
    process.argv[1] = entry;
    process.env.PATH = process.platform === "win32" ? path.join(process.env.SystemRoot!, "System32") : "/usr/bin:/bin";
    // `pnpm cli:dev` runs `tsx --tsconfig apps/cli/tsconfig.json`, which tsx keeps relative to the bridge's folder.
    process.env.TSX_TSCONFIG_PATH = "apps/cli/tsconfig.json";
    let output = "";
    createAgentRunnerMock.mockImplementationOnce(async () => {
      try { output = runAgentConvoy([], dir); } catch (error) { output = String(error); }
      return { run: vi.fn().mockResolvedValue(undefined), stop: vi.fn().mockResolvedValue(undefined) };
    });
    try {
      await runConnect({ convexUrl: "https://example.convex.cloud", apiKey: "sk_test", projectId: "proj_test", paths: ["/tmp/repo"] });
    } finally {
      process.argv[1] = beforeArgv;
      process.env.PATH = beforePath;
      if (beforeTsconfig === undefined) delete process.env.TSX_TSCONFIG_PATH;
      else process.env.TSX_TSCONFIG_PATH = beforeTsconfig;
    }

    expect(output.trim()).toBe(path.resolve("apps/cli/tsconfig.json"));
  });

  it("uses default concurrency when omitted", async () => {
    await runConnect({
      convexUrl: "https://example.convex.cloud",
      apiKey: "sk_test",
      projectId: "proj_test",
      paths: ["/tmp/repo"],
    });

    expect(createAgentRunnerMock).toHaveBeenCalledWith(
      expect.objectContaining({
        maxConcurrentChats: DEFAULT_CONNECT_CONCURRENCY,
      })
    );
  });

  it("prints the update notice when npm has a newer version", async () => {
    stubNpmLatest("999.0.0");

    await runConnect({
      convexUrl: "https://example.convex.cloud",
      apiKey: "sk_test",
      projectId: "proj_test",
      paths: ["/tmp/repo"],
    });

    expect(loggedLines()).toMatch(/Update available: .+ → 999\.0\.0/);
    expect(loggedLines()).toContain("convoy update");
  });

  it("prints no update notice when npm has nothing newer", async () => {
    await runConnect({
      convexUrl: "https://example.convex.cloud",
      apiKey: "sk_test",
      projectId: "proj_test",
      paths: ["/tmp/repo"],
    });

    expect(loggedLines()).not.toContain("Update available");
  });

  it("skips the update check in stream-replay mode", async () => {
    stubNpmLatest("999.0.0");

    await runConnect({
      convexUrl: "https://example.convex.cloud",
      apiKey: "sk_test",
      projectId: "proj_test",
      paths: ["/tmp/repo"],
      streamFile: "/tmp/does-not-exist.jsonl",
    });

    expect(fetch).not.toHaveBeenCalled();
    expect(loggedLines()).not.toContain("Update available");
  });

  describe("session conflict with nobody to answer", () => {
    const stdinTty = process.stdin.isTTY;
    const setStdinTty = (value: boolean) => Object.defineProperty(process.stdin, "isTTY", { value, configurable: true });
    const config = { convexUrl: "https://example.convex.cloud", apiKey: "sk_test", projectId: "proj_test", paths: ["/tmp/repo"] };

    beforeEach(async () => {
      const { SessionConflictError } = await import("../../agent/app/runner.js");
      createAgentRunnerMock.mockRejectedValue(new SessionConflictError("conflict", 1));
      offerUpdateMock.mockResolvedValue(false);
    });
    afterEach(() => { setStdinTty(stdinTty); vi.unstubAllEnvs(); });

    it("fails with the --force hint instead of prompting when stdin is not a TTY", async () => {
      const { confirm } = await import("@inquirer/prompts");
      setStdinTty(false); vi.stubEnv("CONVOY_THREAD_ID", "");

      await expect(runConnect(config)).rejects.toThrow(/--force/);

      expect(confirm).not.toHaveBeenCalled();
      expect(createAgentRunnerMock).toHaveBeenCalledOnce();
    });

    it("fails with the --force hint instead of prompting inside an agent thread", async () => {
      const { confirm } = await import("@inquirer/prompts");
      setStdinTty(true); vi.stubEnv("CONVOY_THREAD_ID", "thread-a");

      await expect(runConnect(config)).rejects.toThrow(/--force/);

      expect(confirm).not.toHaveBeenCalled();
    });
  });

  describe("in a terminal", () => {
    const stdinTty = process.stdin.isTTY;
    const stdoutTty = process.stdout.isTTY;
    const setTty = (stdin: boolean, stdout: boolean) => {
      Object.defineProperty(process.stdin, "isTTY", { value: stdin, configurable: true });
      Object.defineProperty(process.stdout, "isTTY", { value: stdout, configurable: true });
    };
    const config = { convexUrl: "https://example.convex.cloud", apiKey: "sk_test", projectId: "proj_test", paths: ["/tmp/repo"] };

    beforeEach(() => { setTty(true, true); vi.stubEnv("CI", ""); vi.stubEnv("CONVOY_THREAD_ID", ""); stubNpmLatest("999.0.0"); });
    afterEach(() => { setTty(stdinTty, stdoutTty); vi.unstubAllEnvs(); });

    it("offers the update before connecting and exits once it installs", async () => {
      offerUpdateMock.mockResolvedValue(true);

      await runConnect(config);

      expect(offerUpdateMock).toHaveBeenCalledWith("999.0.0");
      expect(createAgentRunnerMock).not.toHaveBeenCalled();
      expect(loggedLines()).toContain("Updated. Run convoy connect again.");
    });

    it("connects without the notice line after a skip", async () => {
      offerUpdateMock.mockResolvedValue(false);

      await runConnect(config);

      expect(createAgentRunnerMock).toHaveBeenCalledOnce();
      expect(loggedLines()).not.toContain("Update available");
    });

    it("keeps the notice and never prompts for a supervised run", async () => {
      const { disableConnectEvents } = await import("../../lib/connect-events.js");
      const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const errors = vi.mocked(console.error);
      try {
        await runConnect({ ...config, jsonEvents: true });
      } finally { write.mockRestore(); disableConnectEvents(); }

      expect(offerUpdateMock).not.toHaveBeenCalled();
      expect([...vi.mocked(console.log).mock.calls, ...errors.mock.calls].flat().join("\n")).toContain("Update available");
    });

    it("does not prompt again on a session-conflict retry", async () => {
      const { SessionConflictError } = await import("../../agent/app/runner.js");
      const { confirm } = await import("@inquirer/prompts");
      vi.mocked(confirm).mockResolvedValueOnce(true);
      createAgentRunnerMock.mockRejectedValueOnce(new SessionConflictError("conflict", 1));
      offerUpdateMock.mockResolvedValue(false);

      await runConnect(config);

      expect(createAgentRunnerMock).toHaveBeenCalledTimes(2);
      expect(offerUpdateMock).toHaveBeenCalledOnce();
    });
  });

  it("registers the --buffered flag on the connect command", () => {
    const option = connectCommand.options.find(
      (candidate) => candidate.long === "--buffered"
    );

    expect(option).toBeDefined();
    expect(option?.attributeName()).toBe("buffered");
  });

  it("registers the --json flag on the connect command", () => {
    const option = connectCommand.options.find(
      (candidate) => candidate.long === "--json"
    );

    expect(option).toBeDefined();
    expect(option?.attributeName()).toBe("json");
  });

  it("registers the --codex-exec flag on the connect command", () => {
    const option = connectCommand.options.find(
      (candidate) => candidate.long === "--codex-exec"
    );

    expect(option).toBeDefined();
    expect(option?.attributeName()).toBe("codexExec");
  });

  it("registers no negated flags on the connect command", () => {
    const negated = connectCommand.options
      .map((candidate) => candidate.long)
      .filter((long) => long?.startsWith("--no-"));

    expect(negated).toEqual([]);
  });

  it("resolves partial streaming from --buffered, then profile config, else unset", () => {
    // --buffered always wins: it is the explicit off switch.
    expect(resolvePartialStreaming(true, undefined)).toBe(false);
    expect(resolvePartialStreaming(true, true)).toBe(false);
    // Unset falls through to the profile, then to runConnect's default.
    expect(resolvePartialStreaming(undefined, true)).toBe(true);
    expect(resolvePartialStreaming(undefined, false)).toBe(false);
    expect(resolvePartialStreaming(undefined, undefined)).toBeUndefined();
  });

  it("resolves the codex transport from --codex-exec, else unset", () => {
    expect(resolveCodexAppServer(true)).toBe(false);
    expect(resolveCodexAppServer(undefined)).toBeUndefined();
  });

  it("passes partial streaming to the agent runner", async () => {
    await runConnect({
      convexUrl: "https://example.convex.cloud",
      apiKey: "sk_test",
      projectId: "proj_test",
      paths: ["/tmp/repo"],
      partialStreaming: true,
    });

    expect(createAgentRunnerMock).toHaveBeenCalledWith(
      expect.objectContaining({ partialStreaming: true })
    );
  });

  it("defaults streaming and the codex app-server transport on (OS-1659)", async () => {
    await runConnect({
      convexUrl: "https://example.convex.cloud",
      apiKey: "sk_test",
      projectId: "proj_test",
      paths: ["/tmp/repo"],
    });

    expect(createAgentRunnerMock).toHaveBeenCalledWith(
      expect.objectContaining({ partialStreaming: true, codexAppServer: true })
    );
  });

  it("honors explicit opt-out of streaming and the app-server transport", async () => {
    await runConnect({
      convexUrl: "https://example.convex.cloud",
      apiKey: "sk_test",
      projectId: "proj_test",
      paths: ["/tmp/repo"],
      partialStreaming: false,
      codexAppServer: false,
    });

    expect(createAgentRunnerMock).toHaveBeenCalledWith(
      expect.objectContaining({ partialStreaming: false, codexAppServer: false })
    );
  });

  it("registers the --isolated flag on the connect command", () => {
    const option = connectCommand.options.find(
      (candidate) => candidate.long === "--isolated"
    );

    expect(option).toBeDefined();
    expect(option?.attributeName()).toBe("isolated");
  });

  it("resolves isolation from flag, profile config, then off", () => {
    expect(resolveIsolated(true, undefined)).toBe(true);
    expect(resolveIsolated(true, false)).toBe(true);
    expect(resolveIsolated(undefined, true)).toBe(true);
    expect(resolveIsolated(undefined, false)).toBe(false);
    expect(resolveIsolated(undefined, undefined)).toBe(false);
  });

  it("passes isolation to the agent runner", async () => {
    stubPlatform("linux");
    await runConnect({
      convexUrl: "https://example.convex.cloud",
      apiKey: "sk_test",
      projectId: "proj_test",
      paths: ["/tmp/repo"],
      isolated: true,
    });

    expect(createAgentRunnerMock).toHaveBeenCalledWith(
      expect.objectContaining({ isolated: true })
    );
  });

  it("refuses requested and saved isolation on Windows before starting a runner (OS-2982)", async () => {
    const base = { convexUrl: "https://example.convex.cloud", apiKey: "sk_test", projectId: "proj_test", paths: ["/tmp/repo"] };
    profiles.set("registered", { name: "R", url: base.convexUrl, api_key: base.apiKey, project_id: base.projectId, paths: base.paths,
      project_isolation: { identity: "a".repeat(64), organization_id: "org" } } as never);
    stubPlatform("win32");
    try {
      await expect(runConnect({ ...base, isolated: true })).rejects.toThrow("isolated sandbox is unsupported on Windows");
      await expect(runConnect({ ...base, profileKey: "registered" })).rejects.toThrow("isolated project registration is unsupported on Windows");
      // A re-login drops the run flag, so the saved setting alone must refuse.
      profiles.set("sandboxed", { name: "S", url: base.convexUrl, api_key: base.apiKey, project_id: base.projectId, paths: base.paths, isolated: true } as never);
      await expect(runConnect({ ...base, profileKey: "sandboxed" })).rejects.toThrow("isolated sandbox is unsupported on Windows");
      expect(createAgentRunnerMock).not.toHaveBeenCalled();
    } finally { profiles.delete("registered"); profiles.delete("sandboxed"); }
  });

  it("prints a skills.sh hint when connecting without a project skill", async () => {
    const repoPath = makeTmpDir();

    await runConnect({
      convexUrl: "https://example.convex.cloud",
      apiKey: "sk_test",
      projectId: "proj_test",
      paths: [repoPath],
    });

    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("Convoy task skill was not found")
    );
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("convoy init skill --scope project")
    );
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("npx skills add https://github.com/packtrain/convoy/tree/main/plugins/convoy/skills --skill convoy")
    );
  });

  it("does not print the skills.sh hint when a project skill exists", async () => {
    const repoPath = makeTmpDir();
    const skillDir = path.join(repoPath, ".agents", "skills", "convoy");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), "# skill", "utf-8");

    await runConnect({
      convexUrl: "https://example.convex.cloud",
      apiKey: "sk_test",
      projectId: "proj_test",
      paths: [repoPath],
    });

    expect(console.log).not.toHaveBeenCalledWith(
      expect.stringContaining("Convoy task skill was not found")
    );
  });

  it("does not print the skills.sh hint in stream fixture mode", async () => {
    const repoPath = makeTmpDir();

    await runConnect({
      convexUrl: "https://example.convex.cloud",
      apiKey: "sk_test",
      projectId: "proj_test",
      paths: [repoPath],
      streamFile: path.join(repoPath, "fixture.jsonl"),
    });

    expect(console.log).not.toHaveBeenCalledWith(
      expect.stringContaining("Convoy task skill was not found")
    );
  });

  it("prints a masked connect config summary", () => {
    logConnectConfigSummary({
      profileKey: "os-local",
      profileName: "Local Profile",
      convexUrl: "https://example.convex.cloud",
      apiKey: "sk_test_abcdefghijklmnopqrstuvwxyz",
      projectId: "proj_123",
      paths: ["/tmp/repo", "/tmp/other"],
      resolutionSource: "path-match",
    });

    expect(console.log).toHaveBeenCalledWith("Resolved config:");
    expect(console.log).toHaveBeenCalledWith("  Profile key: os-local");
    expect(console.log).toHaveBeenCalledWith("  Profile name: Local Profile");
    expect(console.log).toHaveBeenCalledWith("  Source:      path-match");
    expect(console.log).toHaveBeenCalledWith(
      "  URL:         https://example.convex.cloud"
    );
    expect(console.log).toHaveBeenCalledWith("  Project ID:  proj_123");
    expect(console.log).toHaveBeenCalledWith(
      "  API Key:     sk_test_ab...wxyz"
    );
    expect(console.log).toHaveBeenCalledWith("  Paths:");
    expect(console.log).toHaveBeenCalledWith("    - /tmp/repo");
    expect(console.log).toHaveBeenCalledWith("    - /tmp/other");
  });

  it("connects using the resolved profile key", async () => {
    await connectUsingProfile({
      profileKey: "os-local",
      profileName: "Local Profile",
      convexUrl: "https://example.convex.cloud",
      apiKey: "sk_test_abcdefghijklmnopqrstuvwxyz",
      projectId: "proj_123",
      paths: ["/tmp/repo"],
      resolutionSource: "path-match",
    });

    expect(createAgentRunnerMock).toHaveBeenCalledWith(
      expect.objectContaining({
        profileKey: "os-local",
        paths: ["/tmp/repo"],
      })
    );
    expect(console.log).toHaveBeenCalledWith(
      'Using profile "os-local" (matched by path-match)'
    );
  });

  describe("Codex provider key (OS-2105)", () => {
    const base = {
      profileKey: "os-local",
      profileName: "Local Profile",
      convexUrl: "https://example.convex.cloud",
      apiKey: "sk_test_abcdefghijklmnopqrstuvwxyz",
      projectId: "proj_123",
      paths: ["/tmp/repo"],
      codexProviderKey: { name: "codex-mantle", key: { provider: "mantle" as const, token: "aws-token", region: "us-east-1" } },
    };

    it("hands the Codex key to the runner, never to the process env", async () => {
      const before = process.env.AWS_BEARER_TOKEN_BEDROCK;
      await connectUsingProfile(base);
      expect(createAgentRunnerMock).toHaveBeenCalledWith(expect.objectContaining({
        codexProvider: { provider: "mantle", token: "aws-token", region: "us-east-1" },
      }));
      expect(process.env.AWS_BEARER_TOKEN_BEDROCK).toBe(before);
      expect(loggedLines()).toContain('Codex provider: AWS Bedrock (Mantle) ("codex-mantle", us-east-1)');
      expect(loggedLines()).not.toContain("aws-token");
    });

    it("hands the Claude key to the runner as a value, never to the process env (OS-2705)", async () => {
      const env = { ...process.env };
      try {
        await connectUsingProfile({ ...base, providerKey: { name: "claude-mantle", key: { provider: "mantle", token: "claude-token" } } });
        expect(process.env).toEqual(env);
      } finally {
        process.env = env;
      }
      expect(createAgentRunnerMock).toHaveBeenCalledWith(expect.objectContaining({
        claudeProviderToken: "claude-token",
        claudeProviderEnv: buildProviderKeyEnv({ provider: "mantle", token: "claude-token" }),
      }));
    });

    it("refuses the exec transport instead of downgrading", async () => {
      await expect(connectUsingProfile({ ...base, codexAppServer: false })).rejects.toThrow(/app-server/);
      expect(createAgentRunnerMock).not.toHaveBeenCalled();
    });
  });
  describe("devcontainer folder mapping (OS-2841)", () => {
    const base = { name: "App", url: "https://example.convex.cloud", api_key: "sk_test", project_id: "proj_1" };
    const cmd = (profile?: string) => ({ optsWithGlobals: () => ({ profile }) }) as unknown as Command;
    let exit: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      profiles.clear();
      vi.stubEnv("CONVOY_PROFILE", "");
      vi.stubEnv("CONVOY_HOST_WORKSPACE", "/Users/alex/work/app");
      vi.stubEnv("CONVOY_CONTAINER_WORKSPACE", "/workspace");
      vi.spyOn(console, "warn").mockImplementation(() => {});
      exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    });
    afterEach(() => { vi.unstubAllEnvs(); exit.mockRestore(); });

    const warnings = () => vi.mocked(console.warn).mock.calls.flat().join("\n");
    const errors = () => vi.mocked(console.error).mock.calls.flat().join("\n");
    const runnerPaths = () => createAgentRunnerMock.mock.calls.at(-1)?.[0].paths;

    it("connects with the mapped folders and warns once about the rest", async () => {
      profiles.set("app", { ...base, paths: ["/Users/alex/work/app/web", "/Users/alex/other"] });
      await runConnectCommandAction({ repo: "/workspace" }, cmd("app"));
      expect(runnerPaths()).toEqual([path.join("/workspace", "web")]);
      expect(console.warn).toHaveBeenCalledTimes(1);
      expect(warnings()).toContain("/Users/alex/other");
      expect(warnings()).toContain("/Users/alex/work/app");
    });

    it("refuses a profile with no folder in the workspace before registering, and recovers once one is added", async () => {
      profiles.set("app", { ...base, paths: ["/Users/alex/other"] });
      await runConnectCommandAction({ repo: "/workspace" }, cmd("app"));
      expect(createAgentRunnerMock).not.toHaveBeenCalled();
      expect(exit).toHaveBeenCalledWith(1);
      expect(errors()).toContain('Profile "app"');
      expect(errors()).toContain("convoy paths add");
      expect(profiles.get("app")?.paths).toEqual(["/Users/alex/other"]);

      profiles.set("app", { ...base, paths: ["/Users/alex/other", "/workspace"] });
      await runConnectCommandAction({ repo: "/workspace" }, cmd("app"));
      expect(runnerPaths()).toEqual(["/workspace"]);
    });

    it("reports the refusal to a JSON supervisor", async () => {
      const { disableConnectEvents } = await import("../../lib/connect-events.js");
      const write = vi.spyOn(process.stdout, "write").mockImplementation((_line: unknown, done?: unknown) => {
        if (typeof done === "function") done();
        return true;
      });
      profiles.set("app", { ...base, paths: ["/Users/alex/other"] });
      try {
        await runConnectCommandAction({ repo: "/workspace", json: true }, cmd("app"));
        const events = write.mock.calls.map(([line]) => String(line)).filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(events).toContainEqual(expect.objectContaining({ event: "status", status: "failed", message: expect.stringContaining('Profile "app"') }));
        expect(createAgentRunnerMock).not.toHaveBeenCalled();
      } finally { write.mockRestore(); disableConnectEvents(); }
    });

    it("maps an interactively chosen profile like a resolved one", async () => {
      profiles.set("app", { ...base, paths: ["/Users/alex/work/app/web", "/Users/alex/other"] });
      promptUnmatchedFolderMock.mockResolvedValue({ action: "connect-once", key: "app" });
      await runConnectCommandAction({ repo: "/workspace" }, cmd());
      expect(runnerPaths()).toEqual([path.join("/workspace", "web")]);
      expect(warnings()).toContain("/Users/alex/other");
    });

    it("refuses an interactive pick with no mapped folder, and connects after adding this folder", async () => {
      profiles.set("app", { ...base, paths: ["/Users/alex/other"] });
      promptUnmatchedFolderMock.mockResolvedValue({ action: "connect-once", key: "app" });
      await runConnectCommandAction({ repo: "/workspace" }, cmd());
      expect(createAgentRunnerMock).not.toHaveBeenCalled();
      expect(exit).toHaveBeenCalledWith(1);

      promptUnmatchedFolderMock.mockResolvedValue({ action: "add-folder", key: "app" });
      await runConnectCommandAction({ repo: "/workspace" }, cmd());
      expect(runnerPaths()).toEqual([path.resolve("/workspace")]);
    });

    it("refuses an isolated profile on Windows before adding this folder to it (OS-2982)", async () => {
      stubPlatform("win32");
      profiles.set("app", { ...base, paths: ["/Users/alex/other"], isolated: true } as never);
      promptUnmatchedFolderMock.mockResolvedValue({ action: "add-folder", key: "app" });
      await expect(runConnectCommandAction({ repo: "/workspace" }, cmd())).rejects.toThrow("isolated sandbox is unsupported on Windows");
      expect(profiles.get("app")?.paths).toEqual(["/Users/alex/other"]);
      expect(createAgentRunnerMock).not.toHaveBeenCalled();
    });

    it("leaves an empty environment to setup instead of a mapping error", async () => {
      const { disableConnectEvents } = await import("../../lib/connect-events.js");
      const write = vi.spyOn(process.stdout, "write").mockImplementation((_line: unknown, done?: unknown) => {
        if (typeof done === "function") done();
        return true;
      });
      try {
        await runConnectCommandAction({ repo: "/workspace", json: true }, cmd());
        const events = write.mock.calls.map(([line]) => String(line)).filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(events).toContainEqual(expect.objectContaining({ status: "failed", message: "No profiles configured. Run 'convoy setup' first." }));
      } finally { write.mockRestore(); disableConnectEvents(); }
    });

    it("keeps host connections unchanged", async () => {
      vi.stubEnv("CONVOY_HOST_WORKSPACE", "");
      profiles.set("app", { ...base, paths: ["/Users/alex/other"] });
      await runConnectCommandAction({ repo: "/workspace" }, cmd("app"));
      expect(runnerPaths()).toEqual(["/Users/alex/other"]);
      expect(console.warn).not.toHaveBeenCalled();
    });

    it("registers this folder by its on-disk spelling, then finds it again from the typed one (OS-2781)", async () => {
      // Closest: "refuses an interactive pick…", whose "/workspace" has no second spelling to type.
      vi.stubEnv("CONVOY_HOST_WORKSPACE", "");
      // Worktree paths come from Git in on-disk spelling, and the server matches them to folders by prefix.
      const real = fs.realpathSync.native(makeTmpDir());
      // On POSIX the alias's parent is longer than the folder, so path length alone would pick the parent's profile.
      const alias = process.platform === "win32" ? real.toLowerCase() : path.join(makeTmpDir(), "a-longer-workspace", "link");
      fs.mkdirSync(path.join(real, "web"));
      if (process.platform !== "win32") { fs.mkdirSync(path.dirname(alias)); fs.symlinkSync(real, alias); }
      profiles.set("app", { ...base, paths: ["/Users/alex/other"] });
      promptUnmatchedFolderMock.mockResolvedValue({ action: "add-folder", key: "app" });
      await runConnectCommandAction({ repo: alias }, cmd());
      expect(profiles.get("app")?.paths).toEqual(["/Users/alex/other", real]);
      expect(runnerPaths()).toEqual(["/Users/alex/other", real]);

      // A profile on the typed spelling's parent, listed first, must not win over the folder's own.
      const app = profiles.get("app")!;
      profiles.clear();
      profiles.set("parent", { ...base, project_id: "proj_parent", paths: [path.dirname(alias)] });
      profiles.set("app", app);
      for (const repo of [alias, path.join(alias, "web")]) {
        promptUnmatchedFolderMock.mockClear();
        createAgentRunnerMock.mockClear();
        vi.stubEnv("CONVOY_PROFILE", ""); // the first connect exported its profile for agents
        await runConnectCommandAction({ repo }, cmd());
        expect(promptUnmatchedFolderMock).not.toHaveBeenCalled();
        expect(createAgentRunnerMock.mock.calls.at(-1)?.[0]).toMatchObject({ profileKey: "app", projectId: base.project_id });
      }

      const cwd = vi.spyOn(process, "cwd").mockReturnValue(alias);
      try {
        await runConnect({ convexUrl: base.url, apiKey: base.api_key, projectId: base.project_id });
        expect(runnerPaths()).toEqual([real]);
      } finally { cwd.mockRestore(); }
    });
  });
});

/** Runs `convoy` as an agent's shell would: by PATH lookup, through cmd.exe on Windows. */
function runAgentConvoy(args: string[], cwd?: string): string {
  if (process.platform !== "win32") return execFileSync("convoy", args, { encoding: "utf8", cwd });
  const line = ["convoy", ...args.map((arg) => `"${arg}"`)].join(" ");
  const result = spawnSync(process.env.ComSpec!, ["/d", "/s", "/c", `"${line}"`], { encoding: "utf8", cwd, windowsVerbatimArguments: true });
  if (result.status !== 0) throw new Error(`convoy exited ${result.status}: ${result.stderr}`);
  return result.stdout;
}
