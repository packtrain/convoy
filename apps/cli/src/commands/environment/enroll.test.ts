import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { enrollManaged, unenrollLocal, type RemoveSend } from "./enroll.js";
import { readLocalEnvironment, updateEnrollment } from "./paths.js";

const docker = vi.hoisted(() => vi.fn(async () => "[]"));
vi.mock("./docker.js", () => ({ docker }));

const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });
const URL_A = "https://a.convex.cloud", URL_B = "https://b.convex.cloud";
function enrolledHome() {
  const home = mkdtempSync(join(tmpdir(), "cv-unenroll-")); homes.push(home);
  updateEnrollment(home, "shared", URL_A, () => ({ url: URL_A, environmentId: "env-a", apiKey: "key-a" }));
  updateEnrollment(home, "shared", URL_B, () => ({ url: URL_B, environmentId: "env-b", apiKey: "key-b" }));
  return home;
}
const urls = (home: string) => readLocalEnvironment(home)?.enrollments?.map(item => item.url);

it("unenroll deletes the environment with its key, then drops only that backend's enrollment", async () => {
  const home = enrolledHome();
  const send = vi.fn<RemoveSend>(async () => ({ status: "ok" }));
  await expect(unenrollLocal({}, home, send)).rejects.toThrow(`${URL_A}, ${URL_B}`);
  expect(send).not.toHaveBeenCalled();

  await unenrollLocal({ url: URL_A }, home, send);
  expect(send).toHaveBeenCalledWith(URL_A, "key-a");
  expect(urls(home)).toEqual([URL_B]);
});

it("unenroll after a web Delete still drops the enrollment; a failed call keeps it to retry", async () => {
  const home = enrolledHome();
  await expect(unenrollLocal({ url: URL_A }, home, async () => { throw new Error("offline"); })).rejects.toThrow("offline");
  expect(urls(home)).toEqual([URL_A, URL_B]);
  await unenrollLocal({ url: URL_A }, home, async () => ({ status: "unauthorized" }));
  await unenrollLocal({}, home, async () => ({ status: "ok" }));
  expect(urls(home)).toEqual([]);
  await expect(unenrollLocal({}, home, async () => ({ status: "ok" }))).rejects.toThrow("not enrolled");
});

// A container whose CLI predates isolated enrollment would save the key but never heartbeat (CR round 1 #5).
it("refuses an isolated container whose CLI is older than 0.196.0, before the browser step", async () => {
  const environment = { schema: 1 as const, name: "dev", owner: "00000000-0000-4000-8000-000000000000", daemon: "unix:///d", version: "0.195.0", mode: "isolated" as const };
  await expect(enrollManaged(environment, { url: URL_A })).rejects.toThrow("needs CLI 0.196.0 or newer. Update it with convoy environment update --env dev --interrupt.");
  expect(docker).not.toHaveBeenCalled();
});
