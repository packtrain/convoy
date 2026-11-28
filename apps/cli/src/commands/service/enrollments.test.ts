import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { EnrollmentMonitor, type HeartbeatSend } from "./enrollments.js";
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
