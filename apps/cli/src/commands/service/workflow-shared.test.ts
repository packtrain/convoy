import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { ServiceResponse } from "./validators.js";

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

// Shared registrations run in the Windows service from slice 08, which checks config.toml first (OS-2986).
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); vi.clearAllMocks(); });
const online = () => spawn(process.execPath, ["-e", "console.log(JSON.stringify({v:1,event:'status',status:'online'})); process.stdin.resume(); process.stdin.on('end', () => process.exit(0));"], { stdio: "pipe" });
const profile = (path: string) => ({ name: "A", url: "https://example.convex.cloud", api_key: "k", project_id: "p", paths: [path], project_mode: "shared" as const, project_organization: "o" });
async function until(check: () => Promise<boolean>) {
  for (let n = 0; n < 150; n++) { if (await check()) return; await new Promise(r => setTimeout(r, 20)); }
  throw new Error("Condition timed out");
}

it.skipIf(process.platform === "win32")("runs a shared registration through the shared worker, never the launcher, and reaches online", async () => {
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

it.skipIf(process.platform === "win32")("reports the service's mode in status, subscribe snapshots and inspect (OS-2249)", async () => {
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

it.skipIf(process.platform === "win32")("delivers a shared registration's managed credentials in its worker frame (OS-2248)", async () => {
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

it.skipIf(process.platform === "win32")("runs shared registrations on the environment key and stops them at once when the environment is deleted (OS-2297)", async () => {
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

it.skipIf(process.platform === "win32")("restarts an idle worker on the environment key after enroll, and a busy one once it is idle (OS-2297)", async () => {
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

it.skipIf(process.platform === "win32")("keeps a busy manual-key worker running while the first enrollment awaits its heartbeat (OS-2297)", async () => {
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
