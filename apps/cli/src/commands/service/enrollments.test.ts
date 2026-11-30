import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { EnrollmentMonitor, SetupRequestWatcher, runSetupRequest, setupRoot, type HeartbeatSend, type PendingSetup } from "./enrollments.js";
import { readLocalEnvironment, saveLocalEnvironment, updateEnrollment } from "../environment/paths.js";

const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });
const URL_A = "https://a.convex.cloud", URL_B = "https://b.convex.cloud";
function enrolledHome() {
  const home = mkdtempSync(join(tmpdir(), "cv-enrollments-")); homes.push(home);
  updateEnrollment(home, "shared", URL_A, () => ({ url: URL_A, environmentId: "env-a", apiKey: "key-a" }));
  updateEnrollment(home, "shared", URL_B, () => ({ url: URL_B, environmentId: "env-b", apiKey: "key-b" }));
  return home;
}

it("keeps one private enrollment per backend and the record's mode", () => {
  const home = mkdtempSync(join(tmpdir(), "cv-enrollments-")); homes.push(home);
  saveLocalEnvironment(home, { schema: 1, mode: "shared" });
  updateEnrollment(home, "isolated", URL_A, () => ({ url: URL_A, environmentId: "env-a", apiKey: "key-a" }));
  updateEnrollment(home, "isolated", URL_B, () => ({ url: URL_B, environmentId: "env-b", apiKey: "key-b" }));
  updateEnrollment(home, "isolated", URL_A, () => ({ url: URL_A, environmentId: "env-a", apiKey: "key-a2" }));
  const record = readLocalEnvironment(home)!;
  expect(record.mode).toBe("shared");
  expect(record.enrollments?.map(item => [item.url, item.apiKey])).toEqual([[URL_A, "key-a2"], [URL_B, "key-b"]]);
  expect(statSync(join(home, ".convoy/environment.json")).mode & 0o777).toBe(0o600);
});

const instancesFile = (home: string) => join(home, "instances.json");

it("withholds a backend's key until its first heartbeat is accepted, then maps keys per backend", async () => {
  const home = enrolledHome();
  let accept!: () => void;
  const accepted = new Promise<void>(resolve => { accept = resolve; });
  const send = vi.fn(async (_url: string, apiKey: string) => {
    if (apiKey === "key-a") await accepted;
    return { status: "ok" as const, environmentId: "env", name: apiKey === "key-a" ? "Laptop" : "Box" };
  });
  const monitor = new EnrollmentMonitor(home, send, instancesFile(home));
  expect(monitor.keys()).toEqual(new Map([[URL_A, null], [URL_B, null]]));
  expect(monitor.revoked(URL_A)).toBe(false);
  const beat = monitor.beat();
  // A stalled backend does not hold up another one's heartbeat.
  await vi.waitFor(() => expect(monitor.keys().get(URL_B)).toBe("key-b"));
  expect(monitor.keys().get(URL_A)).toBeNull();
  accept();
  await beat;
  expect(send).toHaveBeenCalledWith(URL_A, "key-a", { instanceId: monitor.instanceId });
  expect(monitor.keys()).toEqual(new Map([[URL_A, "key-a"], [URL_B, "key-b"]]));
  expect(monitor.status()).toEqual([
    { url: URL_A, environmentId: "env-a", state: "online", name: "Laptop" },
    { url: URL_B, environmentId: "env-b", state: "online", name: "Box" },
  ]);
});

it("names the accepted service to the next one without writing the identity file", async () => {
  const home = enrolledHome();
  const before = readFileSync(join(home, ".convoy/environment.json"), "utf8");
  const send = vi.fn(async (..._: Parameters<HeartbeatSend>): ReturnType<HeartbeatSend> => ({ status: "ok", environmentId: "env", name: "Box" }));
  const monitor = new EnrollmentMonitor(home, send, instancesFile(home));
  await monitor.beat();
  const next = new EnrollmentMonitor(home, send, instancesFile(home));
  await next.beat();
  expect(send).toHaveBeenLastCalledWith(expect.any(String), "key-b", { instanceId: next.instanceId, previousInstanceId: monitor.instanceId });
  expect(readFileSync(join(home, ".convoy/environment.json"), "utf8")).toBe(before);
});

it("stops a deleted backend's registrations and a conflicted one until the other machine stops", async () => {
  const home = enrolledHome();
  const before = readFileSync(join(home, ".convoy/environment.json"), "utf8");
  let conflict = true;
  const send = vi.fn(async (_url: string, apiKey: string): ReturnType<HeartbeatSend> => apiKey === "key-a"
    ? { status: "unauthorized" }
    : conflict ? { status: "conflict", hostname: "clone" } : { status: "ok", environmentId: "env-b", name: "Box" });
  const monitor = new EnrollmentMonitor(home, send, instancesFile(home));
  await monitor.beat();
  expect(monitor.keys()).toEqual(new Map([[URL_A, null], [URL_B, null]]));
  expect(monitor.status()).toEqual([
    { url: URL_A, environmentId: "env-a", state: "deleted" },
    { url: URL_B, environmentId: "env-b", state: "conflict", hostname: "clone" },
  ]);
  expect([monitor.revoked(URL_A), monitor.revoked(URL_B)]).toEqual([true, true]);
  expect(readFileSync(join(home, ".convoy/environment.json"), "utf8")).toBe(before);

  conflict = false;
  send.mockClear();
  await monitor.beat();
  // The deleted key is not retried; enrolling again brings a new one.
  expect(send).toHaveBeenCalledTimes(1);
  expect(monitor.keys().get(URL_B)).toBe("key-b");
  updateEnrollment(home, "shared", URL_A, () => ({ url: URL_A, environmentId: "env-a2", apiKey: "key-new" }));
  send.mockResolvedValue({ status: "ok", environmentId: "env-a2", name: "Box" });
  await monitor.beat();
  expect(monitor.keys().get(URL_A)).toBe("key-new");
});

const pending = (id: string) => ({ _id: id, projectId: "p1", profileKey: "os", folder: "~/convoy/os", source: "empty" as const }) as unknown as PendingSetup;

it("holds one setup subscription per accepted enrollment and runs each request once, again only after it failed", async () => {
  const listeners = new Map<string, (requests: PendingSetup[]) => void>();
  const closed: string[] = [];
  const subscribe = vi.fn((_url: string, apiKey: string, onUpdate: (requests: PendingSetup[]) => void) => {
    listeners.set(apiKey, onUpdate);
    return () => closed.push(apiKey);
  });
  const outcomes = [false, true];
  const run = vi.fn(async () => outcomes.shift()!);
  const watcher = new SetupRequestWatcher(run, subscribe, () => {});

  watcher.sync([{ url: URL_A, apiKey: "key-a" }]);
  watcher.sync([{ url: URL_A, apiKey: "key-a" }]);
  expect(subscribe).toHaveBeenCalledTimes(1);

  listeners.get("key-a")!([pending("r1")]);
  listeners.get("key-a")!([pending("r1")]);
  await watcher.idle();
  expect(run).toHaveBeenCalledTimes(1);
  // It failed, so Retry setting it pending again runs it again; a registered one never re-runs.
  listeners.get("key-a")!([pending("r1")]);
  await watcher.idle();
  listeners.get("key-a")!([pending("r1")]);
  await watcher.idle();
  expect(run).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenLastCalledWith(URL_A, "key-a", pending("r1"));

  watcher.sync([]);
  expect(closed).toEqual(["key-a"]);
});

it("a setup runs the shared project add with the request's values, ~ expanded to the home folder", async () => {
  const add = vi.fn(async () => {});
  expect(await runSetupRequest(URL_A, "key-a", pending("r1"), { add, report: vi.fn(), root: "/home/me" })).toBe(true);
  expect(add).toHaveBeenCalledWith("/home/me/convoy/os", expect.objectContaining({ url: URL_A, apiKey: "key-a", project: "p1", profileKey: "os", nonInteractive: true, mode: "shared" }), expect.anything());
  expect(add.mock.calls[0]).not.toHaveProperty("1.clone");

  // Clone from URL (OS-2299): the same path, cloning into the folder.
  const clone = { ...pending("r2"), source: "clone", cloneUrl: "https://github.com/acme/os.git" } as unknown as PendingSetup;
  expect(await runSetupRequest(URL_A, "key-a", clone, { add, report: vi.fn(), root: "/home/me" })).toBe(true);
  expect(add).toHaveBeenLastCalledWith("/home/me/convoy/os", expect.objectContaining({ clone: "https://github.com/acme/os.git", mode: "shared" }), expect.anything());

  // Isolated (OS-2668): no folder; the key names it under the launcher's workspace root, never reused.
  const isolated = { _id: "r3", projectId: "p1", profileKey: "os", source: "empty" } as unknown as PendingSetup;
  expect(await runSetupRequest(URL_A, "key-a", isolated, { add, report: vi.fn(), mode: "isolated", profiles: () => ({}) })).toBe(true);
  expect(add).toHaveBeenLastCalledWith("os", expect.objectContaining({ apiKey: "key-a", profileKey: "os", mode: "isolated" }), expect.anything());
  expect(add.mock.lastCall).not.toHaveProperty("1.reuse");
});

it("an isolated setup of a project registered here by hand fails with what to do, before project add (CR round 1 #4, round 2 #1)", async () => {
  const add = vi.fn(async () => {});
  const report = vi.fn(async () => {});
  const isolated = { _id: "r3", projectId: "p1", profileKey: "os", source: "empty" } as unknown as PendingSetup;
  const handAdded = { mine: { name: "OS", url: URL_A, api_key: "worker", project_id: "p1", paths: ["/srv/projects/mine"], project_isolation: { identity: "a".repeat(64), organization_id: "o" } } };
  expect(await runSetupRequest(URL_A, "key-a", isolated, { add, report, mode: "isolated", profiles: () => handAdded })).toBe(false);
  expect(add).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledWith(URL_A, "key-a", "r3", "This project is already registered on this machine as mine. Keep using that profile; setting it up again from the web isn't supported yet, so discard this setup.");
  // The same key is a restarted service finishing its own setup: project add reuses it.
  expect(await runSetupRequest(URL_A, "key-a", { ...isolated, profileKey: "mine" } as PendingSetup, { add, report, mode: "isolated", profiles: () => handAdded })).toBe(true);

  // A folder-less request on a shared machine names the mode mismatch (CR round 1 #9).
  expect(await runSetupRequest(URL_A, "key-a", isolated, { add, report, mode: "shared", profiles: () => ({}) })).toBe(false);
  expect(report).toHaveBeenLastCalledWith(URL_A, "key-a", "r3", expect.stringContaining("this environment is shared"));
});

function fakeSubscriptions() {
  const listeners = new Map<string, { onUpdate: (requests: PendingSetup[]) => void; onError: (error: Error) => void }>();
  const closed: string[] = [];
  const subscribe = vi.fn((_url: string, apiKey: string, onUpdate: (requests: PendingSetup[]) => void, onError: (error: Error) => void) => {
    listeners.set(apiKey, { onUpdate, onError });
    return () => closed.push(apiKey);
  });
  return { listeners, closed, subscribe };
}

it("a failing setup subscription is dropped and opened again at the next sync, without taking the service down (CR #1)", () => {
  const { listeners, closed, subscribe } = fakeSubscriptions();
  const watcher = new SetupRequestWatcher(vi.fn(async () => true), subscribe, () => {});
  watcher.sync([{ url: URL_A, apiKey: "key-a" }]);
  listeners.get("key-a")!.onError(new Error("Could not find public function"));
  expect(closed).toEqual(["key-a"]);
  watcher.sync([{ url: URL_A, apiKey: "key-a" }]);
  expect(subscribe).toHaveBeenCalledTimes(2);
});

it("Cancel or a removed enrollment skips a request still queued behind another (CR #3)", async () => {
  const { listeners, subscribe } = fakeSubscriptions();
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const ran: string[] = [];
  const run = vi.fn(async (_url: string, _key: string, request: PendingSetup) => { ran.push(request._id); if (request._id === "r1") await blocked; return true; });
  const watcher = new SetupRequestWatcher(run, subscribe, () => {});
  watcher.sync([{ url: URL_A, apiKey: "key-a" }]);
  listeners.get("key-a")!.onUpdate([pending("r1"), pending("r2")]);
  await vi.waitFor(() => expect(ran).toEqual(["r1"]));
  listeners.get("key-a")!.onUpdate([pending("r1")]);
  release();
  await watcher.idle();
  expect(ran).toEqual(["r1"]);
});

it("a setup whose failure could not be reported runs again at the next sync (CR #4)", async () => {
  const { listeners, subscribe } = fakeSubscriptions();
  const run = vi.fn(async () => false);
  const watcher = new SetupRequestWatcher(run, subscribe, () => {});
  watcher.sync([{ url: URL_A, apiKey: "key-a" }]);
  listeners.get("key-a")!.onUpdate([pending("r1")]);
  await watcher.idle();
  watcher.sync([{ url: URL_A, apiKey: "key-a" }]);
  await watcher.idle();
  expect(run).toHaveBeenCalledTimes(2);
});

it("a failed setup is reported with its message; a source this CLI does not know fails without touching the disk (CR #8)", async () => {
  const report = vi.fn(async () => {});
  const add = vi.fn(async () => { throw new Error("Profile already exists."); });
  expect(await runSetupRequest(URL_A, "key-a", pending("r1"), { add, report, root: "/home/me" })).toBe(false);
  expect(report).toHaveBeenCalledWith(URL_A, "key-a", "r1", "Profile already exists.");

  const future = { ...pending("r2"), source: "mirror" } as unknown as PendingSetup;
  expect(await runSetupRequest(URL_A, "key-a", future, { add, report, root: "/home/me" })).toBe(false);
  expect(add).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenLastCalledWith(URL_A, "key-a", "r2", expect.stringContaining("Update the CLI"));
});

it("~/ resolves to the home folder, or to /workspace in a shared managed Docker environment (CR #7)", () => {
  expect(setupRoot(undefined, "/home/me")).toBe("/home/me");
  expect(setupRoot(["/projects"], "/home/me")).toBe("/workspace");
});
