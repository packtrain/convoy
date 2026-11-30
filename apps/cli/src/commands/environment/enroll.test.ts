import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { enrollManaged, renewalNotice, unenrollLocal, type RemoveSend } from "./enroll.js";
import { readLocalEnvironment, updateEnrollment } from "./paths.js";

const docker = vi.hoisted(() => vi.fn(async (..._: unknown[]) => "[]"));
vi.mock("./docker.js", () => ({ docker }));
const login = vi.hoisted(() => vi.fn());
vi.mock("../../lib/browser-login.js", () => ({ runBrowserLogin: login, LoginStartError: class extends Error {} }));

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
it("refuses an isolated container whose CLI is older than 0.197.0, before the browser step", async () => {
  const environment = { schema: 1 as const, name: "dev", owner: "00000000-0000-4000-8000-000000000000", daemon: "unix:///d", version: "0.196.0", deployment: "d", domains: "", mode: "isolated" as const };
  await expect(enrollManaged(environment, { url: URL_A })).rejects.toThrow("needs CLI 0.197.0 or newer. Update it with convoy environment update --env dev --interrupt.");
  expect(docker).not.toHaveBeenCalled();
});

it("counts the isolated projects on this backend whose worker keys an environment key minted, once per project (OS-2669)", () => {
  const isolated = (url: string, identity: string, environment_key_id?: string) => ({ name: "P", url, api_key: "w", project_id: "p", paths: ["/w/p"],
    project_isolation: { identity: identity.repeat(64), organization_id: "o", ...(environment_key_id && { environment_key_id }) } });
  const profiles = { a: isolated(URL_A, "a", "env-old"), alias: isolated(`${URL_A}/`, "a", "env-old"), b: isolated(URL_A, "b", "env-old"),
    manual: isolated(URL_A, "c"), other: isolated(URL_B, "d", "env-b") };
  expect(renewalNotice(profiles, URL_A)).toBe("2 isolated projects get new worker keys.");
  expect(renewalNotice(profiles, URL_B)).toBe("1 isolated project gets a new worker key.");
  expect(renewalNotice({ manual: isolated(URL_A, "c") }, URL_A)).toBeUndefined();
});

it("enroll --env prints the container's renewal line on its own line after the enrolled line (CR round 1 #6)", async () => {
  const environment = { schema: 1 as const, name: "dev", owner: "00000000-0000-4000-8000-000000000000", daemon: "unix:///d", version: "0.197.0", deployment: "d", domains: "", mode: "isolated" as const };
  login.mockResolvedValue({ apiKey: "key", environmentId: "env", environmentName: "Box" });
  docker.mockImplementation(async (args: unknown) => (args as string[]).includes("--receive") ? "1 isolated project gets a new worker key." : "[]");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await enrollManaged(environment, { url: URL_A });
    expect(log.mock.calls).toEqual([["Environment Box enrolled. Find it in Settings → Environments."], ["1 isolated project gets a new worker key."]]);
  } finally { log.mockRestore(); }
});
