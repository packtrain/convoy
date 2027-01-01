import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
const mocks = vi.hoisted(() => ({ directory: "", launch: vi.fn(), runner: vi.fn(), states: vi.fn(), watch: vi.fn(), subscription: vi.fn(async () => false), mode: "isolated", profile: {} as Record<string, unknown> }));
vi.mock("../project/launcher.js", () => ({ isProjectEnvironment: () => true, launchProject: mocks.launch, sharedRuntimeStates: mocks.states, watchSharedLogins: mocks.watch,
  claudeSubscriptionSignedIn: mocks.subscription }));
vi.mock("../environment/resolution.js", async original => ({ ...await original<typeof import("../environment/resolution.js")>(), environmentMode: () => mocks.mode }));
vi.mock("../service/paths.js", async (actual) => ({ ...await actual<object>(), leasePath: (identity: string) => join(mocks.directory, `${identity}.lease`) }));
vi.mock("../../agent/app/runner.js", () => ({
  createAgentRunner: mocks.runner, ConnectDiagnosticError: class extends Error {}, SessionConflictError: class extends Error {},
}));
// CR1 #11: no npm registry call from a mocked connect.
vi.mock("../../lib/version.js", async (actual) => ({ ...await actual<object>(), checkForNewerVersion: async () => null }));
vi.mock("../../lib/config/index.js", async (actual) => ({ ...await actual<object>(), getProfileByKey: () => mocks.profile }));
vi.mock("../../lib/config/toml.js", async original => ({
  ...await original<typeof import("../../lib/config/toml.js")>(),
  getConfigPath: () => join(mocks.directory, "config.toml"),
  readConfig: () => ({ profiles: {}, keys: {} }),
}));
import { runConnect } from "./workflow.js";
import { CredentialStore } from "../../lib/config/credentials/store.js";
import { projectIdentity } from "../project/validators.js";
const identity = projectIdentity("https://example.convex.cloud", "org", "a");
const config = { profileKey: "a", convexUrl: "https://example.convex.cloud", apiKey: "convoy-key", projectId: "a", paths: ["/work/a"] };
beforeEach(() => {
  mocks.directory = mkdtempSync(join(homedir(), "direct-auth-"));
  mocks.launch.mockReset();
  mocks.mode = "isolated";
  mocks.profile = {
    name: "A",
    url: config.convexUrl,
    api_key: config.apiKey,
    project_id: "a",
    paths: config.paths,
    project_isolation: { identity, organization_id: "org" },
  };
});
afterEach(() => rmSync(mocks.directory, { recursive: true, force: true }));
// Windows refuses an isolated registration before connecting (cli-windows.md); the shared cases below run there.
const isolated = it.skipIf(process.platform === "win32");
isolated("permits exec mode after explicit native restoration", async () => {
  new CredentialStore().mutate((data) => {
    data.bindings[identity] = { mode: "native" };
  });
  await runConnect({ ...config, codexAppServer: false });
  expect(mocks.launch).toHaveBeenCalledWith(identity, { config: expect.objectContaining({ codexAppServer: false }) });
  expect(mocks.launch.mock.calls[0][1].config).not.toHaveProperty("codexAuth");
});
isolated.each(["disabled", "managed"] as const)("rejects exec-mode bypass for %s auth", async (mode) => {
  new CredentialStore().mutate((data) => {
    data.entries.work = { id: "entry", current: 1, enabled: true, revisions: [{ revision: 1, secret: "dummy", createdAt: 1 }] };
    data.bindings[identity] = mode === "managed" ? { mode, name: "work" } : { mode };
  });
  await expect(runConnect({ ...config, codexAppServer: false })).rejects.toThrow("app-server");
  expect(mocks.launch).not.toHaveBeenCalled();
});
isolated("delivers only the assigned key to a direct app-server worker", async () => {
  new CredentialStore().mutate((data) => {
    data.entries.work = { id: "entry", current: 1, enabled: true, revisions: [{ revision: 1, secret: "dummy", createdAt: 1 }] };
    data.bindings[identity] = { mode: "managed", name: "work" };
  });
  await runConnect({ ...config, codexAppServer: true });
  expect(mocks.launch).toHaveBeenCalledWith(identity, {
    config: expect.objectContaining({ codexAuth: { mode: "managed", secret: "dummy" } }),
  });
});
isolated("delivers a Claude Code key to a direct worker, exec mode or not (OS-2108)", async () => {
  new CredentialStore().mutate((data) => {
    data.entries.work = { id: "entry", current: 1, enabled: true, aws: { provider: "mantle", region: "us-east-1" },
      revisions: [{ revision: 1, secret: "dummy", createdAt: 1 }] };
    data.claudeBindings = { [identity]: { mode: "managed", name: "work" } };
  });
  await runConnect({ ...config, codexAppServer: false });
  expect(mocks.launch.mock.calls[0][1].config).toMatchObject({ claudeAuth: { mode: "mantle", secret: "dummy", region: "us-east-1" } });
  expect(mocks.launch.mock.calls[0][1].config).not.toHaveProperty("codexAuth");
});
isolated("delivers a Cursor key to a direct worker, exec mode or not (OS-2017)", async () => {
  new CredentialStore().mutate((data) => {
    data.entries.work = { id: "entry", current: 1, enabled: true, provider: "cursor", revisions: [{ revision: 1, secret: "dummy", createdAt: 1 }] };
    data.cursorBindings = { [identity]: { mode: "managed", name: "work" } };
  });
  await runConnect({ ...config, codexAppServer: false });
  expect(mocks.launch.mock.calls[0][1].config).toMatchObject({ cursorAuth: { mode: "managed", secret: "dummy" } });
  expect(mocks.launch.mock.calls[0][1].config).not.toHaveProperty("codexAuth");
});
isolated("delivers a Gemini key to a direct Antigravity worker (OS-2476)", async () => {
  new CredentialStore().mutate((data) => {
    data.entries.work = { id: "entry", current: 1, enabled: true, provider: "gemini", revisions: [{ revision: 1, secret: "dummy", createdAt: 1 }] };
    data.antigravityBindings = { [identity]: { mode: "managed", name: "work" } };
  });
  await runConnect({ ...config, codexAppServer: false });
  expect(mocks.launch.mock.calls[0][1].config).toMatchObject({ antigravityAuth: { mode: "managed", secret: "dummy" } });
  expect(mocks.launch.mock.calls[0][1].config).not.toHaveProperty("codexAuth");
});
isolated("delivers OpenCode keys to a direct worker (OS-2018)", async () => {
  new CredentialStore().mutate((data) => {
    data.entries.work = { id: "entry", current: 1, enabled: true, revisions: [{ revision: 1, secret: "dummy", createdAt: 1 }] };
    data.opencodeBindings = { [identity]: { openai: "work" } };
  });
  await runConnect({ ...config, codexAppServer: false });
  expect(mocks.launch.mock.calls[0][1].config).toMatchObject({ opencodeAuth: { mode: "managed", keys: { openai: "dummy" } } });
  expect(mocks.launch.mock.calls[0][1].config).not.toHaveProperty("codexAuth");
});
describe("shared registrations (OS-2248)", () => {
  const shared = projectIdentity("https://example.convex.cloud", "org", "a");
  beforeEach(() => {
    mocks.mode = "shared";
    mocks.profile = { name: "A", url: config.convexUrl, api_key: config.apiKey, project_id: "a", paths: config.paths, project_mode: "shared", project_organization: "org" };
    mocks.runner.mockReset().mockResolvedValue({ run: vi.fn().mockRejectedValue(new Error("stop")), stop: vi.fn() });
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());
  it("delivers the assigned keys to a foreground connect, AWS Codex through the provider path", async () => {
    new CredentialStore().mutate((data) => {
      data.entries.work = { id: "entry", current: 1, enabled: true, aws: { provider: "bedrock", region: "us-east-1" },
        revisions: [{ revision: 1, secret: "dummy", createdAt: 1 }] };
      data.bindings[shared] = { mode: "managed", name: "work" };
      data.claudeBindings = { [shared]: { mode: "managed", name: "work" } };
    });
    await runConnect({ ...config, nonInteractive: true }).catch(() => {});
    expect(mocks.runner.mock.calls[0][0]).toMatchObject({
      claudeAuth: { mode: "bedrock", secret: "dummy", region: "us-east-1" },
      codexProvider: { provider: "bedrock", token: "dummy", region: "us-east-1" },
    });
    expect(mocks.runner.mock.calls[0][0].codexAuth).toBeUndefined();
  });
  it("offers the project's own Claude.ai sign-in as a key beside a managed binding, only when it has one (OS-2835)", async () => {
    const claudeAuth = { mode: "bedrock" as const, secret: "s", region: "us-east-1" };
    const native = { CLAUDE_CODE_USE_BEDROCK: "0", CLAUDE_CODE_USE_MANTLE: "0" };
    const team = { CLAUDE_CODE_USE_MANTLE: "1" };
    mocks.subscription.mockClear();
    // A foreground connect asks too, not only the service's JSON-events worker.
    for (const signedIn of [true, false]) {
      mocks.subscription.mockResolvedValueOnce(signedIn);
      await runConnect({ ...config, nonInteractive: true, leaseHolder: "service", claudeAuth, claudeKeyEnvs: { team } }).catch(() => {});
    }
    await runConnect({ ...config, nonInteractive: true, leaseHolder: "service", claudeKeyEnvs: { team } }).catch(() => {});
    expect(mocks.runner.mock.calls[0][0].claudeKeyEnvs).toEqual({ "claude-subscription": expect.objectContaining(native), team });
    expect(mocks.runner.mock.calls[1][0].claudeKeyEnvs).toEqual({ team });
    // Native login is already the default, so it is not offered twice, and nobody asked.
    expect(mocks.runner.mock.calls[2][0].claudeKeyEnvs).toEqual({ team });
    expect(mocks.subscription).toHaveBeenCalledTimes(2);
    // An isolated worker reads the login from the launcher's environment.
    mocks.profile = {};
    vi.stubEnv("CONVOY_PROJECT_RUNTIMES", "claude-code,codex");
    vi.stubEnv("CONVOY_PROJECT_LOGGED_OUT", "codex");
    try {
      await runConnect({ ...config, nonInteractive: true, claudeAuth }).catch(() => {});
    } finally { vi.unstubAllEnvs(); }
    expect(mocks.runner.mock.calls[3][0].claudeKeyEnvs).toEqual({ "claude-subscription": expect.objectContaining(native) });
  });
  it("offers a shared project's bound keys only, never the machine's own [keys.*] (OS-2835)", async () => {
    await runConnect({ ...config, nonInteractive: true, claudeKeyEnvs: { machine: { CLAUDE_CODE_USE_MANTLE: "1" } } }).catch(() => {});
    expect(mocks.runner.mock.calls[0][0].claudeKeyEnvs).toEqual({});
  });
  it("rejects exec mode with a managed Codex key", async () => {
    new CredentialStore().mutate((data) => {
      data.entries.work = { id: "entry", current: 1, enabled: true, revisions: [{ revision: 1, secret: "dummy", createdAt: 1 }] };
      data.bindings[shared] = { mode: "managed", name: "work" };
    });
    await expect(runConnect({ ...config, nonInteractive: true, codexAppServer: false })).rejects.toThrow("app-server");
    expect(mocks.runner).not.toHaveBeenCalled();
  });
  it("warns only about logged-out runtimes that use their own login", async () => {
    const { disableConnectEvents } = await import("../../lib/connect-events.js");
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const out = { installed: true, login: "signed-out" };
    mocks.states.mockResolvedValue({ codex: out, "claude-code": out, cursor: out, opencode: out, antigravity: out });
    try {
      await runConnect({ ...config, nonInteractive: true, jsonEvents: true, leaseHolder: "service",
        claudeAuth: { mode: "bedrock", secret: "s", region: "us-east-1" }, codexProvider: { provider: "bedrock", token: "s", region: "us-east-1" } }).catch(() => {});
      const events = write.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
      expect(events).toContainEqual(expect.objectContaining({ status: "connecting", loggedOut: ["cursor", "antigravity", "opencode"] }));
    } finally { disableConnectEvents(); }
  });
  it("registers the logged-out runtimes that use their own login (OS-2654)", async () => {
    const { disableConnectEvents } = await import("../../lib/connect-events.js");
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const out = { installed: true, login: "signed-out" };
    mocks.states.mockResolvedValue({ codex: out, "claude-code": out, cursor: out, opencode: out, antigravity: out });
    try {
      await runConnect({ ...config, nonInteractive: true, jsonEvents: true, leaseHolder: "service",
        claudeAuth: { mode: "bedrock", secret: "s", region: "us-east-1" } }).catch(() => {});
      expect(mocks.runner.mock.calls[0][0]).toMatchObject({ signedOutClis: ["codex", "cursor", "antigravity", "opencode"] });
    } finally { disableConnectEvents(); }
  });
  it("watches the own-login runtimes and stops watching on exit (OS-2654)", async () => {
    const { disableConnectEvents } = await import("../../lib/connect-events.js");
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const out = { installed: true, login: "signed-out" }, stop = vi.fn(), reportSignedOut = vi.fn();
    mocks.states.mockResolvedValue({ codex: out, "claude-code": out, cursor: out, opencode: out, antigravity: out });
    mocks.watch.mockReset().mockReturnValue(stop);
    mocks.runner.mockResolvedValueOnce({ run: async () => {}, stop: async () => {}, reportSignedOut });
    try {
      await runConnect({ ...config, nonInteractive: true, jsonEvents: true, leaseHolder: "service", shutdownSignal: new AbortController().signal,
        claudeAuth: { mode: "bedrock", secret: "s", region: "us-east-1" } });
      const [signedOut, report, runtimes] = mocks.watch.mock.calls[0];
      expect([signedOut, runtimes]).toEqual([["codex", "cursor", "antigravity", "opencode"], ["codex", "cursor", "antigravity", "opencode"]]);
      report(["codex"]);
      expect(reportSignedOut).toHaveBeenCalledWith(["codex"]);
      expect(stop).toHaveBeenCalled();
    } finally { disableConnectEvents(); }
  });
  it("does not report Antigravity as logged out on a managed Gemini key (OS-2476)", async () => {
    const { disableConnectEvents } = await import("../../lib/connect-events.js");
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const out = { installed: true, login: "signed-out" };
    mocks.states.mockResolvedValue({ codex: out, "claude-code": out, cursor: out, opencode: out, antigravity: out });
    try {
      await runConnect({ ...config, nonInteractive: true, jsonEvents: true, leaseHolder: "service", antigravityAuth: { mode: "managed", secret: "s" } }).catch(() => {});
      const events = write.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
      expect(events).toContainEqual(expect.objectContaining({ status: "connecting", loggedOut: ["codex", "claude-code", "cursor", "opencode"] }));
    } finally { disableConnectEvents(); }
  });
  it("leaves an agy below the floor out of the runtimes it reports (OS-2474)", async () => {
    const { disableConnectEvents } = await import("../../lib/connect-events.js");
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const none = { installed: false, login: "unknown" };
    mocks.states.mockResolvedValue({ codex: { installed: true, login: "signed-in" }, "claude-code": none, cursor: none, opencode: none,
      antigravity: { installed: true, login: "unknown", unusable: "1.5.11 is older than Convoy supports" } });
    try {
      await runConnect({ ...config, nonInteractive: true, jsonEvents: true, leaseHolder: "service" }).catch(() => {});
      const events = write.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
      expect(events).toContainEqual(expect.objectContaining({ status: "connecting", runtimes: ["codex"] }));
    } finally { disableConnectEvents(); }
  });
  it("leaves a service worker's frame credentials as sent", async () => {
    new CredentialStore().mutate((data) => {
      data.entries.work = { id: "entry", current: 1, enabled: true, revisions: [{ revision: 1, secret: "dummy", createdAt: 1 }] };
      data.cursorBindings = { [shared]: { mode: "managed", name: "work" } };
    });
    await runConnect({ ...config, nonInteractive: true, leaseHolder: "service" }).catch(() => {});
    expect(mocks.runner.mock.calls[0][0].cursorAuth).toBeUndefined();
  });
});
