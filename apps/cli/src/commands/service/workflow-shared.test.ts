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
 * they take one message at a time until the drain byte. A run ends when the test says so. The queues outlive a restart.
 */
async function turnService(keys: string[], concurrency?: Record<string, number>) {
  const directory = mkdtempSync(join(tmpdir(), "cv-shared-service-")); cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const p = { directory, socket: join(directory, "control.sock") };
  let sent = 0;
  const queues = new Map(keys.map(key => [key, [] as { id: string; at: number }[]]));
  const answered: string[] = [], interrupted: string[] = [], started: string[] = [], overlaps: string[] = [];
  const live = new Map<string, ReturnType<typeof worker>>();
  const always = new Set<string>();
  const onDemand = { state: (entry: { key: string }) => always.has(entry.key) ? undefined : "ready" as const, queuedAt: (entry: { key: string }) => queues.get(entry.key)![0]?.at,
    detected: () => undefined, sync: vi.fn(), problem: (_: { key: string }) => undefined as string | undefined, recheck: vi.fn(), onChange: undefined as (() => void) | undefined };
  function worker(key: string) {
    const child = Object.assign(new EventEmitter(), { pid: 2 ** 30, stdout: new EventEmitter(), stderr: { resume() {} }, exitCode: null, kill() {}, stdin: { write: () => { if (self.deaf) return; draining = true; next(); }, end: () => exit(0) } });
    let draining = false, claimed = false, run: string | undefined, streaming = false;
    const say = (value: object) => child.stdout.emit("data", Buffer.from(`${JSON.stringify({ v: 1, ...value })}\n`));
    // Still alive until the process closed, so a start before that shows up as an overlap.
    const exit = (code: number) => setTimeout(() => { if (live.get(key) !== self) return; if (run && streaming) interrupted.push(run); else if (run) queues.get(key)!.unshift({ id: run, at: 0 }); live.delete(key); child.emit("close", code); }, 5);
    function next() {
      if (run) return;
      // One claim lasts until the thread has no more messages.
      if (claimed && !self.stuck && (draining || !queues.get(key)!.length)) { claimed = false; say({ event: "thread", phase: "released", threadId: key }); }
      if (draining) { exit(control.exitCode); return; }
      if (self.stuck) return;
      run = queues.get(key)!.shift()?.id;
      if (!run) return;
      onDemand.onChange?.();
      if (!claimed) say({ event: "thread", phase: "claimed", threadId: key });
      claimed = true;
      streaming = !self.claimOnly;
      if (streaming) say({ event: "thread", phase: "streaming", threadId: key });
    }
    // `deaf`: it never acts on the drain byte. `claimOnly`: it claims a message and starts no run.
    const self = { child, next, say, exit, stuck: control.stuck, deaf: control.deaf, claimOnly: control.claimOnly, running: () => run, finish: () => { answered.push(run!); run = undefined; say({ event: "thread", phase: "completed", threadId: key }); next(); } };
    return self;
  }
  // `status`: what a new worker says instead of online. `broken`: projects whose launch throws.
  const control = { stuck: false, deaf: false, claimOnly: false, exitCode: 0, invalid: false, status: "online", broken: new Set<string>() };
  const failed: number[] = [];
  let ahead = 0;
  const now = Date.now.bind(Date), clock = vi.spyOn(Date, "now").mockImplementation(() => now() + ahead); cleanup.push(() => clock.mockRestore());
  launcher.shared.mockImplementation((entry: { key: string }) => {
    if (control.broken.has(entry.key)) { failed.push(Date.now()); throw new Error("no such file"); }
    // Not an assertion here: the service catches what its launcher throws.
    if (live.size) overlaps.push(`${entry.key} beside ${[...live.keys()]}`);
    const self = worker(entry.key); live.set(entry.key, self); started.push(entry.key);
    setImmediate(() => { self.say({ event: "status", status: control.status }); if (control.status === "online") self.next(); });
    return self.child;
  });
  const url = "https://example.convex.cloud";
  const registered = new Set(keys);
  const snapshot = () => { if (control.invalid) throw new Error("not TOML"); return sharedServiceSnapshot({ profiles: Object.fromEntries([...registered].map(key => [key, { ...profile(resolve("/code", key)), project_id: key, concurrency: concurrency?.[key] }])) }); };
  /** Projects whose folder can't be used, and why. */
  const folders = new Map<string, string>();
  const open = () => runService(p, snapshot(), undefined, 20, 35000, { snapshot, mode: "shared", onDemand, folders: () => key => folders.get(key), register: () => {}, instanceId: "svc", enrollments: () => [{ url, environmentId: "e", state: "online" }] });
  let service = await open();
  cleanup.push(async () => { await service.close(); expect(overlaps).toEqual([]); });
  const read = () => serviceRequest(p.socket, { op: "status" });
  return {
    answered, interrupted, started, failed, live, always, registered, folders, control, onDemand,
    /** Moves the clock and lets the service see it, twice: a worker that leaves needs a moment to close. */
    async later(ms: number) { ahead += ms; for (let n = 0; n < 2; n++) { const seen = serviceRequest(p.socket, { op: "reconcile" }); await (control.invalid ? expect(seen).rejects.toThrow(/Invalid configuration/) : seen); await new Promise(resolve => setTimeout(resolve, 30)); } },
    log: async (key: string) => (await serviceRequest(p.socket, { op: "logs", profile: key })).entries!.map(line => line.message),
    send(key: string, ...ids: string[]) { for (const id of ids) queues.get(key)!.push({ id, at: ++sent }); onDemand.onChange?.(); live.get(key)?.next(); },
    cancel(key: string, id: string) { queues.set(key, queues.get(key)!.filter(message => message.id !== id)); onDemand.onChange?.(); },
    running: (key: string, id: string) => until(async () => live.get(key)?.running() === id),
    reconcile: () => serviceRequest(p.socket, { op: "reconcile" }),
    add: (key: string) => serviceRequest(p.socket, { op: "project.add", registration: { key, profile: { ...profile(resolve("/code", key)), project_id: key } } }),
    pause: (key: string) => serviceRequest(p.socket, { op: "reconcile", profile: key, interrupt: true, pause: true }),
    status: async (key: string) => (await read()).profiles!.find(item => item.profile === key)!,
    activeRuns: async () => (await read()).enrollments![0].activeRuns,
    restart: async () => { await service.close(); service = await open(); },
  };
}

// Closest is onDemandService, which has one project whose worker decides by itself when a run ends.
it("two projects take turns: one worker at a time, every message answered once, none left behind (OS-3357)", async () => {
  const s = await turnService(["a", "b"], { b: 3 });
  // a2 is older than b1, and still waits for b's turn.
  s.send("a", "a1", "a2"); s.send("b", "b1");
  await s.running("a", "a1");
  await until(async () => (await s.status("b")).queued === true);
  expect(await s.status("b")).toMatchObject({ status: "stopped", sleeping: true });
  // One run at a time by default; a number the user set stays.
  expect(launcher.shared.mock.calls[0][0].config.concurrency).toBe(1);

  // Follow-ups to the running project wait behind the other one, which starts after the worker exited.
  s.send("a", "a3");
  await s.reconcile(); await s.reconcile();
  expect(s.live.get("a")!.running()).toBe("a1");
  s.live.get("a")!.finish();
  await s.running("b", "b1");
  expect(launcher.shared.mock.calls[1][0].config.concurrency).toBe(3);
  expect(await s.activeRuns()).toBe(1);
  expect((await s.status("b")).queued).toBeUndefined();
  expect((await s.status("a")).queued).toBe(true);

  // Nobody else waits: the same worker answers both and stays connected.
  s.live.get("b")!.finish();
  await s.running("a", "a2");
  s.live.get("a")!.finish();
  await s.running("a", "a3");
  s.live.get("a")!.finish();
  await s.reconcile();
  expect(s.started).toEqual(["a", "b", "a"]);
  expect(await s.status("a")).toMatchObject({ status: "online", activeRuns: 0 });

  // An idle worker leaves at once, and what arrives during that switch waits its turn.
  s.send("b", "b2"); s.send("b", "b3");
  await until(async () => (await s.status("a")).status === "stopped");
  s.send("a", "a4", "a5");
  await s.running("b", "b2");
  s.cancel("a", "a4");

  // The service restarts during a run, with work waiting for both.
  await s.restart();
  expect(s.live.size).toBeLessThanOrEqual(1);
  for (const [key, id] of [["b", "b3"], ["a", "a5"]]) { await s.running(key, id); s.live.get(key)!.finish(); }
  await s.reconcile();
  expect([s.answered, s.interrupted]).toEqual([["a1", "b1", "a2", "a3", "b3", "a5"], ["b2"]]);
});

// Closest is the one above: there no worker fails.
it("a crash lets the next project go, and a retry starts nothing once its work is gone (OS-3357)", async () => {
  const s = await turnService(["a", "b"]);
  s.send("a", "a1"); await s.running("a", "a1");
  s.send("a", "a2"); s.send("b", "b1");
  s.live.get("a")!.exit(1);
  await s.running("b", "b1");
  await until(async () => (await s.status("a")).queued === true);
  // Without work it starts counting anew, so the next message gets all its attempts (CR round 1 #13).
  s.cancel("a", "a2");
  await until(async () => (await s.status("a")).attempts === 0);
  s.send("a", "a3");
  s.live.get("b")!.finish();
  await s.running("a", "a3");
  s.live.get("a")!.exit(1);
  await new Promise(resolve => setTimeout(resolve, 200));
  await s.reconcile();
  expect(s.started).toEqual(["a", "b", "a"]);
  expect(await s.status("a")).toMatchObject({ status: "stopped", sleeping: true });
  // Told to leave when it crashed the first time, which shortens no wait (CR round 1 #6).
  expect((await s.log("a")).filter(line => line.startsWith("retry in"))).toEqual(["retry in 20ms", "retry in 20ms"]);
});

// Closest is the first: there every worker starts a run as soon as it is online.
it.each(["online", "connecting", "retrying"])("a worker that stays %s and starts none of its work gives way after a minute (OS-3357)", async (status) => {
  const s = await turnService(["a", "b"]);
  Object.assign(s.control, { stuck: true, status });
  s.send("a", "a1"); s.send("b", "b1");
  await until(async () => (await s.status("a")).status === status);
  await s.reconcile();
  if (status === "online") {
    // Short memory would hold the next project back too.
    s.live.get("a")!.say({ event: "memory", pressure: "critical" });
    await s.later(61_000);
    expect([...s.live.keys()]).toEqual(["a"]);
    s.live.get("a")!.say({ event: "memory", pressure: null });
    await s.reconcile();
  }
  await s.later(50_000);
  expect([...s.live.keys()]).toEqual(["a"]);
  Object.assign(s.control, { stuck: false, status: "online" });
  await s.later(11_000);
  await s.running("b", "b1");
  s.live.get("b")!.finish();
  await s.later(61_000);
  await s.running("a", "a1");
});

// Closest is the one above, whose worker obeys the drain byte. A lost connection can keep one from it.
it.each(["claim", "preparation", "release"])("a worker that hangs in the %s of a run is ended after another minute, and its message is not lost (CR round 2 #1)", async (step) => {
  const s = await turnService(["a", "b"]);
  Object.assign(s.control, { deaf: true, stuck: step === "claim", claimOnly: step === "preparation" });
  s.send("a", "a1"); await until(async () => (await s.status("a")).status === "online");
  if (step === "release") { await s.running("a", "a1"); s.live.get("a")!.stuck = true; s.live.get("a")!.finish(); }
  s.live.get("a")!.say({ event: "status", status: "retrying" });
  s.send("b", "b1");
  Object.assign(s.control, { deaf: false, stuck: false, claimOnly: false });
  await s.later(61_000);
  expect([...s.live.keys()]).toEqual(["a"]);
  expect((await s.log("a")).at(-1)).toMatch(/disconnecting/);
  await s.later(61_000);
  await s.running("b", "b1");
  s.live.get("b")!.finish();
  await s.later(61_000);
  if (step !== "release") { await s.running("a", "a1"); s.live.get("a")!.finish(); }
  expect([s.answered.sort(), s.interrupted]).toEqual([["a1", "b1"], []]);
});

// Closest is the one above, whose worker claims once and is not online.
it("an online worker that hangs before the next run of a thread it still holds is ended too (CR round 3 #4)", async () => {
  const s = await turnService(["a", "b"]);
  s.send("a", "a1", "a2"); await s.running("a", "a1");
  Object.assign(s.live.get("a")!, { deaf: true, claimOnly: true });
  s.live.get("a")!.finish(); await s.running("a", "a2");
  s.send("b", "b1"); await s.reconcile();
  expect((await s.log("a")).at(-1)).toMatch(/disconnecting/);
  expect(await s.activeRuns()).toBe(1);
  await s.later(61_000);
  await s.running("b", "b1");
  s.live.get("b")!.finish();
  await s.running("a", "a2");
  expect(s.interrupted).toEqual([]);
});

// Closest is the one above, whose worker exits when its input closes.
it("a worker that could not be signaled keeps the slot until it closed (CR round 3 #2)", async () => {
  const s = await turnService(["a", "b"]);
  Object.assign(s.control, { deaf: true, claimOnly: true });
  s.send("a", "a1"); await s.running("a", "a1");
  Object.assign(s.control, { deaf: false, claimOnly: false });
  const { child, exit } = s.live.get("a")!;
  child.stdin.end = (() => { for (let n = 0; n < 2; n++) child.emit("error", new Error("kill EPERM")); }) as never;
  s.send("b", "b1");
  await s.later(61_000); await s.later(61_000); await s.later(61_000);
  expect([[...s.live.keys()], (await s.status("b")).queued]).toEqual([["a"], true]);
  expect(await s.log("a")).toContain("could not signal the worker");
  exit(0);
  await s.running("b", "b1");
});

// Closest is "a run that started is never ended", with one run. 50 is the highest concurrency.
it("the last of 50 runs keeps the slot until it ends (CR round 3 #1)", async () => {
  const s = await turnService(["a", "b"], { a: 50 });
  s.control.stuck = true;
  s.send("a", "a1"); await until(async () => (await s.status("a")).status === "online");
  const a = s.live.get("a")!, others = Array.from({ length: 49 }, (_, n) => `t${n}`);
  for (const threadId of others) for (const phase of ["claimed", "streaming"]) a.say({ event: "thread", phase, threadId });
  a.stuck = false; a.next(); await s.running("a", "a1");
  s.control.stuck = false;
  s.send("b", "b1"); await s.reconcile();
  for (const threadId of others) for (const phase of ["completed", "released"]) a.say({ event: "thread", phase, threadId });
  for (let n = 0; n < 3; n++) await s.later(61_000);
  expect([...s.live.keys()]).toEqual(["a"]);
  a.finish();
  await s.running("b", "b1");
  expect(s.interrupted).toEqual([]);
});

// Closest is the first case above, which has nothing to lose.
it("a run that started is never ended for another project, however long its connection is gone (CR round 2 #1)", async () => {
  const s = await turnService(["a", "b"]);
  s.send("a", "a1"); await s.running("a", "a1");
  s.send("b", "b1"); await s.reconcile();
  s.live.get("a")!.say({ event: "status", status: "retrying" });
  for (let n = 0; n < 5; n++) await s.later(61_000);
  s.live.get("a")!.finish();
  await s.running("b", "b1");
  expect(s.interrupted).toEqual([]);
});

// Closest is "gives way after a minute", where the worker leaves cleanly.
it("a worker that crashes while it gives way counts as one failed start (CR round 2 #4)", async () => {
  const s = await turnService(["a", "b"]);
  Object.assign(s.control, { stuck: true, exitCode: 1 });
  s.send("a", "a1"); await until(async () => (await s.status("a")).status === "online");
  s.control.stuck = false;
  s.send("b", "b1");
  await s.later(61_000);
  await s.running("b", "b1");
  await s.later(61_000);
  expect((await s.log("b")).at(-1)).toMatch(/another project is waiting/);
});

// Closest is "gives way after a minute", whose configuration stays valid.
it("turns go on while config.toml is broken (CR round 2 #5)", async () => {
  const s = await turnService(["a", "b"]);
  s.control.stuck = true;
  s.send("a", "a1"); await until(async () => (await s.status("a")).status === "online");
  s.control.stuck = false;
  s.send("b", "b1"); await s.reconcile();
  s.control.invalid = true;
  await s.later(61_000);
  await s.running("b", "b1");
});

// Closest is the one above, where the worker never had a turn. This one was awake for a precheck.
it("the minute counts from when its work began to wait, not from when it came online (CR round 1 #7)", async () => {
  const s = await turnService(["a", "b"]);
  s.control.stuck = true;
  s.send("a", "check");
  await until(async () => (await s.status("a")).status === "online");
  // It took the check, which is no thread run.
  s.cancel("a", "check"); await s.reconcile();
  await s.later(5 * 60_000);
  s.send("a", "a1"); s.send("b", "b1");
  await s.reconcile();
  s.live.get("a")!.stuck = false; s.live.get("a")!.next();
  await s.running("a", "a1");
  expect(s.started).toEqual(["a"]);
});

// Closest is "a launch that throws waits a minute", which has no other project to disturb.
it("a project that cannot start interrupts another one ever less often, and still gets a free slot (CR round 1 #3)", async () => {
  const s = await turnService(["a", "b"]);
  s.control.broken.add("b");
  s.send("a", "a1"); await s.running("a", "a1");
  s.send("b", "b1");
  for (let n = 2; n < 11; n++) { s.send("a", `a${n}`); await s.later(61_000); s.live.get("a")?.finish(); await s.running("a", `a${n}`); }
  // One minute, then 2, then 4: not after each of a's nine runs.
  expect(s.failed.slice(1).map((at, n) => Math.round((at - s.failed[n]) / 61_000))).toEqual([1, 2, 4]);

  // Its next interruption is 8 minutes away. A slot that comes free after one is its own.
  s.control.broken.clear();
  s.send("a", "a11"); await s.later(61_000);
  expect((await s.log("a")).at(-1)).not.toMatch(/disconnecting/);
  await s.pause("a");
  await s.running("b", "b1");
});

// Closest is "a worker that registered under a removed alias": its project keeps another name.
it("a worker whose registration was removed by hand leaves when another project waits (CR round 1 #4)", async () => {
  const s = await turnService(["a", "b"]);
  s.send("a", "a1"); await s.running("a", "a1");
  s.registered.delete("a"); s.onDemand.state = entry => s.registered.has(entry.key) ? "ready" : "publishing" as never;
  await s.reconcile();
  s.live.get("a")!.finish();
  s.send("b", "b1");
  await s.running("b", "b1");
});

// Closest is the first, where two projects can't show an order.
it("of several waiting projects the one that ran longest ago goes first, then the one with the oldest message; a pause frees the slot (OS-3357)", async () => {
  const s = await turnService(["a", "b", "c"]);
  s.send("c", "c1"); await s.running("c", "c1");
  s.send("b", "b1", "b2"); s.send("a", "a1"); s.send("c", "c2");
  for (const [key, id] of [["c", "c1"], ["b", "b1"], ["a", "a1"], ["c", "c2"]]) { await s.running(key, id); if (id !== "c2") s.live.get(key)!.finish(); }
  await s.pause("c");
  await s.running("b", "b2");
  expect(s.started).toEqual(["c", "b", "a", "c", "b"]);
});

// Closest is "a paused or taken-over project": its one project never shares the slot.
it("an always-on worker finishes before the first project that shares the slot starts (OS-3357)", async () => {
  const s = await turnService(["a", "b"]);
  s.send("a", "a1"); await s.running("a", "a1");
  s.live.get("a")!.finish(); s.always.add("a"); await s.reconcile();
  await until(async () => (await s.status("a")).status === "online" && s.started.length === 2);
  s.send("a", "a2"); await s.running("a", "a2");
  s.always.delete("a"); s.send("b", "b1"); await s.reconcile();
  expect(s.started).toEqual(["a", "a"]);
  s.live.get("a")!.finish();
  await s.running("b", "b1");
  expect(s.answered).toEqual(["a1", "a2"]);
});

// Closest is "two projects take turns", where both can always start.
it.each([["its folder moved", "folder"], ["its permission is gone", "access"]] as const)("only the project that can't run waits: %s (OS-3358)", async (_, problem) => {
  const s = await turnService(["a", "b"]);
  const refused = new Map<string, string>();
  const refuse = (text?: string) => { const map = problem === "folder" ? s.folders : refused; if (text) map.set("a", text); else map.delete("a"); };
  s.onDemand.problem = entry => refused.get(entry.key);
  s.send("a", "a1", "a2"); await s.running("a", "a1");
  refuse("Its folder is missing."); await s.reconcile();
  // The turn it has ends first; the next message stays queued.
  expect(s.interrupted).toEqual([]);
  s.live.get("a")!.finish();
  s.send("b", "b1"); await s.running("b", "b1"); s.live.get("b")!.finish();
  await s.reconcile();
  expect(await s.status("a")).toMatchObject({ status: "stopped", problem, warning: "Its folder is missing." });
  expect((await s.status("a")).sleeping).toBeUndefined();
  // Without its folder the web app must not offer it.
  expect(s.onDemand.sync.mock.lastCall![0].map((entry: { key: string }) => entry.key)).toEqual(problem === "folder" ? ["b"] : ["a", "b"]);

  refuse(); await s.later(20 * 60_000);
  await s.running("a", "a2"); s.live.get("a")!.finish();
  expect([s.answered, s.interrupted]).toEqual([["a1", "b1", "a2"], []]);
  expect(await s.status("a")).not.toHaveProperty("problem");
});

// Closest is "a worker whose registration was removed by hand", which another project's work made leave.
it("a disconnected project's worker ends its turn and leaves with nobody waiting; one that Convoy ended asks why (OS-3358)", async () => {
  const s = await turnService(["a", "b"]);
  s.send("a", "a1", "a2"); await s.running("a", "a1");
  s.registered.delete("a"); await s.reconcile();
  s.live.get("a")!.finish();
  await until(async () => !s.live.size);
  await s.reconcile();
  expect([s.started, s.answered, s.interrupted, await s.status("a")]).toEqual([["a"], ["a1"], [], undefined]);

  s.send("b", "b1"); await s.running("b", "b1");
  s.live.get("b")!.exit(3);
  await until(async () => (await s.status("b")).status === "blocked");
  expect(s.onDemand.recheck).toHaveBeenCalledWith(expect.objectContaining({ key: "b" }));

  // The answer never came. A setup in the web app starts the project all the same.
  s.send("b", "b2"); await s.reconcile();
  expect((await s.status("b")).status).toBe("blocked");
  await s.add("b");
  await s.running("b", "b2");
});
