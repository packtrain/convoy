import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { desktopProfileKey } from "../environment/paths.js";
import { OnDemandProjects, type OnDemandCalls } from "./on-demand.js";
import type { ServiceProfile } from "./validators.js";

const URL = "https://example.convex.cloud";
const enrollment = { url: URL, apiKey: "sk_env", environmentId: "env1" };
const entry = (projectId: string, overrides: Partial<ServiceProfile> = {}): ServiceProfile => {
  const key = desktopProfileKey(URL, "env1", projectId);
  return { key, identity: `id-${projectId}`, path: `/code/${projectId}`,
    config: { convexUrl: URL, apiKey: "sk_env", projectId, organizationId: "o", profileKey: key, mode: "shared" }, ...overrides };
};
const detection = { availableClis: [{ type: "claude-code", version: "2.0.0", models: [] }] as never, loggedOut: [], logins: { "claude-code": "signed-in" as const } };
const target = (projectId: string) => ({ url: URL, apiKey: "sk_env", projectId, profileKey: entry(projectId).key });
const MINUTE = 60_000;

function setup(publish: OnDemandCalls["publish"] = async item => ({ status: "ok", profileId: `profile-${item.config.projectId}` })) {
  const log = vi.fn();
  const call = {
    detect: vi.fn<OnDemandCalls["detect"]>(async () => detection), publish: vi.fn(publish), withdraw: vi.fn<OnDemandCalls["withdraw"]>(async () => null),
    repair: vi.fn<OnDemandCalls["repair"]>(async () => "ok"), disconnected: vi.fn<OnDemandCalls["disconnected"]>(),
    stopWatch: vi.fn(), watchLogins: vi.fn<OnDemandCalls["watchLogins"]>(() => call.stopWatch),
  };
  let accepted = [enrollment];
  const projects = new OnDemandProjects("svc", () => accepted, log, call);
  const sync = async (...entries: ServiceProfile[]) => { projects.sync(entries); await vi.advanceTimersByTimeAsync(0); };
  return { projects, call, log, sync, accept: (next: typeof accepted) => { accepted = next; } };
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

// `enrollments.test.ts` covers setup requests, which end once; this state lives as long as the registration.
it("publishes a Desktop registration instead of leaving it always on, and has work only while the feed names it", async () => {
  const { projects, call, sync } = setup();
  const a = entry("a"), b = entry("b");
  expect(projects.state(a)).toBe("publishing");
  projects.sync([a, b]);
  await sync(a, b);
  expect(call.publish).toHaveBeenCalledTimes(2);
  expect(call.publish).toHaveBeenCalledWith(a, "svc", detection.availableClis, undefined);
  // Two projects on the same logins share one detection.
  expect(call.detect).toHaveBeenCalledTimes(1);
  expect([projects.state(a), projects.queuedAt(a), projects.detected(a)]).toEqual(["ready", undefined, detection]);

  const changed = vi.fn(); projects.onChange = changed;
  projects.setWork("sk_env", [{ profileId: "profile-a", queuedAt: 1 }]);
  expect(changed).toHaveBeenCalledTimes(1);
  expect([projects.queuedAt(a), projects.queuedAt(b)]).toEqual([1, undefined]);
  projects.setWork("sk_env", []);
  expect(projects.queuedAt(a)).toBeUndefined();
});

it("leaves a hand-made, manual-key or team registration always on, even on the environment key", async () => {
  const { projects, call, sync, accept } = setup();
  const manual = entry("a", { key: "mine" }), ownKey = entry("a"); ownKey.config = { ...ownKey.config, apiKey: "sk_other" };
  await sync(manual, ownKey);
  expect([projects.state(manual), projects.state(ownKey)]).toEqual([undefined, undefined]);
  accept([{ ...enrollment, scope: "team" } as never]);
  await sync(entry("a"));
  expect(projects.state(entry("a"))).toBeUndefined();
  expect(call.publish).not.toHaveBeenCalled();
});

it("keeps the worker always on after three failed publishes, and asks again later", async () => {
  let answer: Awaited<ReturnType<OnDemandCalls["publish"]>> | Error = new Error("fetch failed");
  const { projects, call, sync } = setup(async () => { if (answer instanceof Error) throw answer; return answer; });
  const a = entry("a");
  for (let n = 0; n < 3; n++) { expect(projects.state(a)).toBe("publishing"); await sync(a); vi.advanceTimersByTime(5_000); }
  expect(projects.state(a)).toBeUndefined();
  await sync(a);
  expect(call.publish).toHaveBeenCalledTimes(3);

  // Desktop turned managed setup on meanwhile, but the heartbeat is not in yet.
  answer = { status: "not_accepted" };
  vi.advanceTimersByTime(10 * MINUTE); await sync(a);
  expect(projects.state(a)).toBeUndefined();
  answer = { status: "ok", profileId: "p" };
  vi.advanceTimersByTime(5_000); await sync(a);
  expect(projects.state(a)).toBe("ready");
});

it("starts the worker at once on a backend without the call, and asks it again hourly (CR round 1 #14)", async () => {
  const { projects, call, sync } = setup(async () => { throw new Error("Could not find public function for 'cli/onDemand:publishByKey'"); });
  const a = entry("a");
  await sync(a);
  expect(projects.state(a)).toBeUndefined();
  vi.advanceTimersByTime(59 * MINUTE); await sync(a);
  expect(call.publish).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(MINUTE); await sync(a);
  expect(call.publish).toHaveBeenCalledTimes(2);
  // Nothing was published there, so nothing is withdrawn.
  expect(call.withdraw).not.toHaveBeenCalled();
});

it("keeps a project always on until its runtimes are known, and a ready one on its last known runtimes (CR round 1 #1)", async () => {
  const { projects, call, sync } = setup();
  const a = entry("a");
  call.detect.mockResolvedValueOnce(undefined);
  await sync(a);
  expect(projects.state(a)).toBeUndefined();
  expect(call.publish).not.toHaveBeenCalled();
  vi.advanceTimersByTime(10 * MINUTE); await sync(a);
  expect(projects.state(a)).toBe("ready");

  call.detect.mockResolvedValueOnce(undefined);
  call.watchLogins.mock.calls[0][1]([]);
  await sync(a);
  expect([projects.state(a), projects.detected(a)]).toEqual(["ready", detection]);
  // Every runtime was uninstalled: its worker is what says so, and the profile stops reading as available.
  call.detect.mockResolvedValue({ ...detection, availableClis: [] });
  vi.advanceTimersByTime(10 * MINUTE); await sync(a);
  expect(projects.state(a)).toBeUndefined();
  await sync(a); await sync(a);
  expect(call.withdraw).toHaveBeenCalledTimes(1);
});

it("withdraws a removed registration, retrying while offline, and publishes again after the enrollment was lost", async () => {
  const { call, sync, accept } = setup();
  const a = entry("a"), b = entry("b");
  await sync(a, b);
  call.withdraw.mockRejectedValueOnce(new Error("offline"));
  await sync(b); await sync(b);
  expect(call.withdraw).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(5_000);
  await sync(b); await sync(b);
  expect(call.withdraw).toHaveBeenCalledTimes(2);
  expect(call.withdraw).toHaveBeenLastCalledWith(target("a"), "svc");

  // Another service took the environment: nothing to withdraw, and our publish no longer counts.
  accept([]); await sync();
  accept([enrollment]);
  await sync(b);
  expect(call.withdraw).toHaveBeenCalledTimes(2);
  expect(call.publish).toHaveBeenCalledTimes(3);
});

it("withdraws a registration whose publish got no answer: it may have reached Convoy (CR round 1 #7)", async () => {
  const { call, sync } = setup(async () => { throw new Error("socket hang up"); });
  await sync(entry("a"));
  vi.advanceTimersByTime(5_000);
  await sync();
  expect(call.withdraw).toHaveBeenCalledWith(target("a"), "svc");
});

it("sends one publish at a time per project, so the newest folder is what Convoy keeps (CR round 1 #8)", async () => {
  const first = deferred<{ status: "ok"; profileId: string }>();
  const { projects, call, sync } = setup();
  call.publish.mockImplementationOnce(() => first.promise);
  const a = entry("a"), moved = { ...a, path: "/code/moved" };
  await sync(a); await sync(moved);
  expect(call.publish).toHaveBeenCalledTimes(1);
  first.resolve({ status: "ok", profileId: "profile-a" });
  await sync(moved);
  expect(projects.state(moved)).toBe("publishing");
  await sync(moved);
  expect(call.publish).toHaveBeenCalledTimes(2);
  expect(call.publish).toHaveBeenLastCalledWith(moved, "svc", detection.availableClis, undefined);
  expect(projects.state(moved)).toBe("ready");
});

it("starts nothing after a stop during detection or publish (CR round 1 #9)", async () => {
  const detecting = setup(), found = deferred<typeof detection>();
  detecting.call.detect.mockImplementationOnce((_, signal) => { signal.addEventListener("abort", () => found.resolve(detection)); return found.promise; });
  await detecting.sync(entry("a"));
  detecting.projects.stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(detecting.call.publish).not.toHaveBeenCalled();

  const answer = deferred<{ status: "ok"; profileId: string }>(), publishing = setup(() => answer.promise);
  const changed = vi.fn(); publishing.projects.onChange = changed;
  await publishing.sync(entry("a"));
  publishing.projects.stop();
  answer.resolve({ status: "ok", profileId: "p" });
  await vi.advanceTimersByTimeAsync(0);
  expect(publishing.call.watchLogins).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
});

it("publishes a ready project again after a setup, a login or a credential change, and only repairs its work rows every hour", async () => {
  const { projects, call, sync } = setup();
  const a = entry("a");
  await sync(a);
  projects.republish(`${URL}/`, "a");
  projects.sync([a]);
  // It stays available meanwhile.
  expect(projects.state(a)).toBe("ready");
  await sync(a);
  expect(call.publish).toHaveBeenCalledTimes(2);
  // Only a setup may bring back a profile that was deleted in the web app; the others name the one they refresh.
  const refreshed = () => call.publish.mock.lastCall![3]?.profileId;
  expect(refreshed()).toBeUndefined();

  expect(call.watchLogins).toHaveBeenCalledTimes(1);
  call.watchLogins.mock.calls[0][1]([]);
  await sync(a);
  expect(call.publish).toHaveBeenCalledTimes(3);
  expect(call.detect).toHaveBeenCalledTimes(2);
  expect(refreshed()).toBe("profile-a");

  // A publish here would send runtimes from an hour ago over what the worker registered since (CR round 2 #7).
  vi.advanceTimersByTime(59 * MINUTE); await sync(a);
  expect(call.repair).not.toHaveBeenCalled();
  call.repair.mockRejectedValueOnce(new Error("offline"));
  vi.advanceTimersByTime(MINUTE); await sync(a); await sync(a);
  expect(call.repair).toHaveBeenCalledTimes(1);
  expect(call.repair).toHaveBeenCalledWith(a, "svc", "profile-a");
  expect([call.publish.mock.calls.length, projects.state(a)]).toEqual([3, "ready"]);

  // Another credential for the same project does not bring a deleted profile back either (CR round 2 #6).
  const rebound = { ...a, auth: { mode: "native" as const, claude: { mode: "managed" as const, name: "br", entryId: "e", revision: 1 } } };
  await sync(rebound);
  expect(call.publish).toHaveBeenCalledTimes(4);
  // Only then do the usage limits of the old one go (CR round 3 #6).
  expect(call.publish.mock.calls.slice(2).map(([, , , refresh]) => refresh)).toEqual([{ profileId: "profile-a", configChanged: false }, { profileId: "profile-a", configChanged: true }]);
  call.watchLogins.mock.calls[0][1]([]); await sync(rebound);
  expect(call.publish.mock.lastCall![3]).toEqual({ profileId: "profile-a", configChanged: false });
});

// Closest is "after three failed publishes", of a project that never was ready.
it("a ready project whose publishes fail stays asleep and backs off after three (CR round 2 #9)", async () => {
  const { projects, call, log, sync } = setup();
  const a = entry("a");
  await sync(a);
  call.publish.mockRejectedValue(new Error("fetch failed"));
  call.watchLogins.mock.calls[0][1]([]);
  for (let n = 0; n < 6; n++) { await sync(a); vi.advanceTimersByTime(5_000); }
  expect(call.publish).toHaveBeenCalledTimes(1 + 3);
  expect(projects.state(a)).toBe("ready");
  vi.advanceTimersByTime(10 * MINUTE); await sync(a); vi.advanceTimersByTime(5_000); await sync(a);
  expect(call.publish).toHaveBeenCalledTimes(1 + 4);
  expect(log).toHaveBeenCalledTimes(1);
  call.publish.mockResolvedValue({ status: "ok", profileId: "profile-a" });
  vi.advanceTimersByTime(10 * MINUTE); await sync(a); await sync(a);
  expect(call.publish).toHaveBeenCalledTimes(1 + 5);
});

it("says once that the work feed broke and stops counting its last answer (CR round 1 #4)", async () => {
  const { projects, log, sync } = setup();
  const a = entry("a");
  // An older backend has no feed, and no project there needs one.
  projects.workFailed("sk_env", new Error("Could not find public function"));
  expect(log).not.toHaveBeenCalled();
  await sync(a);
  projects.setWork("sk_env", [{ profileId: "profile-a", queuedAt: 1 }]);
  projects.workFailed("sk_env", new Error("boom")); projects.workFailed("sk_env", new Error("boom"));
  expect(projects.queuedAt(a)).toBeUndefined();
  expect(log).toHaveBeenCalledTimes(1);
  projects.setWork("sk_env", [{ profileId: "profile-a", queuedAt: 1 }]);
  expect(projects.queuedAt(a)).toBe(1);
});

// Closest is the test of failing publishes: those keep a worker always on, and here nothing may start (OS-3358).
it("starts nothing without thread permission, and asks again every 10 minutes", async () => {
  let status = "no_access" as "no_access" | "ok";
  const { projects, call, sync } = setup(async () => status === "ok" ? { status, profileId: "profile-a" } : { status });
  const a = entry("a");
  await sync(a);
  expect([projects.state(a), projects.problem(a)]).toEqual(["publishing", expect.stringContaining("permission")]);
  await sync(a);
  expect(call.publish).toHaveBeenCalledTimes(1);
  status = "ok";
  vi.advanceTimersByTime(10 * MINUTE); await sync(a);
  expect([projects.state(a), projects.problem(a)]).toEqual(["ready", undefined]);

  // Lost while it was ready: a worker that failed to start asks at once, not at the hourly check.
  call.repair.mockResolvedValueOnce("no_access");
  projects.recheck(a); await vi.advanceTimersByTimeAsync(0);
  expect([projects.state(a), projects.problem(a) !== undefined]).toEqual(["publishing", true]);
});

// Closest is the one above, whose project sleeps; this one's worker always runs (CR OS-3358 round 3 #11).
it("asks why the worker of a project that can't sleep was ended, and records a disconnect from the web", async () => {
  let status: "unsupported" | "disconnected" = "unsupported";
  const { projects, call, sync } = setup(async () => ({ status }));
  const a = entry("a");
  await sync(a);
  expect(projects.state(a)).toBeUndefined();
  status = "disconnected";
  projects.recheck(a); await vi.advanceTimersByTimeAsync(0);
  expect(call.disconnected).toHaveBeenCalledOnce();
});

// Closest is the one above; here a reconcile leaves the blocked project out before the answer (CR OS-3359 #14).
it("records a disconnect from the web for a project whose ended worker left it blocked, not for a removed one", async () => {
  for (const [registered, times] of [[true, 1], [false, 0]] as const) {
    const answer = deferred<{ status: "disconnected" }>();
    const { projects, call, sync } = setup(async () => ({ status: "unsupported" as const }));
    const a = entry("a");
    await sync(a);
    call.publish.mockReturnValueOnce(answer.promise);
    projects.recheck(a);
    projects.sync([], registered ? [a] : []);
    await vi.advanceTimersByTimeAsync(0);
    answer.resolve({ status: "disconnected" }); await vi.advanceTimersByTimeAsync(0);
    expect(call.disconnected).toHaveBeenCalledTimes(times);
  }

  // One that could sleep asks another way, and is withdrawn meanwhile (CR OS-3359 round 2 #6).
  const answer = deferred<"disconnected">();
  const { projects, call, sync } = setup();
  const a = entry("a");
  await sync(a);
  call.repair.mockReturnValueOnce(answer.promise);
  projects.recheck(a);
  for (let round = 0; round < 3; round++) { projects.sync([], [a]); await vi.advanceTimersByTimeAsync(0); }
  expect(call.withdraw).toHaveBeenCalledOnce();
  answer.resolve("disconnected"); await vi.advanceTimersByTimeAsync(0);
  expect(call.disconnected).toHaveBeenCalledOnce();

  // Removed after that and added again, it is another one, also once that one is blocked too (CR OS-3359 round 4 #7).
  const old = deferred<"disconnected">(), again = setup();
  await again.sync(a);
  again.call.repair.mockReturnValueOnce(old.promise);
  again.projects.recheck(a);
  const blocked = async () => { for (let round = 0; round < 3; round++) { again.projects.sync([], [a]); await vi.advanceTimersByTimeAsync(0); } };
  await blocked(); await again.sync(); await again.sync(a);
  expect(again.projects.state(a)).toBe("ready");
  await blocked();
  old.resolve("disconnected"); await vi.advanceTimersByTimeAsync(0);
  expect(again.call.disconnected).not.toHaveBeenCalled();
});

// Closest is the one above, which asks while no other call runs (CR OS-3359 round 3 #5).
it("asks why a worker was ended once the call that is running has its answer", async () => {
  let status: "unsupported" | "disconnected" = "unsupported";
  const withdrawing = deferred<null>(), { projects, call, sync } = setup(async () => ({ status }));
  const a = entry("a");
  call.withdraw.mockReturnValueOnce(withdrawing.promise);
  await sync(a); await sync(a);
  expect(call.withdraw).toHaveBeenCalledOnce();
  status = "disconnected";
  projects.recheck(a); projects.sync([], [a]);
  withdrawing.resolve(null); await vi.advanceTimersByTimeAsync(0);
  expect([call.publish.mock.calls.length, call.disconnected.mock.calls.length]).toEqual([2, 1]);

  // A publish that read Convoy before the disconnect.
  const published = deferred<{ status: "ok"; profileId: string }>(), other = setup(() => published.promise);
  await other.sync(a);
  other.call.repair.mockResolvedValueOnce("disconnected");
  other.projects.recheck(a);
  published.resolve({ status: "ok", profileId: "profile-a" }); await vi.advanceTimersByTimeAsync(0);
  expect(other.call.disconnected).toHaveBeenCalledOnce();
});

// Closest is the one above, whose answer can change by itself; this one waits for a reconnect (OS-3358).
it("records a disconnect from the web, unless a setup reconnected the project meanwhile", async () => {
  let answer: "ok" | "disconnected" = "disconnected";
  const { projects, call, sync } = setup(async () => answer === "ok" ? { status: answer, profileId: "profile-a" } : { status: answer });
  const a = entry("a");
  await sync(a);
  expect([call.disconnected.mock.calls, projects.state(a)]).toEqual([[[a]], "publishing"]);

  await sync(); answer = "ok"; await sync(a);
  const late = deferred<"disconnected">(); call.repair.mockReturnValueOnce(late.promise);
  projects.recheck(a);
  projects.republish(URL, "a"); await sync(a);
  late.resolve("disconnected"); await vi.advanceTimersByTimeAsync(0);
  expect([call.disconnected.mock.calls.length, projects.state(a)]).toEqual([1, "ready"]);
  call.repair.mockResolvedValueOnce("disconnected");
  projects.recheck(a); await vi.advanceTimersByTimeAsync(0);
  expect(call.disconnected).toHaveBeenCalledTimes(2);

  // The hourly answer of a project that was removed and added again is about the old one; a publish on its way brings a newer one.
  await sync(); await sync(a);
  const old = deferred<"disconnected">(); call.repair.mockReturnValueOnce(old.promise);
  projects.recheck(a);
  await sync(); await sync(); await sync(a);
  old.resolve("disconnected"); await vi.advanceTimersByTimeAsync(0);
  expect([call.disconnected.mock.calls.length, projects.state(a)]).toEqual([2, "ready"]);
  // Also when it was gone for one reconcile only (CR OS-3359 round 3 #6).
  const older = deferred<"disconnected">(); call.repair.mockReturnValueOnce(older.promise);
  projects.recheck(a);
  await sync(); await sync(a);
  older.resolve("disconnected"); await vi.advanceTimersByTimeAsync(0);
  expect([call.disconnected.mock.calls.length, projects.state(a)]).toEqual([2, "ready"]);
  const publishing = deferred<{ status: "ok"; profileId: string }>(), repairs = call.repair.mock.calls.length;
  call.publish.mockReturnValueOnce(publishing.promise);
  projects.republish(URL, "a"); await sync(a);
  projects.recheck(a);
  expect(call.repair).toHaveBeenCalledTimes(repairs);
  publishing.resolve({ status: "ok", profileId: "profile-a" });
});

// Closest is "withdraws a registration whose publish got no answer"; here none was sent yet (OS-3358).
it("sends no first publish for a project that was disconnected while its runtimes were detected", async () => {
  const { call, sync } = setup();
  const found = deferred<typeof detection>(); call.detect.mockReturnValueOnce(found.promise);
  await sync(entry("a")); await sync();
  found.resolve(detection); await vi.advanceTimersByTimeAsync(0);
  expect(call.publish).not.toHaveBeenCalled();
});
