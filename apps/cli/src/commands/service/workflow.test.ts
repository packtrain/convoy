import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { connect, Socket } from "node:net";
import { installedVersion } from "../../lib/version.js";
import { runService } from "./workflow.js";
import { openPipe, ServiceClient, serviceRequest } from "./client.js";
import { projectIdentity } from "../project/validators.js";
import { isPaused, isolatedSnapshot, serviceSnapshot, sharedRegistrations, sharedServiceSnapshot, threadsAtOnce } from "./resolution.js";
import { ServiceLogs } from "./logs.js";
import { ServiceStartupError } from "./errors.js";
import { isRunning } from "../../__tests__/test-helpers.js";
import { runPowerShell } from "../../agent/sdk/runtime/process-group.js";

// Windows tree kills a test replaces; by default the real one runs.
const tree = vi.hoisted(() => ({ kill: undefined as undefined | ((pid: number) => Promise<void>) }));
vi.mock("../../agent/sdk/runtime/process-group.js", async (original) => {
  const actual = await original<typeof import("../../agent/sdk/runtime/process-group.js")>();
  return { ...actual, killWindowsTree: (pid: number, at: number) => tree.kill ? tree.kill(pid) : actual.killWindowsTree(pid, at) };
});

const temporary: string[] = [];
const services: Awaited<ReturnType<typeof runService>>[] = [];
afterEach(async () => {
  for (const service of services.splice(0)) await service.close();
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function paths() {
  const directory = mkdtempSync(join(tmpdir(), "cv-service-")); temporary.push(directory);
  return { directory, socket: join(directory, "control.sock") };
}
// Absolute on this platform, as a saved registration is: C:\srv\work on Windows (OS-2986).
const WORK = resolve("/srv/work");
function snapshot() {
  const identity = projectIdentity("https://example.convex.cloud", "org", "project");
  const profile = { name: "A", url: "https://example.convex.cloud", api_key: "secret-token", project_id: "project",
    paths: [join(WORK, "a")], project_isolation: { identity, organization_id: "org" } };
  return { config: { profiles: { a: profile } }, environment: { workspace: WORK,
    registrations: [{ identity, path: join(WORK, "a"), uid: 20000, active: false, status: "stopped" as const }] } };
}
/** A raw control connection: on Windows the service's pipe, once its handshake passed. */
const rawControl = async (path: string): Promise<Socket> => process.platform === "win32" ? openPipe(path)
  : new Promise((resolve, reject) => { const socket = connect(path, () => resolve(socket)); socket.once("error", reject); });
async function until(check: () => Promise<boolean>) {
  for (let n = 0; n < 150; n++) { if (await check()) return; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error("Condition timed out");
}

function sharedProfile(path = resolve("/Users/me/code/a")) {
  return { name: "A", url: "https://example.convex.cloud", api_key: "secret-token", project_id: "project",
    paths: [path], project_mode: "shared" as const, project_organization: "org" };
}
describe("shared startup snapshot", () => {
  // The snapshot's rules on any host; Windows first checks config.toml (paths-windows.test.ts).
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  beforeEach(() => { Object.defineProperty(process, "platform", { value: "linux" }); });
  afterEach(() => { Object.defineProperty(process, "platform", platform); });
  it("accepts shared registrations without a launcher registry", () => {
    const result = sharedServiceSnapshot({ profiles: { a: sharedProfile() } });
    expect(result).toEqual([expect.objectContaining({ key: "a", identity: projectIdentity("https://example.convex.cloud", "org", "project"),
      path: resolve("/Users/me/code/a"), config: expect.objectContaining({ mode: "shared", apiKey: "secret-token", organizationId: "org", jsonEvents: true }) })]);
  });
  it("does not start ordinary profiles", () => {
    const { project_mode: _mode, project_organization: _org, ...ordinary } = sharedProfile();
    expect(sharedServiceSnapshot({ profiles: { a: ordinary, b: sharedProfile(resolve("/Users/me/code/b")) } }).map(entry => entry.key)).toEqual(["b"]);
  });
  // Closest is the ordinary-profile test above; the snapshot leaves out registrations that wait for their key (OS-2672).
  it("lists every shared registration for the load, waiting ones too", () => {
    const { project_mode: _mode, project_organization: _org, ...ordinary } = sharedProfile();
    expect(sharedRegistrations({ profiles: { a: ordinary, b: sharedProfile() } })).toEqual([{ url: "https://example.convex.cloud", projectId: "project", folder: resolve("/Users/me/code/a") }]);
  });
  it("refuses isolated registrations, and the isolated snapshot refuses shared ones", () => {
    const { config, environment } = snapshot();
    expect(() => sharedServiceSnapshot({ profiles: { a: config.profiles.a, b: sharedProfile() } })).toThrow("isolated registrations");
    // Only a computer with Convoy Desktop limits all runs together, also those of a project added by hand (OS-3392).
    const desktop = { ...sharedProfile(resolve("/code/c")), project_id: "c" };
    expect([undefined, false, true].map(disconnected => sharedServiceSnapshot({ profiles: { a: sharedProfile(), ...(disconnected !== undefined && { [`desktop-${"a".repeat(32)}`]: { ...desktop, disconnected } }) } })
      .map(entry => entry.config.runPermits))).toEqual([[undefined], [true, true], [true]]);
    const profiles = { [`desktop-${"a".repeat(32)}`]: { ...desktop, disconnected: true } };
    expect([threadsAtOnce({ profiles: {}, settings: { concurrency: 3 } }), threadsAtOnce({ profiles }), threadsAtOnce({ profiles, settings: { concurrency: 3 } })]).toEqual([undefined, 10, 3]);
    expect(() => serviceSnapshot({ profiles: { ...config.profiles, b: sharedProfile() } }, environment)).toThrow("shared registrations");
  });
  it("rejects relative paths, provider keys and a missing organization", () => {
    for (const profile of [sharedProfile("code/a"), { ...sharedProfile(), provider_key: "k" }, { ...sharedProfile(), project_organization: undefined }]) {
      expect(() => sharedServiceSnapshot({ profiles: { a: profile } })).toThrow("Invalid service registration");
    }
  });
  it("refuses aliases of one project at different folders in either order", () => {
    expect(() => sharedServiceSnapshot({ profiles: { a: sharedProfile(resolve("/code/different")), z: sharedProfile(resolve("/code/original")) } })).toThrow("Invalid service registration");
    expect(() => sharedServiceSnapshot({ profiles: { z: sharedProfile(resolve("/code/original")), a: sharedProfile(resolve("/code/different")) } })).toThrow("Invalid service registration");
    expect(sharedServiceSnapshot({ profiles: { a: sharedProfile(), b: sharedProfile() } }).map(entry => entry.key)).toEqual(["a"]);
  });
  // Closest is the one above, whose names are all equal; Convoy Desktop's decides for the project (CR OS-3358 round 2 #4).
  it.each(["a", "z"])("a second name %s neither replaces Convoy Desktop's registration nor runs a disconnected project", (alias) => {
    const desktop = `desktop-${"1".repeat(32)}`, old = `desktop-${"0".repeat(32)}`, disconnected = { ...sharedProfile(), disconnected: true };
    const keys = (profiles: Record<string, ReturnType<typeof sharedProfile>>) => sharedServiceSnapshot({ profiles }).map(entry => entry.key);
    expect(keys({ [alias]: sharedProfile(), [desktop]: sharedProfile() })).toEqual([desktop]);
    expect(keys({ [alias]: sharedProfile(), [desktop]: disconnected })).toEqual([]);
    expect(keys({ [alias]: sharedProfile(), [old]: disconnected, [desktop]: sharedProfile() })).toEqual([desktop]);
  });
  // Closest is the one above, about which name of a project runs (OS-3412).
  it("a pause covers every project of its server, also one added with the CLI, and no other server's", () => {
    const profiles = { [`desktop-${"a".repeat(32)}`]: sharedProfile(), cli: { ...sharedProfile(resolve("/code/cli")), project_id: "cli", url: "https://example.convex.cloud/" },
      dev: { ...sharedProfile(resolve("/code/dev")), url: "https://dev.convex.cloud" } };
    const running = (paused: Parameters<typeof isPaused>[1]) => sharedServiceSnapshot({ profiles }).filter(entry => !isPaused(entry, paused)).map(entry => entry.key);
    expect(running({ url: "https://example.convex.cloud", environmentId: "mac" })).toEqual(["dev"]);
    expect(running(null)).toHaveLength(3);
  });
  it("carries each shared registration's credential assignment (OS-2248)", () => {
    const identity = projectIdentity("https://example.convex.cloud", "org", "project");
    const credentials = { version: 1 as const, generation: 1, bindings: {}, claudeBindings: { [identity]: { mode: "managed" as const, name: "bedrock-a" } },
      entries: { "bedrock-a": { id: "e", enabled: true, current: 1, revisions: [{ revision: 1, secret: "s", createdAt: 1 }], aws: { provider: "bedrock" as const, region: "us-east-1" } } } };
    expect(sharedServiceSnapshot({ profiles: { a: sharedProfile() } }, credentials)[0].auth)
      .toEqual({ mode: "native", claude: { mode: "managed", name: "bedrock-a", entryId: "e", revision: 1 } });
  });
  it("limits shared identities to 128", () => {
    const profiles = Object.fromEntries(Array.from({ length: 129 }, (_, index) => [`p${index}`, { ...sharedProfile(resolve(`/code/${index}`)), project_id: `project-${index}` }]));
    expect(() => sharedServiceSnapshot({ profiles })).toThrow("at most 128");
  });
});
describe("startup snapshot", () => {
  it("rejects oversized profile labels before they can exceed control frame limits", () => {
    const { config, environment } = snapshot();
    expect(() => serviceSnapshot({ profiles: { ["a".repeat(65536)]: config.profiles.a } }, environment))
      .toThrow("Invalid service registration");
  });
  // Closest is the alias test below; the snapshot leaves out workers that wait, and their accounts still use the machine (OS-2672).
  it("measures every registered account, whether or not its worker runs", () => {
    const { config, environment } = snapshot();
    const account = { url: "https://example.convex.cloud", projectId: "project", uid: 20000 };
    const waiting = { profiles: { a: { ...config.profiles.a, project_isolation: { ...config.profiles.a.project_isolation, environment_key_id: "key" } } } };
    expect(isolatedSnapshot(waiting, environment, undefined, () => true)).toEqual({ profiles: [], accounts: [account] });
    // An edit the service refuses moves no account to another project.
    expect(() => isolatedSnapshot({ profiles: { a: { ...config.profiles.a, project_id: "other" } } }, environment)).toThrow("Invalid service registration");
  });
  it("accepts empty configuration and collapses aliases without mixing credentials", () => {
    expect(serviceSnapshot({ profiles: {} }, { workspace: "/srv/work", registrations: [] })).toEqual([]);
    const { config, environment } = snapshot();
    const result = serviceSnapshot({ profiles: { b: config.profiles.a, ...config.profiles } }, environment);
    expect(result.map((entry) => entry.key)).toEqual(["a"]);
    expect(result[0].config.apiKey).toBe("secret-token");
  });
  // Closest, "accepts empty configuration", has no environment key; this covers the conflicted or deleted enrollment.
  it("leaves out environment-minted registrations until their enrollment is accepted; a manual key's stays (CR round 1 #2, round 2 #2)", () => {
    const { config, environment } = snapshot();
    const minted = { ...config.profiles.a, project_isolation: { ...config.profiles.a.project_isolation, environment_key_id: "k1" } };
    const withheld = (url: string, _keyId: string, team: boolean) => url === "https://example.convex.cloud" && !team;
    expect(serviceSnapshot({ profiles: { a: minted } }, environment, undefined, withheld)).toEqual([]);
    expect(serviceSnapshot({ profiles: { a: minted } }, environment, undefined, () => false)).toHaveLength(1);
    expect(serviceSnapshot(config, environment, undefined, withheld)).toHaveLength(1);
    // A team workspace is held by the key that minted it, and its worker gets the member (OS-2685).
    const alice = { kind: "member" as const, userId: "alice" };
    const identity = projectIdentity("https://example.convex.cloud", "org", "project", alice);
    const member = { ...config.profiles.a, project_isolation: { identity, organization_id: "org", execution_identity: { kind: "member" as const, user_id: "alice" }, environment_key_id: "machine" } };
    const registrations = [{ ...environment.registrations[0], identity }];
    const heldBy = vi.fn((_url: string, keyId: string) => keyId !== "machine");
    expect(serviceSnapshot({ profiles: { a: member } }, { ...environment, registrations }, undefined, heldBy)).toEqual([
      expect.objectContaining({ identity, config: expect.objectContaining({ executionIdentity: alice }) }),
    ]);
    expect(heldBy).toHaveBeenCalledWith("https://example.convex.cloud", "machine", true);
    // A team workspace that names no machine key never runs (CR round 2 #7).
    const { environment_key_id: _unused, ...unsourced } = member.project_isolation;
    expect(serviceSnapshot({ profiles: { a: { ...member, project_isolation: unsourced } } }, { ...environment, registrations }, undefined, () => false)).toEqual([]);
  });
  it("rejects workspace, identity, pending and provider mismatches", () => {
    for (const change of ["path", "identity", "pending", "provider", "codex-provider"]) {
      const { config, environment } = snapshot();
      if (change === "path") config.profiles.a.paths = ["/elsewhere"];
      if (change === "identity") config.profiles.a.project_id = "other";
      if (change === "pending") Object.assign(environment.registrations[0], { status: "pending" });
      if (change === "provider") Object.assign(config.profiles.a, { provider_key: "shared" });
      if (change === "codex-provider") Object.assign(config.profiles.a, { codex_provider_key: "shared" });
      expect(() => serviceSnapshot(config, environment)).toThrow("Invalid service registration");
    }
  });
  it("refuses a bound AWS credential on a launcher without credentials-aws-v1 (OS-2107)", () => {
    const { config, environment } = snapshot();
    const identity = config.profiles.a.project_isolation.identity;
    const credentials = { version: 1 as const, generation: 1, bindings: { [identity]: { mode: "managed" as const, name: "work" } },
      entries: { work: { id: "id", enabled: true, current: 1, aws: { provider: "mantle" as const, region: "us-east-1" },
        revisions: [{ revision: 1, secret: "s", createdAt: 1 }] } } };
    expect(() => serviceSnapshot(config, { ...environment, capabilities: ["credentials-v1"] }, credentials)).toThrow("updated project launcher");
    expect(serviceSnapshot(config, { ...environment, capabilities: ["credentials-v1", "credentials-aws-v1"] }, credentials)[0].auth?.mode).toBe("managed");
  });
  it("refuses a Claude Code binding on a launcher without credentials-claude-v1 (OS-2108)", () => {
    const { config, environment } = snapshot();
    const identity = config.profiles.a.project_isolation.identity;
    const credentials = { version: 1 as const, generation: 1, bindings: {}, claudeBindings: { [identity]: { mode: "disabled" as const } }, entries: {} };
    expect(() => serviceSnapshot(config, { ...environment, capabilities: ["credentials-v1", "credentials-aws-v1"] }, credentials)).toThrow("updated project launcher");
    expect(serviceSnapshot(config, { ...environment, capabilities: ["credentials-v1", "credentials-claude-v1"] }, credentials)[0].auth).toEqual({
      mode: "native", claude: { mode: "disabled" },
    });
  });
  it("refuses an Anthropic binding on a launcher without credentials-anthropic-v1 (OS-2016)", () => {
    const { config, environment } = snapshot();
    const identity = config.profiles.a.project_isolation.identity;
    const credentials = {
      version: 1 as const, generation: 1, bindings: {}, claudeBindings: { [identity]: { mode: "managed" as const, name: "work" } },
      entries: { work: { id: "id", enabled: true, current: 1, provider: "anthropic" as const, revisions: [{ revision: 1, secret: "sk-ant", createdAt: 1 }] } },
    };
    expect(() => serviceSnapshot(config, { ...environment, capabilities: ["credentials-v1", "credentials-claude-v1"] }, credentials)).toThrow("updated project launcher");
    expect(serviceSnapshot(config, { ...environment, capabilities: ["credentials-v1", "credentials-claude-v1", "credentials-anthropic-v1"] }, credentials)[0].auth?.claude?.mode).toBe("managed");
  });
  it("refuses an OpenCode binding on a launcher without credentials-opencode-v1 (OS-2018)", () => {
    const { config, environment } = snapshot();
    const identity = config.profiles.a.project_isolation.identity;
    const credentials = {
      version: 1 as const, generation: 1, bindings: {}, opencodeBindings: { [identity]: { openai: "work" } },
      entries: { work: { id: "id", enabled: true, current: 1, revisions: [{ revision: 1, secret: "key", createdAt: 1 }] } },
    };
    expect(() => serviceSnapshot(config, { ...environment, capabilities: ["credentials-v1", "credentials-cursor-v1"] }, credentials)).toThrow("updated project launcher");
    expect(serviceSnapshot(config, { ...environment, capabilities: ["credentials-opencode-v1"] }, credentials)[0].auth).toEqual({
      mode: "native", opencode: { openai: { mode: "managed", name: "work", entryId: "id", revision: 1 } },
    });
  });
  it("refuses an OpenCode Bedrock binding on a launcher without credentials-opencode-v2 (OS-2205)", () => {
    const { config, environment } = snapshot();
    const identity = config.profiles.a.project_isolation.identity;
    const credentials = {
      version: 1 as const, generation: 1, bindings: {}, opencodeBindings: { [identity]: { "amazon-bedrock": "aws" } },
      entries: { aws: { id: "id", enabled: true, current: 1, aws: { provider: "bedrock" as const, region: "us-east-1" }, revisions: [{ revision: 1, secret: "token", createdAt: 1 }] } },
    };
    expect(() => serviceSnapshot(config, { ...environment, capabilities: ["credentials-opencode-v1"] }, credentials)).toThrow("updated project launcher");
    expect(serviceSnapshot(config, { ...environment, capabilities: ["credentials-opencode-v1", "credentials-opencode-v2"] }, credentials)[0].auth?.opencode?.["amazon-bedrock"]?.mode).toBe("managed");
  });
  it("refuses a Cursor binding on a launcher without credentials-cursor-v1 (OS-2017)", () => {
    const { config, environment } = snapshot();
    const identity = config.profiles.a.project_isolation.identity;
    const credentials = {
      version: 1 as const, generation: 1, bindings: {}, cursorBindings: { [identity]: { mode: "managed" as const, name: "work" } },
      entries: { work: { id: "id", enabled: true, current: 1, provider: "cursor" as const, revisions: [{ revision: 1, secret: "key", createdAt: 1 }] } },
    };
    expect(() => serviceSnapshot(config, { ...environment, capabilities: ["credentials-v1", "credentials-claude-v1"] }, credentials)).toThrow("updated project launcher");
    expect(serviceSnapshot(config, { ...environment, capabilities: ["credentials-cursor-v1"] }, credentials)[0].auth).toEqual({
      mode: "native", cursor: { mode: "managed", name: "work", entryId: "id", revision: 1 },
    });
  });
  it("refuses an Antigravity binding on a launcher without credentials-antigravity-v1 (OS-2476)", () => {
    const { config, environment } = snapshot();
    const identity = config.profiles.a.project_isolation.identity;
    const credentials = {
      version: 1 as const, generation: 1, bindings: {}, antigravityBindings: { [identity]: { mode: "managed" as const, name: "work" } },
      entries: { work: { id: "id", enabled: true, current: 1, provider: "gemini" as const, revisions: [{ revision: 1, secret: "key", createdAt: 1 }] } },
    };
    expect(() => serviceSnapshot(config, { ...environment, capabilities: ["credentials-v1", "credentials-cursor-v1"] }, credentials)).toThrow("updated project launcher");
    expect(serviceSnapshot(config, { ...environment, capabilities: ["credentials-antigravity-v1"] }, credentials)[0].auth).toEqual({
      mode: "native", antigravity: { mode: "managed", name: "work", entryId: "id", revision: 1 },
    });
  });
});

it("reports structured status, omits raw secrets, and stops via control EOF", async () => {
  const p = paths(); const { config, environment } = snapshot();
  const children: ChildProcessWithoutNullStreams[] = [];
  const service = await runService(p, serviceSnapshot(config, environment), () => {
    const child = spawn(process.execPath, ["-e", `
      console.log(JSON.stringify({v:1,event:'memory',pressure:'warning'}));
      console.log(JSON.stringify({v:1,event:'memory',pressure:null}));
      console.log(JSON.stringify({v:1,event:'memory',pressure:'critical'}));
      console.log(JSON.stringify({v:1,event:'memory',pressure:'secret-token'}));
      console.log(JSON.stringify({v:1,event:'status',status:'online',message:'secret-token'}));
      console.error('secret-token');
      console.log(JSON.stringify({v:1,event:'thread',phase:'completed',error:'secret-token'}));
      process.stdin.resume(); process.stdin.on('end',()=>process.exit(0));
    `]);
    children.push(child); return child;
  }); services.push(service);
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status === "online");
  const logs = await serviceRequest(p.socket, { op: "logs" });
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0].memoryPressure).toBe("critical");
  expect(JSON.stringify(logs)).toContain("Memory warning. Concurrency unchanged.");
  expect(JSON.stringify(logs)).toContain("Memory pressure cleared");
  expect(JSON.stringify(logs)).toContain("Critical memory pressure");
  expect(JSON.stringify(logs)).not.toContain("secret-token");
  expect(logs.entries?.some((entry) => entry.message === "online")).toBe(true);
  await serviceRequest(p.socket, { op: "stop" });
  expect(children.every((child) => child.exitCode === 0)).toBe(true);
});

it("logs and shows service-owned guidance for a known worker failure reason only", async () => {
  const p = paths(); const { config, environment } = snapshot();
  const service = await runService(p, serviceSnapshot(config, environment), () => spawn(process.execPath, ["-e", `
    console.log(JSON.stringify({v:1,event:'status',status:'failed',reason:'runtime-missing',runtimes:['codex','secret-token'],message:'secret-token'}));
    process.exit(2);
  `])); services.push(service);
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status === "failed");
  const logs = JSON.stringify(await serviceRequest(p.socket, { op: "logs" }));
  const warning = (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].warning;
  expect(logs).toContain("Codex was detected but did not start. Run project check a for details.");
  expect(warning).toMatch(/^Codex was detected but did not start\. Run project check a for details\. Then run service reload --profile a\.$/);
  expect(logs + warning).not.toContain("secret-token");
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0].runtimes).toEqual(["codex"]);
  await serviceRequest(p.socket, { op: "stop" });
});

it.each([
  [{ reason: "project-active", holder: "shell" }, /^Project is in use by a private project shell\. Stop it, then run service reload --profile a\.$/],
  [{ reason: "project-active", holder: "secret-token" }, /^Project is in use by another connection or shell\./],
  [{ reason: "sandbox-failed" }, /^The Linux sandbox did not start for this project\. Run project check a for the cause and fix\./],
  [{ reason: "auth-rejected" }, /^Convoy rejected this project's API key\. It may be revoked or expired\. Renew it with project add <folder> --profile-key a\./],
  [{ reason: "backend-unreachable" }, /^Cannot reach the Convoy backend from this host\. Check its network, DNS and proxy\./],
  [{ reason: "runtime-missing", untrusted: ["claude-code"] }, /^Claude Code is installed but not root-owned, or is group\/world-writable, so projects ignore it\. Reinstall it as root with umask 022\./],
  [{ reason: "runtime-missing", runtimes: [] }, /^No supported runtime is installed system-wide\. Install one as root: sudo sh -c 'umask 022 && npm install -g --prefix \/usr\/local @openai\/codex'\./],
])("names the cause and fix for %o", async (event, warning) => {
  const p = paths(); const { config, environment } = snapshot();
  const service = await runService(p, serviceSnapshot(config, environment), () => spawn(process.execPath, ["-e",
    `console.log(JSON.stringify(${JSON.stringify({ v: 1, event: "status", status: "failed", ...event })})); process.exit(2);`])); services.push(service);
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status === "failed");
  const state = (await serviceRequest(p.socket, { op: "status" })).profiles?.[0];
  expect(state?.warning).toMatch(warning);
  expect(state?.warning).not.toContain("secret-token");
  // The status fails on the worker's own report; the service gives up once it exits.
  await until(async () => service.failed().length > 0);
  expect(service.failed()[0].reason).toBe(event.reason);
  await serviceRequest(p.socket, { op: "stop" });
});

it("restarts a worker the kernel ended for memory, though its exit code is not a retryable one", async () => {
  const p = paths(); const { config, environment } = snapshot();
  let starts = 0;
  const service = await runService(p, serviceSnapshot(config, environment), () => spawn(process.execPath, ["-e", starts++ ? `
    console.log(JSON.stringify({v:1,event:'status',status:'online'}));
    process.stdin.resume(); process.stdin.on('end',()=>process.exit(0));` : `
    console.log(JSON.stringify({v:1,event:'status',status:'failed',reason:'out-of-memory'})); process.exit(137);`]), 10); services.push(service);
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status === "online");
  expect(starts).toBe(2);
  expect(service.failed()).toEqual([]);
  expect(JSON.stringify(await serviceRequest(p.socket, { op: "logs" }))).toContain("This project's worker ran out of memory. All projects on this machine share one memory limit for agents. If it stays stopped, run service reload --profile a.");
  await serviceRequest(p.socket, { op: "stop" });
});

// Each run dies of memory after `online` seconds connected and 270 seconds reconnecting.
it.each([[35, 4], [301, 6]])("counts only time online towards a fresh retry budget (%i s online)", async (online, expected) => {
  const p = paths(); const { config, environment } = snapshot(); const desired = serviceSnapshot(config, environment);
  let starts = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const service = await runService(p, desired, () => {
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
      child.stdin.on("finish", () => child.emit("close", 0));
      const say = (status: string, reason?: string) => { child.stdout.emit("data", Buffer.from(JSON.stringify({ v: 1, event: "status", status, reason }) + "\n")); };
      if (++starts <= expected) setImmediate(() => {
        say("online"); vi.setSystemTime(Date.now() + online * 1000);
        say("retrying"); vi.setSystemTime(Date.now() + 270_000);
        say("failed", "out-of-memory"); child.emit("close", 137);
      });
      return child as unknown as ChildProcessWithoutNullStreams;
    }, 1, undefined, { snapshot: () => desired }); services.push(service);
    if (online < 300) {
      await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status === "failed");
      expect(starts).toBe(expected);
      // The warning's own advice: a plain targeted reload starts the failed worker again.
      await serviceRequest(p.socket, { op: "reconcile", profile: "a" });
    }
    await until(async () => starts === expected + 1);
    await serviceRequest(p.socket, { op: "stop" });
  } finally {
    vi.useRealTimers();
  }
});

// A team workspace runs on the machine's team keys and never uses a sign-in (cli-team-environments.md#model-credential).
it.each([
  ["a project", undefined, "Codex is not logged in for this project. Run project login a --runtime codex."],
  ["a team workspace, without login advice", { kind: "member", userId: "alice" }, undefined],
] as const)("keeps a runtime notice while online: %s", async (_name, executionIdentity, warning) => {
  const p = paths(); const { config, environment } = snapshot();
  const desired = serviceSnapshot(config, environment).map((entry) => ({ ...entry, config: { ...entry.config, ...(executionIdentity && { executionIdentity }) } }));
  const service = await runService(p, desired, () => spawn(process.execPath, ["-e", `
    console.log(JSON.stringify({v:1,event:'status',status:'connecting',runtimes:['codex'],untrusted:[],loggedOut:['codex']}));
    console.log(JSON.stringify({v:1,event:'status',status:'online'}));
    process.stdin.resume(); process.stdin.on('end',()=>process.exit(0));
  `])); services.push(service);
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status === "online");
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0].warning).toBe(warning);
  await serviceRequest(p.socket, { op: "stop" });
});

it("keeps Antigravity in a worker's detected runtimes (OS-2474)", async () => {
  const p = paths(); const { config, environment } = snapshot();
  const service = await runService(p, serviceSnapshot(config, environment), () => spawn(process.execPath, ["-e", `
    console.log(JSON.stringify({v:1,event:'status',status:'connecting',runtimes:['codex','claude-code','opencode','cursor','antigravity']}));
    console.log(JSON.stringify({v:1,event:'status',status:'online'}));
    process.stdin.resume(); process.stdin.on('end',()=>process.exit(0));
  `])); services.push(service);
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status === "online");
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0].runtimes).toEqual(["codex", "claude-code", "opencode", "cursor", "antigravity"]);
  await serviceRequest(p.socket, { op: "stop" });
});

it("keeps each runtime's version and login, dropping unknown runtimes and values (OS-2502)", async () => {
  const p = paths(); const { config, environment } = snapshot();
  const service = await runService(p, serviceSnapshot(config, environment), () => spawn(process.execPath, ["-e", `
    console.log(JSON.stringify({v:1,event:'status',status:'connecting',runtimes:['codex','claude-code'],logins:{codex:'signed-in','claude-code':'maybe','secret-token':'signed-in'}}));
    console.log(JSON.stringify({v:1,event:'status',status:'online',versions:{codex:'0.142.3','secret-token':'1.0.0'}}));
    process.stdin.resume(); process.stdin.on('end',()=>process.exit(0));
  `])); services.push(service);
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status === "online");
  const state = (await serviceRequest(p.socket, { op: "status" })).profiles?.[0];
  expect(state?.versions).toEqual({ codex: "0.142.3" });
  expect(state?.logins).toEqual({ codex: "signed-in", "claude-code": "unknown" });
  await serviceRequest(p.socket, { op: "stop" });
});

// POSIX paths and a Unix socket; paths-windows.test.ts covers the Windows config check (OS-2782).
it.skipIf(process.platform === "win32")("names the runtime's own login for a shared project's notice (OS-2247)", async () => {
  const p = paths();
  const service = await runService(p, sharedServiceSnapshot({ profiles: { a: sharedProfile() } }), () => spawn(process.execPath, ["-e", `
    console.log(JSON.stringify({v:1,event:'status',status:'connecting',runtimes:['codex'],loggedOut:['codex']}));
    console.log(JSON.stringify({v:1,event:'status',status:'online'}));
    process.stdin.resume(); process.stdin.on('end',()=>process.exit(0));
  `])); services.push(service);
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status === "online");
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0].warning).toBe("Codex is not logged in on this account. Run codex login --device-auth once for all projects.");
  await serviceRequest(p.socket, { op: "stop" });
});

it("warns after the last retry, and only then names the worker as failed (OS-3361)", async () => {
  const p = paths(); const { config, environment } = snapshot(); const desired = serviceSnapshot(config, environment);
  let launches = 0;
  const failedAt: number[] = [];
  const service = await runService(p, desired, () => { launches++; return spawn(process.execPath, ["-e", `
    console.log(JSON.stringify({v:1,event:'status',status:'failed',reason:${launches} < 4 ? 'sandbox-failed' : 'secret-token'})); process.exit(1);`]); }, 5, undefined,
  { snapshot: () => desired, workerFailed: () => failedAt.push(launches) }); services.push(service);
  await until(async () => failedAt.length > 0);
  // Not after an attempt it retries, and an unknown reason, like an earlier attempt's, is left out.
  expect(failedAt).toEqual([4]);
  expect(service.failed()).toEqual([{ entry: desired[0], reason: undefined }]);
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status === "failed");
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0].warning).toMatch(/^Connection failed after retries\./);
  await serviceRequest(p.socket, { op: "stop" });
});

it("clears a warning once a retry comes online", async () => {
  const p = paths(); const { config, environment } = snapshot();
  let attempts = 0;
  const service = await runService(p, serviceSnapshot(config, environment), () => spawn(process.execPath, ["-e", ++attempts === 1
    ? "console.log(JSON.stringify({v:1,event:'status',status:'failed',reason:'runtime-missing'})); process.exit(1);"
    : "console.log(JSON.stringify({v:1,event:'status',status:'online'})); process.stdin.resume(); process.stdin.on('end', () => process.exit(0));"]), 5); services.push(service);
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status === "online");
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0].warning).toBeUndefined();
  await serviceRequest(p.socket, { op: "stop" });
});

it.each([0, 1, 3])("classifies exit %s and bounds retries", async (code) => {
  const p = paths(); const { config, environment } = snapshot();
  let attempts = 0;
  const service = await runService(p, serviceSnapshot(config, environment), () => {
    attempts++; return spawn(process.execPath, ["-e", `process.exit(${code})`]);
  }, 5); services.push(service);
  await until(async () => {
    const state = (await serviceRequest(p.socket, { op: "status" })).profiles?.[0];
    return attempts === (code === 1 ? 4 : 1) && state?.exitCode === code && state.status !== "connecting";
  });
  await new Promise((r) => setTimeout(r, 50));
  expect(attempts).toBe(code === 1 ? 4 : 1);
});

// CR1 #4: the default pipe rules let any account open it to read, which takes a connection slot without the key.
it.runIf(process.platform === "win32")("gives its pipe only this account, SYSTEM and Administrators", async () => {
  const p = paths(); const service = await runService(p, []); services.push(service);
  const { pipe } = JSON.parse(readFileSync(p.socket, "utf8")) as { pipe: string };
  const sddl = await runPowerShell(`$name = [Console]::In.ReadToEnd()
$open = [System.IO.Pipes.NamedPipeClientStream].GetConstructor([type[]]@([string], [string], [System.IO.Pipes.PipeAccessRights], [System.IO.Pipes.PipeOptions], [System.Security.Principal.TokenImpersonationLevel], [System.IO.HandleInheritability]))
$client = $open.Invoke(@('.', $name, [System.IO.Pipes.PipeAccessRights]'ReadData, ReadPermissions', [System.IO.Pipes.PipeOptions]::None, [System.Security.Principal.TokenImpersonationLevel]::None, [System.IO.HandleInheritability]::None))
$client.Connect(5000); $client.GetAccessControl().GetSecurityDescriptorSddlForm('Access'); $client.Dispose()`, pipe.replace("\\\\.\\pipe\\", ""));
  expect(sddl.trim()).toMatch(/^D:P\(A;;FA;;;SY\)\(A;;FA;;;BA\)\(A;;FA;;;S-1-5-21-[\d-]+\)$/);
  expect((await serviceRequest(p.socket, { op: "status" })).profiles).toEqual([]);
});

// CR2 #6: the worker may close while its children live on; only the tree kill's result says they are gone.
it.runIf(process.platform === "win32")("fails a stop whose tree kill fails or never ends, though the worker closed", async () => {
  for (const kill of [(pid: number) => { process.kill(pid); return new Promise<void>((_, reject) => setTimeout(() => reject(Object.assign(new Error("left"), { code: 1 })), 300)); },
    (pid: number) => { process.kill(pid); return new Promise<void>(() => {}); }]) {
    tree.kill = kill;
    const p = paths(); const { config, environment } = snapshot();
    const service = await runService(p, serviceSnapshot(config, environment), () => spawn(process.execPath, ["-e", "process.stdin.resume();setInterval(()=>{},1000)"]), 1000, 150);
    try {
      await expect(serviceRequest(p.socket, { op: "stop" })).rejects.toThrow("Worker cleanup could not be confirmed");
    } finally { tree.kill = undefined; await service.close().catch(() => {}); }
  }
}, 60000);

// CR3 #2: a worker that exited while a child still holds its output is waited for, never tree-killed by its old PID.
it.runIf(process.platform === "win32")("never tree-kills an exited worker whose output a child still holds", async () => {
  const killed: number[] = [];
  tree.kill = async pid => { killed.push(pid); };
  const p = paths(); const { config, environment } = snapshot();
  // Exits on stdin EOF but never closes, as when a child keeps its output open.
  const worker = Object.assign(new EventEmitter(), { pid: 424242, exitCode: null as number | null, signalCode: null,
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
  worker.stdin.on("finish", () => { worker.exitCode = 0; worker.emit("exit", 0, null); });
  const service = await runService(p, serviceSnapshot(config, environment), () => worker as unknown as ChildProcessWithoutNullStreams, 1000, 150);
  try {
    await expect(serviceRequest(p.socket, { op: "stop" })).rejects.toThrow("Worker cleanup could not be confirmed");
    expect(worker.exitCode).toBe(0);
    expect(killed).not.toContain(424242);
  } finally { tree.kill = undefined; worker.emit("close", 0, null); await service.close().catch(() => {}); }
}, 60000);

it("rejects malformed/oversized control and keeps empty service alive after viewer loss", async () => {
  const p = paths(); const service = await runService(p, []); services.push(service);
  const request = async (data: string) => {
    const socket = await rawControl(p.socket); let result = "";
    socket.write(data);
    return new Promise<string>((resolve) => { socket.on("data", (chunk) => { result += chunk; }); socket.on("close", () => resolve(result)); });
  };
  expect(await request('{"v":2,"id":"x","op":"stop"}\n')).toContain('"ok":false');
  expect(await request("x".repeat(65537))).toBe("");
  expect((await serviceRequest(p.socket, { op: "status" })).profiles).toEqual([]);
});

it("bounds disk/memory retention, reports gaps and reloads retained logs", () => {
  const p = paths(); const logs = new ServiceLogs(p.directory, 300);
  for (let n = 0; n < 1200; n++) logs.add("a", "connecting");
  expect(logs.read(1).gap).toBe(true);
  expect(logs.read(0).entries).toHaveLength(100);
  for (const file of readdirSync(p.directory)) expect(readFileSync(join(p.directory, file)).length).toBeLessThanOrEqual(300);
  expect(new ServiceLogs(p.directory, 300).read(1199).entries[0].seq).toBe(1200);
});

it("keeps two project workers independent and stops pending retries", async () => {
  const p = paths(); const { config, environment } = snapshot();
  const first = serviceSnapshot(config, environment)[0];
  const second = { ...first, key: "b", identity: "b".repeat(64), config: { ...first.config, profileKey: "b", apiKey: "b-secret" } };
  const launches: string[] = [];
  const service = await runService(p, [first, second], (entry) => {
    launches.push(entry.key);
    return spawn(process.execPath, ["-e", entry.key === "a" ? "process.exit(1)" : `
      console.log(JSON.stringify({v:1,event:'status',status:'online'}));
      process.stdin.resume(); process.stdin.on('end',()=>process.exit(0));
    `]);
  }, 1000); services.push(service);
  await until(async () => {
    const profiles = (await serviceRequest(p.socket, { op: "status" })).profiles;
    return profiles?.[0].status === "retrying" && profiles[1].status === "online";
  });
  await serviceRequest(p.socket, { op: "stop" });
  await new Promise((resolve) => setTimeout(resolve, 1100));
  expect(launches).toEqual(["a", "b"]);
});

it("repairs an interrupted log append before writing the next record", async () => {
  const { appendFileSync } = await import("node:fs");
  const p = paths();
  new ServiceLogs(p.directory).add("a", "online");
  appendFileSync(join(p.directory, "operations.ndjson"), '{"seq":2,"ts":');
  new ServiceLogs(p.directory).add("service", "ready");
  expect(new ServiceLogs(p.directory).read().entries.map((entry) => entry.message)).toEqual(["online", "ready"]);
});

it.each(["backoff", "recovery"])("reports retry state correctly: %s", async (phase) => {
  const p = paths(); const { config, environment } = snapshot(); let attempts = 0;
  const service = await runService(p, serviceSnapshot(config, environment), () => spawn(process.execPath, ["-e",
    ++attempts === 1 ? "process.exit(1)" : `console.log(JSON.stringify({v:1,event:'status',status:'online'}));process.stdin.resume();process.stdin.on('end',()=>process.exit(0));`,
  ]), 500); services.push(service);
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].exitCode === 1);
  if (phase === "backoff") expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status).toBe("retrying");
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status === "online");
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0].exitCode).toBeUndefined();
});

it("does not create log files when reading retained logs offline", () => {
  const p = paths();
  // Reader mode must not acquire writer privileges or repair a live owner's tail.
  new ServiceLogs(p.directory, undefined, "reader").read();
  expect(readdirSync(p.directory)).toEqual([]);
});


// Windows has no TERM, and a plain kill leaves the worker's children running, so the forced step there ends the tree (OS-2986).
it("bounds stop when a child ignores EOF, and on Windows ends its children too", async () => {
  const windows = process.platform === "win32";
  const p = paths(); const { config, environment } = snapshot();
  let child: ChildProcessWithoutNullStreams | undefined;
  let grandchild: number | undefined;
  const service = await runService(p, serviceSnapshot(config, environment), () => {
    child = spawn(process.execPath, ["-e", `process.stdin.resume();setInterval(()=>{},1000);
      const g = require("child_process").spawn(process.execPath, ["-e", "setTimeout(()=>{},30000)"], { stdio: "ignore" }); console.log("grandchild " + g.pid);`]);
    child.stdout.on("data", (chunk: Buffer) => { grandchild ??= Number(/grandchild (\d+)/.exec(String(chunk))?.[1]) || undefined; });
    return child;
  // Windows ends the tree at 75% of the deadline, and its helper compiles first, about 2 s.
  }, 1000, windows ? 12000 : 150); services.push(service);
  try {
    await until(async () => grandchild !== undefined);
    const outcome = await Promise.race([
      serviceRequest(p.socket, { op: "stop" }).then(() => "stopped"),
      // The tree kill compiles its helper first, about 2 s on the VM.
      new Promise((resolve) => setTimeout(() => resolve("unbounded"), windows ? 20000 : 700)),
    ]);
    expect(outcome).toBe("stopped");
    expect(child?.signalCode ?? child?.exitCode).not.toBeNull();
    if (windows) expect(isRunning(grandchild!)).toBe(false);
  // POSIX leaves the grandchild by design; on Windows it was seen gone, so its PID is never signalled (CR2 #11).
  } finally { if (child?.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); if (grandchild && !windows) try { process.kill(grandchild, "SIGKILL"); } catch { /* gone */ } }
}, 40000);

it("finishes shutdown only after the stop response write completes", async () => {
  const p = paths(); const service = await runService(p, []); services.push(service);
  const original = Socket.prototype.end;
  const originalWrite = Socket.prototype.write;
  const stopSockets = new WeakSet<Socket>();
  const writeSpy = vi.spyOn(Socket.prototype, "write").mockImplementation(function (this: Socket, ...args: unknown[]) {
    if (typeof args[0] === "string" && args[0].includes('"id":"deferred-stop","ok":true')) stopSockets.add(this);
    return Reflect.apply(originalWrite, this, args);
  });
  const spy = vi.spyOn(Socket.prototype, "end").mockImplementation(function (this: Socket, ...args: unknown[]) {
    if (stopSockets.has(this) && typeof args[0] === "function") {
      setTimeout(() => Reflect.apply(original, this, args), 80);
      return this;
    }
    return Reflect.apply(original, this, args);
  });
  const client = await ServiceClient.open(p.socket);
  let finished = false; void service.done.then(() => { finished = true; });
  try {
    const request = client.request({ op: "stop" }, "deferred-stop");
    void request.catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(finished).toBe(false);
    await until(async () => finished);
  } finally { spy.mockRestore(); writeSpy.mockRestore(); client.close(); }
});

it("reports a kicked worker as blocked without respawning", async () => {
  const p = paths(); const { config, environment } = snapshot();
  const service = await runService(p, serviceSnapshot(config, environment), () => spawn(process.execPath, ["-e", "process.exit(3)"]));
  services.push(service);
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].exitCode === 3);
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status).toBe("blocked");
});

it("preserves a valid request ID in a protocol error", async () => {
  const p = paths(); const service = await runService(p, []); services.push(service);
  const socket = await rawControl(p.socket); let result = "";
  socket.write('{"v":2,"id":"version-test","op":"status"}\n');
  const response = await new Promise<string>((resolve) => { socket.on("data", (data) => { result += data; }); socket.on("end", () => resolve(result)); });
  expect(JSON.parse(response)).toMatchObject({ id: "version-test", ok: false });
});

it("reconciles additions without restarting siblings and retains workers on invalid input", async () => {
  const p = paths(); const { config, environment } = snapshot();
  const a = serviceSnapshot(config, environment)[0];
  const b = { ...a, key: "b", identity: "b".repeat(64), config: { ...a.config, profileKey: "b" } };
  let desired = [a]; let invalid: boolean | "curated" = false;
  const launches: string[] = [];
  const service = await runService(p, desired, (entry) => {
    launches.push(entry.key);
    return spawn(process.execPath, ["-e", "process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]);
  }, 1000, 35000, { snapshot: () => { if (invalid === "curated") throw new ServiceStartupError(`Unsafe service state: config.toml ${"x".repeat(300)}`); if (invalid) throw new Error("secret invalid config"); return desired; } });
  services.push(service);
  desired = [a, b];
  await serviceRequest(p.socket, { op: "reconcile" });
  expect(launches).toEqual(["a", "b"]);
  invalid = true;
  await expect(serviceRequest(p.socket, { op: "reconcile" })).rejects.toThrow("configuration");
  expect((await serviceRequest(p.socket, { op: "status" })).profiles).toHaveLength(2);
  expect(JSON.stringify(await serviceRequest(p.socket, { op: "logs" }))).not.toContain("secret invalid");
  // OS-2782 CR1 #5: a curated reason, such as an unsafe config.toml on Windows, is logged once.
  invalid = false; await serviceRequest(p.socket, { op: "reconcile" });
  invalid = "curated";
  for (let attempt = 0; attempt < 2; attempt++) await expect(serviceRequest(p.socket, { op: "reconcile" })).rejects.toThrow("configuration");
  // CR2 #5: a long reason is cut to the protocol's 256 characters, so the log response still parses.
  const logged = JSON.stringify(await serviceRequest(p.socket, { op: "logs" }));
  expect(logged.split("Unsafe service state: config.toml").length - 1).toBe(1);
});

// OS-2782 CR2 #4: keeping the last valid workers on a bad config must not keep one whose enrollment was revoked.
it("stops a revoked worker even while the configuration is invalid", async () => {
  const p = paths(); const { config, environment } = snapshot();
  const a = serviceSnapshot(config, environment)[0];
  const b = { ...a, key: "b", identity: "b".repeat(64), config: { ...a.config, profileKey: "b", convexUrl: "https://other.convex.cloud" } };
  // Read only by reconcile, after both workers started.
  const revokedUrl = "https://other.convex.cloud";
  const service = await runService(p, [a, b], () => spawn(process.execPath, ["-e", "process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]), 1000, 35000,
    // CR4 #6: a callback that itself fails on the bad config stops nothing, and the other workers are still checked.
    { snapshot: () => { throw new ServiceStartupError("Unsafe service state: config.toml"); },
      revoked: entry => { if (entry.key === "a") throw new Error("Cannot read config"); return entry.config.convexUrl === revokedUrl; } });
  services.push(service);
  await expect(serviceRequest(p.socket, { op: "reconcile" })).rejects.toThrow("configuration");
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.map(profile => profile.profile)).toEqual(["a"]);
});

it("refuses live removal without interrupt and stops only the selected identity", async () => {
  const p = paths(); const { config, environment } = snapshot();
  const a = serviceSnapshot(config, environment)[0];
  const b = { ...a, key: "b", identity: "b".repeat(64), config: { ...a.config, profileKey: "b" } };
  let desired = [a, b]; const removed: string[] = [];
  const service = await runService(p, desired, () => spawn(process.execPath, ["-e", `
    console.log(JSON.stringify({v:1,event:'thread',phase:'claimed',threadId:'run'}));
    process.stdin.resume();process.stdin.on('end',()=>process.exit(0));
  `]), 1000, 35000, {
    snapshot: () => desired,
    remove: (profile: string) => { removed.push(profile); desired = desired.filter((e) => e.key !== profile); },
    removal: (profile: string) => ({ identity: profile === "a" ? a.identity : b.identity, last: true }),
  });
  services.push(service);
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].activeRuns === 1);
  await expect(serviceRequest(p.socket, { op: "project.remove", profile: "a" })).rejects.toThrow("--interrupt");
  expect(removed).toEqual([]);
  await serviceRequest(p.socket, { op: "project.remove", profile: "a", interrupt: true });
  expect(removed).toEqual(["a"]);
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.map((s) => s.profile)).toEqual(["b"]);
});

it("defers live config changes until targeted interruption and leaves other workers alone", async () => {
  const p = paths(); const { config, environment } = snapshot(); const a = serviceSnapshot(config, environment)[0];
  const b = { ...a, key: "b", identity: "b".repeat(64), config: { ...a.config, profileKey: "b" } };
  let desired = [a, b]; const launches: string[] = [];
  const service = await runService(p, desired, (entry) => {
    launches.push(entry.key);
    return spawn(process.execPath, ["-e", "process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]);
  }, 1000, 35000, { snapshot: () => desired }); services.push(service);
  desired = [{ ...a, config: { ...a.config, concurrency: 3 } }, b];
  expect((await serviceRequest(p.socket, { op: "reconcile" })).applied).toBe(false);
  expect(launches).toEqual(["a", "b"]);
  expect((await serviceRequest(p.socket, { op: "reconcile", profile: "a", interrupt: true })).applied).toBe(true);
  expect(launches).toEqual(["a", "b", "a"]);
  // Same config: a plain reload keeps the worker, and only an interrupt reconnects it (what `convoy acp` tells the user).
  expect((await serviceRequest(p.socket, { op: "reconcile" })).applied).toBe(true);
  expect(launches).toEqual(["a", "b", "a"]);
  await serviceRequest(p.socket, { op: "reconcile", profile: "b", interrupt: true });
  expect(launches).toEqual(["a", "b", "a", "b"]);
  // A caller that names the registration it confirmed never interrupts another one under that key (OS-2981).
  for (const op of ["reconcile", "project.remove"] as const) {
    await expect(serviceRequest(p.socket, { op, profile: "b", identity: "c".repeat(64), interrupt: true })).rejects.toThrow("Project registration changed.");
  }
  expect(launches).toEqual(["a", "b", "a", "b"]);
  await serviceRequest(p.socket, { op: "reconcile", profile: "b", identity: b.identity, interrupt: true });
  expect(launches).toEqual(["a", "b", "a", "b", "b"]);
});

// Aliases a and z of one project, a removed while its worker runs, then a names another project (OS-2981).
it("acts only on the confirmed registration when its old name now belongs to another project", async () => {
  const p = paths(); const { config, environment } = snapshot(); const x = serviceSnapshot(config, environment)[0];
  const y = { ...x, key: "a", identity: "b".repeat(64) };
  let desired = [x]; const launches: string[] = [], removed: string[] = [], saved: unknown[] = [];
  const service = await runService(p, desired, (entry) => {
    launches.push(`${entry.key}:${entry.identity === x.identity ? "x" : "y"}`);
    return spawn(process.execPath, ["-e", "process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]);
  }, 1000, 35000, { snapshot: () => desired, removal: () => ({ identity: y.identity, last: true }), remove: (profile) => { removed.push(profile); },
    configure: (profile, concurrency, identity) => { saved.push([profile, concurrency, identity]); } }); services.push(service);
  const target = { profile: "a", identity: x.identity, interrupt: true };
  const workers = async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.map(w => [w.profile, w.identity === x.identity ? "x" : "y", w.pending ?? false]);
  // x left the config and still runs, so both workers answer to "a".
  desired = [y]; expect((await serviceRequest(p.socket, { op: "reconcile" })).applied).toBe(false);
  expect(await workers()).toEqual([["a", "x", true], ["a", "y", false]]);
  await serviceRequest(p.socket, { op: "reconcile", profile: "a", identity: y.identity, interrupt: true });
  expect(launches).toEqual(["a:x", "a:y", "a:y"]); expect(await workers()).toEqual([["a", "x", true], ["a", "y", false]]);
  await expect(serviceRequest(p.socket, { op: "project.remove", ...target })).rejects.toThrow("Project registration changed.");
  expect(removed).toEqual([]);
  // With its alias back, x waits for its new settings under the name it has now.
  desired = [{ ...x, key: "z", config: { ...x.config, concurrency: 5 } }, y];
  expect((await serviceRequest(p.socket, { op: "reconcile" })).applied).toBe(false);
  expect(await workers()).toEqual([["z", "x", true], ["a", "y", false]]);
  for (const request of [{ op: "reconcile" as const }, { op: "reconcile" as const, pause: true }, { op: "project.configure" as const, concurrency: 9 }]) {
    await expect(serviceRequest(p.socket, { ...request, ...target })).rejects.toThrow("Project registration changed.");
  }
  expect(saved).toEqual([]);
  await serviceRequest(p.socket, { op: "project.configure", profile: "a", identity: y.identity, concurrency: 9 });
  expect(saved).toEqual([["a", 9, y.identity]]);
  await serviceRequest(p.socket, { op: "reconcile", profile: "z", identity: x.identity, interrupt: true });
  expect(launches).toEqual(["a:x", "a:y", "a:y", "z:x"]);
});

it("saves a project's concurrency and applies it to a running worker only on interrupt (OS-2612)", async () => {
  const p = paths(); const { config, environment } = snapshot(); const a = serviceSnapshot(config, environment)[0];
  let desired = [a]; const launches: (number | undefined)[] = []; const saved: [string, number | null][] = [];
  const service = await runService(p, desired, (entry) => {
    launches.push(entry.config.concurrency);
    return spawn(process.execPath, ["-e", "process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]);
  }, 1000, 35000, { snapshot: () => desired, configure: (profile, concurrency) => {
    saved.push([profile, concurrency]); desired = [{ ...a, config: { ...a.config, concurrency: concurrency ?? undefined } }];
  } }); services.push(service);
  expect((await serviceRequest(p.socket, { op: "project.configure", profile: "a", concurrency: 7 })).applied).toBe(false);
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0].pending).toBe(true);
  expect((await serviceRequest(p.socket, { op: "project.configure", profile: "a", concurrency: 9, interrupt: true })).applied).toBe(true);
  expect((await serviceRequest(p.socket, { op: "project.configure", profile: "a", concurrency: null, interrupt: true })).applied).toBe(true);
  expect(saved).toEqual([["a", 7], ["a", 9], ["a", null]]);
  expect(launches).toEqual([undefined, 9, undefined]);
  await expect(serviceRequest(p.socket, { op: "project.configure", profile: "a", concurrency: 51 })).rejects.toThrow("Invalid version 1");
  await expect(serviceRequest(p.socket, { op: "project.configure", profile: "a" })).rejects.toThrow("Missing concurrency");
  // An alias collapses into the worker's profile key, so its own value would never apply.
  await expect(serviceRequest(p.socket, { op: "project.configure", profile: "b", concurrency: 8, interrupt: true })).rejects.toThrow("Unknown service profile");
  expect(saved).toHaveLength(3);
});

it("retries only the failed worker when a live one still holds the same profile key", async () => {
  const p = paths(); const { config, environment } = snapshot(); const live = serviceSnapshot(config, environment)[0];
  const replacement = { ...live, identity: "b".repeat(64) };
  let desired = [live]; const launches: string[] = [];
  const service = await runService(p, desired, (entry) => {
    launches.push(entry.identity);
    return spawn(process.execPath, ["-e", entry.identity === live.identity ? "process.stdin.resume();process.stdin.on('end',()=>process.exit(0))" : "process.exit(1)"]);
  }, 1, 35000, { snapshot: () => desired }); services.push(service);
  desired = [replacement];
  const failed = async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.some(({ identity, status }) => identity === replacement.identity && status === "failed") ?? false;
  await serviceRequest(p.socket, { op: "reconcile" });
  await until(failed);
  await serviceRequest(p.socket, { op: "reconcile", profile: "a" });
  await until(failed);
  expect(launches).toHaveLength(9);
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.find(({ identity }) => identity === live.identity)).toMatchObject({ pending: true, attempts: 1 });
});

it("keeps status responsive while a registration snapshot is waiting", async () => {
  const p = paths(); let release!: (entries: ReturnType<typeof serviceSnapshot>) => void;
  const pending = new Promise<ReturnType<typeof serviceSnapshot>>((resolve) => { release = resolve; });
  const service = await runService(p, [], undefined, undefined, undefined, { snapshot: () => pending }); services.push(service);
  const reload = serviceRequest(p.socket, { op: "reconcile" });
  const result = await serviceRequest(p.socket, { op: "status" });
  expect(result.profiles).toEqual([]);
  release([]);
  await expect(reload).resolves.toMatchObject({ applied: true });
});

it("keeps live status bounded when removed connections await interruption", async () => {
  const p = paths(); const { config, environment } = snapshot(); const a = serviceSnapshot(config, environment)[0];
  const entries = Array.from({ length: 128 }, (_, i) => ({ ...a, identity: String(i).padStart(64, "0"), key: `p${i}`, config: { ...a.config, profileKey: `p${i}` } }));
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const launch = () => {
    const child = new EventEmitter() as unknown as ChildProcessWithoutNullStreams;
    Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough() });
    child.stdin.on("finish", () => child.emit("close", 0));
    return child;
  };
  const next = { ...a, key: "new", identity: "f".repeat(64), config: { ...a.config, profileKey: "new" } };
  const service = await runService(p, entries, launch, 1000, 50, { snapshot: () => [next] }); services.push(service);
  expect((await serviceRequest(p.socket, { op: "reconcile" })).applied).toBe(false);
  expect((await serviceRequest(p.socket, { op: "status" })).profiles).toHaveLength(128);
});

it("renews a rejected worker's key outside the queue, retries a failed renewal, and restarts it on the new key (OS-2669)", async () => {
  const p = paths(); const { config, environment } = snapshot(); const a = serviceSnapshot(config, environment)[0];
  const keys: string[] = [];
  let next = a;
  let calls = 0;
  const renew = vi.fn(async () => {
    if (++calls === 1) throw new Error("offline");
    next = { ...a, config: { ...a.config, apiKey: "renewed" } };
    return "Renewed the worker key.";
  });
  const service = await runService(p, [a], (entry) => {
    keys.push(entry.config.apiKey);
    return spawn(process.execPath, ["-e", entry.config.apiKey === "secret-token"
      ? "console.log(JSON.stringify({v:1,event:'status',status:'failed',reason:'auth-rejected'})); process.exit(2);"
      : "process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]);
  }, 10, 35000, { snapshot: () => [next], renew }); services.push(service);
  const status = async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0];
  await until(async () => (await status())?.warning === "Could not renew this project's worker key: offline. Retrying in 30 seconds.");
  expect(renew).toHaveBeenCalledWith(a);
  await new Promise(resolve => setTimeout(resolve, 300));
  await serviceRequest(p.socket, { op: "reconcile" });
  await until(async () => keys.includes("renewed"));
  expect(keys).toEqual(["secret-token", "renewed"]);
  expect(renew).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(await serviceRequest(p.socket, { op: "logs" }))).toContain("Renewed the worker key.");
});

it("restarts a failed registration explicitly without restarting healthy siblings", async () => {
  const p = paths(); const { config, environment } = snapshot(); const a = serviceSnapshot(config, environment)[0];
  let launches = 0;
  const service = await runService(p, [a], () => spawn(process.execPath, ["-e", ++launches === 1 ? "process.exit(3)" : "process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]), 1000, 35000, { snapshot: () => [a] });
  services.push(service);
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status === "blocked");
  await serviceRequest(p.socket, { op: "reconcile", profile: "a", interrupt: true });
  expect(launches).toBe(2);
});

// Closest: the test above. It restarts by reload; a web Retry adds the project again (OS-3361).
it("adding a project again starts its failed worker, and leaves a live one running (OS-3361)", async () => {
  const p = paths(); const { config, environment } = snapshot(); const a = serviceSnapshot(config, environment)[0];
  let launches = 0;
  const service = await runService(p, [a], () => spawn(process.execPath, ["-e", ++launches === 1 ? "process.exit(2)"
    : "console.log(JSON.stringify({v:1,event:'status',status:'online'}));process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]), 1000, 35000,
  { snapshot: () => [a], register: () => {} }); services.push(service);
  const status = async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status;
  await until(async () => await status() === "failed");
  const registration = { key: "a", profile: config.profiles.a };
  await serviceRequest(p.socket, { op: "project.add", registration });
  await until(async () => await status() === "online");
  await serviceRequest(p.socket, { op: "project.add", registration });
  expect(launches).toBe(2);
});

it("pauses one project for private runtime login without polling restarting it", async () => {
  const p = paths(); const { config, environment } = snapshot(); const a = serviceSnapshot(config, environment)[0];
  let launches = 0;
  const service = await runService(p, [a], () => { launches++; return spawn(process.execPath, ["-e", "process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]); }, 1000, 35000, { snapshot: () => [a] });
  services.push(service);
  await serviceRequest(p.socket, { op: "reconcile", profile: "a", interrupt: true, pause: true });
  await serviceRequest(p.socket, { op: "reconcile" });
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status).toBe("stopped");
  expect(launches).toBe(1);
  await serviceRequest(p.socket, { op: "reconcile", profile: "a", interrupt: true });
  expect(launches).toBe(2);
});

it("reports committed removal even when a subsequent snapshot becomes invalid", async () => {
  const p = paths(); let removed = false;
  const service = await runService(p, [], undefined, undefined, undefined, {
    snapshot: () => { throw new Error("private malformed content"); },
    removal: () => ({ identity: "a".repeat(64), last: true }), remove: () => { removed = true; },
  }); services.push(service);
  await expect(serviceRequest(p.socket, { op: "project.remove", profile: "a" }))
    .resolves.toMatchObject({ registered: false, applied: false });
  expect(removed).toBe(true);
});

it("rejects an unknown targeted reload instead of claiming it restarted a project", async () => {
  const p = paths(); const service = await runService(p, [], undefined, undefined, undefined, { snapshot: () => [] }); services.push(service);
  await expect(serviceRequest(p.socket, { op: "reconcile", profile: "missing", interrupt: true })).rejects.toThrow("No isolated");
});

it("polls additions from external configuration and cancels obsolete retries", async () => {
  const p = paths(); const { config, environment } = snapshot(); const a = serviceSnapshot(config, environment)[0];
  let desired: typeof a[] = []; let launches = 0;
  const service = await runService(p, [], () => { launches++; return spawn(process.execPath, ["-e", "process.exit(1)"]); }, 5000, 35000, { snapshot: () => desired }); services.push(service);
  desired = [a];
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0]?.status === "retrying");
  desired = [];
  await serviceRequest(p.socket, { op: "reconcile" });
  expect((await serviceRequest(p.socket, { op: "status" })).profiles).toEqual([]);
  expect(launches).toBe(1);
});

it("advertises managed credential capability and defers revised live assignments", async () => {
  const p=paths(); const {config,environment}=snapshot();
  let desired=serviceSnapshot(config,environment).map(e=>({...e,auth:{mode:"managed" as const,name:"work",entryId:"id",revision:1}}));
  const service=await runService(p,desired,()=>spawn(process.execPath,["-e","process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]),1000,100,{snapshot:()=>desired}); services.push(service);
  const first=await serviceRequest(p.socket,{op:"status"});
  expect(first.capabilities).toContain("credentials-v1");
  desired=desired.map(e=>({...e,auth:{...e.auth,revision:2}}));
  await serviceRequest(p.socket,{op:"reconcile"});
  const state=(await serviceRequest(p.socket,{op:"status"})).profiles![0];
  expect(state.pending).toBe(true);
  expect(state.auth?.revision).toBe(1);
  expect(state.desiredAuth?.revision).toBe(2);
});

it("retains only typed credential outcomes, not worker-supplied diagnostics", async () => {
  const p=paths(); const {config,environment}=snapshot();
  const service=await runService(p,serviceSnapshot(config,environment),()=>spawn(process.execPath,["-e",`
    console.log(JSON.stringify({v:1,event:'auth',runtime:'codex',result:'request-succeeded',detail:'never-retain-secret'}));
    process.stdin.resume();process.stdin.on('end',()=>process.exit(0));
  `]),1000,100);services.push(service);
  await until(async()=>!!(await serviceRequest(p.socket,{op:"status"})).profiles![0].authResult);
  const status=await serviceRequest(p.socket,{op:"status"});
  expect(status.profiles![0].authResult?.result).toBe("request-succeeded");
  expect(JSON.stringify(status)).not.toContain("never-retain-secret");
});

it.each(["rotate","disable","native"] as const)("reconciles %s after a pending worker exits, preserving its live sibling",async(change)=>{
 const p=paths();const {config,environment}=snapshot();
 const base=serviceSnapshot(config,environment)[0];
 const original={mode:"managed" as const,name:"work",entryId:"id",revision:1};
 let desired=[{...base,auth:original},{...base,key:"b",identity:"b".repeat(64),auth:original}] as ReturnType<typeof serviceSnapshot>;
 const children: ChildProcessWithoutNullStreams[]=[];
 const launched: Array<unknown>=[];
 const service=await runService(p,desired,(entry)=>{
  launched.push(entry.auth);
  const child=spawn(process.execPath,["-e","process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]);
  children.push(child);return child;
 },100,100,{snapshot:()=>desired});services.push(service);
 desired=desired.map(entry=>entry.key==="a"?{...entry,auth:change==="rotate"?{...original,revision:2}:{mode:change==="disable"?"disabled":"native"}}:entry);
 await serviceRequest(p.socket,{op:"reconcile"});
 expect(children).toHaveLength(2);
 expect((await serviceRequest(p.socket,{op:"status"})).profiles!.find(p=>p.profile==="a")?.pending).toBe(true);
 children[0].kill("SIGKILL");
 await until(async()=>children.length===3);
 expect(launched[2]).toEqual(desired[0].auth);
 expect(children[1].exitCode).toBeNull();
 expect((await serviceRequest(p.socket,{op:"status"})).profiles!.find(p=>p.profile==="a")?.pending).not.toBe(true);
});

it("replaces stale backoff credentials and recovers after a failed snapshot",async()=>{
 const p=paths();const {config,environment}=snapshot();
 let desired=serviceSnapshot(config,environment).map(entry=>({...entry,auth:{mode:"managed" as const,name:"work",entryId:"id",revision:1}}));
 let invalid=false;let count=0;const revisions:number[]=[];
 const service=await runService(p,desired,(entry)=>{
  revisions.push(entry.auth!.revision!);
  return spawn(process.execPath,["-e",++count===1?"process.exit(1)":"process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]);
 },5000,100,{snapshot:()=>{if(invalid)throw new Error("invalid");return desired;}});services.push(service);
 await until(async()=>(await serviceRequest(p.socket,{op:"status"})).profiles![0].status==="retrying");
 desired=desired.map(entry=>({...entry,auth:{...entry.auth,revision:2}}));
 invalid=true;
 await expect(serviceRequest(p.socket,{op:"reconcile"})).rejects.toThrow("Invalid configuration");
 expect(revisions).toEqual([1]);
 invalid=false;
 await serviceRequest(p.socket,{op:"reconcile"});
 expect(revisions).toEqual([1,2]);
});

it("reports launch failures without blaming credentials or disclosing raw exceptions",async()=>{
 const p=paths();const {config,environment}=snapshot();
 const service=await runService(p,serviceSnapshot(config,environment),()=>{throw new Error("private-launch-detail");},100,100);
 services.push(service);
 expect((await serviceRequest(p.socket,{op:"status"})).profiles![0].status).toBe("failed");
 expect(service.failed()).toHaveLength(1);
 const output=JSON.stringify(await serviceRequest(p.socket,{op:"logs",after:0}));
 expect(output).toContain("Project launch failed");
 expect(output).not.toContain("credential revisions");
 expect(output).not.toContain("private-launch-detail");
});

it("rejects new run cancellations once shutdown has started", async () => {
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const runs = await import("./runs.js");
  const backend = vi.spyOn(runs, "serviceRuns").mockResolvedValue({ cancelled: true });
  const child = new EventEmitter() as unknown as ChildProcessWithoutNullStreams;
  Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough() });
  const p = paths(); const { config, environment } = snapshot();
  const service = await runService(p, serviceSnapshot(config, environment), () => child); services.push(service);
  const client = await ServiceClient.open(p.socket);
  const stopped = client.request({ op: "stop" });
  try {
    await expect(client.request({ op: "runs.cancel", profile: "a", threadId: "thread", runId: "run" })).rejects.toThrow("Service is stopping");
    expect(backend).not.toHaveBeenCalled();
  } finally { child.emit("close", 0); await stopped; client.close(); backend.mockRestore(); }
});

it("discards malformed worker thread identities before publishing client events", async () => {
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const child = new EventEmitter() as unknown as ChildProcessWithoutNullStreams;
  Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough() });
  child.stdin.on("finish", () => child.emit("close", 0));
  const p = paths(); const { config, environment } = snapshot();
  const service = await runService(p, serviceSnapshot(config, environment), () => child); services.push(service);
  const client = await ServiceClient.open(p.socket); const events: unknown[] = [];
  await client.subscribe({}, event => events.push(event));
  child.stdout.emit("data", Buffer.from(JSON.stringify({ v: 1, event: "thread", phase: "streaming", threadId: { secret: "must-not-relay" } }) + "\n"));
  child.stdout.emit("data", Buffer.from(JSON.stringify({ v: 1, event: "thread", phase: "streaming", threadId: "valid-thread" }) + "\n"));
  await vi.waitFor(() => expect(JSON.stringify(events)).toContain("valid-thread"));
  expect(JSON.stringify(events)).not.toContain("must-not-relay"); client.close();
});

it.each(["remove", "reload"])("resolves queued cancellation after profile %s finishes", async change => {
  const runs = await import("./runs.js");
  const called = vi.spyOn(runs, "serviceRuns").mockResolvedValue({ cancelled: true });
  const { EventEmitter } = await import("node:events"); const { PassThrough } = await import("node:stream");
  const p = paths(); const { config, environment } = snapshot(); const a = serviceSnapshot(config, environment)[0];
  let desired = [a]; let first = true; let held!: ChildProcessWithoutNullStreams;
  const launch = () => {
    const child = new EventEmitter() as unknown as ChildProcessWithoutNullStreams;
    Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill: vi.fn() });
    if (first) { first = false; held = child; } else child.stdin.on("finish", () => child.emit("close", 0));
    return child;
  };
  const service = await runService(p, desired, launch, 1000, 35000, {
    snapshot: () => desired, removal: () => ({ identity: a.identity, last: true }), remove: () => { desired = []; },
  }); services.push(service);
  const client = await ServiceClient.open(p.socket);
  try {
    if (change === "reload") desired = [{ ...a, config: { ...a.config, apiKey: "new-key" } }];
    const mutation = serviceRequest(p.socket, { op: change === "remove" ? "project.remove" : "reconcile", profile: "a", interrupt: true });
    await vi.waitFor(() => expect(held.stdin.writableEnded).toBe(true));
    const cancellation = client.request({ op: "runs.cancel", profile: "a", threadId: "thread", runId: "run" }).then(value => value, error => error);
    await client.request({ op: "status" });
    held.emit("close", 0); await mutation;
    const result = await cancellation;
    if (change === "remove") {
      expect(called).not.toHaveBeenCalled(); expect(result).toBeInstanceOf(Error);
      expect(result.message).toContain("Unknown service profile");
    } else {
      expect(called).toHaveBeenCalledOnce(); expect(called.mock.calls[0][0].config.apiKey).toBe("new-key");
    }
  } finally { held.emit("close", 0); client.close(); called.mockRestore(); }
});

it("publishes saved display names and refreshes them without restarting workers", async () => {
  const p = paths(); const { config, environment } = snapshot();
  config.profiles.a.name = "Isolation Project B";
  let launches = 0;
  const service = await runService(p, serviceSnapshot(config, environment), () => {
    launches++;
    return spawn(process.execPath, ["-e", "process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]);
  }, 1000, 35000, { snapshot: () => serviceSnapshot(config, environment) });
  services.push(service);
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0]).toMatchObject({ profile: "a", displayName: "Isolation Project B" });
  config.profiles.a.name = "Renamed";
  await serviceRequest(p.socket, { op: "reconcile" });
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0]).toMatchObject({ profile: "a", displayName: "Renamed" });
  expect(launches).toBe(1);
});

it("vouches for running workers that hold no grant of a removed credential", async () => {
  const p=paths(); const {config,environment}=snapshot();
  const desired=serviceSnapshot(config,environment).map(e=>({...e,auth:{mode:"managed" as const,name:"work",entryId:"id",revision:1}}));
  const calls: string[][] = [];
  const service=await runService(p,desired,()=>spawn(process.execPath,["-e","process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]),1000,100,
    {snapshot:()=>desired,credentials:(_request,accounted)=>{calls.push(accounted ?? []);}}); services.push(service);
  await serviceRequest(p.socket,{op:"credentials.mutate",credentials:{action:"remove",name:"work"}});
  await serviceRequest(p.socket,{op:"credentials.mutate",credentials:{action:"remove",name:"other"}});
  expect(calls).toEqual([[], [desired[0].identity]]);
});

it("never vouches for a running worker whose Cursor holds a removed credential (OS-2017)", async () => {
  const p=paths(); const {config,environment}=snapshot();
  const desired=serviceSnapshot(config,environment).map(e=>({...e,auth:{mode:"native" as const,cursor:{mode:"managed" as const,name:"work",entryId:"id",revision:1}}}));
  const calls: string[][] = [];
  const service=await runService(p,desired,()=>spawn(process.execPath,["-e","process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]),1000,100,
    {snapshot:()=>desired,credentials:(_request,accounted)=>{calls.push(accounted ?? []);}}); services.push(service);
  await serviceRequest(p.socket,{op:"credentials.mutate",credentials:{action:"remove",name:"work"}});
  await serviceRequest(p.socket,{op:"credentials.mutate",credentials:{action:"remove",name:"other"}});
  expect(calls).toEqual([[], [desired[0].identity]]);
});

it("never vouches for a running worker that holds a removed credential as an extra Claude Code key (OS-2835)", async () => {
  const p=paths(); const {config,environment}=snapshot();
  const desired=serviceSnapshot(config,environment).map(e=>({...e,auth:{mode:"native" as const,claude:{mode:"native" as const,keys:[{mode:"managed" as const,name:"work",entryId:"id",revision:1}]}}}));
  const calls: string[][] = [];
  const service=await runService(p,desired,()=>spawn(process.execPath,["-e","process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]),1000,100,
    {snapshot:()=>desired,credentials:(_request,accounted)=>{calls.push(accounted ?? []);}}); services.push(service);
  await serviceRequest(p.socket,{op:"credentials.mutate",credentials:{action:"remove",name:"work"}});
  await serviceRequest(p.socket,{op:"credentials.mutate",credentials:{action:"remove",name:"other"}});
  expect(calls).toEqual([[], [desired[0].identity]]);
});

it("never vouches for a running worker whose Antigravity holds a removed credential (OS-2476)", async () => {
  const p=paths(); const {config,environment}=snapshot();
  const desired=serviceSnapshot(config,environment).map(e=>({...e,auth:{mode:"native" as const,antigravity:{mode:"managed" as const,name:"work",entryId:"id",revision:1}}}));
  const calls: string[][] = [];
  const service=await runService(p,desired,()=>spawn(process.execPath,["-e","process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]),1000,100,
    {snapshot:()=>desired,credentials:(_request,accounted)=>{calls.push(accounted ?? []);}}); services.push(service);
  await serviceRequest(p.socket,{op:"credentials.mutate",credentials:{action:"remove",name:"work"}});
  await serviceRequest(p.socket,{op:"credentials.mutate",credentials:{action:"remove",name:"other"}});
  expect(calls).toEqual([[], [desired[0].identity]]);
});

it("never vouches for a running worker whose OpenCode holds a removed credential (OS-2018)", async () => {
  const p=paths(); const {config,environment}=snapshot();
  const desired=serviceSnapshot(config,environment).map(e=>({...e,auth:{mode:"native" as const,opencode:{anthropic:{mode:"managed" as const,name:"work",entryId:"id",revision:1}}}}));
  const calls: string[][] = [];
  const service=await runService(p,desired,()=>spawn(process.execPath,["-e","process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"]),1000,100,
    {snapshot:()=>desired,credentials:(_request,accounted)=>{calls.push(accounted ?? []);}}); services.push(service);
  await serviceRequest(p.socket,{op:"credentials.mutate",credentials:{action:"remove",name:"work"}});
  await serviceRequest(p.socket,{op:"credentials.mutate",credentials:{action:"remove",name:"other"}});
  expect(calls).toEqual([[], [desired[0].identity]]);
});

// Unlike stop, an update waits for the worker even with zero observed runs.
it("drains once after updater disconnect and waits for worker exit", async () => {
  const p = paths();
  const worker = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  const service = await runService(p, sharedServiceSnapshot({ profiles: { a: sharedProfile() } }), () => worker as unknown as ChildProcessWithoutNullStreams);
  services.push(service);
  try {
    worker.stdout.write(JSON.stringify({ v: 1, event: "worker-ready", version: "1.2.3" }) + "\n");
    expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0].cliVersion).toBe("1.2.3");
    for (let i = 0; i < 2; i++) {
      await serviceRequest(p.socket, { op: "update", version: installedVersion() });
    }
    expect(worker.stdin.read().toString()).toBe("D");
    expect((await serviceRequest(p.socket, { op: "status" })).pendingVersion).toBe(installedVersion());
    expect(worker.stdin.writableEnded).toBe(false);
  } finally { worker.emit("close", 0); }
  await service.done;
});

// Unlike ordinary stop, a pending restart has an outcome and must still honor revocation.
it.each(["stop", "revoked"])("honors %s during update", async mode => {
  const p = paths();
  const entries = sharedServiceSnapshot({ profiles: { a: sharedProfile() } });
  let revoked = false;
  const worker = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  worker.stdin.on("finish", () => worker.emit("close", 0));
  const service = await runService(p, entries, () => worker as unknown as ChildProcessWithoutNullStreams, 1000, 35000,
    { snapshot: () => entries, revoked: () => revoked });
  services.push(service);
  worker.stdout.write(JSON.stringify({ v: 1, event: "worker-ready", version: installedVersion() }) + "\n");
  await serviceRequest(p.socket, { op: "update", version: installedVersion() });
  if (mode === "stop") {
    await serviceRequest(p.socket, { op: "stop" });
    expect(service.update()).toBeUndefined();
  } else {
    revoked = true;
    await vi.waitFor(() => expect(worker.stdin.writableEnded).toBe(true), { timeout: 3500 });
  }
});
