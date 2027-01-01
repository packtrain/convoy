import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { Detection } from "../project/launcher.js";
import { isAvailable, type ServiceResponse } from "./validators.js";

const launcher = vi.hoisted(() => ({ shared: vi.fn(), isolated: vi.fn(), auth: vi.fn(() => ({})) }));
vi.mock("../../lib/config/credentials/resolution.js", async (original) => ({
  ...await original<typeof import("../../lib/config/credentials/resolution.js")>(), launchAuth: launcher.auth,
}));
vi.mock("../project/launcher.js", async (original) => ({
  ...await original<typeof import("../project/launcher.js")>(),
  spawnSharedWorker: launcher.shared, spawnProjectLauncher: launcher.isolated,
}));
const { runService } = await import("./workflow.js");
const { serviceRequest, ServiceClient } = await import("./client.js");
const { sharedServiceSnapshot } = await import("./resolution.js");

// Runs on Windows too: the control socket path becomes the pipe endpoint record (OS-2782).
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); vi.clearAllMocks(); });
const online = () => spawn(process.execPath, ["-e", "console.log(JSON.stringify({v:1,event:'status',status:'online'})); process.stdin.resume(); process.stdin.on('end', () => process.exit(0));"], { stdio: "pipe" });
const profile = (path: string) => ({ name: "A", url: "https://example.convex.cloud", api_key: "k", project_id: "p", paths: [path], project_mode: "shared" as const, project_organization: "o" });
async function until(check: () => Promise<boolean>) {
  for (let n = 0; n < 150; n++) { if (await check()) return; await new Promise(r => setTimeout(r, 20)); }
  throw new Error("Condition timed out");
}

it("runs a shared registration through the shared worker, never the launcher, and reaches online", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cv-shared-service-")); cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const p = { directory, socket: join(directory, "control.sock") };
  launcher.shared.mockImplementation(online);
  let config = { profiles: { a: profile(resolve("/code/a")) } };
  const service = await runService(p, sharedServiceSnapshot(config), undefined, 1000, 35000, { snapshot: () => sharedServiceSnapshot(config) });
  cleanup.push(() => service.close());
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status === "online");
  expect(launcher.shared).toHaveBeenCalledWith(expect.objectContaining({ key: "a", path: resolve("/code/a") }));
  expect(launcher.isolated).not.toHaveBeenCalled();
  // A moved folder is a changed registration, so the live worker reports pending.
  config = { profiles: { a: profile(resolve("/code/moved")) } };
  expect((await serviceRequest(p.socket, { op: "reconcile" })).applied).toBe(false);
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0].pending).toBe(true);
});

it("reports the service's mode in status, subscribe snapshots and inspect (OS-2249)", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cv-shared-service-")); cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const p = { directory, socket: join(directory, "control.sock") };
  launcher.shared.mockImplementation(online);
  const snapshot = () => sharedServiceSnapshot({ profiles: { a: profile(resolve("/code/a")) } });
  const service = await runService(p, snapshot(), undefined, 1000, 35000, { snapshot, mode: "shared" });
  cleanup.push(() => service.close());
  expect((await serviceRequest(p.socket, { op: "status" })).mode).toBe("shared");
  const client = await ServiceClient.open(p.socket); cleanup.push(() => client.close());
  const events: ServiceResponse[] = [];
  await client.subscribe({}, event => events.push(event));
  await until(async () => events.some(event => event.event === "snapshot"));
  expect(events.find(event => event.event === "snapshot")?.mode).toBe("shared");
  const inspection = (await serviceRequest(p.socket, { op: "inspect" })).result;
  expect(inspection).toMatchObject({ mode: "shared", profiles: [{ profile: "a", mode: "shared" }] });
});

it("delivers a shared registration's managed credentials in its worker frame (OS-2248)", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cv-shared-service-")); cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const p = { directory, socket: join(directory, "control.sock") };
  launcher.shared.mockImplementation(online);
  const claudeAuth = { mode: "bedrock", secret: "s", region: "us-east-1" };
  launcher.auth.mockReturnValue({ claudeAuth });
  const auth = { mode: "native" as const, claude: { mode: "managed" as const, name: "bedrock-a", entryId: "e", revision: 1 } };
  const snapshot = () => sharedServiceSnapshot({ profiles: { a: profile(resolve("/code/a")) } }).map(entry => ({ ...entry, auth }));
  const service = await runService(p, snapshot(), undefined, 1000, 35000, { snapshot });
  cleanup.push(() => service.close());
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status === "online");
  expect(launcher.auth).toHaveBeenCalledWith(expect.any(String), auth);
  expect(launcher.shared).toHaveBeenCalledWith(expect.objectContaining({ config: expect.objectContaining({ mode: "shared", claudeAuth }) }));
});

it("runs shared registrations on the environment key and stops them at once when the environment is deleted (OS-2297)", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cv-shared-service-")); cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const p = { directory, socket: join(directory, "control.sock") };
  launcher.shared.mockImplementation(online);
  const keys = new Map<string, string | null>([["https://example.convex.cloud", "sk_environment"]]);
  const snapshot = () => sharedServiceSnapshot({ profiles: { a: profile(resolve("/code/a")) } }, undefined, keys);
  const enrollments = [{ url: "https://example.convex.cloud", environmentId: "e1", state: "online" as const }];
  const service = await runService(p, snapshot(), undefined, 1000, 35000, {
    snapshot, mode: "shared", enrollments: () => enrollments,
    revoked: entry => keys.get(entry.config.convexUrl) === null,
  });
  cleanup.push(() => service.close());
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status === "online");
  expect(launcher.shared).toHaveBeenCalledWith(expect.objectContaining({ config: expect.objectContaining({ apiKey: "sk_environment" }) }));
  expect((await serviceRequest(p.socket, { op: "status" })).enrollments).toEqual([{ ...enrollments[0], activeRuns: 0 }]);

  keys.set("https://example.convex.cloud", null);
  await serviceRequest(p.socket, { op: "reconcile" });
  // Not left pending until idle: the worker is gone and nothing retries it.
  expect((await serviceRequest(p.socket, { op: "status" })).profiles).toEqual([]);
  expect(launcher.shared).toHaveBeenCalledTimes(1);
});

it("restarts an idle worker on the environment key after enroll, and a busy one once it is idle (OS-2297)", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cv-shared-service-")); cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const p = { directory, socket: join(directory, "control.sock") };
  launcher.shared.mockImplementation(online);
  const keys = new Map<string, string | null>();
  const snapshot = () => sharedServiceSnapshot({ profiles: { a: profile(resolve("/code/a")) } }, undefined, keys);
  const service = await runService(p, snapshot(), undefined, 1000, 35000, { snapshot, mode: "shared" });
  cleanup.push(() => service.close());
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].status === "online");
  expect(launcher.shared).toHaveBeenLastCalledWith(expect.objectContaining({ config: expect.objectContaining({ apiKey: "k" }) }));

  keys.set("https://example.convex.cloud", "sk_environment");
  await serviceRequest(p.socket, { op: "reconcile" });
  await until(async () => launcher.shared.mock.calls.length === 2);
  expect(launcher.shared).toHaveBeenLastCalledWith(expect.objectContaining({ config: expect.objectContaining({ apiKey: "sk_environment" }) }));

  // Busy: a running turn finishes first, then the worker restarts on the new key.
  launcher.shared.mockImplementation(() => spawn(process.execPath, ["-e", `
    const say = (value) => console.log(JSON.stringify({ v: 1, ...value }));
    say({ event: "status", status: "online" }); say({ event: "thread", phase: "claimed", threadId: "t1" });
    setTimeout(() => ["completed", "released"].forEach((phase) => say({ event: "thread", phase, threadId: "t1" })), 400);
    process.stdin.resume(); process.stdin.on("end", () => process.exit(0));`], { stdio: "pipe" }));
  keys.set("https://example.convex.cloud", "k");
  await serviceRequest(p.socket, { op: "reconcile" });
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0].activeRuns === 1);
  keys.set("https://example.convex.cloud", "sk_environment_2");
  await serviceRequest(p.socket, { op: "reconcile" });
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0].pending).toBe(true);
  const busyCalls = launcher.shared.mock.calls.length;
  await until(async () => launcher.shared.mock.calls.length === busyCalls + 1);
  expect(launcher.shared).toHaveBeenLastCalledWith(expect.objectContaining({ config: expect.objectContaining({ apiKey: "sk_environment_2" }) }));
});

it("keeps a busy manual-key worker running while the first enrollment awaits its heartbeat (OS-2297)", async () => {
  const { EnrollmentMonitor } = await import("./enrollments.js");
  const { updateEnrollment } = await import("../environment/paths.js");
  const directory = mkdtempSync(join(tmpdir(), "cv-shared-service-")); cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const p = { directory, socket: join(directory, "control.sock") };
  launcher.shared.mockImplementation(() => spawn(process.execPath, ["-e", `
    const say = (value) => console.log(JSON.stringify({ v: 1, ...value }));
    say({ event: "status", status: "online" }); say({ event: "thread", phase: "claimed", threadId: "t1" });
    process.stdin.resume(); process.stdin.on("end", () => process.exit(0));`], { stdio: "pipe" }));
  let accept!: () => void;
  const accepted = new Promise<void>(resolve => { accept = resolve; });
  const monitor = new EnrollmentMonitor(directory, async () => { await accepted; return { status: "ok" as const, environmentId: "env", name: "Box" }; }, join(directory, "instances.json"));
  // Production wiring, as in service-entrypoint.ts.
  const snapshot = () => sharedServiceSnapshot({ profiles: { a: profile(resolve("/code/a")) } }, undefined, monitor.keys());
  const service = await runService(p, snapshot(), undefined, 1000, 35000, { snapshot, mode: "shared", revoked: entry => monitor.revoked(entry.config.convexUrl) });
  cleanup.push(() => service.close());
  await until(async () => (await serviceRequest(p.socket, { op: "status" })).profiles?.[0]?.activeRuns === 1);

  updateEnrollment(directory, "shared", "https://example.convex.cloud", () => ({ url: "https://example.convex.cloud", environmentId: "e1", apiKey: "sk_environment" }));
  await serviceRequest(p.socket, { op: "reconcile" });
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0]).toMatchObject({ activeRuns: 1, pending: true });
  accept();
  await monitor.beat();
  await serviceRequest(p.socket, { op: "reconcile" });
  // Accepted, but still busy: it finishes its turn before moving to the environment key.
  expect((await serviceRequest(p.socket, { op: "status" })).profiles?.[0]).toMatchObject({ activeRuns: 1, pending: true });
  expect(launcher.shared).toHaveBeenCalledTimes(1);
});

/** A service whose one project is on demand; `work` and `state` stand in for the feed and the publish. */
async function onDemandService(idleMs: number, worker = "", detection?: Detection) {
  const directory = mkdtempSync(join(tmpdir(), "cv-shared-service-")); cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const p = { directory, socket: join(directory, "control.sock") };
  // Exits on the drain byte or on EOF, like the real worker.
  launcher.shared.mockImplementation(() => spawn(process.execPath, ["-e", `
    const say = (value) => console.log(JSON.stringify({ v: 1, ...value }));
    let finish = () => process.exit(0);
    process.stdin.on("data", chunk => { if (String(chunk).includes("D")) finish(); }); process.stdin.on("end", () => process.exit(0));
    ${worker}
    say({ event: "status", status: "online" });`], { stdio: "pipe" }));
  const demand = { work: false, state: "publishing" as "publishing" | "ready" | undefined, detection, path: "/code/a", keys: ["a"] };
  const onDemand = { state: () => demand.state, queuedAt: () => demand.work ? 1 : undefined, detected: () => demand.detection, sync: vi.fn(), problem: () => undefined, recheck: vi.fn(), onChange: undefined as (() => void) | undefined };
  const snapshot = () => sharedServiceSnapshot({ profiles: Object.fromEntries(demand.keys.map(key => [key, profile(resolve(demand.path))])) });
  const service = await runService(p, snapshot(), undefined, 20, 35000, { snapshot, mode: "shared", onDemand, instanceId: "svc" }, idleMs);
  cleanup.push(() => service.close());
  const reconcile = () => serviceRequest(p.socket, { op: "reconcile" });
  const status = async () => (await serviceRequest(p.socket, { op: "status" })).profiles![0];
  const set = (next: Partial<typeof demand>) => { Object.assign(demand, next); onDemand.onChange?.(); };
  return { p, onDemand, reconcile, status, set };
}

it("an on-demand project sleeps until work arrives, starts once however often it is told, and sleeps again after the idle time (OS-3356)", async () => {
  const { reconcile, status, set } = await onDemandService(15 * 60_000);
  expect(await status()).toMatchObject({ status: "connecting" });
  expect((await status()).sleeping).toBeUndefined();
  set({ state: "ready" });
  await until(async () => (await status()).sleeping === true);
  expect(await status()).toMatchObject({ status: "stopped" });
  expect(launcher.shared).not.toHaveBeenCalled();

  set({ work: true }); set({ work: true }); await reconcile();
  await until(async () => (await status()).status === "online");
  expect((await status()).sleeping).toBeUndefined();
  expect(launcher.shared).toHaveBeenCalledTimes(1);

  // Waiting work holds it however long that takes; the 15 minutes start when it ends.
  const clock = vi.spyOn(Date, "now"); cleanup.push(() => clock.mockRestore());
  const start = 1_000_000_000_000;
  clock.mockReturnValue(start); await reconcile();
  clock.mockReturnValue(start + 60 * 60_000); await reconcile();
  set({ work: false }); await reconcile();
  clock.mockReturnValue(start + 75 * 60_000 - 1); await reconcile();
  expect(await status()).toMatchObject({ status: "online" });
  clock.mockReturnValue(start + 75 * 60_000); await reconcile();
  await until(async () => (await status()).sleeping === true);

  set({ work: true });
  await until(async () => (await status()).status === "online");
  expect(launcher.shared).toHaveBeenCalledTimes(2);
  expect(launcher.shared.mock.calls[1][0].path).toBe(launcher.shared.mock.calls[0][0].path);
});

it("work that arrives while an idle worker finishes starts it again once it exited, and a running turn is never idle (OS-3356)", async () => {
  // It finishes once the test releases it, after the drain byte.
  const release = join(mkdtempSync(join(tmpdir(), "cv-release-")), "go"); cleanup.push(() => rmSync(dirname(release), { recursive: true, force: true }));
  const { reconcile, status, set } = await onDemandService(0, `const fs = require("fs"); finish = () => setInterval(() => { if (fs.existsSync(${JSON.stringify(release)})) process.exit(0); }, 10);`);
  set({ state: "ready", work: true });
  await until(async () => (await status()).status === "online");
  set({ work: false }); await reconcile();
  set({ work: true }); await reconcile();
  expect(launcher.shared).toHaveBeenCalledTimes(1);
  // Its folder changed too: the next worker runs in the new one, not once more in the old (CR round 2 #5).
  set({ path: "/code/moved" }); await reconcile();
  expect(await status()).toMatchObject({ pending: true });
  writeFileSync(release, "");
  await until(async () => { await reconcile(); return launcher.shared.mock.calls.length === 2; });
  expect(launcher.shared.mock.calls.map(([entry]) => entry.path)).toEqual([resolve("/code/a"), resolve("/code/moved")]);
  // The backend checks which service a worker belongs to (CR round 2 #2).
  expect(launcher.shared.mock.calls[1][0].config.serviceInstanceId).toBe("svc");

  launcher.shared.mockImplementation(() => spawn(process.execPath, ["-e", `
    const say = (value) => console.log(JSON.stringify({ v: 1, ...value }));
    say({ event: "status", status: "online" }); say({ event: "thread", phase: "claimed", threadId: "t1" });
    process.stdin.on("data", () => process.exit(0)); process.stdin.on("end", () => process.exit(0));`], { stdio: "pipe" }));
  await until(async () => (await status()).status === "online");
  set({ work: false }); await reconcile();
  await until(async () => (await status()).sleeping === true);
  set({ work: true });
  await until(async () => (await status()).activeRuns === 1);
  set({ work: false }); await reconcile(); await reconcile();
  expect(await status()).toMatchObject({ status: "online", activeRuns: 1 });
});

it("a paused or taken-over project is not offered as available, and an unsupported one stays connected (OS-3356)", async () => {
  const { p, onDemand, reconcile, status, set } = await onDemandService(0);
  set({ state: undefined });
  await until(async () => (await status()).status === "online");
  await reconcile();
  expect(onDemand.sync).toHaveBeenLastCalledWith([expect.objectContaining({ key: "a" })], []);
  expect(await status()).toMatchObject({ status: "online" });

  await serviceRequest(p.socket, { op: "reconcile", profile: "a", interrupt: true, pause: true });
  set({ state: "ready", work: true }); await reconcile();
  expect(onDemand.sync).toHaveBeenLastCalledWith([], []);
  expect(await status()).toMatchObject({ status: "stopped", paused: true });

  launcher.shared.mockImplementation(() => spawn(process.execPath, ["-e", "process.exit(3)"], { stdio: "pipe" }));
  await serviceRequest(p.socket, { op: "reconcile", profile: "a", interrupt: true });
  await until(async () => (await status()).status === "blocked");
  const starts = launcher.shared.mock.calls.length;
  await reconcile();
  // Still registered: its worker may have ended because of a disconnect in the web app.
  expect(onDemand.sync).toHaveBeenLastCalledWith([], [expect.objectContaining({ key: "a" })]);
  expect(launcher.shared).toHaveBeenCalledTimes(starts);
});

// Closest is the pause above. Aliases share a worker, which stays subscribed to the profile it registered (CR round 3 #3).
it("a worker that registered under a removed alias finishes, and the Desktop project gets its own", async () => {
  const { reconcile, status, set } = await onDemandService(60_000);
  set({ keys: ["a", "z"], state: undefined }); await reconcile();
  await until(async () => (await status()).status === "online");
  set({ keys: ["z"], state: "ready" }); await reconcile();
  await until(async () => (await status()).sleeping === true);
  set({ work: true });
  await until(async () => (await status()).status === "online");
  expect(launcher.shared.mock.calls.map(([entry]) => entry.config.profileKey)).toEqual(["a", "z"]);
});

// Closest is the pause above, of a running worker.
it("pausing a sleeping project ends its availability (CR round 1 #2)", async () => {
  const { p, status, set } = await onDemandService(0);
  set({ state: "ready" });
  await until(async () => (await status()).sleeping === true);
  await serviceRequest(p.socket, { op: "reconcile", profile: "a", interrupt: true, pause: true });
  expect(isAvailable(await status())).toBe(false);
  expect(await status()).toMatchObject({ status: "stopped", paused: true });
});

it("a sleeping project shows the detected runtimes, logins and sign-in warning, and a later login change (CR round 1 #3)", async () => {
  const { reconcile, status, set } = await onDemandService(0, `say({ event: "status", status: "connecting", runtimes: ["codex"], loggedOut: ["codex"], logins: { codex: "signed-out" } });
    say({ event: "status", status: "connecting", versions: { codex: "0.179.9" } });`, { availableClis: [{ type: "codex", version: "0.179.0" }, { type: "amp", version: "1.0.0" }] as never, loggedOut: ["codex"], logins: { codex: "signed-out" } });
  set({ state: "ready" });
  await until(async () => (await status()).sleeping === true);
  expect(await status()).toMatchObject({ runtimes: ["codex"], versions: { codex: "0.179.0" }, logins: { codex: "signed-out" }, warning: expect.stringMatching(/Codex is not logged in/) });
  // What a worker reported since is newer than the detection (CR round 3 #7).
  set({ work: true });
  await until(async () => (await status()).versions?.codex === "0.179.9");
  set({ work: false }); await reconcile();
  await until(async () => (await status()).sleeping === true);
  expect(await status()).toMatchObject({ versions: { codex: "0.179.9" }, warning: expect.stringMatching(/Codex is not logged in/) });
  set({ detection: { availableClis: [{ type: "codex", version: "0.180.0" }] as never, loggedOut: [], logins: { codex: "signed-in" } } });
  await until(async () => (await status()).logins?.codex === "signed-in");
  expect((await status()).warning).toBeUndefined();
  expect(await status()).toMatchObject({ sleeping: true, versions: { codex: "0.180.0" } });
});

it("a run between two polls starts the idle time again, and a launch that throws waits a minute (CR round 1 #12, #15)", async () => {
  const go = join(mkdtempSync(join(tmpdir(), "cv-run-")), "go"); cleanup.push(() => rmSync(dirname(go), { recursive: true, force: true }));
  const { p, reconcile, status, set } = await onDemandService(1000, `const fs = require("fs"), wait = setInterval(() => { if (!fs.existsSync(${JSON.stringify(go)})) return;
    clearInterval(wait); say({ event: "thread", phase: "claimed", threadId: "t" }); say({ event: "thread", phase: "completed", threadId: "t" }); say({ event: "thread", phase: "released", threadId: "t" }); }, 10);`);
  set({ state: "ready", work: true });
  await until(async () => (await status()).status === "online");
  set({ work: false });
  const clock = vi.spyOn(Date, "now"); cleanup.push(() => clock.mockRestore());
  const start = 1_000_000_000_000;
  clock.mockReturnValue(start); await reconcile();
  writeFileSync(go, "");
  await until(async () => ((await serviceRequest(p.socket, { op: "logs" })).entries ?? []).some(line => line.message === "run completed"));
  clock.mockReturnValue(start + 1000); await reconcile();
  expect(await status()).toMatchObject({ status: "online" });
  clock.mockReturnValue(start + 2000); await reconcile();
  await until(async () => (await status()).sleeping === true);

  launcher.shared.mockClear();
  launcher.shared.mockImplementation(() => { throw new Error("no such file"); });
  set({ work: true }); await reconcile(); await reconcile();
  expect(await status()).toMatchObject({ status: "failed" });
  expect(launcher.shared).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(start + 2000 + 60_000); await reconcile();
  expect(launcher.shared).toHaveBeenCalledTimes(2);
});

it("a crashed on-demand worker restarts on its own, and one that keeps failing waits a minute between tries (OS-3356)", async () => {
  const { reconcile, status, set } = await onDemandService(60_000);
  launcher.shared.mockImplementation(() => spawn(process.execPath, ["-e", "process.exit(1)"], { stdio: "pipe" }));
  set({ state: "ready", work: true });
  await until(async () => (await status()).status === "failed");
  expect(launcher.shared).toHaveBeenCalledTimes(4);
  await reconcile();
  expect(launcher.shared).toHaveBeenCalledTimes(4);
  const clock = vi.spyOn(Date, "now"); cleanup.push(() => clock.mockRestore());
  clock.mockReturnValue(performance.timeOrigin + performance.now() + 61_000);
  await reconcile();
  await until(async () => launcher.shared.mock.calls.length === 5);
});

/**
 * Several on-demand projects on one computer, a queue of messages for each, and workers that behave as the real one:
 * they ask for a run per waiting message and take none after the drain byte. A run ends when the test says so. The
 * queues outlive a restart.
 */
async function limitedService(keys: string[], limit: number, concurrency?: Record<string, number>) {
  const directory = mkdtempSync(join(tmpdir(), "cv-shared-service-")); cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const p = { directory, socket: join(directory, "control.sock") };
  const queues = new Map(keys.map(key => [key, [] as string[]]));
  const answered: string[] = [], interrupted: string[] = [], started: string[] = [], overlaps: string[] = [];
  const live = new Map<string, ReturnType<typeof worker>>();
  const always = new Set<string>();
  const onDemand = { state: (entry: { key: string }) => always.has(entry.key) ? undefined : registered.has(entry.key) ? "ready" as const : "publishing" as const, queuedAt: (entry: { key: string }) => !always.has(entry.key) && queues.get(entry.key)!.length ? 1 : undefined,
    detected: () => undefined, sync: vi.fn(), problem: (_: { key: string }) => undefined as string | undefined, recheck: vi.fn(), onChange: undefined as (() => void) | undefined };
  // `deaf`: it never acts on the drain byte. `stuck`: how far it gets with a message. `status`: what a new one says instead of online.
  const control = { deaf: false, permits: true, stuck: undefined as "claiming" | "claimed" | undefined, invalid: false, limit, status: "online", /** They can claim nothing now. */ offline: new Set<string>() };
  function worker(key: string) {
    const child = Object.assign(new EventEmitter(), { pid: 2 ** 30, stdout: new EventEmitter(), stderr: { resume() {} }, exitCode: null, kill() {},
      stdin: { write: (text: string) => { if (text === "R") setImmediate(take); else if (!self.deaf) { draining = true; leave(); } }, end: () => exit(0) } });
    let draining = false, asked = 0;
    const runs = new Map<string, boolean>();
    const say = (value: object) => child.stdout.emit("data", Buffer.from(`${JSON.stringify({ v: 1, ...value })}\n`));
    // Still alive until the process closed, so a start before that shows up as an overlap.
    const exit = (code: number | null) => setTimeout(() => {
      if (live.get(key) !== self) return;
      for (const [id, streaming] of runs) if (streaming) interrupted.push(id); else queues.get(key)!.unshift(id);
      live.delete(key); child.emit("close", code);
    }, 5);
    const leave = () => { if (draining && !runs.size) exit(0); };
    const ask = () => { if (!draining && control.status === "online") for (; asked < queues.get(key)!.length; asked++) say({ event: "permit", phase: "ask" }); };
    function take() {
      asked--;
      if (control.offline.has(key)) { runs.set("offline", false); return; }
      const id = draining ? undefined : queues.get(key)!.shift();
      if (!id) { say({ event: "permit", phase: "return" }); return; }
      runs.set(id, control.stuck === undefined);
      if (control.stuck !== "claiming") say({ event: "thread", phase: "claimed", threadId: id });
      if (!control.stuck) say({ event: "thread", phase: "streaming", threadId: id });
      onDemand.onChange?.();
    }
    /** One without `RunPermits`, from before Desktop was set up: it takes what waits. */
    const permits = control.permits;
    const self = { child, withdraw() { asked--; say({ event: "permit", phase: "withdraw" }); }, ask: () => { if (permits) ask(); else for (let n = queues.get(key)!.length; n && !draining; n--) take(); }, say, exit, runs, deaf: control.deaf, finish(id: string) {
      runs.delete(id); answered.push(id);
      for (const phase of ["completed", "released"]) say({ event: "thread", phase, threadId: id });
      say({ event: "permit", phase: "return" });
      leave();
    } };
    return self;
  }
  let ahead = 0;
  const now = Date.now.bind(Date), clock = vi.spyOn(Date, "now").mockImplementation(() => now() + ahead); cleanup.push(() => clock.mockRestore());
  launcher.shared.mockImplementation((entry: { key: string }) => {
    // Not an assertion here: the service catches what its launcher throws.
    if (live.has(entry.key)) overlaps.push(entry.key);
    const self = worker(entry.key); live.set(entry.key, self); started.push(entry.key);
    setImmediate(() => { self.say({ event: "status", status: control.status }); self.ask(); });
    return self.child;
  });
  const url = "https://example.convex.cloud";
  const registered = new Set(keys), paused = new Set<string>(), disconnected = new Set<string>();
  const snapshot = () => { if (control.invalid) throw new Error("not TOML"); return sharedServiceSnapshot({ profiles: Object.fromEntries([...registered].filter(key => !paused.has(key) && !disconnected.has(key)).map(key => [key, { ...profile(resolve("/code", key)), project_id: key, concurrency: concurrency?.[key] }])) }).map(entry => ({ ...entry, config: { ...entry.config, ...(control.permits && { runPermits: true }) } })); };
  /** Projects whose folder can't be used, and why. */
  const folders = new Map<string, string>();
  const open = () => runService(p, snapshot(), undefined, 20, 35000, { snapshot, mode: "shared", onDemand, concurrency: () => control.permits ? control.limit : undefined, folders: () => key => folders.get(key), paused: entry => paused.has(entry.key), disconnected: entry => disconnected.has(entry.key), register: () => {}, instanceId: "svc", enrollments: () => [{ url, environmentId: "e", state: "online" }] });
  let service = await open();
  cleanup.push(async () => { await service.close(); expect(overlaps).toEqual([]); });
  const read = () => serviceRequest(p.socket, { op: "status" });
  const running = () => [...live.values()].flatMap(({ runs }) => [...runs.keys()]).sort();
  const reconcile = async () => { const seen = serviceRequest(p.socket, { op: "reconcile" }); await (control.invalid ? expect(seen).rejects.toThrow(/Invalid configuration/) : seen); };
  return {
    answered, interrupted, started, live, always, registered, paused, disconnected, folders, control, onDemand, running, reconcile,
    /** Moves the clock and lets the service see it, twice: a worker that leaves needs a moment to close. */
    async later(ms: number) { ahead += ms; for (let n = 0; n < 2; n++) { await reconcile(); await new Promise(resolve => setTimeout(resolve, 30)); } },
    log: async (key: string) => (await serviceRequest(p.socket, { op: "logs", profile: key })).entries!.map(line => line.message),
    send(key: string, ...ids: string[]) { queues.get(key)!.push(...ids); onDemand.onChange?.(); live.get(key)?.ask(); },
    cancel(key: string, id: string) { queues.set(key, queues.get(key)!.filter(other => other !== id)); onDemand.onChange?.(); },
    /** Exactly these run, and the service sees it that way for a while. */
    async runs(...ids: string[]) { await until(async () => String(running()) === String(ids.sort())); await reconcile(); expect(running()).toEqual(ids); },
    finish(id: string) { for (const self of live.values()) if (self.runs.has(id)) return self.finish(id); throw new Error(`${id} does not run`); },
    add: (key: string) => serviceRequest(p.socket, { op: "project.add", registration: { key, profile: { ...profile(resolve("/code", key)), project_id: key } } }),
    status: async (key: string) => (await read()).profiles!.find(item => item.profile === key)!,
    activeRuns: async () => (await read()).enrollments![0].activeRuns,
    restart: async () => { await service.close(); service = await open(); },
  };
}

// Closest is onDemandService, which has one project whose worker decides by itself when a run ends.
it("projects run at the same time up to the limit; a thread over it waits, and every message is answered once, also after a restart (OS-3392)", async () => {
  const s = await limitedService(["a", "b"], 2);
  s.send("a", "a1"); s.send("b", "b1");
  await s.runs("a1", "b1");
  s.send("a", "a2");
  await s.runs("a1", "b1");
  // It has a run of its own, so it reads as working.
  expect([(await s.status("a")).queued, await s.activeRuns()]).toEqual([undefined, 2]);
  s.finish("b1");
  await s.runs("a1", "a2");
  // Canceled while it waits: nothing of b is queued any more (CR OS-3156 #7).
  s.send("b", "b0"); await until(async () => (await s.status("b")).queued === true);
  s.cancel("b", "b0"); s.live.get("b")!.withdraw();
  await until(async () => (await s.status("b")).queued === undefined);
  s.send("b", "b2", "b3");
  await until(async () => (await s.status("b")).queued === true);
  expect(await s.status("b")).toMatchObject({ status: "online", activeRuns: 0 });
  // One canceled meanwhile gives its run back.
  s.cancel("b", "b2");
  s.finish("a1");
  await s.runs("a2", "b3");
  expect((await s.status("b")).queued).toBeUndefined();

  s.send("a", "a3", "a4"); s.send("b", "b4");
  await s.restart();
  await until(async () => s.running().length === 2);
  while (s.running().length) { expect(s.running().length).toBeLessThanOrEqual(2); s.finish(s.running()[0]); await s.reconcile(); }
  expect([s.answered.sort(), s.interrupted.sort()]).toEqual([["a1", "a3", "a4", "b1", "b4"], ["a2", "b3"]]);
  // The same workers answered all of it.
  expect(s.started.sort()).toEqual(["a", "a", "b", "b"]);
});

// Closest is the one above, where no project has more than its share.
it("waiting projects take turns, whatever they have queued; a project's own number caps it inside the total (OS-3392)", async () => {
  const s = await limitedService(["a", "b", "c"], 2, { c: 1 });
  s.send("a", "a1", "a2", "a3", "a4", "a5");
  await s.runs("a1", "a2");
  s.send("b", "b1"); s.send("c", "c1", "c2", "c3");
  await until(async () => (await s.status("b")).queued === true && (await s.status("c")).queued === true);
  s.finish("a1"); s.finish("a2");
  await s.runs("b1", "c1");
  // c is at its own limit, so a gets this one.
  s.finish("b1");
  await s.runs("a3", "c1");
  s.finish("c1");
  await s.runs("a3", "c2");
});

// Closest is the first, whose limit never changes.
it("a lower limit stops no run and starts none until enough ended; a higher one starts the waiting ones; a broken config.toml keeps it (OS-3392)", async () => {
  const s = await limitedService(["a", "b"], 3);
  s.send("a", "a1", "a2"); s.send("b", "b1");
  await s.runs("a1", "a2", "b1");
  s.control.limit = 1; await s.reconcile();
  s.send("b", "b2", "b3");
  s.finish("a1"); s.finish("a2");
  await s.runs("b1");
  s.finish("b1");
  await s.runs("b2");
  s.control.limit = 50; s.control.invalid = true;
  await s.runs("b2");
  s.control.invalid = false;
  await s.runs("b2", "b3");
  expect(s.interrupted).toEqual([]);
  s.control.limit = 10; await s.reconcile();
  s.send("a", ...Array.from({ length: 12 }, (_, n) => `t${n}`));
  await until(async () => s.running().length === 10);
  await s.reconcile();
  expect(s.running()).toHaveLength(10);
});

// Closest is the first: there no worker fails.
it("a crash frees its runs, and a retry starts nothing once its work is gone (OS-3357)", async () => {
  const s = await limitedService(["a", "b"], 1);
  s.send("a", "a1"); await s.runs("a1");
  s.send("a", "a2"); s.send("b", "b1");
  await until(async () => (await s.status("b")).queued === true);
  s.live.get("a")!.exit(1);
  await s.runs("b1");
  await until(async () => s.started.length === 3);
  // Without work it starts counting anew, so the next message gets all its attempts (CR round 1 #13).
  s.cancel("a", "a2"); s.live.get("a")!.exit(1);
  await until(async () => (await s.status("a")).attempts === 0);
  await new Promise(resolve => setTimeout(resolve, 100)); await s.reconcile();
  expect([s.started, await s.status("a")]).toEqual([["a", "b", "a"], expect.objectContaining({ status: "stopped", sleeping: true })]);
  s.finish("b1"); s.send("a", "a3");
  await s.runs("a3");
});

// Closest is the first: there every worker is online at once.
it.each(["connecting", "retrying"])("a worker that stays %s holds up no other project (OS-3392)", async (status) => {
  const s = await limitedService(["a", "b"], 1);
  s.control.status = status;
  s.send("a", "a1");
  await until(async () => (await s.status("a")).status === status);
  s.control.status = "online";
  s.send("b", "b1");
  await s.runs("b1");

  // One that lost its connection after it asked gets its run once it is back (CR round 1 #1).
  s.send("a", "a2"); await s.runs("b1");
  const a = s.live.get("a")!, say = (status: string) => a.say({ event: "status", status });
  say("online"); a.ask();
  await until(async () => (await s.status("a")).queued === true);
  s.send("b", "b2");
  s.control.offline.add("a"); say("retrying");
  expect((await s.status("a")).queued).toBeUndefined();
  s.finish("b1"); await s.runs("b2");
  s.finish("b2"); s.control.offline.clear(); say("online");
  await s.runs("a1");
});

// Closest is the one above, whose worker loses its connection before it is given the run.
it("a worker that loses its connection with a run it did not start gives it up after a minute when another project waits (CR OS-3392 round 2 #2)", async () => {
  const s = await limitedService(["a", "b", "c"], 1);
  s.control.stuck = "claiming";
  s.send("a", "a1"); await s.runs("a1");
  s.control.stuck = undefined;
  const a = s.live.get("a")!, say = (status: string) => a.say({ event: "status", status });
  say("retrying");
  // Nobody can use the run, or it is back in time.
  await s.later(61_000); await s.later(61_000);
  s.send("b", "b1"); await until(async () => (await s.status("b")).queued === true);
  await s.later(50_000); say("online"); await s.later(50_000);
  expect(s.running()).toEqual(["a1"]);
  say("retrying"); await s.reconcile();
  await s.later(61_000);
  expect((await s.log("a")).at(-1)).toMatch(/disconnecting/);
  a.runs.delete("a1"); a.say({ event: "permit", phase: "return" });
  await s.runs("b1");
  // A turn that started keeps its run.
  s.live.get("b")!.say({ event: "status", status: "retrying" });
  s.send("c", "c1"); await until(async () => (await s.status("c")).queued === true);
  for (let n = 0; n < 3; n++) await s.later(61_000);
  expect([s.running(), s.interrupted]).toEqual([["b1"], []]);
});

// Closest is the one above, whose worker obeys the drain byte and is on demand.
it("an always-on worker that a signal had to end starts again, and its message is not lost (CR OS-3392 round 3 #5)", async () => {
  const s = await limitedService(["a", "b"], 1);
  Object.assign(s.control, { deaf: true, stuck: "claiming" });
  s.always.add("a"); await s.reconcile();
  await until(async () => (await s.status("a")).status === "online");
  s.send("a", "a1"); await s.runs("a1");
  Object.assign(s.control, { deaf: false, stuck: undefined });
  const { child, exit, say } = s.live.get("a")!;
  child.stdin.end = () => exit(null);
  say({ event: "status", status: "retrying" });
  s.send("b", "b1"); await until(async () => (await s.status("b")).queued === true);
  await s.reconcile();
  await s.later(61_000); await s.later(61_000);
  await s.runs("b1"); s.finish("b1");
  // The session it left behind blocks a new one for up to a minute.
  expect([s.started, (await s.status("a")).status]).toEqual([["a", "b"], "stopped"]);
  await s.later(61_000);
  await s.runs("a1");
});

// Closest is "a worker from before Desktop", whose project stays registered.
it("a project removed before Desktop was set up starts no more threads either (CR OS-3392 round 3 #4)", async () => {
  const s = await limitedService(["a", "b"], 1);
  s.control.permits = false; s.always.add("a"); await s.restart();
  await until(async () => (await s.status("a")).status === "online");
  s.send("a", "a1"); await s.runs("a1");
  s.registered.delete("a"); await s.reconcile();
  s.control.permits = true; await s.reconcile();
  s.send("a", "a2"); s.send("b", "b1");
  await s.runs("a1");
  s.finish("a1");
  await s.runs("b1");
  expect(s.live.has("a")).toBe(false);
});

// Closest is the one above, which leaves only because the service limits its runs since (OS-3412).
it.each(["paused", "disconnected"] as const)("a %s project's busy worker finishes its run and takes no other, on a computer without a Desktop project too, and goes on afterwards", async (held) => {
  const s = await limitedService(["a"], 1);
  s.control.permits = false; s.always.add("a"); await s.restart();
  await until(async () => (await s.status("a")).status === "online");
  s.send("a", "a1"); await s.runs("a1");
  s[held].add("a"); await s.reconcile();
  s.send("a", "a2");
  await s.runs("a1");
  s.finish("a1");
  await until(async () => !s.live.has("a"));
  await s.reconcile();
  expect(s.running()).toEqual([]);
  expect((await s.log("a")).filter(line => line.includes("disconnecting"))).toEqual([`${held}; disconnecting`]);
  s[held].delete("a"); await s.reconcile();
  await s.runs("a2");
  expect(s.interrupted).toEqual([]);
});

// Closest is "a run that started is never ended", whose turn goes on.
it("a turn that ended still holds its run until its assistant is gone (CR OS-3392 round 2 #4)", async () => {
  const s = await limitedService(["a", "b"], 1);
  s.send("a", "a1"); await s.runs("a1");
  s.registered.delete("a"); await s.reconcile(); s.send("b", "b1");
  s.live.get("a")!.say({ event: "thread", phase: "completed", threadId: "a1" });
  for (let n = 0; n < 3; n++) await s.later(61_000);
  expect(s.running()).toEqual(["a1"]);
  s.finish("a1");
  await s.runs("b1");
});

// Closest is "only the project that can't run waits", whose worker obeys the drain byte. A lost connection can keep one from it.
it.each(["claiming", "claimed"] as const)("a worker that hangs after the drain byte (%s) is ended after a minute when work waits, and its message is not lost (CR round 2 #1)", async (stuck) => {
  const s = await limitedService(["a"], 2);
  Object.assign(s.control, { deaf: true, stuck });
  s.send("a", "a1"); await s.runs("a1");
  Object.assign(s.control, { deaf: false, stuck: undefined });
  s.folders.set("a", "Its folder is missing."); await s.reconcile();
  expect((await s.log("a")).at(-1)).toMatch(/disconnecting/);
  s.folders.delete("a");
  // Nothing waits for it to leave.
  await s.later(61_000); await s.later(61_000);
  expect(s.running()).toEqual(["a1"]);
  s.send("a", "a2"); await s.reconcile();
  await s.later(50_000);
  expect(s.started).toEqual(["a"]);
  await s.later(11_000);
  await s.runs("a1", "a2");
  expect([s.started, s.interrupted]).toEqual([["a", "a"], []]);
});

// Closest is the one above, whose worker exits when its input closes.
it("a worker that could not be signaled keeps its runs until it closed (CR round 3 #2)", async () => {
  const s = await limitedService(["a", "b"], 1);
  Object.assign(s.control, { deaf: true, stuck: "claimed" });
  s.send("a", "a1"); await s.runs("a1");
  Object.assign(s.control, { deaf: false, stuck: undefined });
  const { child, exit } = s.live.get("a")!;
  child.stdin.end = (() => { for (let n = 0; n < 2; n++) child.emit("error", new Error("kill EPERM")); }) as never;
  // Only b has work waiting (CR OS-3392 round 1 #2).
  s.registered.delete("a"); await s.reconcile(); s.send("b", "b1");
  await s.later(61_000); await s.later(61_000);
  expect([s.running(), (await s.status("b")).queued]).toEqual([["a1"], true]);
  expect(await s.log("a")).toContain("could not signal the worker");
  exit(0);
  await s.runs("b1");
});

// Closest is the hanging worker above, which has nothing to lose. 50 is the highest limit.
it("a run that started is never ended, however long its connection is gone, and holds its place: the last of 50 too (CR round 2 #1, round 3 #1)", async () => {
  const s = await limitedService(["a", "b"], 50);
  const ids = Array.from({ length: 50 }, (_, n) => `t${n}`);
  s.send("a", ...ids); await s.runs(...ids);
  s.send("b", "b1"); await until(async () => (await s.status("b")).queued === true);
  s.registered.delete("a"); s.send("a", "a1"); await s.reconcile();
  s.live.get("a")!.say({ event: "status", status: "retrying" });
  for (const id of ids.slice(1)) s.finish(id);
  await s.runs("b1", "t0");
  for (let n = 0; n < 3; n++) await s.later(61_000);
  expect(s.running()).toEqual(["b1", "t0"]);
  s.finish("t0");
  await until(async () => !s.live.has("a"));
  expect(s.interrupted).toEqual([]);
});

// Closest is "a paused or taken-over project", which has nothing to count.
it("the runs of an always-on project count too, also of a worker that asks for none; becoming on demand restarts nothing (OS-3392)", async () => {
  const s = await limitedService(["a", "b"], 2);
  s.always.add("a"); await s.reconcile();
  await until(async () => (await s.status("a")).status === "online");
  const a = s.live.get("a")!, phase = (phase: string) => a.say({ event: "thread", phase, threadId: "old" });
  phase("claimed"); phase("streaming");
  s.send("a", "a1"); await s.runs("a1");
  s.send("b", "b1");
  await until(async () => (await s.status("b")).queued === true);
  s.always.delete("a"); await s.reconcile();
  expect(s.running()).toEqual(["a1"]);
  phase("released");
  await s.runs("a1", "b1");
  expect(s.started).toEqual(["a", "b"]);
});

// Closest is the one above, whose worker already asks for each run.
it("a worker from before Desktop finishes what runs and leaves; an always-on project removed by hand too (CR round 1 #3, #4)", async () => {
  const s = await limitedService(["a", "b"], 1);
  s.control.permits = false; s.always.add("a"); await s.reconcile();
  await until(async () => (await s.status("a")).status === "online");
  await s.restart();
  await until(async () => (await s.status("a")).status === "online");
  // Without a thread too: it may be claiming one (CR OS-3392 round 2 #5).
  s.control.permits = true; await s.reconcile();
  expect(await s.log("a")).toContain("the service limits its runs now; disconnecting");
  s.control.permits = false;
  await s.restart();
  await until(async () => (await s.status("a")).status === "online");
  s.send("a", "a1", "a2"); await s.runs("a1", "a2");
  s.control.permits = true; await s.reconcile();
  s.send("a", "a3"); s.send("b", "b1");
  s.finish("a1"); s.finish("a2");
  await s.runs("b1");
  s.finish("b1"); await s.runs("a3");
  s.registered.delete("a"); s.send("a", "a4"); await s.reconcile();
  s.finish("a3");
  await until(async () => !s.live.has("a"));
  expect([s.running(), s.interrupted]).toEqual([[], []]);
});

// Closest is the one above, whose service starts to limit the runs.
it("a worker that waits for runs is replaced once the service no longer limits them, whatever else changed (CR OS-3156 #1)", async () => {
  const numbers: Record<string, number> = {};
  const s = await limitedService(["a"], 1, numbers);
  s.always.add("a"); await s.reconcile();
  await until(async () => (await s.status("a")).status === "online");
  s.send("a", "a1", "a2"); await s.runs("a1");
  s.control.permits = false; numbers.a = 5; await s.reconcile();
  await s.runs("a1");
  s.finish("a1");
  await s.runs("a2");
  expect([s.started, s.interrupted]).toEqual([["a", "a"], []]);
});

// Closest is the one above, whose turn ends. Convoy lists no work for an always-on project (CR OS-3156 second merge #5).
it("an always-on project's worker that hangs without its connection is replaced too", async () => {
  const s = await limitedService(["a"], 1);
  s.always.add("a"); await s.reconcile();
  await until(async () => (await s.status("a")).status === "online");
  s.control.stuck = "claiming";
  s.send("a", "a1", "a2"); await until(async () => s.running().length === 1);
  s.live.get("a")!.say({ event: "status", status: "retrying" });
  Object.assign(s.control, { permits: false, stuck: undefined }); await s.reconcile();
  await s.later(30_000);
  expect(s.started).toEqual(["a"]);
  await s.later(31_000); await s.later(61_000);
  await s.runs("a1", "a2");
  expect([s.started, s.interrupted]).toEqual([["a", "a"], []]);
});

// Closest is the cancel of a waiting thread, whose request no run had answered yet (CR OS-3156 second merge #9).
it("a thread canceled and replaced while its run is on the way leaves no request behind", async () => {
  const s = await limitedService(["a", "b"], 1);
  s.send("b", "b0"); await s.runs("b0"); s.send("a", "a0"); s.finish("b0"); await s.runs("a0"); s.finish("a0");
  // All before the worker reads the run it was given.
  s.send("a", "a1"); s.cancel("a", "a1"); s.live.get("a")!.withdraw(); s.send("a", "a2");
  await s.runs("a2");
  s.send("b", "b1"); await until(async () => (await s.status("b")).queued === true);
  s.finish("a2"); await s.runs("b1");
  expect((await s.status("a")).queued).toBeUndefined();
});

// Closest is the first, where both can always start.
it.each([["its folder moved", "folder"], ["its permission is gone", "access"]] as const)("only the project that can't run waits: %s (OS-3358)", async (_, problem) => {
  const s = await limitedService(["a", "b"], 1);
  const refused = new Map<string, string>();
  const refuse = (text?: string) => { const map = problem === "folder" ? s.folders : refused; if (text) map.set("a", text); else map.delete("a"); };
  s.onDemand.problem = entry => refused.get(entry.key);
  s.send("a", "a1", "a2"); await s.runs("a1");
  refuse("Its folder is missing."); await s.reconcile();
  // The turn it has ends first; the next message stays queued.
  expect(s.interrupted).toEqual([]);
  s.finish("a1");
  s.send("b", "b1"); await s.runs("b1"); s.finish("b1");
  await s.reconcile();
  expect(await s.status("a")).toMatchObject({ status: "stopped", problem, warning: "Its folder is missing." });
  expect((await s.status("a")).sleeping).toBeUndefined();
  // Without its folder the web app must not offer it.
  expect(s.onDemand.sync.mock.lastCall![0].map((entry: { key: string }) => entry.key)).toEqual(problem === "folder" ? ["b"] : ["a", "b"]);

  refuse(); await s.later(20 * 60_000);
  await s.runs("a2"); s.finish("a2");
  expect([s.answered, s.interrupted]).toEqual([["a1", "b1", "a2"], []]);
  expect(await s.status("a")).not.toHaveProperty("problem");
});

// Closest is the one above, whose project stays registered.
it("a disconnected project's worker ends its turn and leaves with nobody waiting; one that Convoy ended asks why (OS-3358)", async () => {
  const s = await limitedService(["a", "b"], 1);
  s.send("a", "a1", "a2"); await s.runs("a1");
  s.registered.delete("a"); await s.reconcile();
  s.finish("a1");
  await until(async () => !s.live.size);
  await s.reconcile();
  expect([s.started, s.answered, s.interrupted, await s.status("a")]).toEqual([["a"], ["a1"], [], undefined]);

  s.send("b", "b1"); await s.runs("b1");
  s.live.get("b")!.exit(3);
  await until(async () => (await s.status("b")).status === "blocked");
  expect(s.onDemand.recheck).toHaveBeenCalledWith(expect.objectContaining({ key: "b" }));

  // The answer never came. A setup in the web app starts the project all the same.
  s.send("b", "b2"); await s.reconcile();
  expect((await s.status("b")).status).toBe("blocked");
  await s.add("b");
  await s.runs("b2");
});
