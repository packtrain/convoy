import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALREADY_ENROLLED, TEAM_NEEDS_ISOLATED, enrollLocal, enrollManaged, receiveEnrollment, renewalNotice, unenrollLocal, type RemoveSend } from "./enroll.js";
import { ServiceUnavailableError } from "../service/errors.js";
import { readLocalEnvironment, updateEnrollment } from "./paths.js";
import { ProjectAddError } from "../project/validators.js";
import { mutateConfig } from "../../lib/config/toml.js";
import { ConvexError } from "convex/values";

const docker = vi.hoisted(() => vi.fn(async (..._: unknown[]) => "[]"));
// Waits between two looks at the service's status are short, so a setup's several looks fit in one test.
vi.mock("node:timers/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:timers/promises")>();
  return { ...actual, setTimeout: (ms?: number, ...rest: [unknown?, object?]) => actual.setTimeout(Math.min(ms ?? 0, 10), ...rest) };
});
vi.mock("./docker.js", () => ({ docker }));
const login = vi.hoisted(() => vi.fn());
const exchangeToken = vi.hoisted(() => vi.fn());
vi.mock("../../lib/browser-login.js", () => ({ runBrowserLogin: login, exchangeEnrollmentToken: exchangeToken, LoginStartError: class extends Error {} }));
const serviceRequest = vi.hoisted(() => vi.fn(async (..._: unknown[]) => ({})));
const openService = vi.hoisted(() => vi.fn());
const mutation = vi.hoisted(() => vi.fn(async (..._: unknown[]) => null));
const query = vi.hoisted(() => vi.fn(async (..._: unknown[]): Promise<unknown> => null));
vi.mock("../../lib/config/convex-client.js", async (actual) => ({ ...(await actual<object>()), createConvexHttpClient: () => ({ mutation, query }) }));
vi.mock("../service/client.js", () => ({ serviceRequest, ServiceClient: { open: openService } }));

// Isolated records, which team environments need; Windows refuses them (resolution-windows.test.ts).
const isolated = it.skipIf(process.platform === "win32");
const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); vi.clearAllMocks(); });
// No service running unless a test says so.
beforeEach(() => { openService.mockRejectedValue(new ServiceUnavailableError("not running")); });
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
it("refuses an isolated container whose CLI is older than 0.198.0, before the browser step", async () => {
  const environment = { schema: 1 as const, name: "dev", owner: "00000000-0000-4000-8000-000000000000", daemon: "unix:///d", version: "0.197.0", deployment: "d", domains: "", mode: "isolated" as const };
  await expect(enrollManaged(environment, { url: URL_A })).rejects.toThrow("needs CLI 0.198.0 or newer. Update it with convoy environment update --env dev --interrupt.");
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
  const environment = { schema: 1 as const, name: "dev", owner: "00000000-0000-4000-8000-000000000000", daemon: "unix:///d", version: "0.198.0", deployment: "d", domains: "", mode: "isolated" as const };
  login.mockResolvedValue({ apiKey: "key", environmentId: "env", environmentName: "Box" });
  docker.mockImplementation(async (args: unknown) => (args as string[]).includes("--receive") ? "1 isolated project gets a new worker key." : "[]");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await enrollManaged(environment, { url: URL_A });
    expect(log.mock.calls).toEqual([["Environment Box enrolled. Find it in Settings → Environments."], ["1 isolated project gets a new worker key."]]);
  } finally { log.mockRestore(); }
});

describe("enroll --token (docs/specs/cli-team-environments.md#enrolling-the-machine)", () => {
  const managed = (mode: "shared" | "isolated", version = "0.262.3") => ({ schema: 1 as const, name: "dev", owner: "00000000-0000-4000-8000-000000000000", daemon: "unix:///d", version, deployment: "d", domains: "", mode });

  it("refuses a shared machine or managed environment before calling the backend", async () => {
    const home = enrolledHome();
    await expect(enrollLocal({ url: "https://c.convex.cloud", token: "c.v" }, home)).rejects.toThrow(TEAM_NEEDS_ISOLATED);
    await expect(enrollManaged(managed("shared"), { url: URL_A, token: "c.v" })).rejects.toThrow(TEAM_NEEDS_ISOLATED);
    expect(exchangeToken).not.toHaveBeenCalled();
    expect(docker).not.toHaveBeenCalled();
  });

  const teamHome = (environmentId = "env-t") => {
    const home = mkdtempSync(join(tmpdir(), "cv-team-")); homes.push(home);
    updateEnrollment(home, "isolated", URL_A, () => ({ url: URL_A, environmentId, apiKey: "key-t", name: "Build box", scope: "team" }));
    return home;
  };
  const quietly = async (action: () => Promise<unknown>) => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try { return await action(); } finally { log.mockRestore(); }
  };

  isolated("a new command for the same team environment replaces the saved key: New command revoked it (CR round 2 #4)", async () => {
    const home = teamHome();
    exchangeToken.mockResolvedValue({ apiKey: "fresh", environmentId: "env-t", environmentName: "Build box" });
    await quietly(() => enrollLocal({ url: URL_A, token: "c.v" }, home));
    expect(readLocalEnvironment(home)?.enrollments?.[0]).toMatchObject({ apiKey: "fresh", scope: "team" });
  });

  isolated("a team machine given another environment's command keeps its enrollment, with nothing destructive to run (CR round 1 #2)", async () => {
    const home = teamHome();
    exchangeToken.mockResolvedValue({ apiKey: "other", environmentId: "env-other", environmentName: "Other" });
    await expect(enrollLocal({ url: URL_A, token: "c.v" }, home)).rejects.toThrow(/^This machine is already enrolled as team environment Build box\.$/);
    expect(readLocalEnvironment(home)?.enrollments?.[0]).toMatchObject({ apiKey: "key-t" });
  });

  isolated("plain enroll over a team environment is refused before the browser opens (CR round 2 #3)", async () => {
    const home = teamHome();
    await expect(enrollLocal({ url: URL_A }, home)).rejects.toThrow("already enrolled as team environment Build box");
    expect(login).not.toHaveBeenCalled();
  });

  isolated("a team enrollment never overwrites one saved while its token was in flight (CR round 2 #3)", async () => {
    const home = mkdtempSync(join(tmpdir(), "cv-team-")); homes.push(home);
    updateEnrollment(home, "isolated", URL_A, () => ({ url: URL_A, environmentId: "env-p", apiKey: "key-p" }));
    await expect(receiveEnrollment({ url: URL_A, environmentId: "env-t", apiKey: "key-t", scope: "team" }, home)).rejects.toThrow(ALREADY_ENROLLED);
    expect(readLocalEnvironment(home)?.enrollments?.[0]).toMatchObject({ apiKey: "key-p" });
  });

  it("an empty or malformed token is refused before any login, exchange or Docker call (CR round 2 #7)", async () => {
    const home = mkdtempSync(join(tmpdir(), "cv-team-")); homes.push(home);
    updateEnrollment(home, "shared", URL_B, () => ({ url: URL_B, environmentId: "env-b", apiKey: "key-b" }));
    await expect(enrollLocal({ url: URL_A, token: "" }, home)).rejects.toThrow("not an enrollment token");
    await expect(enrollLocal({ url: URL_A, token: "nodot" }, home)).rejects.toThrow("not an enrollment token");
    await expect(enrollManaged(managed("shared"), { url: URL_A, token: "" })).rejects.toThrow("not an enrollment token");
    expect(login).not.toHaveBeenCalled();
    expect(exchangeToken).not.toHaveBeenCalled();
    expect(docker).not.toHaveBeenCalled();
  });

  isolated("refuses before spending the token while an older service, which can't read team records, is running (CR round 2 #5)", async () => {
    const home = mkdtempSync(join(tmpdir(), "cv-team-")); homes.push(home);
    updateEnrollment(home, "isolated", URL_B, () => ({ url: URL_B, environmentId: "env-b", apiKey: "key-b" }));
    const close = vi.fn();
    openService.mockResolvedValue({ hello: { capabilities: ["attach-v1"], version: "0.238.3" }, close });
    await expect(enrollLocal({ url: URL_A, token: "c.v" }, home)).rejects.toThrow("The running Convoy service (CLI 0.238.3) can't read team environments. Stop it with convoy service stop, then run this command again.");
    expect(exchangeToken).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  isolated("strips control characters from the admin-chosen name before it reaches the terminal (CR round 2 #9)", async () => {
    const home = mkdtempSync(join(tmpdir(), "cv-team-")); homes.push(home);
    updateEnrollment(home, "isolated", URL_B, () => ({ url: URL_B, environmentId: "env-b", apiKey: "key-b" }));
    exchangeToken.mockResolvedValue({ apiKey: "k", environmentId: "env-t", environmentName: "Box\u001b[2J\nrun rm -rf ~ é" });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await enrollLocal({ url: URL_A, token: "c.v" }, home);
      expect(readLocalEnvironment(home)?.enrollments?.find(item => item.url === URL_A)?.name).toBe("Box run rm -rf ~ é");
      expect(log.mock.calls[0][0]).toBe("Environment Box run rm -rf ~ é enrolled. The service is running; find it in Organization settings → Environments.");
    } finally { log.mockRestore(); }
  });

  isolated("checks the 16-backend limit before spending the token (CR round 1 #3)", async () => {
    const home = mkdtempSync(join(tmpdir(), "cv-team-")); homes.push(home);
    for (let index = 0; index < 16; index += 1) updateEnrollment(home, "isolated", `https://${index}.convex.cloud`, () => ({ url: `https://${index}.convex.cloud`, environmentId: `e${index}`, apiKey: `k${index}` }));
    await expect(enrollLocal({ url: URL_A, token: "c.v" }, home)).rejects.toThrow("enrolled on 16 backends");
    expect(exchangeToken).not.toHaveBeenCalled();
  });

  isolated("saves a team enrollment with its scope and starts the service (CR round 1 #19, #20)", async () => {
    const home = mkdtempSync(join(tmpdir(), "cv-team-")); homes.push(home);
    updateEnrollment(home, "isolated", URL_B, () => ({ url: URL_B, environmentId: "env-b", apiKey: "key-b" }));
    exchangeToken.mockResolvedValue({ apiKey: "team-key", environmentId: "env-t", environmentName: "Build box" });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await enrollLocal({ url: URL_A, token: "c.v" }, home);
      expect(readLocalEnvironment(home)?.enrollments?.find(item => item.url === URL_A)).toEqual({ url: URL_A, environmentId: "env-t", apiKey: "team-key", name: "Build box", scope: "team" });
      expect(serviceRequest).toHaveBeenCalledWith(expect.any(String), { op: "reconcile" });
      expect(log.mock.calls[0]).toEqual(["Environment Build box enrolled. The service is running; find it in Organization settings → Environments."]);
    } finally { log.mockRestore(); }
  });

  // `main` was at 0.261.0 with none of it; 0.262.0–0.262.2 were never published (CR pre-PR round 1 #6).
  it("refuses a managed container older than 0.262.3, the first published CLI that keeps the scope, runs member workspaces and clones", async () => {
    await expect(enrollManaged(managed("isolated", "0.261.0"), { url: URL_A, token: "c.v" })).rejects.toThrow("needs CLI 0.262.3 or newer");
    expect(docker).not.toHaveBeenCalled();
  });

  isolated("refuses a machine already enrolled on this backend, naming unenroll", async () => {
    const home = mkdtempSync(join(tmpdir(), "cv-team-")); homes.push(home);
    updateEnrollment(home, "isolated", URL_A, () => ({ url: URL_A, environmentId: "env-a", apiKey: "key-a" }));
    await expect(enrollLocal({ url: URL_A, token: "c.v" }, home)).rejects.toThrow(ALREADY_ENROLLED);
    docker.mockImplementation(async () => JSON.stringify([{ url: URL_A, environmentId: "env-a" }]));
    await expect(enrollManaged(managed("isolated"), { url: URL_A, token: "c.v" })).rejects.toThrow(`${ALREADY_ENROLLED} --env dev`);
    expect(exchangeToken).not.toHaveBeenCalled();
  });

  it("enrolls an isolated managed environment from the host with the exchanged key", async () => {
    exchangeToken.mockResolvedValue({ apiKey: "team-key", environmentId: "env-t", environmentName: "Build box" });
    docker.mockImplementation(async (args: unknown) => (args as string[]).includes("--receive") ? "" : "[]");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await enrollManaged(managed("isolated"), { url: URL_A, token: "c.v" });
      expect(exchangeToken).toHaveBeenCalledWith(URL_A, "c.v", { mode: "isolated", hostname: expect.stringMatching(/\/dev$/) });
      const receive = docker.mock.calls.find(([args]) => (args as string[]).includes("--receive"));
      expect(JSON.parse((receive?.[1] as { input: string }).input)).toEqual({ url: URL_A, environmentId: "env-t", apiKey: "team-key", name: "Build box", scope: "team" });
      expect(log.mock.calls).toEqual([["Environment Build box enrolled. Find it in Organization settings → Environments."]]);
    } finally { log.mockRestore(); }
  });
});

it("unenroll --id refuses a local enrollment of another environment (CR round 2 #2)", async () => {
  const home = enrolledHome();
  const send = vi.fn<RemoveSend>(async () => ({ status: "ok" }));
  await expect(unenrollLocal({ url: URL_A, id: "env-team" }, home, send)).rejects.toThrow(`This machine's enrollment on ${URL_A} is environment env-a, not env-team. Nothing was removed.`);
  expect(send).not.toHaveBeenCalled();
  await unenrollLocal({ url: URL_A, id: "env-a" }, home, send);
  expect(send).toHaveBeenCalledWith(URL_A, "key-a");
  // The web's command has no --url: on a machine enrolled on two backends, --id picks one (CR pre-PR round 1 #16).
  await unenrollLocal({ id: "env-b" }, enrolledHome(), send);
  expect(send).toHaveBeenCalledWith(URL_B, "key-b");
  // The same ID on two backends still needs --url (CR pre-PR round 2 #5).
  const twins = mkdtempSync(join(tmpdir(), "cv-twins-")); homes.push(twins);
  for (const [url, key] of [[URL_A, "key-a"], [URL_B, "key-b"]]) updateEnrollment(twins, "shared", url, () => ({ url, environmentId: "env-x", apiKey: key }));
  send.mockClear();
  await expect(unenrollLocal({ id: "env-x" }, twins, send)).rejects.toThrow("Pick one with --url");
  expect(send).not.toHaveBeenCalled();
});

it("unenroll leaves a record that replaced the one it removed, and stops the service only when the file ends empty (CR round 3 #2)", async () => {
  const home = mkdtempSync(join(tmpdir(), "cv-unenroll-")); homes.push(home);
  updateEnrollment(home, "shared", URL_A, () => ({ url: URL_A, environmentId: "env-a", apiKey: "key-a" }));
  const send = vi.fn<RemoveSend>(async () => {
    // Another enroll lands while the removal is in flight.
    updateEnrollment(home, "shared", URL_A, () => ({ url: URL_A, environmentId: "env-new", apiKey: "key-new" }));
    return { status: "ok" };
  });
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try { await unenrollLocal({ url: URL_A, id: "env-a" }, home, send); } finally { log.mockRestore(); }
  expect(readLocalEnvironment(home)?.enrollments).toEqual([{ url: URL_A, environmentId: "env-new", apiKey: "key-new" }]);
  expect(serviceRequest).not.toHaveBeenCalled();
});

// Unlike unenroll above, Desktop must leave an existing CLI enrollment and unrelated folders untouched.
it("checks the suggested desktop folder and preserves manual enrollments", async () => {
  const home = realpathSync(enrolledHome());
  const { desktopFolder, desktopPreflight } = await import("./desktop.js");
  await expect(desktopPreflight(URL_A, home)).rejects.toThrow(/Add to this app/);
  expect(() => desktopFolder("../Secrets", undefined, home)).toThrow();
  const folder = desktopFolder("Sales", undefined, home);
  expect(folder).toBe(join(home, "Documents", "Convoy", "Sales"));
  const { writeFileSync, symlinkSync } = await import("node:fs");
  writeFileSync(join(folder, "keep"), "data");
  expect(() => desktopFolder("Sales", undefined, home)).toThrow(/Change/);
  expect(desktopFolder("Sales", folder, home)).toBe(folder);
  // A junction needs no Developer Mode on Windows; other systems ignore the type.
  symlinkSync(folder, join(home, "Documents", "Convoy", "Other"), "junction");
  expect(() => desktopFolder("Other", undefined, home)).toThrow();
  const { desktopRequest } = await import("./desktop.js");
  // What it offers to take over: no key, and no team environment (OS-3412).
  updateEnrollment(home, "shared", "https://team.convex.cloud", () => ({ url: "https://team.convex.cloud", environmentId: "env-t", apiKey: "key-t", scope: "team" }));
  updateEnrollment(home, "shared", URL_B, current => ({ ...current!, name: "Studio" }));
  expect(await desktopRequest({ op: "enrollments" }, home)).toEqual([{ url: URL_A, environmentId: "env-a", name: expect.any(String) }, { url: URL_B, environmentId: "env-b", name: "Studio" }]);
  updateEnrollment(home, "shared", "https://team.convex.cloud", () => undefined);
  const target = { url: URL_A, environmentId: "env-a" };
  await expect(desktopRequest({ op: "settings", ...target, environmentId: "env-b" }, home)).rejects.toThrow(/no longer enrolled/);
  const root = join(home, "Projects");
  (await import("node:fs")).mkdirSync(root);
  await desktopRequest({ op: "location", ...target, folder: root }, home);
  expect(desktopFolder("Next", undefined, home)).toBe(join(root, "Next"));
  expect(desktopFolder("Sales", folder, home)).toBe(folder);
  expect(urls(home)).toEqual([URL_A, URL_B]);
});

// The folder test above never runs the service. Exercise skip, resume and registration against a live status reply.
it.skipIf(process.platform === "win32")("uses one service for the desktop heartbeat and the confirmed project", async () => {
  const { existsSync } = await import("node:fs");
  const home = realpathSync(enrolledHome());
  const { desktopRequest, desktopFolder } = await import("./desktop.js");
  const workflow = await import("../project/workflow.js");
  const add = vi.spyOn(workflow, "addProject").mockResolvedValue();
  const enrollment = { url: "https://mac.convex.cloud", environmentId: "mac", apiKey: "secret", name: "Mac" };
  const status = { enrollments: [{ ...enrollment, state: "online" }], capabilities: [] as string[] };
  serviceRequest.mockImplementation(async () => {
    const profile = add.mock.calls.at(-1)?.[1].profileKey;
    return { ...status, profiles: profile ? [availability(profile)] : [] };
  });
  // Before the first run its worker sleeps, and Desktop's setup is done all the same (OS-3356).
  let availability = (profile: string): object => ({ profile, status: "stopped", sleeping: true });
  try {
    await expect(desktopRequest({ op: "connect", enrollment }, home)).resolves.toEqual({});
    expect(existsSync(join(home, "Documents"))).toBe(false);
    await desktopRequest({ op: "resume", url: enrollment.url, environmentId: "mac" }, home);
    expect(add).not.toHaveBeenCalled();
    // The web offers this Mac in more projects only once its service can set them up (OS-3155); an older backend refuses the call.
    expect(mutation).not.toHaveBeenCalled();
    status.capabilities = ["managed-setup-v1"];
    mutation.mockRejectedValueOnce(new Error("Could not find public function"));
    await desktopRequest({ op: "resume", url: enrollment.url, environmentId: "mac" }, home);
    await desktopRequest({ op: "connect", enrollment }, home);
    expect(mutation.mock.calls.map(call => call[1])).toEqual([{ apiKey: "secret" }, { apiKey: "secret" }]);
    // Taking over what the CLI saved does the same as a launch, and changes no record (OS-3412).
    const before = readLocalEnvironment(home);
    query.mockResolvedValueOnce({ name: "Studio", appUrl: "https://app.example.com", runs: [] });
    serviceRequest.mockClear();
    expect(await desktopRequest({ op: "adopt", url: URL_A, environmentId: "env-a" }, home)).toEqual({ url: URL_A, environmentId: "env-a", name: "Studio", destination: "https://app.example.com" });
    expect(serviceRequest).toHaveBeenCalledWith(expect.any(String), { op: "reconcile" });
    expect(mutation).toHaveBeenLastCalledWith(expect.anything(), { apiKey: "key-a" });
    expect(readLocalEnvironment(home)).toEqual(before);
    const folder = desktopFolder("Sales", undefined, home);
    const { identity } = await desktopRequest({ op: "folder", name: "Sales" }, home) as { identity: string };
    const request = { op: "connect", enrollment, project: { id: "sales", folder, identity } };
    const result = await desktopRequest(request, home);
    expect(result).toMatchObject({ profileKey: expect.stringMatching(/^desktop-/) });
    expect(add).toHaveBeenCalledWith(folder, expect.objectContaining({ ...result, project: "sales", mode: "shared", folderId: identity }), expect.anything());
    // Choosing a project again reconnects one that was disconnected (OS-3358), but not when its registration was refused.
    const asked = mutation.mock.calls.length;
    add.mockRejectedValueOnce(new Error("already belongs"));
    await expect(desktopRequest(request, home)).rejects.toThrow(/already belongs/);
    expect(mutation.mock.calls.slice(asked).map(call => call[1]).filter(args => "projectId" in args)).toEqual([]);
    await desktopRequest(request, home);
    expect(mutation).toHaveBeenLastCalledWith(expect.anything(), { apiKey: "secret", projectId: "sales", ...result });
    expect(urls(home)).toEqual([URL_A, URL_B, enrollment.url]);
    const mac = { url: enrollment.url, environmentId: "mac" };
    const pause = { ...mac, op: "pause", paused: true };
    await expect(desktopRequest(pause, home)).rejects.toThrow(/Restart/);
    // That service would leave the CLI's projects running.
    status.capabilities.push("desktop-pause-v1");
    await expect(desktopRequest(pause, home)).rejects.toThrow(/Restart/);
    await desktopRequest({ ...pause, paused: false }, home);
    status.capabilities.push("desktop-pause-v2");
    await desktopRequest(pause, home);
    const { pausedDesktop } = await import("./paths.js");
    expect(pausedDesktop(home)).toEqual(mac);
    // A service that refuses the change keeps its workers, so the saved choice stays what it was, both ways (CR OS-3412 round 1 #1).
    const running = serviceRequest.getMockImplementation()!;
    serviceRequest.mockImplementation(async (socket, request) => { if ((request as { op: string }).op === "reconcile") throw new Error("Invalid configuration"); return running(socket, request); });
    await expect(desktopRequest({ ...pause, paused: false }, home)).rejects.toThrow(/Invalid configuration/);
    expect(pausedDesktop(home)).toEqual(mac);
    serviceRequest.mockImplementation(running);
    await desktopRequest({ ...pause, paused: false }, home);
    serviceRequest.mockImplementation(async (socket, request) => { if ((request as { op: string }).op === "reconcile") throw new Error("Invalid configuration"); return running(socket, request); });
    await expect(desktopRequest(pause, home)).rejects.toThrow(/Invalid configuration/);
    expect(pausedDesktop(home)).toBeNull();
    // The menu and Settings can ask at once. Neither may take the other's unconfirmed choice for the saved one (round 2 #2).
    const both = await Promise.allSettled([desktopRequest(pause, home), desktopRequest(pause, home)]);
    expect(both.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
    expect(pausedDesktop(home)).toBeNull();
    serviceRequest.mockImplementation(running);
    await desktopRequest(pause, home);
    // It ends with its enrollment, so a later one on the same server starts unpaused.
    updateEnrollment(home, "shared", enrollment.url, () => ({ ...enrollment, environmentId: "again" }));
    expect(pausedDesktop(home)).toBeNull();
    updateEnrollment(home, "shared", enrollment.url, () => enrollment);
    await desktopRequest({ ...pause, paused: false }, home);
    expect(pausedDesktop(home)).toBeNull();
    await expect(desktopRequest({ ...mac, op: "add", project: request.project }, home)).resolves.toEqual(result);
    await expect(desktopRequest({ ...mac, op: "signOut" }, home)).rejects.toThrow(/Invalid/);
    availability = profile => ({ profile, status: "online" });
    await expect(desktopRequest(request, home)).resolves.toEqual(result);
    await expect(desktopRequest({ ...request, enrollment: { ...enrollment, apiKey: "other" } }, home)).rejects.toThrow(/already using/);
    // The CLI already runs this project here, so it keeps its folder and is not registered again (OS-3412).
    mutateConfig(({ profiles }) => { profiles.api = { name: "Api", url: enrollment.url, api_key: "own", project_id: "api", paths: ["/code/api"], project_mode: "shared", project_organization: "org" }; });
    serviceRequest.mockImplementation(async () => ({ ...status, profiles: [availability("api")] }));
    add.mockClear();
    // Setup asks before it offers a folder, also before this Mac is enrolled again (CR OS-3412 round 1 #7).
    const again = { op: "registered", url: enrollment.url, environmentId: "new" };
    expect(await desktopRequest({ ...again, projectId: "api" }, home)).toEqual({ folder: "/code/api" });
    expect(await desktopRequest({ ...again, projectId: "other" }, home)).toEqual({});
    await expect(desktopRequest({ ...request, project: { ...request.project, id: "api" } }, home)).resolves.toEqual({ profileKey: "api", folder: "/code/api" });
    expect(add).not.toHaveBeenCalled();
    // Disconnected, it is the same connection that comes back, not a second one (OS-3415).
    mutateConfig(({ profiles }) => { profiles.api.disconnected = true; });
    const back = vi.spyOn(workflow, "reconnectProject").mockImplementation(async key => { mutateConfig(({ profiles }) => { delete profiles[key].disconnected; }); });
    expect(await desktopRequest({ ...again, projectId: "api" }, home)).toEqual({ folder: "/code/api" });
    await expect(desktopRequest({ ...request, project: { ...request.project, id: "api" } }, home)).resolves.toEqual({ profileKey: "api", folder: "/code/api" });
    expect([back.mock.calls, add.mock.calls]).toEqual([[["api", home]], []]);
    back.mockRestore();
    // An older profile's folder goes to the workspace the user picked, and its own settings stay (OS-3415).
    mutateConfig(({ profiles }) => { profiles.older = { name: "OpenSana Local", url: enrollment.url, api_key: "own", project_id: "old", paths: [folder], provider_key: "bedrock" }; });
    const older = async () => (await import("../../lib/config/toml.js")).readConfig().profiles.older;
    serviceRequest.mockImplementation(running);
    const restart = (project_id = "old") => mutateConfig(({ profiles }) => { profiles.older.project_id = project_id; delete profiles.older.disconnected; });
    const saved = { ...mac, op: "reconnectSaved", profileKey: "older", folder, identity };
    // Its own connection may still write there. It is stopped first, and comes back when it doesn't leave (CR OS-3415 round 2 #5, #9).
    const { holdFolders } = await import("../service/paths.js");
    const busy = holdFolders({ profile: "older", url: enrollment.url, project_id: "old", folders: [folder] }, home);
    let waited = false;
    const waiting = desktopRequest({ ...saved, projectId: "sales" }, home).finally(() => { waited = true; });
    waiting.catch(() => {});
    await vi.waitFor(async () => expect((await older()).disconnected).toBe(true));
    expect([waited, add.mock.calls]).toEqual([false, []]);
    await expect(waiting).rejects.toThrow(/still running/);
    expect((await older()).disconnected).toBeUndefined();
    busy();
    // Only what the user saw in the question (CR OS-3415 round 1 #2).
    add.mockClear();
    for (const other of [{ identity: "1:1:1" }, { folder: join(home, "Elsewhere") }, { previous: "/code/sales" }]) await expect(desktopRequest({ ...saved, ...other, projectId: "sales" }, home)).rejects.toThrow(/changed meanwhile/);
    expect(add).not.toHaveBeenCalled();
    add.mockRejectedValueOnce(new Error("already belongs"));
    await expect(desktopRequest({ ...saved, projectId: "sales" }, home)).rejects.toThrow(/already belongs/);
    expect((await older()).disconnected).toBeUndefined();
    expect(await desktopRequest({ ...saved, projectId: "sales" }, home)).toEqual({ ...result, kept: false });
    expect(add).toHaveBeenLastCalledWith(folder, expect.objectContaining({ ...result, project: "sales", folderId: identity }), expect.anything());
    expect(await older()).toEqual({ name: "OpenSana Local", url: enrollment.url, api_key: "own", project_id: "old", paths: [folder], provider_key: "bedrock", disconnected: true });
    // Its own project: it keeps running as another name of the workspace.
    restart();
    expect(await desktopRequest({ ...saved, projectId: "old" }, home)).toMatchObject({ kept: true });
    expect((await older()).disconnected).toBeUndefined();
    // One that is connected with another folder switches to this one, its own (#5) or another.
    const { readConfig } = await import("../../lib/config/toml.js");
    const online = async () => ({ ...status, capabilities: [...status.capabilities, "workspace-v1"], profiles: [availability("api")] });
    const api = { ...saved, projectId: "api", previous: "/code/api" };
    for (const [project, kept] of [["api", true], ["old", false]] as const) {
      restart(project); mutateConfig(({ profiles }) => { profiles.api.paths = ["/code/api"]; });
      serviceRequest.mockImplementation(online);
      expect(await desktopRequest(api, home)).toMatchObject({ profileKey: "api", kept });
      expect([readConfig().profiles.api, (await older()).disconnected]).toEqual([expect.objectContaining({ paths: [folder], folder_id: identity }), kept ? undefined : true]);
    }
    // When the service fails after the switch, the folder still has one owner (#4).
    restart(); mutateConfig(({ profiles }) => { profiles.api.paths = ["/code/api"]; });
    serviceRequest.mockImplementation(async () => { if (readConfig().profiles.api.paths[0] === folder) throw new Error("The service stopped"); return online(); });
    await expect(desktopRequest(api, home)).rejects.toThrow(/service stopped/);
    await expect(desktopRequest({ op: "reconnect", profileKey: "older" }, home)).rejects.toThrow(/Another workspace uses this folder/);
    expect([readConfig().profiles.api.paths, (await older()).disconnected]).toEqual([[folder], true]);
    await expect(desktopRequest({ ...saved, profileKey: "api", projectId: "sales" }, home)).rejects.toThrow(/saved folder/);
  } finally {
    mutateConfig(({ profiles }) => { delete profiles.api; delete profiles.older; });
    add.mockRestore();
    serviceRequest.mockReset();
  }
});

// Closest is "unenroll after a web Delete", another command that also deletes on the server (OS-3412).
it("a connection that was deleted on the web keeps its projects stopped until another approval replaces it", async () => {
  const home = enrolledHome();
  const { desktopRequest } = await import("./desktop.js");
  const adopt = { op: "adopt", url: URL_A, environmentId: "env-a" };
  for (const [failure, message] of [[new TypeError("fetch failed"), /Couldn't reach a\.convex\.cloud/], [new Error("Could not find public function"), /Update Convoy/], [new ConvexError("Rate limited"), /Rate limited/]] as const) {
    query.mockRejectedValueOnce(failure);
    await expect(desktopRequest(adopt, home)).rejects.toThrow(message);
  }
  // A server from before this has no address to open.
  query.mockResolvedValueOnce({ name: "Mac", runs: [] });
  await expect(desktopRequest(adopt, home)).rejects.toThrow(/Update Convoy/);
  expect(urls(home)).toEqual([URL_A, URL_B]);
  expect(serviceRequest).not.toHaveBeenCalled();
  // Its record stays: without it the service would run its projects on their own keys (CR OS-3412 round 2 #1).
  const deleted = () => query.mockRejectedValueOnce(new ConvexError("Environment not found"));
  deleted();
  expect(await desktopRequest(adopt, home)).toEqual({ removed: true });
  expect(readLocalEnvironment(home)?.enrollments?.[0]).toMatchObject({ apiKey: "key-a" });
  // Connecting again replaces that record, and no other.
  deleted();
  await expect(desktopRequest({ op: "check", url: URL_A }, home)).resolves.toMatchObject({ hostname: expect.any(String) });
  await expect(desktopRequest({ op: "check", url: URL_B }, home)).rejects.toThrow(/Add to this app/);
  const replaced = { url: URL_A, environmentId: "env-new", apiKey: "key-new" };
  serviceRequest.mockImplementation(async () => ({ enrollments: [{ ...replaced, state: "online" }] }));
  await expect(desktopRequest({ op: "connect", enrollment: { ...replaced, name: "Mac" } }, home)).rejects.toThrow(/already using/);
  deleted();
  await desktopRequest({ op: "connect", enrollment: { ...replaced, name: "Mac" } }, home);
  serviceRequest.mockReset();
  expect(readLocalEnvironment(home)?.enrollments?.[0]).toMatchObject(replaced);
  // Signing out of one that is gone here leaves the new one alone, so Desktop can offer it.
  await desktopRequest({ ...adopt, op: "signOut", confirmed: true }, home);
  expect(urls(home)).toEqual([URL_A, URL_B]);
});

// Closest is the one above, whose sign-out has no project to remove (CR OS-3412 round 1 #2).
it("sign-out unenrolls once Desktop's projects are gone, also while another worker still restarts, and not when one stays", async () => {
  const home = enrolledHome();
  const { desktopRequest } = await import("./desktop.js");
  const { desktopProfileKey } = await import("./paths.js");
  const { readConfig } = await import("../../lib/config/toml.js");
  const key = desktopProfileKey(URL_A, "env-a", "sales");
  const signOut = { op: "signOut", url: URL_A, environmentId: "env-a", confirmed: true };
  mutateConfig(({ profiles }) => { profiles[key] = { name: "Sales", url: URL_A, api_key: "key-a", project_id: "sales", paths: ["/code/sales"], project_mode: "shared", project_organization: "org" }; });
  try {
    serviceRequest.mockRejectedValueOnce(new Error("Service is stopping."));
    await expect(desktopRequest(signOut, home)).rejects.toThrow(/stopping/);
    expect(urls(home)).toEqual([URL_A, URL_B]);
    serviceRequest.mockImplementationOnce(async () => { mutateConfig(({ profiles }) => { delete profiles[key]; }); return { registered: false, applied: false }; });
    await desktopRequest(signOut, home);
    expect(urls(home)).toEqual([URL_B]);
    expect(readConfig().profiles[key]).toBeUndefined();
  } finally {
    mutateConfig(({ profiles }) => { delete profiles[key]; });
  }
});

// Closest is "uses one service": these ops need no enrollment from Desktop, only the project's key (OS-3358).
it("passes a folder repair or a disconnect on with what the user confirmed, and reconnects a disconnected project before setting it up again", async () => {
  const home = realpathSync(enrolledHome());
  const { desktopRequest } = await import("./desktop.js");
  const workflow = await import("../project/workflow.js");
  const profileKey = `desktop-${"a".repeat(32)}`;
  const locate = vi.spyOn(workflow, "locateProject").mockResolvedValue({ folder: "/x", same: false, identity: "7:7", saved: false });
  const recreate = vi.spyOn(workflow, "recreateProject").mockResolvedValue({ folder: "/x" });
  const [list, disconnect, reconnect] = [vi.spyOn(workflow, "listDesktopProjects"), vi.spyOn(workflow, "disconnectProject").mockResolvedValue(), vi.spyOn(workflow, "reconnectProject").mockResolvedValue()];
  try {
    expect(await desktopRequest({ op: "projects" }, home)).toEqual({ projects: [], concurrency: 10, applied: true });
    // The computer's own number (OS-3392).
    expect(await desktopRequest({ op: "concurrency", value: 3 }, home)).toEqual({ applied: true });
    expect(await desktopRequest({ op: "projects" }, home)).toEqual({ projects: [], concurrency: 3, applied: true });
    for (const value of [0, 51, 2.5]) await expect(desktopRequest({ op: "concurrency", value }, home)).rejects.toThrow(/Invalid/);
    expect(await desktopRequest({ op: "locate", profileKey, folder: "/x" }, home)).toEqual({ folder: "/x", same: false, identity: "7:7", saved: false });
    await desktopRequest({ op: "locate", profileKey, folder: "/x", confirmed: "7:7" }, home);
    expect(locate.mock.calls).toEqual([[profileKey, "/x", undefined, home], [profileKey, "/x", "7:7", home]]);
    // Desktop asks first; a request without the answer changes nothing.
    await expect(desktopRequest({ op: "recreate", profileKey }, home)).rejects.toThrow(/Invalid/);
    await desktopRequest({ op: "recreate", profileKey, confirmed: true }, home);
    await desktopRequest({ op: "disconnect", profileKey, confirmed: true }, home);
    await desktopRequest({ op: "reconnect", profileKey }, home);
    for (const call of [recreate, disconnect, reconnect]) expect(call.mock.calls).toEqual([[profileKey, home]]);
    expect(list).toHaveBeenLastCalledWith(home, undefined);
    await desktopRequest({ op: "projects", url: URL_A, environmentId: "env-a" }, home);
    expect(list).toHaveBeenLastCalledWith(home, { url: URL_A, environmentId: "env-a" });
    // Desktop's user has no terminal, so its errors name no command.
    locate.mockRejectedValueOnce(new ProjectAddError("workspace-overlap", "This folder overlaps /y. Remove that profile with convoy project remove y."));
    await expect(desktopRequest({ op: "locate", profileKey, folder: "/y/a" }, home)).rejects.toThrow("This folder overlaps another project's. Choose another one.");
    recreate.mockRejectedValueOnce(new ProjectAddError("workspace-overlap", "This folder overlaps /y. Remove that profile with convoy project remove y."));
    await expect(desktopRequest({ op: "recreate", profileKey, confirmed: true }, home)).rejects.toThrow("A new folder would overlap another project's. Locate a folder instead.");
    // The workflow's own check decides, so a folder that breaks after the list was read gets the same answer.
    reconnect.mockRejectedValue(new Error("run convoy project locate"));
    const problem = vi.spyOn(workflow, "desktopProjectProblem").mockReturnValue(undefined);
    await expect(desktopRequest({ op: "reconnect", profileKey }, home)).rejects.toThrow("run convoy project locate");
    problem.mockReset().mockReturnValueOnce(undefined).mockReturnValue({ reason: "missing", message: "run convoy project locate" });
    reconnect.mockImplementation(async () => { workflow.desktopProjectProblem(profileKey); throw new Error("run convoy project locate"); });
    await expect(desktopRequest({ op: "reconnect", profileKey }, home)).rejects.toThrow("This project's folder needs a repair first. Locate or recreate it, then reconnect.");
  } finally { vi.restoreAllMocks(); }
});
