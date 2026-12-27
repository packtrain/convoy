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
    repair: vi.fn<OnDemandCalls["repair"]>(async () => null),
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
