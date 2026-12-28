import { describe, it, it as anyIt, expect, vi } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import {
  ATTRIBUTION_PLUGIN,
  createOpencodeServerManager,
  managedKeyRefusal,
  parseServerListeningUrl,
} from "./server.js";
import type { OpencodeAuth } from "../../../lib/config/credentials/validators.js";

// The fake child's process number may be a real group's: signal the fake only.
vi.mock("../../sdk/runtime/process-group.js", async (original) => {
  const actual = await original<typeof import("../../sdk/runtime/process-group.js")>();
  return {
    ...actual,
    signalProcessTree: async (child: ChildProcess, signal: NodeJS.Signals) => { child.kill(signal); },
    // As a real one, the fake exits only after the signal returned.
    killProcessGroup: (child: ChildProcess, options: Parameters<typeof actual.killProcessGroup>[1]) =>
      actual.killProcessGroup(child, { ...options, platform: "linux", killImpl: (_pid, signal) => { queueMicrotask(() => { if (!actual.hasExited(child)) child.kill(signal); }); } }),
  };
});

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  pid = 4242;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killedWith: NodeJS.Signals[] = [];

  kill(signal?: NodeJS.Signals): boolean {
    this.killedWith.push(signal ?? "SIGTERM");
    this.exitAs(null, signal ?? "SIGTERM");
    return true;
  }

  exitAs(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exitCode !== null || this.signalCode !== null) {
      return;
    }
    this.exitCode = code;
    this.signalCode = signal;
    this.emit("exit", code, signal);
  }
}

function createFakeSpawn() {
  const children: FakeChild[] = [];
  const spawnImpl = vi.fn(
    (_command: string, _args: readonly string[], _options: unknown): ChildProcess => {
      const child = new FakeChild();
      children.push(child);
      return child as unknown as ChildProcess;
    },
  );
  return { spawnImpl, children };
}

function createManager(deps?: { readyTimeoutMs?: number; unauthenticatedStatus?: number | Error; refusal?: string }) {
  const { spawnImpl, children } = createFakeSpawn();
  const probe = vi.fn(async (_url: string) => {
    const status = deps?.unauthenticatedStatus ?? 401;
    if (status instanceof Error) throw status;
    return status;
  });
  const managedRefusal = vi.fn(async () => deps?.refusal);
  const manager = createOpencodeServerManager({
    spawnImpl,
    resolveExecutablePath: async () => ({ command: "opencode", args: [], source: "path" }),
    findPort: async () => 45_000,
    readyTimeoutMs: deps?.readyTimeoutMs ?? 500,
    probeUnauthenticated: probe,
    managedRefusal,
  });
  return { manager, children, spawnImpl, probe, managedRefusal };
}

const server = (url: string) => ({ url, password: expect.stringMatching(/^[\w-]{43}$/) });

async function start(auth?: OpencodeAuth) {
  const created = createManager();
  const started = created.manager.getServer(auth);
  await vi.waitFor(() => expect(created.children).toHaveLength(1));
  created.children[0].stdout.write("opencode server listening on http://127.0.0.1:45000\n");
  const handle = await started;
  const env = (created.spawnImpl.mock.calls[0][2] as { env: NodeJS.ProcessEnv }).env;
  return { ...created, handle, env };
}

describe("parseServerListeningUrl", () => {
  it("extracts the URL from the readiness line", () => {
    expect(
      parseServerListeningUrl("opencode server listening on http://127.0.0.1:45000"),
    ).toBe("http://127.0.0.1:45000");
  });

  it("ignores unrelated lines", () => {
    expect(parseServerListeningUrl("some other log line")).toBeNull();
    expect(parseServerListeningUrl("listening on http://127.0.0.1:1")).toBeNull();
  });
});

// No slice claims OpenCode on Windows. Stop there kills by process tree, which these fake children have none of; process-group.test.ts covers it.
describe("createOpencodeServerManager", () => {
  const it = anyIt.skipIf(process.platform === "win32");
  // The shared server outlives every thread, so a leaked key is readable by
  // every agent it serves (OS-1735).
  it("strips the API key from the server env", async () => {
    const { manager, children, spawnImpl } = createManager();

    process.env.CONVOY_API_KEY = "sk_user_secret";
    try {
      const started = manager.getServer();
      await vi.waitFor(() => expect(children).toHaveLength(1));
      children[0].stdout.write("opencode server listening on http://127.0.0.1:45000\n");
      await started;

      const options = spawnImpl.mock.calls[0][2] as { env: NodeJS.ProcessEnv };
      expect(options.env.CONVOY_API_KEY).toBeUndefined();

      await manager.shutdown();
    } finally {
      delete process.env.CONVOY_API_KEY;
    }
  });

  it("starts the server lazily and reuses it while alive", async () => {
    const { manager, children, spawnImpl } = createManager();

    const first = manager.getServer();
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].stdout.write("opencode server listening on http://127.0.0.1:45000\n");

    await expect(first).resolves.toEqual(server("http://127.0.0.1:45000"));
    await expect(manager.getServer()).resolves.toEqual(server("http://127.0.0.1:45000"));
    expect(spawnImpl).toHaveBeenCalledTimes(1);
    expect(await manager.getServer()).toBe(await first);
  });

  // Closest is "starts the server lazily" above; here shutdown comes before the server answers (CR OS-3359 #9, #10).
  it("stops a server that is still starting, and leaves no exit listener behind", async () => {
    const listeners = process.listenerCount("exit");
    const { manager, children, probe } = createManager({ readyTimeoutMs: 5000 });
    const starting = expect(manager.getServer()).rejects.toThrow("exited before becoming ready");
    await vi.waitFor(() => expect(children).toHaveLength(1));
    await manager.shutdown();
    expect(children[0].signalCode).toBe("SIGTERM");
    await starting;
    const early = expect(manager.getServer()).rejects.toThrow("stopped while it started");
    await manager.shutdown();
    await early;
    expect(children).toHaveLength(1);
    // Ready, but its health probe answers only after the shutdown (CR OS-3359 round 2 #7).
    let answer!: (status: number) => void;
    probe.mockReturnValueOnce(new Promise<number>((resolve) => { answer = resolve; }));
    const probed = expect(manager.getServer()).rejects.toThrow("stopped while it started");
    await vi.waitFor(() => expect(children).toHaveLength(2));
    children[1].stdout.write("opencode server listening on http://127.0.0.1:45000\n");
    await vi.waitFor(() => expect(probe).toHaveBeenCalled());
    const stopped = manager.shutdown();
    answer(401);
    await probed; await stopped;
    // It ends by itself during the probe, or only a while after the kill (CR OS-3359 round 3 #7).
    for (const own of [true, false]) {
      const calls = probe.mock.calls.length, count = children.length;
      probe.mockReturnValueOnce(new Promise<number>((resolve) => { answer = resolve; }));
      const failed = expect(manager.getServer()).rejects.toThrow(own ? "exited before becoming ready (exit code 1)" : "stopped while it started");
      await vi.waitFor(() => expect(children).toHaveLength(count + 1));
      const child = children[count];
      child.stdout.write("opencode server listening on http://127.0.0.1:45000\n");
      await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(calls + 1));
      if (own) child.exitAs(1, null);
      else child.kill = () => true;
      let ended = false;
      const stopping = own ? undefined : manager.shutdown().then(() => { ended = true; });
      answer(401);
      if (own) { await failed; continue; }
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(ended).toBe(false);
      child.exitAs(null, "SIGKILL");
      await failed; await stopping;
    }
    const last = children.length, started = manager.getServer();
    await vi.waitFor(() => expect(children).toHaveLength(last + 1));
    children[last].stdout.write("opencode server listening on http://127.0.0.1:45000\n");
    await started;
    await manager.shutdown();
    expect(process.listenerCount("exit")).toBe(listeners);
  });

  // Closest is the one above, whose server ends in time (CR OS-3392 round 1 #17).
  it("kills a server that is still ending when the CLI exits", async () => {
    const { manager, children } = createManager();
    const listeners = process.listeners("exit"), starting = manager.getServer();
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].stdout.write("opencode server listening on http://127.0.0.1:45000\n");
    await starting;
    const signals: (NodeJS.Signals | undefined)[] = [];
    children[0].kill = (signal) => { signals.push(signal); return true; };
    const stopping = manager.shutdown();
    await vi.waitFor(() => expect(signals).toEqual(["SIGTERM"]));
    for (const hook of process.listeners("exit").filter((item) => !listeners.includes(item))) (hook as () => void)();
    expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
    children[0].exitAs(null, "SIGKILL");
    await stopping;
    expect(process.listeners("exit")).toEqual(listeners);
  });

  // Closest is the one above; here the server outlives every wait (CR OS-3392 round 2 #8).
  it("keeps the exit kill for a server that no signal ended, until it is gone", async () => {
    const { manager, children } = createManager();
    const listeners = process.listeners("exit"), starting = manager.getServer();
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].stdout.write("opencode server listening on http://127.0.0.1:45000\n");
    await starting;
    const signals: (NodeJS.Signals | undefined)[] = [];
    children[0].kill = (signal) => { signals.push(signal); return true; };
    vi.useFakeTimers();
    try {
      const stopping = manager.shutdown();
      await vi.advanceTimersByTimeAsync(20_000);
      await stopping;
    } finally { vi.useRealTimers(); }
    signals.length = 0;
    for (const hook of process.listeners("exit").filter((item) => !listeners.includes(item))) (hook as () => void)();
    expect(signals).toEqual(["SIGKILL"]);
    children[0].exitAs(null, "SIGKILL");
    expect(process.listeners("exit")).toEqual(listeners);
  });

  // Closest is the one above, where shutdown ends the start; here the start fails by itself (CR OS-3359 round 4 #8).
  it("waits for the process of a failed start to end, but not forever", async () => {
    for (const ready of [true, false]) {
      const { manager, children } = createManager({ readyTimeoutMs: 50, unauthenticatedStatus: 500 });
      let failed = false;
      const starting = expect(manager.getServer().finally(() => { failed = true; })).rejects.toThrow(ready ? "HTTP 500" : "did not report readiness");
      await vi.waitFor(() => expect(children).toHaveLength(1));
      const signals: (NodeJS.Signals | undefined)[] = [];
      children[0].kill = (signal) => { signals.push(signal); return true; };
      if (ready) children[0].stdout.write("opencode server listening on http://127.0.0.1:45000\n");
      await vi.waitFor(() => expect(signals).toEqual(["SIGTERM"]));
      let ended = false;
      const stopping = manager.shutdown().then(() => { ended = true; });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect([failed, ended]).toEqual([false, false]);
      children[0].exitAs(null, "SIGTERM");
      await Promise.all([starting, stopping]);
    }
    vi.useFakeTimers();
    try {
      const { manager, children } = createManager({ readyTimeoutMs: 50 });
      const starting = expect(manager.getServer()).rejects.toThrow("did not report readiness");
      await vi.waitFor(() => expect(children).toHaveLength(1));
      const signals: (NodeJS.Signals | undefined)[] = [];
      children[0].kill = (signal) => { signals.push(signal); return true; };
      await vi.advanceTimersByTimeAsync(20_000);
      await starting;
      expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
    } finally { vi.useRealTimers(); }
  });

  // A dead server's sockets close before its exit is reported.
  it.each([["answers", async (kill: () => void): Promise<number> => { kill(); return 401; }],
    ["fails", async (kill: () => void): Promise<number> => { setImmediate(kill); throw new Error("ECONNRESET"); }],
  ] as const)("names the exit of a server that dies while its health probe %s", async (_, answer) => {
    const { manager, children, probe } = createManager();
    probe.mockImplementationOnce(() => answer(() => children[0].exitAs(null, "SIGKILL")));
    const expectation = expect(manager.getServer()).rejects.toThrow("opencode serve exited before becoming ready (signal SIGKILL).");
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].stdout.write("opencode server listening on http://127.0.0.1:45000\n");
    await expectation;
  });

  it("shares one start across concurrent callers", async () => {
    const { manager, children, spawnImpl } = createManager();

    const [a, b] = [manager.getServer(), manager.getServer()];
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].stdout.write("opencode server listening on http://127.0.0.1:45000\n");

    await expect(Promise.all([a, b])).resolves.toEqual([
      server("http://127.0.0.1:45000"),
      server("http://127.0.0.1:45000"),
    ]);
    expect(spawnImpl).toHaveBeenCalledTimes(1);
  });

  it.each([[1, null, "exit code 1"], [null, "SIGKILL", "signal SIGKILL"]] as const)("restarts the server after it dies (%s, %s), and tells the runs still using it how", async (code, signal, exited) => {
    const { manager, children } = createManager();

    const first = manager.getServer();
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].stdout.write("opencode server listening on http://127.0.0.1:45000\n");
    const handle = await first;
    expect(handle.exited).toBeUndefined();

    children[0].exitAs(code, signal);
    expect(handle.exited).toBe(exited);

    const second = manager.getServer();
    await vi.waitFor(() => expect(children).toHaveLength(2));
    children[1].stdout.write("opencode server listening on http://127.0.0.1:45001\n");

    await expect(second).resolves.toEqual(server("http://127.0.0.1:45001"));
  });

  // Projects share loopback, so only the password keeps a sibling off this server (OS-2018).
  it("starts every server behind its own password, in its env only", async () => {
    process.env.OPENCODE_SERVER_USERNAME = "someone";
    try {
      const first = await start();
      expect(first.env.OPENCODE_SERVER_PASSWORD).toBe(first.handle.password);
      expect(first.env.OPENCODE_SERVER_USERNAME).toBeUndefined();
      expect(first.spawnImpl.mock.calls[0][1].join(" ")).not.toContain(first.handle.password);
      expect(first.probe).toHaveBeenCalledWith("http://127.0.0.1:45000");
      const second = await start();
      expect(second.handle.password).not.toBe(first.handle.password);
      await Promise.all([first.manager.shutdown(), second.manager.shutdown()]);
    } finally {
      delete process.env.OPENCODE_SERVER_USERNAME;
    }
  });

  it("kills a server that answers without the password", async () => {
    const { manager, children } = createManager({ unauthenticatedStatus: 200 });
    const expectation = expect(manager.getServer()).rejects.toThrow(/answered without its password/);
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].stdout.write("opencode server listening on http://127.0.0.1:45000\n");
    await expectation;
    expect(children[0].killedWith).toContain("SIGTERM");
  });

  it("kills a server that does not answer its health probe", async () => {
    const { manager, children } = createManager({ unauthenticatedStatus: new Error("ECONNREFUSED") });
    const expectation = expect(manager.getServer()).rejects.toThrow("opencode serve did not answer its health probe. Check the OpenCode install, then reload.");
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].stdout.write("opencode server listening on http://127.0.0.1:45000\n");
    await expectation;
    expect(children[0].killedWith).toContain("SIGTERM");
  });

  // Detection and runs share this start, so one guard keeps keys off an untested binary (OS-2018 #2).
  anyIt("refuses a managed start before any process gets the keys", async () => {
    const { manager, spawnImpl, managedRefusal } = createManager({ refusal: "OpenCode 1.14.19 is not tested with managed keys." });
    await expect(manager.getServer({ mode: "managed", keys: { openai: "sk-openai-sentinel" } })).rejects.toThrow("OpenCode 1.14.19 is not tested with managed keys.");
    expect(managedRefusal).toHaveBeenCalledTimes(1);
    expect(spawnImpl).not.toHaveBeenCalled();
  });

  it("skips the managed check for native and disabled servers", async () => {
    for (const auth of [undefined, { mode: "disabled" } as const]) {
      const { manager, managedRefusal } = await start(auth);
      expect(managedRefusal).not.toHaveBeenCalled();
      await manager.shutdown();
    }
  });

  it("leaves a native server's own auth and config alone, adding only the Convoy plugin", async () => {
    process.env.OPENCODE_CONFIG = "/home/convoy/custom.json";
    try {
      const { env, manager } = await start();
      expect(env.OPENCODE_CONFIG).toBe("/home/convoy/custom.json");
      expect(env.OPENCODE_AUTH_CONTENT).toBeUndefined();
      expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!)).toEqual({ plugin: [ATTRIBUTION_PLUGIN] });
      await manager.shutdown();
    } finally {
      delete process.env.OPENCODE_CONFIG;
    }
  });

  // docs/specs/agent-attribution.md: the plugin adds to the user's config and plugins.
  it("appends the plugin to a native server's own inline config, and leaves one it cannot parse", async () => {
    for (const [inline, expected] of [
      ['{"model":"openai/gpt-5","plugin":["my-plugin"]}', { model: "openai/gpt-5", plugin: ["my-plugin", ATTRIBUTION_PLUGIN] }],
      ["{ // jsonc\n }", undefined],
    ] as const) {
      process.env.OPENCODE_CONFIG_CONTENT = inline;
      try {
        const { env, manager } = await start();
        if (expected) expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!)).toEqual(expected);
        else expect(env.OPENCODE_CONFIG_CONTENT).toBe(inline);
        await manager.shutdown();
      } finally {
        delete process.env.OPENCODE_CONFIG_CONTENT;
      }
    }
  });

  // Inline config outranks project config; empty auth hides cached logins and OAuth (OS-2018).
  it("gives a managed server only the assigned keys, pinned to the providers' own endpoints", async () => {
    process.env.OPENCODE_CONFIG = "/home/convoy/custom.json";
    process.env.OPENCODE_AUTH_CONTENT = '{"openai":{"type":"oauth"}}';
    process.env.OPENAI_API_KEY = "sk-inherited";
    process.env.ANTHROPIC_BASE_URL = "https://proxy.example";
    try {
      const { env, manager, spawnImpl } = await start({ mode: "managed", keys: { openai: "sk-openai-sentinel", anthropic: "sk-ant-sentinel" } });
      expect(env.OPENCODE_CONFIG).toBeUndefined();
      expect(env.OPENCODE_AUTH_CONTENT).toBe("{}");
      expect(env.OPENAI_API_KEY).toBeUndefined();
      expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
      expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!)).toEqual({
        enabled_providers: ["openai", "anthropic"],
        provider: {
          openai: { options: { apiKey: "sk-openai-sentinel", baseURL: "https://api.openai.com/v1" } },
          anthropic: { options: { apiKey: "sk-ant-sentinel", baseURL: "https://api.anthropic.com/v1" } },
        },
        plugin: [ATTRIBUTION_PLUGIN],
      });
      expect(spawnImpl.mock.calls[0][1].join(" ")).not.toContain("sentinel");
      await manager.shutdown();
    } finally {
      delete process.env.OPENCODE_CONFIG;
      delete process.env.OPENCODE_AUTH_CONTENT;
      delete process.env.OPENAI_API_KEY;
      delete process.env.ANTHROPIC_BASE_URL;
    }
  });

  // Project key and region options beat the AWS env, and baseURL beats endpoint, so all four go inline (OS-2205).
  it("pins a managed Bedrock key and region inline and drops inherited AWS variables", async () => {
    process.env.AWS_BEARER_TOKEN_BEDROCK = "inherited-token";
    process.env.AWS_PROFILE = "other-account";
    try {
      const { env, manager } = await start({ mode: "managed", keys: { openai: "sk-openai-sentinel", "amazon-bedrock": { secret: "bedrock-sentinel", region: "eu-west-1" } } });
      expect(Object.keys(env).filter((key) => key.startsWith("AWS_"))).toEqual([]);
      const url = "https://bedrock-runtime.eu-west-1.amazonaws.com";
      expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!)).toEqual({
        enabled_providers: ["openai", "amazon-bedrock"],
        provider: {
          openai: { options: { apiKey: "sk-openai-sentinel", baseURL: "https://api.openai.com/v1" } },
          "amazon-bedrock": { options: { apiKey: "bedrock-sentinel", region: "eu-west-1", endpoint: url, baseURL: url } },
        },
        plugin: [ATTRIBUTION_PLUGIN],
      });
      await manager.shutdown();
    } finally {
      delete process.env.AWS_BEARER_TOKEN_BEDROCK;
      delete process.env.AWS_PROFILE;
    }
  });

  it("keeps the AWS environment for tools when no Bedrock key is delivered", async () => {
    process.env.AWS_PROFILE = "tools";
    try {
      const { env, manager } = await start({ mode: "managed", keys: { openai: "sk-openai-sentinel" } });
      expect(env.AWS_PROFILE).toBe("tools");
      await manager.shutdown();
    } finally {
      delete process.env.AWS_PROFILE;
    }
  });

  it("enables no provider on a disabled server", async () => {
    const { env, manager } = await start({ mode: "disabled" });
    expect(env.OPENCODE_AUTH_CONTENT).toBe("{}");
    expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!)).toEqual({ enabled_providers: [], provider: {}, plugin: [ATTRIBUTION_PLUGIN] });
    await manager.shutdown();
  });

  it("fails with captured output when the server exits before readiness", async () => {
    const { manager, children } = createManager();

    // Attach the rejection handler before triggering the failure so the
    // rejection is never momentarily unhandled.
    const expectation = expect(manager.getServer()).rejects.toThrow(
      /exit code 2.*broken config/s,
    );
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].stderr.write("FATAL: broken config\n");
    children[0].exitAs(2, null);

    await expectation;
  });

  it("fails when the server never reports readiness within the timeout", async () => {
    const { manager, children } = createManager({ readyTimeoutMs: 30 });

    const expectation = expect(manager.getServer()).rejects.toThrow(
      /did not report readiness/,
    );
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].stdout.write("still booting...\n");

    await expectation;
  });

  it("shutdown terminates the running server", async () => {
    const { manager, children } = createManager();

    const started = manager.getServer();
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].stdout.write("opencode server listening on http://127.0.0.1:45000\n");
    await started;

    await manager.shutdown();
    expect(children[0].exitCode !== null || children[0].signalCode !== null).toBe(true);
  });

  anyIt("shutdown is a no-op when nothing is running", async () => {
    const { manager } = createManager();
    await expect(manager.shutdown()).resolves.toBeUndefined();
  });
});

describe("managedKeyRefusal (OS-2018)", () => {
  const probe = (version: string | Error, existing: string[] = []) => ({
    version: async () => { if (version instanceof Error) throw version; return version; },
    exists: (file: string) => existing.includes(file),
  });

  it("accepts the checked version and newer without an administrator config", async () => {
    await expect(managedKeyRefusal(probe("1.18.18"))).resolves.toBeUndefined();
    await expect(managedKeyRefusal(probe("1.19.5"))).resolves.toBeUndefined();
  });

  it("refuses older or unreadable versions", async () => {
    await expect(managedKeyRefusal(probe("1.18.17"))).resolves.toMatch(/^OpenCode 1\.18\.17 is not tested with managed keys\. Install opencode-ai@1\.19\.5/);
    await expect(managedKeyRefusal(probe(new Error("ENOENT")))).resolves.toMatch(/^OpenCode unknown is not tested/);
  });

  // /etc/opencode outranks Convoy's inline config, so it could swap keys or endpoints.
  it("refuses an administrator OpenCode config", async () => {
    await expect(managedKeyRefusal(probe("1.19.5", ["/etc/opencode/opencode.jsonc"]))).resolves
      .toBe("/etc/opencode/opencode.jsonc overrides Convoy's OpenCode keys. Remove it, or unassign the keys and restore native login.");
  });
});
