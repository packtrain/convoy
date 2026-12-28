import { ConvexError } from "convex/values";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { stubPlatform } from "../../__tests__/test-helpers.js";
import { EnrollmentMonitor, SetupRequestWatcher, applyWorkerKey, managedTarget, renewWorkerKey, runSetupRequest, setupRoot, subscribeEnrollment, type HeartbeatSend, type PendingSetup } from "./enrollments.js";
import { desktopProfileKey, folderIdentity, readLocalEnvironment, saveLocalEnvironment, updateEnrollment } from "../environment/paths.js";
import { projectIdentity } from "../project/validators.js";
import type { FailedWorker } from "./validators.js";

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
  // POSIX mode bits; Windows checks the record's ACL instead (paths-windows.test.ts).
  if (process.platform !== "win32") expect(statSync(join(home, ".convoy/environment.json")).mode & 0o777).toBe(0o600);
});

const ON_WINDOWS = process.platform === "win32";
const instancesFile = (home: string) => join(home, "instances.json");

it("withholds a backend's key until its first heartbeat is accepted, then maps keys per backend", async () => {
  const home = enrolledHome();
  let accept!: () => void;
  const accepted = new Promise<void>(resolve => { accept = resolve; });
  const send = vi.fn(async (_url: string, apiKey: string) => {
    if (apiKey === "key-a") await accepted;
    return { status: "ok" as const, environmentId: "env", name: apiKey === "key-a" ? "Laptop" : "Box", apiKeyId: `id-${apiKey}` };
  });
  const monitor = new EnrollmentMonitor(home, send, instancesFile(home));
  expect(monitor.keys()).toEqual(new Map([[URL_A, null], [URL_B, null]]));
  expect(monitor.current(URL_A)).toBeUndefined();
  expect(monitor.revoked(URL_A)).toBe(false);
  const beat = monitor.beat();
  // A stalled backend does not hold up another one's heartbeat.
  await vi.waitFor(() => expect(monitor.keys().get(URL_B)).toBe("key-b"));
  expect(monitor.keys().get(URL_A)).toBeNull();
  accept();
  await beat;
  expect(send).toHaveBeenCalledWith(URL_A, "key-a", { instanceId: monitor.instanceId });
  expect(monitor.keys()).toEqual(new Map([[URL_A, "key-a"], [URL_B, "key-b"]]));
  expect(monitor.current(`${URL_A}/`)).toEqual({ apiKey: "key-a", keyId: "id-key-a" });
  expect(monitor.status()).toEqual([
    { url: URL_A, environmentId: "env-a", state: "online", name: "Laptop" },
    { url: URL_B, environmentId: "env-b", state: "online", name: "Box" },
  ]);
});

// Closest is the per-backend key test above; it answers once, and load depends on the previous answer (OS-2672).
it("sends load only to a backend that takes it, each its own projects, and never fails a heartbeat over it", async () => {
  const home = enrolledHome();
  const sent: Array<[string, unknown]> = [];
  let failing = false;
  const send: HeartbeatSend = async (url, apiKey, args) => {
    sent.push([apiKey, args.load]);
    if (failing) throw new Error("ArgumentValidationError");
    return { status: "ok" as const, environmentId: "env", name: "Box", apiKeyId: `id-${apiKey}`, ...(url === URL_A ? { acceptsLoad: true } : {}) };
  };
  const monitor = new EnrollmentMonitor(home, send, instancesFile(home));
  const report = (projectId: string) => ({ environment: {}, hostKind: "machine" as const, projects: [{ projectId, memoryBytes: 1 }] });
  const sampleLoad = vi.fn<NonNullable<EnrollmentMonitor["sampleLoad"]>>(async () => url => report(url));
  monitor.sampleLoad = sampleLoad;
  const round = async () => { sent.length = 0; await monitor.beat(); return Object.fromEntries(sent); };

  expect(await round()).toEqual({ "key-a": undefined, "key-b": undefined });
  // The first round measures too, so the second has CPU; the older backend never sees the argument.
  expect(sampleLoad).toHaveBeenCalledTimes(1);
  expect(await round()).toEqual({ "key-a": report(URL_A), "key-b": undefined });
  sampleLoad.mockResolvedValueOnce(undefined);
  expect(await round()).toEqual({ "key-a": undefined, "key-b": undefined });

  // Rolled back under the running service: one lost heartbeat, then none.
  failing = true; await round();
  failing = false;
  expect(await round()).toEqual({ "key-a": undefined, "key-b": undefined });
  expect(await round()).toEqual({ "key-a": report(URL_A), "key-b": undefined });
});

// OS-2782 CR1 #5: an unsafe record must not read as "not enrolled", which would move registrations to their own keys.
it.skipIf(process.platform === "win32")("refuses keys for an unreadable record, so reconcile keeps its workers and logs why", async () => {
  const home = enrolledHome();
  const monitor = new EnrollmentMonitor(home, vi.fn(async () => ({ status: "ok" as const, environmentId: "env", name: "Laptop" })), instancesFile(home));
  chmodSync(join(home, ".convoy", "environment.json"), 0o644);
  expect(() => monitor.keys()).toThrow("Unsafe environment record");
  chmodSync(join(home, ".convoy", "environment.json"), 0o600);
  expect(monitor.keys().size).toBe(2);
});

// OS-2782 CR3 #4: a deletion the heartbeat confirmed stays known while the record can't be read.
it.skipIf(process.platform === "win32")("keeps a confirmed revocation when the record becomes unreadable", async () => {
  const home = enrolledHome();
  const monitor = new EnrollmentMonitor(home, vi.fn(async (_url: string, apiKey: string) => apiKey === "key-b"
    ? { status: "unauthorized" as const } : { status: "ok" as const, environmentId: "env", name: "Laptop" }), instancesFile(home));
  await monitor.beat();
  expect([monitor.revoked(URL_A), monitor.revoked(URL_B)]).toEqual([false, true]);
  chmodSync(join(home, ".convoy", "environment.json"), 0o644);
  expect([monitor.revoked(URL_A), monitor.revoked(URL_B)]).toEqual([false, true]);
});

// Closest is the test above, whose monitor is never stopped.
it("a heartbeat that ends after the monitor stopped opens nothing (CR round 2 #4)", async () => {
  const home = enrolledHome();
  let answer!: () => void;
  const answered = new Promise<void>(resolve => { answer = resolve; });
  const monitor = new EnrollmentMonitor(home, async () => { await answered; return { status: "ok" as const, environmentId: "env", name: "Box", apiKeyId: "id" }; }, instancesFile(home));
  const onBeat = monitor.onBeat = vi.fn();
  const beat = monitor.beat();
  monitor.stop();
  answer(); await beat;
  expect(onBeat).not.toHaveBeenCalled();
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
  expect(run).toHaveBeenLastCalledWith(URL_A, "key-a", pending("r1"), "user");

  // A team enrollment's requests run with its scope, which decides a team request (CR round 1 #4).
  watcher.sync([{ url: URL_A, apiKey: "key-a" }, { url: URL_B, apiKey: "key-t", scope: "team" }]);
  outcomes.push(true);
  listeners.get("key-t")!([pending("r9")]);
  await watcher.idle();
  expect(run).toHaveBeenLastCalledWith(URL_B, "key-t", pending("r9"), "team");

  watcher.sync([]);
  expect(closed).toEqual(["key-a", "key-t"]);
});

// Closest is the watcher test above; it fakes the whole subscription, so it can't see how many connections one opens.
it("carries set-up requests and on-demand work over one connection per enrollment, and reopens a broken work feed alone (OS-3356)", () => {
  vi.useFakeTimers();
  const opened: { args: unknown; options: { onUpdate: (value: unknown) => void; onError?: (error: Error) => void }; stopped: boolean }[] = [];
  const close = vi.fn(async () => {});
  const connect = vi.fn(() => ({ close, subscribe: vi.fn((_query: unknown, args: unknown, options: never) => {
    const subscription = { args, options, stopped: false }; opened.push(subscription);
    // Convex's client throws on a second unsubscribe (CR round 2 #3).
    return () => { if (subscription.stopped) throw new Error("numSubscribers"); subscription.stopped = true; };
  }) }));
  const onSetups = vi.fn(), onError = vi.fn(), onWork = vi.fn(), onWorkError = vi.fn();
  const stop = subscribeEnrollment({ instanceId: "svc", onUpdate: onWork, onError: onWorkError }, connect as never)(`${URL_A}/`, "key-a", onSetups, onError);
  expect(connect).toHaveBeenCalledTimes(1);
  expect(opened.map(item => item.args)).toEqual([{}, { instanceId: "svc" }]);
  opened[0].options.onUpdate([pending("r1")]);
  opened[1].options.onUpdate([{ profileId: "p", queuedAt: 1 }]);
  expect(onSetups).toHaveBeenCalledWith([pending("r1")]);
  expect(onWork).toHaveBeenCalledWith("key-a", [{ profileId: "p", queuedAt: 1 }]);
  // An older backend refuses the work feed; set-up requests keep coming.
  opened[1].options.onError!(new Error("Could not find public function"));
  expect(onError).not.toHaveBeenCalled();
  expect(onWorkError).toHaveBeenCalledWith("key-a", expect.any(Error));
  expect(opened.map(item => item.stopped)).toEqual([false, true]);
  vi.advanceTimersByTime(60_000);
  expect(opened).toHaveLength(3);
  opened[2].options.onUpdate([]);
  expect(onWork).toHaveBeenLastCalledWith("key-a", []);
  // The watcher closes the connection when set-up requests fail, and the work feed goes with it (OS-3357 round 1 #17).
  opened[0].options.onError!(new Error("setup"));
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onWorkError).toHaveBeenCalledTimes(2);
  opened[2].options.onError!(new Error("boom"));
  stop();
  vi.advanceTimersByTime(60_000);
  expect(opened.map(item => item.stopped)).toEqual([true, true, true]);
  vi.useRealTimers();
  expect(close).toHaveBeenCalledTimes(1);
});

// OS-2782 CR1 #10: on Windows a leading / means the drive root, where other accounts may create folders.
it("refuses a Windows setup folder outside the profile before adding anything", async () => {
  stubPlatform("win32");
  const add = vi.fn(async () => {}), report = vi.fn(async () => {});
  expect(await runSetupRequest(URL_A, "key-a", { ...pending("r1"), folder: "/code/app" }, { add, report, root: "C:\\Users\\me", mode: "shared" })).toBe(false);
  expect(add).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledWith(URL_A, "key-a", "r1", expect.stringContaining("start with ~/"));
  // CR2 #3: the spelling isn't enough; the resolved folder must stay inside the profile.
  const root = mkdtempSync(join(tmpdir(), "cv-setup-root-"));
  try {
    // CR3 #3: and a rooted or drive-qualified suffix, which join and resolve expand differently.
    for (const folder of ["~/../outside", "~/a/../../b", "~//outside", "~/C:/outside", "~/a\\..\\..\\b"]) {
      expect(await runSetupRequest(URL_A, "key-a", { ...pending("r1"), folder }, { add, report, root, mode: "shared" })).toBe(false);
    }
    expect(add).not.toHaveBeenCalled();
    // CR4 #3: a component Convoy can't resolve proves nothing, so a dangling link or a locked folder refuses.
    symlinkSync(join(tmpdir(), "cv-gone-target"), join(root, "dangling"), "junction");
    const blocked = ["~/dangling/app"];
    if (process.getuid?.() !== 0 && !ON_WINDOWS) { mkdirSync(join(root, "locked", "inner"), { recursive: true }); chmodSync(join(root, "locked"), 0); blocked.push("~/locked/inner/app"); }
    try {
      for (const folder of blocked) expect(await runSetupRequest(URL_A, "key-a", { ...pending("r1"), folder }, { add, report, root, mode: "shared" })).toBe(false);
    } finally { if (blocked.length > 1) chmodSync(join(root, "locked"), 0o700); }
    expect(add).not.toHaveBeenCalled();
    expect(await runSetupRequest(URL_A, "key-a", { ...pending("r1"), folder: "~/convoy/os" }, { add, report, root, mode: "shared" })).toBe(true);
    expect(add).toHaveBeenLastCalledWith(join(root, "convoy", "os"), expect.anything(), expect.anything());
    // CR2 #8: isolated setups name their folder by profile key, so the rule is shared mode's.
    expect(await runSetupRequest(URL_A, "key-a", { ...pending("r2"), folder: undefined }, { add, report, root, mode: "isolated", profiles: () => ({}), launcher: async () => ({ capabilities: [] }) })).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("a setup runs the shared project add with the request's values, ~ expanded to the home folder", async () => {
  const add = vi.fn(async () => {});
  expect(await runSetupRequest(URL_A, "key-a", pending("r1"), { add, report: vi.fn(), root: "/home/me" })).toBe(true);
  expect(add).toHaveBeenCalledWith(join("/home/me", "convoy/os"), expect.objectContaining({ url: URL_A, apiKey: "key-a", project: "p1", profileKey: "os", nonInteractive: true, mode: "shared" }), expect.anything());
  expect(add.mock.calls[0]).not.toHaveProperty("1.clone");

  // Clone from URL (OS-2299): the same path, cloning into the folder.
  const clone = { ...pending("r2"), source: "clone", cloneUrl: "https://github.com/acme/os.git" } as unknown as PendingSetup;
  expect(await runSetupRequest(URL_A, "key-a", clone, { add, report: vi.fn(), root: "/home/me" })).toBe(true);
  expect(add).toHaveBeenLastCalledWith(join("/home/me", "convoy/os"), expect.objectContaining({ clone: "https://github.com/acme/os.git", mode: "shared" }), expect.anything());

  // Isolated (OS-2668): no folder; the key names it under the launcher's workspace root, never reused.
  const isolated = { _id: "r3", projectId: "p1", profileKey: "os", source: "empty" } as unknown as PendingSetup;
  expect(await runSetupRequest(URL_A, "key-a", isolated, { add, report: vi.fn(), mode: "isolated", profiles: () => ({}) })).toBe(true);
  expect(add).toHaveBeenLastCalledWith("os", expect.objectContaining({ apiKey: "key-a", profileKey: "os", mode: "isolated" }), expect.anything());
  expect(add.mock.lastCall).not.toHaveProperty("1.reuse");

  // An isolated clone (OS-2675) asks the backend for a token to a repository the project's GitHub integration links.
  const isolatedClone = { ...isolated, source: "clone", cloneUrl: "https://github.com/acme/os.git" } as unknown as PendingSetup;
  const token = vi.fn(async (): Promise<string | null> => "ghs_secret");
  const launcher = async () => ({ capabilities: ["clone-v2"] });
  expect(await runSetupRequest(URL_A, "key-a", isolatedClone, { add, report: vi.fn(), mode: "isolated", profiles: () => ({}), token, launcher })).toBe(true);
  expect(token).toHaveBeenCalledWith(URL_A, "key-a", "r3");
  expect(add).toHaveBeenLastCalledWith("os", expect.objectContaining({ clone: "https://github.com/acme/os.git", cloneToken: "ghs_secret", mode: "isolated" }), expect.anything());
  // Not linked: a public clone, with no token.
  token.mockResolvedValueOnce(null);
  expect(await runSetupRequest(URL_A, "key-a", isolatedClone, { add, report: vi.fn(), mode: "isolated", profiles: () => ({}), token, launcher })).toBe(true);
  expect(add.mock.lastCall).not.toHaveProperty("1.cloneToken");
  // A shared clone uses the account's own git login.
  expect(await runSetupRequest(URL_A, "key-a", clone, { add, report: vi.fn(), root: "/home/me", token })).toBe(true);
  expect(token).toHaveBeenCalledTimes(2);
});

// Closest test, the shared setup above, takes its folder from the request; a managed one names only the project (OS-3155).
it("a managed setup registers the folder and key this machine picked, and never runs on an isolated or team one", async () => {
  const add = vi.fn(async () => {}), report = vi.fn(async () => {});
  const managed = { _id: "r1", projectId: "p1", profileKey: "desktop", source: "managed", projectName: "Sales" } as unknown as PendingSetup;
  const target = () => ({ folder: "/home/me/Documents/Convoy/Sales", profileKey: "desktop-1" });
  expect(await runSetupRequest(URL_A, "key-a", managed, { add, report, mode: "shared", profiles: () => ({}), target })).toBe(true);
  expect(add).toHaveBeenCalledWith("/home/me/Documents/Convoy/Sales", expect.objectContaining({ project: "p1", profileKey: "desktop-1", mode: "shared" }), expect.anything());
  for (const options of [{ mode: "isolated" as const }, { mode: "shared" as const, scope: "team" as const }]) {
    expect(await runSetupRequest(URL_A, "key-a", managed, { add, report, profiles: () => ({}), target, ...options })).toBe(false);
  }
  expect(add).toHaveBeenCalledTimes(1);
  const broken = () => { throw new Error("Documents is a link."); };
  expect(await runSetupRequest(URL_A, "key-a", managed, { add, report, mode: "shared", profiles: () => ({}), target: broken })).toBe(false);
  expect(report).toHaveBeenLastCalledWith(URL_A, "key-a", "r1", "Documents is a link.");
});

it("a managed folder is the project's saved one, else a new one inside Documents/Convoy that is nobody else's", () => {
  const home = realpathSync(enrolledHome()), root = join(home, "Documents", "Convoy");
  const request = (projectId: string, projectName: string) => ({ projectId, projectName }) as unknown as PendingSetup;
  const saved = (...paths: string[]) => ({ name: "P", url: URL_A, api_key: "key-a", project_id: "p", paths, project_mode: "shared" as const, project_organization: "o" });
  const first = managedTarget("key-a", request("p1", "Sales"), {}, home);
  expect(first).toEqual({ folder: join(root, "Sales"), profileKey: desktopProfileKey(URL_A, "env-a", "p1") });
  // A setup that stopped before registering finds its empty folder again.
  expect(managedTarget("key-a", request("p1", "Sales"), {}, home)).toEqual(first);
  // Registered, the folder follows the project through a rename; another project or backend gets its own.
  const profiles = { [first.profileKey]: saved(first.folder) };
  expect(managedTarget("key-a", request("p1", "Renamed"), profiles, home)).toEqual(first);
  expect(managedTarget("key-a", request("p2", "Sales"), profiles, home).folder).toBe(join(root, "Sales-2"));
  expect(managedTarget("key-b", request("p1", "Sales"), profiles, home).profileKey).not.toBe(first.profileKey);
  // Onboarding's custom location is reused the same way.
  const custom = join(home, "Clients"); mkdirSync(custom); writeFileSync(join(custom, "brief.txt"), "x");
  expect(managedTarget("key-a", request("p1", "Sales"), { [first.profileKey]: saved(custom) }, home).folder).toBe(custom);

  // Files the user already has, and links, are never adopted.
  mkdirSync(join(root, "Taxes")); writeFileSync(join(root, "Taxes", "2026.pdf"), "x");
  symlinkSync(custom, join(root, "Linked"), "junction");
  expect(managedTarget("key-a", request("p3", "Taxes"), {}, home).folder).toBe(join(root, "Taxes-2"));
  expect(managedTarget("key-a", request("p4", "Linked"), {}, home).folder).toBe(join(root, "Linked-2"));
  for (const [name, folder] of [["../../.ssh", "-..-.ssh"], ["..", "Project"], ["a/b\\c:d", "a-b-c-d"]]) {
    expect(managedTarget("key-a", request("p5", name), {}, home).folder).toBe(join(root, folder));
  }

  // Another folder at the saved path is not the project's: renaming the old one away and making a new one keeps its files apart.
  const mapped = { [first.profileKey]: { ...saved(custom), folder_id: folderIdentity(custom) } };
  expect(managedTarget("key-a", request("p1", "Sales"), mapped, home).folder).toBe(custom);
  renameSync(custom, join(home, "Kept")); mkdirSync(custom);
  expect(() => managedTarget("key-a", request("p1", "Sales"), mapped, home)).toThrow(/another folder/);
  rmSync(custom, { recursive: true }); renameSync(join(home, "Kept"), custom);
  expect(managedTarget("key-a", request("p1", "Sales"), mapped, home).folder).toBe(custom);

  // A saved folder swapped for a link, or gone, is an error to fix, never a silent new folder.
  rmSync(first.folder, { recursive: true });
  expect(() => managedTarget("key-a", request("p1", "Sales"), profiles, home)).toThrow(/convoy project locate/);
  symlinkSync(custom, first.folder, "junction");
  expect(() => managedTarget("key-a", request("p1", "Sales"), profiles, home)).toThrow(/convoy project locate/);
  rmSync(root, { recursive: true }); symlinkSync(custom, root, "junction");
  expect(() => managedTarget("key-a", request("p6", "New"), {}, home)).toThrow(/Documents\/Convoy .* is a link/);
  expect(() => managedTarget("gone", request("p6", "New"), {}, home)).toThrow(/no longer connected/);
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

it("renews a rejected worker key only when a later environment key replaced the one that minted it (OS-2669)", async () => {
  const isolated = (api_key: string, project_id: string, environment_key_id?: string, url = URL_A) => ({ name: "P", url, api_key, project_id, paths: [`/w/${project_id}`],
    project_isolation: { identity: project_id.padEnd(64, "0"), organization_id: "o", ...(environment_key_id && { environment_key_id }) } });
  const profiles = {
    reenrolled: isolated("w-old", "p1", "env-old"), deleted: isolated("w-current", "p2", "env-new"), manual: isolated("w-manual", "p3"),
    waiting: isolated("w-b", "p5", "env-old-b", URL_B), unsaved: isolated("w-unsaved", "p6", "env-old"),
    // A team workspace left from a team enrollment never renews from a personal one (CR round 1 #3).
    space: { ...isolated("w-space", "p7", "env-team"), project_isolation: { ...isolated("w-space", "p7", "env-team").project_isolation, execution_identity: { kind: "member" as const, user_id: "alice" } } },
  };
  const mint = vi.fn(async (_url: string, _apiKey: string, projectId: string) => ({ id: `id-${projectId}`, key: `new-${projectId}`, environmentKeyId: "env-new" }));
  const save = vi.fn((identity: string) => identity.startsWith("p6") ? 0 : 2);
  // Backend B has no accepted heartbeat yet, so its current key is unknown.
  const current = (url: string) => url === URL_A ? { apiKey: "key-a", keyId: "env-new" } : undefined;
  const renew = (key: keyof typeof profiles, apiKey = profiles[key].api_key) =>
    renewWorkerKey({ key, config: { apiKey } }, current, { mint, profiles: () => profiles, save });

  expect(await renew("reenrolled")).toBe("Renewed the worker key from the current environment key: id-p1.");
  expect(mint).toHaveBeenCalledWith(URL_A, "key-a", "p1");
  // Every profile of the project's identity on that backend moves to the new key; aliases share it.
  expect(save).toHaveBeenCalledWith("p1".padEnd(64, "0"), URL_A, { apiKey: "w-old", environmentKeyId: "env-old" }, "new-p1", "env-new");
  // Deleted on purpose, a manual key, an unknown current key, or a worker already renewed: nothing is minted.
  for (const result of [await renew("deleted"), await renew("manual"), await renew("waiting"), await renew("reenrolled", "stale"), await renew("space")]) expect(result).toBeUndefined();
  expect(mint).toHaveBeenCalledTimes(1);
  await expect(renew("unsaved")).rejects.toThrow("Issued worker key id-p6 but could not save it: the registration changed or config.toml is unreadable. Delete it in Convoy API Keys.");
});

it("a renewal saves only over the key it replaced, so a registration changed during the mint keeps its own key (CR round 2 #1)", async () => {
  const identity = "a".repeat(64);
  const isolated = (api_key: string, environment_key_id?: string) => ({ name: "P", url: URL_A, api_key, project_id: "p1", paths: ["/w/p1"],
    project_isolation: { identity, organization_id: "o", ...(environment_key_id && { environment_key_id }) } });
  const profiles: Record<string, ReturnType<typeof isolated>> = { os: isolated("w-old", "env-old"), alias: isolated("w-old", "env-old") };
  let finish!: (issued: { id: string; key: string; environmentKeyId: string }) => void;
  const mint = vi.fn(() => new Promise<{ id: string; key: string; environmentKeyId: string }>(resolve => { finish = resolve; }));
  const renewal = renewWorkerKey({ key: "os", config: { apiKey: "w-old" } }, () => ({ apiKey: "key-a", keyId: "env-new" }),
    { mint, profiles: () => profiles, save: (...args) => applyWorkerKey(profiles, ...args) });
  await vi.waitFor(() => expect(mint).toHaveBeenCalled());
  // `project add` moves one alias to a manual key while the mint is in flight.
  profiles.os = isolated("manual");
  finish({ id: "id-late", key: "w-new", environmentKeyId: "env-new" });
  await renewal;
  expect(profiles.os).toEqual(isolated("manual"));
  expect(profiles.alias).toEqual(isolated("w-new", "env-new"));

  profiles.alias = isolated("manual");
  const superseded = renewWorkerKey({ key: "os", config: { apiKey: "w-old" } }, () => ({ apiKey: "key-a", keyId: "env-new" }),
    { mint, profiles: () => ({ os: isolated("w-old", "env-old") }), save: (...args) => applyWorkerKey(profiles, ...args) });
  await vi.waitFor(() => expect(mint).toHaveBeenCalledTimes(2));
  finish({ id: "id-unused", key: "w-unused", environmentKeyId: "env-new" });
  await expect(superseded).rejects.toThrow("Issued worker key id-unused but could not save it");
  expect(Object.values(profiles).map(profile => profile.api_key)).toEqual(["manual", "manual"]);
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

// Closest: the test above. Its run fails by itself; here the run registers and the worker gives up later (OS-3361).
it("a registered setup whose worker gave up is reported, and Retry runs it again (OS-3361)", async () => {
  const { listeners, subscribe } = fakeSubscriptions();
  const alice = { kind: "member" as const, userId: "alice" }, bob = { kind: "member" as const, userId: "bob" };
  const worker = (executionIdentity: typeof alice | undefined, convexUrl = URL_A) => ({
    entry: { key: "os-1", identity: "i", config: { convexUrl, apiKey: "k", projectId: "p1", executionIdentity } }, reason: "sandbox-failed" }) as unknown as FailedWorker;
  const team = (id: string) => ({ _id: id, projectId: "p1", profileKey: "os-1", source: "clone", executionIdentity: alice }) as unknown as PendingSetup;
  const run = vi.fn(async () => true);
  const report = vi.fn(async (..._args: unknown[]) => {});
  const watcher = new SetupRequestWatcher(run, subscribe, () => {}, report);
  let failed: FailedWorker[] = [];
  watcher.failedWorkers = () => failed;
  const enrollments = [{ url: URL_A, apiKey: "key-t", scope: "team" as const }];
  watcher.sync(enrollments);
  const update = (requests: PendingSetup[]) => { listeners.get("key-t")!.onUpdate(requests); return watcher.idle(); };
  await update([team("r1")]);

  // Another member's, another backend's and a personal worker are not this workspace's.
  failed = [worker(bob), worker(alice, URL_B), worker(undefined)];
  await watcher.reportFailed();
  expect(report).not.toHaveBeenCalled();

  // A report that fails is sent again at the next heartbeat round, without setting the workspace up again.
  failed = [worker(alice)];
  report.mockRejectedValueOnce(new Error("offline"));
  await watcher.reportFailed();
  watcher.sync(enrollments);
  await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(2));
  expect(report).toHaveBeenLastCalledWith(URL_A, "key-t", "r1",
    "The workspace couldn't start. The Linux sandbox did not start. Retry, or ask an organization admin to run convoy project check os-1 on the machine.", true);
  expect(run).toHaveBeenCalledTimes(1);

  await update([]);
  failed = [];
  await update([team("r1")]);
  expect(run).toHaveBeenCalledTimes(2);
  await watcher.reportFailed();
  expect(report).toHaveBeenCalledTimes(2);

  // Ready or canceled: its request is gone, so a later crash reports nothing.
  await update([]);
  failed = [worker(alice)];
  await watcher.reportFailed();
  expect(report).toHaveBeenCalledTimes(2);

  // A worker that could not even launch gave up before the setup finished.
  await update([team("r2")]);
  await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith(URL_A, "key-t", "r2", expect.stringContaining("couldn't start"), true));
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

  // Isolated (OS-2675): a token the backend can't mint fails the setup with its catalog message, not the transport frame.
  const isolatedClone = { _id: "r3", projectId: "p1", profileKey: "os", source: "clone", cloneUrl: "https://github.com/acme/os.git" } as unknown as PendingSetup;
  const launcher = async () => ({ capabilities: ["clone-v2"] });
  const refused = new ConvexError("GitHub refused Convoy access to clone this repository.");
  refused.message = "[Request ID: 1] Server Error\nUncaught ConvexError: GitHub refused Convoy access to clone this repository.";
  const token = vi.fn(async () => { throw refused; });
  expect(await runSetupRequest(URL_A, "key-a", isolatedClone, { add, report, mode: "isolated", profiles: () => ({}), token, launcher })).toBe(false);
  expect(add).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenLastCalledWith(URL_A, "key-a", "r3", "GitHub refused Convoy access to clone this repository.");
  // A launcher older than web clones would keep a failed clone pinned, so it fails before any token is minted (CR round 1 #5).
  token.mockClear();
  expect(await runSetupRequest(URL_A, "key-a", isolatedClone, { add, report, mode: "isolated", profiles: () => ({}), token, launcher: async () => ({ capabilities: [] }) })).toBe(false);
  expect(token).not.toHaveBeenCalled();
  expect(report).toHaveBeenLastCalledWith(URL_A, "key-a", "r3", expect.stringContaining("Rerun install.py with the same arguments"));
  // The launcher's refusals name what to change in the popup (launcher.py `add`; CR round 1 #7).
  for (const [refusal, message] of [
    ["Folder exists; use --reuse after preparing private ownership", "The folder os already exists in this environment's workspace. Under Advanced, choose another profile key, then retry."],
    ["Workspace or worktree path already reserved, including retained registrations", "The folder os already exists in this environment's workspace. Under Advanced, choose another profile key, then retry."],
    ["Worktree directory already exists", "The folder os already exists in this environment's workspace. Under Advanced, choose another profile key, then retry."],
    ["Project already exists with a different clone source", "This project is already cloned on this environment from another URL. Retry with that URL, or discard this setup."],
    ["This project already has a different workspace", "This project already has a folder on this environment under another profile key. Retry with that key under Advanced, or discard this setup."],
  ]) {
    add.mockRejectedValueOnce(new Error(refusal));
    expect(await runSetupRequest(URL_A, "key-a", isolatedClone, { add, report, mode: "isolated", profiles: () => ({}), token: async () => null, launcher })).toBe(false);
    expect(report).toHaveBeenLastCalledWith(URL_A, "key-a", "r3", message);
  }
});

it("~/ resolves to the home folder, or to /workspace in a shared managed Docker environment (CR #7)", () => {
  expect(setupRoot(undefined, "/home/me")).toBe("/home/me");
  expect(setupRoot(["/projects"], "/home/me")).toBe("/workspace");
});

// A team key mints no worker keys, so a leftover isolated profile is never renewed from it (CR round 1 #10).
// Team enrollments need isolation, which Windows refuses.
it.skipIf(process.platform === "win32")("offers no current key to mint from on a team enrollment", async () => {
  const home = mkdtempSync(join(tmpdir(), "cv-enrollments-")); homes.push(home);
  updateEnrollment(home, "isolated", URL_A, () => ({ url: URL_A, environmentId: "env-t", apiKey: "key-t", scope: "team" }));
  const monitor = new EnrollmentMonitor(home, async () => ({ status: "ok" as const, environmentId: "env-t", name: "Box", apiKeyId: "id-t" }), instancesFile(home));
  await monitor.beat();
  expect(monitor.accepted()).toHaveLength(1);
  expect(monitor.current(URL_A)).toBeUndefined();
  // Nor does it release leftover registrations that wait on this backend's key (CR round 2 #8).
  expect(monitor.keys()).toEqual(new Map([[URL_A, null]]));
  // Member workspaces minted from this key run; a user enrollment's leftovers stay stopped (OS-2685).
  const released = monitor.released();
  expect(released(URL_A, "id-t", true)).toBe(true);
  expect(released(URL_A, "id-old", true)).toBe(false);
  expect(released(URL_A, "id-t", false)).toBe(false);
  expect(released(URL_B, "id-t", true)).toBe(false);
  // A personal enrollment on the same backend never runs a team workspace (CR round 1 #3).
  updateEnrollment(home, "isolated", URL_A, () => ({ url: URL_A, environmentId: "env-u", apiKey: "key-u" }));
  await monitor.beat();
  expect(monitor.released()(URL_A, "id-t", true)).toBe(false);
});

// Closest is the team enrollment test above; it checks which keys run, not what the heartbeat answers.
it("reports the machine's team default keys to a team environment's backend only when its copy differs, never to an older backend (OS-2690)", async () => {
  const home = mkdtempSync(join(tmpdir(), "cv-enrollments-")); homes.push(home);
  updateEnrollment(home, "isolated", URL_A, () => ({ url: URL_A, environmentId: "env-t", apiKey: "key-t", scope: "team" }));
  let backend: { teamKeyRuntimes?: string[] | null } = { teamKeyRuntimes: null };
  let local: ("claude-code" | "codex")[] | undefined = ["claude-code"];
  const report = vi.fn(async (_url: string, _key: string, runtimes: string[]) => { backend = { teamKeyRuntimes: runtimes }; });
  const monitor = new EnrollmentMonitor(home, async () => ({ status: "ok" as const, environmentId: "env-t", name: "Box", apiKeyId: "id-t", ...backend }),
    instancesFile(home), { runtimes: () => local, report });
  await monitor.beat();
  expect(report).toHaveBeenCalledWith(URL_A, "key-t", ["claude-code"]);
  await monitor.beat();
  expect(report).toHaveBeenCalledTimes(1);
  local = ["claude-code", "codex"];
  await monitor.beat();
  expect(report).toHaveBeenLastCalledWith(URL_A, "key-t", ["claude-code", "codex"]);
  // An unreadable store reports nothing; a failed report retries at the next heartbeat.
  local = undefined;
  await monitor.beat();
  local = [];
  report.mockRejectedValueOnce(new Error("offline"));
  await monitor.beat();
  await monitor.beat();
  expect(report.mock.calls.map((call) => call[2])).toEqual([["claude-code"], ["claude-code", "codex"], [], []]);
  // A refusal logs once per backend whatever its request ID; another reason logs, and a success resets it (CR round 2 #3).
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    report.mockClear();
    local = ["codex"];
    for (const id of ["a1", "b2"]) report.mockRejectedValueOnce(new Error(`[Request ID: ${id}] Server Error ArgumentValidationError: bad runtime`));
    await monitor.beat();
    await monitor.beat();
    report.mockRejectedValueOnce(new Error("offline"));
    await monitor.beat();
    await monitor.beat();
    local = ["claude-code"];
    report.mockRejectedValueOnce(new Error("offline"));
    await monitor.beat();
    expect(logged.mock.calls.map((call) => String(call[0]))).toEqual([
      expect.stringContaining("[Request ID: a1] Server Error ArgumentValidationError: bad runtime"),
      expect.stringContaining("offline"),
      expect.stringContaining("offline"),
    ]);
  } finally {
    logged.mockRestore();
  }
  report.mockClear();
  // A backend that predates the report sends no field and is never asked.
  backend = {};
  local = ["codex"];
  await monitor.beat();
  expect(report).not.toHaveBeenCalled();
});

// The user-environment setups above take the environment key to project add; a team one mints the member's own first.
it("a team setup runs project add on the member's worker key, after copying the team's keys onto the member's identity (OS-2685)", async () => {
  const add = vi.fn(async (..._args: unknown[]) => {});
  const report = vi.fn(async () => {});
  const alice = { kind: "member" as const, userId: "alice" };
  const memberKey = vi.fn(async () => ({ id: "k1", key: "worker-alice", environmentKeyId: "id-t", organizationId: "o1", projectId: "p1", executionIdentity: alice }));
  const teamKeys = vi.fn();
  const dropTeamKeys = vi.fn();
  const request = { _id: "r1", projectId: "p1", profileKey: "os-2", source: "empty", executionIdentity: alice } as unknown as PendingSetup;
  // Bob's workspace in the same project is not a hand-added registration of Alice's.
  const bobs = { os: { name: "OS", url: URL_A, api_key: "worker-bob", project_id: "p1", paths: ["/srv/projects/os"],
    project_isolation: { identity: "b".repeat(64), organization_id: "o1", execution_identity: { kind: "member" as const, user_id: "bob" } } } };
  const run = (overrides: Parameters<typeof runSetupRequest>[3] = {}, pending = request) =>
    runSetupRequest(URL_A, "key-t", pending, { add, report, mode: "isolated", profiles: () => bobs, memberKey, teamKeys, scope: "team", teamClones: async () => [], ...overrides });
  expect(await run()).toBe(true);
  expect(memberKey).toHaveBeenCalledWith(URL_A, "key-t", "r1");
  expect(teamKeys).toHaveBeenCalledWith(projectIdentity(URL_A, "o1", "p1", alice));
  expect(add).toHaveBeenCalledWith("os-2", expect.objectContaining({ url: URL_A, apiKey: "worker-alice", project: "p1", profileKey: "os-2", mode: "isolated",
    team: { identity: alice, environmentKeyId: "id-t" } }), expect.anything());

  // The local enrollment decides, not the request: nothing is minted or bound across scopes (CR round 1 #4).
  memberKey.mockClear(); teamKeys.mockClear(); add.mockClear();
  expect(await run({ scope: "user" })).toBe(false);
  expect(report).toHaveBeenLastCalledWith(URL_A, "key-t", "r1", expect.stringContaining("this machine is a personal environment"));
  expect(await run({}, { ...request, executionIdentity: undefined } as PendingSetup)).toBe(false);
  expect(report).toHaveBeenLastCalledWith(URL_A, "key-t", "r1", expect.stringContaining("names no workspace member"));
  expect(await run({}, { ...request, executionIdentity: { kind: "service", userId: "x" } } as unknown as PendingSetup)).toBe(false);
  expect(report).toHaveBeenLastCalledWith(URL_A, "key-t", "r1", expect.stringContaining("Update the CLI"));
  expect(await run({ mode: "shared" })).toBe(false);
  expect(report).toHaveBeenLastCalledWith(URL_A, "key-t", "r1", expect.stringContaining("Team environments need an isolated machine"));
  expect(memberKey).not.toHaveBeenCalled();

  // A key minted for anyone else is never used (CR round 1 #3).
  memberKey.mockResolvedValueOnce({ id: "k2", key: "worker-bob", environmentKeyId: "id-t", organizationId: "o1", projectId: "p1", executionIdentity: { kind: "member", userId: "bob" } });
  expect(await run()).toBe(false);
  expect(add).not.toHaveBeenCalled();
  expect(teamKeys).not.toHaveBeenCalled();
  expect(report).toHaveBeenLastCalledWith(URL_A, "key-t", "r1", expect.stringContaining("for another workspace"));
  // A setup that fails before registering withdraws the copies it took, so failures don't fill the store (CR round 3 #4).
  add.mockRejectedValueOnce(new Error("launcher down"));
  expect(await run({ dropTeamKeys })).toBe(false);
  expect(dropTeamKeys).toHaveBeenCalledWith(projectIdentity(URL_A, "o1", "p1", alice));
  add.mockImplementationOnce(async (...args: unknown[]) => { Object.assign(args[2] as object, { registered: true }); throw new Error("late"); });
  dropTeamKeys.mockClear();
  expect(await run({ dropTeamKeys })).toBe(false);
  expect(dropTeamKeys).not.toHaveBeenCalled();
  add.mockClear(); teamKeys.mockClear();

  // A malformed mint never falls back to the machine key or binds team keys (CR round 2 #7).
  for (const minted of [null, { id: "k3", key: "worker-alice", environmentKeyId: "id-t", organizationId: "o1", projectId: "p1", executionIdentity: { kind: "service", userId: "alice" } },
    { id: "k4", key: "worker-alice", organizationId: "o1", projectId: "p1", executionIdentity: alice }]) {
    memberKey.mockResolvedValueOnce(minted as never);
    expect(await run()).toBe(false);
  }
  expect(add).not.toHaveBeenCalled();
  expect(teamKeys).not.toHaveBeenCalled();
  expect(report).toHaveBeenLastCalledWith(URL_A, "key-t", "r1", expect.stringContaining("for another workspace"));

  // The member's own workspace under an older key, as after a project alias change, says so; it is not a hand-added project.
  const older = { "os-1": { ...bobs.os, api_key: "worker-alice", project_isolation: { ...bobs.os.project_isolation, execution_identity: { kind: "member" as const, user_id: "alice" } } } };
  expect(await run({ profiles: () => older })).toBe(false);
  expect(report).toHaveBeenLastCalledWith(URL_A, "key-t", "r1", expect.stringContaining("already on this machine as os-1. An organization admin removes it"));

  // The project's service account gets a Space like a member's, under its own identity (OS-2922).
  const service = { kind: "project" as const, projectId: "p1", userId: "svc" };
  const serviceRequest = { ...request, executionIdentity: service } as unknown as PendingSetup;
  const serviceKey = { id: "k5", key: "worker-svc", environmentKeyId: "id-t", organizationId: "o1", projectId: "p1", executionIdentity: service };
  // A member's Space with the same user id is not the service account's.
  const svcMember = { "os-1": { ...bobs.os, project_isolation: { ...bobs.os.project_isolation, execution_identity: { kind: "member" as const, user_id: "svc" } } } };
  memberKey.mockResolvedValueOnce(serviceKey as never);
  expect(await run({ profiles: () => svcMember }, serviceRequest)).toBe(true);
  expect(teamKeys).toHaveBeenLastCalledWith(projectIdentity(URL_A, "o1", "p1", service));
  expect(add).toHaveBeenLastCalledWith("os-2", expect.objectContaining({ apiKey: "worker-svc", team: { identity: service, environmentKeyId: "id-t" } }), expect.anything());
  add.mockClear();
  // A key for another project's service account, or one minted for a member, is never used.
  for (const minted of [{ ...serviceKey, executionIdentity: { ...service, projectId: "p2" } }, { ...serviceKey, executionIdentity: { kind: "member", userId: "svc" } }]) {
    memberKey.mockResolvedValueOnce(minted as never);
    expect(await run({}, serviceRequest)).toBe(false);
    expect(report).toHaveBeenLastCalledWith(URL_A, "key-t", "r1", expect.stringContaining("for another workspace"));
  }
  // A request naming another project's service account mints nothing.
  memberKey.mockClear();
  expect(await run({}, { ...request, executionIdentity: { ...service, projectId: "p2" } } as unknown as PendingSetup)).toBe(false);
  expect(memberKey).not.toHaveBeenCalled();
  expect(add).not.toHaveBeenCalled();
});

// The OS-2685 test above covers the worker key with no linked repository; cloning needs its own launcher and token fakes.
it("a team setup clones the project's linked repositories with their tokens, on a launcher that can (OS-2687)", async () => {
  const add = vi.fn(async (..._args: unknown[]) => {});
  const report = vi.fn(async () => {});
  const alice = { kind: "member" as const, userId: "alice" };
  const memberKey = async () => ({ id: "k1", key: "worker-alice", environmentKeyId: "id-t", organizationId: "o1", projectId: "p1", executionIdentity: alice });
  const repositories = [{ url: "https://github.com/acme/app.git", folder: "app", token: "ghs_a" }, { url: "https://github.com/acme/api.git", folder: "api", token: "ghs_b" }];
  const teamClones = vi.fn(async () => repositories);
  const launcher = vi.fn(async () => ({ capabilities: ["clone-v2", "clone-repositories-v1"] }));
  // A team request's "clone" names no URL.
  const request = { _id: "r1", projectId: "p1", profileKey: "os-2", source: "clone", executionIdentity: alice } as unknown as PendingSetup;
  const run = (overrides: Parameters<typeof runSetupRequest>[3] = {}, pending = request) =>
    runSetupRequest(URL_A, "key-t", pending, { add, report, mode: "isolated", profiles: () => ({}), memberKey, teamKeys: () => {}, scope: "team", teamClones, launcher, ...overrides });

  expect(await run()).toBe(true);
  expect(teamClones).toHaveBeenCalledWith(URL_A, "key-t", "r1");
  expect(add).toHaveBeenLastCalledWith("os-2", expect.objectContaining({ apiKey: "worker-alice", repositories }), expect.anything());
  expect(add.mock.lastCall?.[1]).not.toHaveProperty("clone");
  // A request from before cloning, stored as "empty", clones too.
  expect(await run({}, { ...request, source: "empty" } as PendingSetup)).toBe(true);
  expect(add).toHaveBeenLastCalledWith("os-2", expect.objectContaining({ repositories }), expect.anything());

  // A launcher without the capability fails with the update command; nothing is added.
  add.mockClear();
  expect(await run({ launcher: async () => ({ capabilities: ["clone-v2"] }) })).toBe(false);
  expect(report).toHaveBeenLastCalledWith(URL_A, "key-t", "r1", expect.stringContaining("Rerun install.py with the same arguments, or for a managed Docker environment run convoy environment update"));
  // No linked repository: an empty folder, whatever the launcher.
  expect(await run({ teamClones: async () => [], launcher: async () => ({ capabilities: [] }) })).toBe(true);
  expect(add.mock.lastCall?.[1]).not.toHaveProperty("repositories");
  // The backend no longer runs it here.
  add.mockClear();
  expect(await run({ teamClones: async () => null })).toBe(false);
  expect(add).not.toHaveBeenCalled();
  // A team request naming a URL, or a personal one naming none, is a shape this CLI doesn't know.
  expect(await run({}, { ...request, cloneUrl: "https://github.com/acme/app.git" } as PendingSetup)).toBe(false);
  expect(report).toHaveBeenLastCalledWith(URL_A, "key-t", "r1", expect.stringContaining("Update the CLI"));
  expect(await runSetupRequest(URL_A, "key-a", { _id: "r2", projectId: "p1", profileKey: "os", source: "clone" } as unknown as PendingSetup,
    { add, report, mode: "isolated", profiles: () => ({}), launcher })).toBe(false);
  expect(report).toHaveBeenLastCalledWith(URL_A, "key-a", "r2", expect.stringContaining("Update the CLI"));
  expect(add).not.toHaveBeenCalled();
});
