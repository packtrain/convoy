import { spawn } from "node:child_process";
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
  expect((await serviceRequest(p.socket, { op: "status" })).enrollments).toEqual(enrollments);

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
    setTimeout(() => say({ event: "thread", phase: "completed", threadId: "t1" }), 400);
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
  const onDemand = { state: () => demand.state, hasWork: () => demand.work, detected: () => demand.detection, sync: vi.fn(), onChange: undefined as (() => void) | undefined };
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
  expect(onDemand.sync).toHaveBeenLastCalledWith([expect.objectContaining({ key: "a" })]);
  expect(await status()).toMatchObject({ status: "online" });

  await serviceRequest(p.socket, { op: "reconcile", profile: "a", interrupt: true, pause: true });
  set({ state: "ready", work: true }); await reconcile();
  expect(onDemand.sync).toHaveBeenLastCalledWith([]);
  expect(await status()).toMatchObject({ status: "stopped", paused: true });

  launcher.shared.mockImplementation(() => spawn(process.execPath, ["-e", "process.exit(3)"], { stdio: "pipe" }));
  await serviceRequest(p.socket, { op: "reconcile", profile: "a", interrupt: true });
  await until(async () => (await status()).status === "blocked");
  const starts = launcher.shared.mock.calls.length;
  await reconcile();
  expect(onDemand.sync).toHaveBeenLastCalledWith([]);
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
    clearInterval(wait); say({ event: "thread", phase: "claimed", threadId: "t" }); say({ event: "thread", phase: "completed", threadId: "t" }); }, 10);`);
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
