import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigFile } from "../../lib/config/types.js";
const mocks = vi.hoisted(() => ({
  verify: vi.fn(), accounts: vi.fn(), runtimes: vi.fn(), sharedShell: vi.fn(), profilePrompt: vi.fn(), projectPrompt: vi.fn(), mutation: vi.fn(), service: vi.fn(), shell: vi.fn(), inspect: vi.fn(), prepare: vi.fn(), request: vi.fn(), check: vi.fn(), query: vi.fn(), close: vi.fn(), client: vi.fn(), httpClient: vi.fn(), probe: vi.fn(),
  syncInspects: { count: 0 },
  configPath: `${process.getBuiltinModule("node:os").tmpdir()}/cv-workflow-config-${process.pid}/convoy/config.toml`,
  state: { locked: false, broken: false, busy: false, config: { profiles: {} } as ConfigFile, mode: "isolated" as "shared" | "isolated", launcher: true, managedMounts: undefined as string[] | undefined },
}));
vi.mock("../environment/resolution.js", async (original) => ({ refuseSavedOnWindows: (await original<typeof import("../environment/resolution.js")>()).refuseSavedOnWindows, environmentMode: () => mocks.state.mode, recordEnvironmentMode: () => mocks.state.mode, chooseEnvironmentMode: vi.fn(async () => mocks.state.mode), managedMounts: () => mocks.state.managedMounts }));
vi.mock("../setup/prompts.js", () => ({
  promptProfileKey: mocks.profilePrompt,
  promptProjectSelect: mocks.projectPrompt,
}));
vi.mock("@inquirer/prompts", () => ({ select: vi.fn().mockResolvedValue("org"), input: vi.fn().mockResolvedValue("NEW") }));
const originalTTY = process.stdin.isTTY;
afterEach(() => { Object.defineProperty(process.stdin, "isTTY", { value: originalTTY, configurable: true }); });
vi.mock("../service/client.js", () => ({ serviceRequest: mocks.service, serviceEndpoint: () => "endpoint" }));
vi.mock("./launcher.js", () => ({ isProjectEnvironment: () => mocks.state.launcher,
  inspectProjectEnvironment: (...args: unknown[]) => { mocks.syncInspects.count++; return mocks.inspect(...args); },
  inspectProjectEnvironmentAsync: async () => mocks.inspect(), prepareProject: mocks.prepare, projectRequest: mocks.request, projectShell: mocks.shell, sharedShell: mocks.sharedShell, checkLauncher: mocks.check, projectAccounts: mocks.accounts, sharedRuntimeStates: mocks.runtimes }));
vi.mock("../service/paths.js", async (original) => ({ ...await original<typeof import("../service/paths.js")>(), verifyPrivateRecord: mocks.verify }));
vi.mock("../../lib/config/toml.js", async (original) => ({ requireHonoredOnWindows: (await original<typeof import("../../lib/config/toml.js")>()).requireHonoredOnWindows, windowsUnsupported: (what: string) => `${what} is unsupported on Windows.`, getConfigPath: () => mocks.configPath,
  readConfig: () => { if (mocks.state.broken) throw new Error("not TOML"); return mocks.state.config; },
  readRegistrationConfig: () => { if (process.platform === "win32") mocks.verify(mocks.configPath); return mocks.state.config; },
  mutateConfig: (fn: (config: ConfigFile) => unknown) => {
    if (mocks.state.busy) throw new Error("config.toml is locked");
    const next = structuredClone(mocks.state.config);
    mocks.state.locked = true;
    let result;
    try { result = fn(next); } finally { mocks.state.locked = false; }
    mocks.state.config = next;
    return result;
  },
}));
vi.mock("../../lib/config/convex-client.js", () => ({ createConvexClient: mocks.client, createConvexHttpClient: mocks.httpClient }));
vi.mock("convex/browser", () => ({ ConvexHttpClient: class { query = async () => null; } }));
vi.mock("../../lib/config/credentials/store.js", () => ({ CredentialStore: class { read() { return { entries: {}, bindings: {} }; } } }));
import { ServiceUnavailableError } from "../service/errors.js";
import { acquireLock, foldersInUse, holdFolders, leasePath } from "../service/paths.js";
import { projectIdentity } from "./validators.js";
import { chooseEnvironmentMode } from "../environment/resolution.js";
import { addProjectGuided, addProject, checkProject, readProjectAccounts, listProjects, loginProject, openProjectShell, removeProject, configureProject, setConcurrency, setProjectConcurrency, desktopProjectProblem, disconnectProject, listDesktopProjects, locateProject, reconnectProject, recreateProject, folderWatch, saveFolderIdentities, isDisconnected, unregisterProject } from "./workflow.js";
import { desktopProfileKey, folderIdentity, updateEnrollment } from "../environment/paths.js";
import { CredentialStore } from "../../lib/config/credentials/store.js";
import { stubPlatform } from "../../__tests__/test-helpers.js";

const options = { url: "https://example.convex.cloud", apiKey: "secret", project: "project-a", profileKey: "a", nonInteractive: true };
// The isolated launcher's /workspace children, managed Docker paths and symlinks: Linux and macOS only. Windows refuses isolation first.
const ON_WINDOWS = process.platform === "win32";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.service.mockRejectedValue(new ServiceUnavailableError("offline"));
  mocks.state.config = { profiles: {} };
  mocks.state.mode = "isolated";
  mocks.state.launcher = true;
  mocks.state.managedMounts = undefined;
  mocks.inspect.mockReturnValue({ workspace: "/workspace", registrations: [] });
  mocks.client.mockReturnValue({ query: mocks.query, mutation: mocks.mutation, close: mocks.close });
  mocks.httpClient.mockReturnValue({ query: mocks.probe });
  mocks.probe.mockResolvedValue({ kind: "unscoped" });
  mocks.query.mockImplementation(async (_query, _args) => {
    return mocks.query.mock.calls.length % 2 === 1
      ? [{ _id: "project-a", name: "A", alias: "A", organizationId: "org", organizationName: "Org" }]
      : { kind: "organization", organizationId: "org", projectIds: ["project-a"] };
  });
  mocks.prepare.mockImplementation((request) => {
    const entry = { ...request, uid: 20000, active: false, status: "stopped" };
    mocks.inspect.mockReturnValue({ workspace: "/workspace", registrations: [entry] });
    return entry;
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("local project workflow", () => {
  it.skipIf(ON_WINDOWS)("prepares outside the config lock and rechecks conflicting writes", async () => {
    mocks.prepare.mockImplementation((request) => {
      expect(mocks.state.locked).toBe(false);
      mocks.state.config.profiles.a = { name: "Other", url: options.url, api_key: "other", project_id: "other", paths: ["/elsewhere"] };
      const entry = { ...request, uid: 20000, active: false, status: "stopped" };
      mocks.inspect.mockReturnValue({ workspace: "/workspace", registrations: [entry] });
      return entry;
    });
    await expect(addProject("a", options)).rejects.toThrow("different registration");
    expect(mocks.state.config.profiles.a.project_id).toBe("other");
  });
  it.skipIf(ON_WINDOWS)("keeps shared identity enabled until its last profile is removed", async () => {
    await addProject("a", options);
    mocks.state.config.profiles.alias = structuredClone(mocks.state.config.profiles.a);
    await removeProject("a", true);
    expect(mocks.request).not.toHaveBeenCalled();
    await removeProject("alias", true);
    expect(mocks.request).toHaveBeenCalledOnce();
  });
  it("shows pending reservations without a saved profile", async () => {
    mocks.inspect.mockReturnValue({ workspace: "/workspace", registrations: [{ identity: "a".repeat(64), path: "/workspace/pending", uid: 20001, active: false, status: "pending" }] });
    await listProjects(true);
    expect(JSON.parse(vi.mocked(console.log).mock.calls.at(-1)![0])).toEqual([expect.objectContaining({ path: "/workspace/pending", uid: 20001, status: "pending" })]);
  });
  it.skipIf(ON_WINDOWS)("registers and repeats an identical add without changing identity", async () => {
    await addProject("a", options);
    const saved = structuredClone(mocks.state.config);
    await addProject("a", options);
    expect(mocks.state.config).toEqual(saved);
    expect(saved.profiles.a.paths).toEqual(["/workspace/a"]);
    expect(saved.profiles.a.project_isolation?.identity).toMatch(/^[a-f0-9]{64}$/);
    expect(mocks.close).toHaveBeenCalledTimes(2);
  });
  it.skipIf(ON_WINDOWS)("registers a team workspace under its member's identity, with the machine key that minted its worker key (OS-2685)", async () => {
    const alice = { kind: "member" as const, userId: "alice" };
    await addProject("os", { ...options, profileKey: "os", team: { identity: alice, environmentKeyId: "machine-key-id" } });
    expect(mocks.prepare).toHaveBeenCalledWith(expect.objectContaining({ identity: projectIdentity(options.url, "org", "project-a", alice), path: "/workspace/os" }));
    expect(mocks.state.config.profiles.os.project_isolation).toEqual({
      identity: projectIdentity(options.url, "org", "project-a", alice), organization_id: "org",
      execution_identity: { kind: "member", user_id: "alice" }, environment_key_id: "machine-key-id",
    });
    expect(mocks.mutation).not.toHaveBeenCalled();
  });
  it.skipIf(ON_WINDOWS)("retains connection settings when refreshing an existing registration", async () => {
    await addProject("a", options);
    mocks.state.config.profiles.a.concurrency = 7;
    mocks.state.config.profiles.a.isolated = true;
    await addProject("a", options);
    expect(mocks.state.config.profiles.a.concurrency).toBe(7);
    expect(mocks.state.config.profiles.a.isolated).toBe(true);
  });
  it.skipIf(ON_WINDOWS)("keeps configuration unchanged when clone/preparation fails", async () => {
    mocks.prepare.mockImplementation(() => { throw new Error("Clone failed"); });
    await expect(addProject("a", { ...options, clone: "https://example.com/repo.git" })).rejects.toThrow("Clone failed");
    expect(mocks.state.config.profiles).toEqual({});
    expect(mocks.close).toHaveBeenCalled();
  });
  it("rejects incomplete non-interactive input without contacting the backend", async () => {
    await expect(addProject("a", { nonInteractive: true })).rejects.toThrow("requires");
    expect(mocks.client).not.toHaveBeenCalled();
  });
  it("settles the environment mode, from --mode, before reading the path", async () => {
    await expect(addProject("a", { nonInteractive: true, mode: "isolated" })).rejects.toThrow("requires");
    expect(chooseEnvironmentMode).toHaveBeenCalledWith("isolated", false);
  });
  it("rejects traversal before normalized paths can hide it", async () => {
    await expect(addProject("a/../b", options)).rejects.toThrow(/path|folder|traversal/i);
    expect(mocks.prepare).not.toHaveBeenCalled();
  });
  it.skipIf(ON_WINDOWS)("rejects an insecure URL before sending credentials", async () => {
    await expect(addProject("a", { ...options, url: "http://example.com" })).rejects.toThrow(/HTTPS/);
    expect(mocks.client).not.toHaveBeenCalled();
  });
  it.skipIf(ON_WINDOWS)("does not overwrite a conflicting profile", async () => {
    mocks.state.config.profiles.a = { name: "Legacy", url: options.url, api_key: "old", project_id: "other", paths: ["/other"] };
    await expect(addProject("a", options)).rejects.toThrow("different registration");
    expect(mocks.prepare).not.toHaveBeenCalled();
  });
  it.skipIf(ON_WINDOWS)("saves and clears a profile's concurrency without a service, never on a remote target (OS-2612)", async () => {
    await addProject("a", options);
    expect(await setProjectConcurrency("a", 8, false)).toContain("next connects");
    expect(mocks.state.config.profiles.a.concurrency).toBe(8);
    await setProjectConcurrency("a", null, false);
    expect(mocks.state.config.profiles.a).not.toHaveProperty("concurrency");
    await expect(setProjectConcurrency("a", 8, false, false)).rejects.toThrow("offline");
    expect(mocks.state.config.profiles.a).not.toHaveProperty("concurrency");
    expect(() => configureProject("missing", 3)).toThrow("Unknown service profile");
    // The registration the user confirmed, not whichever has its key by now (OS-2981).
    expect(() => configureProject("a", 3, "another")).toThrow("Project registration changed.");
    expect(mocks.state.config.profiles.a).not.toHaveProperty("concurrency");
  });
  // Closest is the one above, whose number belongs to one project.
  it.skipIf(ON_WINDOWS)("saves and clears the computer's threads at once, next to its other settings (OS-3392)", async () => {
    mocks.state.config.settings = { default_profile: "a" };
    expect(await setConcurrency(3)).toEqual({ applied: true, desktop: false });
    expect(mocks.state.config.settings).toEqual({ default_profile: "a", concurrency: 3 });
    mocks.state.config.profiles[`desktop-${"a".repeat(32)}`] = { name: "A", url: options.url, api_key: "k", project_id: "p", paths: ["/a"] };
    expect(await setConcurrency(null)).toEqual({ applied: true, desktop: true });
    // It keeps its number then (CR round 1 #16). The first request is without a service.
    mocks.service.mockRejectedValueOnce(new Error("Invalid configuration"));
    mocks.service.mockResolvedValueOnce({ profiles: [], concurrency: 3 });
    expect(await setConcurrency(null)).toEqual({ applied: false, desktop: true });
    // An older service takes the request and knows no number (CR OS-3392 round 3 #6).
    mocks.service.mockResolvedValueOnce({ applied: true }).mockResolvedValueOnce({ profiles: [] });
    expect(await setConcurrency(null)).toEqual({ applied: false, desktop: true });
    // It runs but gives no answer, so nobody knows (CR OS-3156 #5).
    mocks.service.mockResolvedValueOnce({ applied: true }).mockRejectedValueOnce(new Error("timed out"));
    expect(await setConcurrency(null)).toEqual({ applied: false, desktop: true });
    mocks.service.mockResolvedValueOnce({ applied: false }).mockResolvedValueOnce({ profiles: [], concurrency: 10 });
    expect(await setConcurrency(null)).toEqual({ applied: true, desktop: true });
    expect(mocks.state.config.settings).toEqual({ default_profile: "a" });
  });
  it("reports a running project's saved concurrency as pending until reload (OS-2612)", async () => {
    mocks.service.mockResolvedValueOnce({ applied: false }).mockResolvedValueOnce({ applied: true });
    expect(await setProjectConcurrency("a", 8, false)).toContain("convoy service reload --profile a --interrupt");
    expect(await setProjectConcurrency("a", 8, true)).toContain("reloaded");
    expect(mocks.service).toHaveBeenLastCalledWith("endpoint", { op: "project.configure", profile: "a", concurrency: 8, interrupt: true });
  });
  it.skipIf(ON_WINDOWS)("refuses active removal without losing the profile or default", async () => {
    await addProject("a", options);
    mocks.state.config.settings = { default_profile: "a" };
    mocks.request.mockImplementationOnce(() => { throw new Error("Project is active"); });
    await expect(removeProject("a", true)).rejects.toThrow("active");
    expect(mocks.state.config.settings.default_profile).toBe("a");
    await removeProject("a", true);
    expect(mocks.state.config.profiles).toEqual({});
    expect(mocks.state.config.settings.default_profile).toBeUndefined();
  });
  it.skipIf(ON_WINDOWS)("prints no credentials in local JSON listings", async () => {
    await addProject("a", options);
    vi.mocked(console.log).mockClear();
    await listProjects(true);
    expect(vi.mocked(console.log).mock.calls.flat().join(" ")).not.toContain("secret");
  });
});

it.skipIf(ON_WINDOWS)("rejects profile keys the service cannot accept before registration", async () => {
  await expect(addProject("a", { ...options, profileKey: "a".repeat(81) })).rejects.toThrow("80");
  expect(mocks.prepare).not.toHaveBeenCalled();
});


it.skipIf(ON_WINDOWS)("routes a prepared registration to the service without a local config write", async () => {
  mocks.service.mockResolvedValue({ v: 1, id: "id", ok: true, registered: true, applied: true });
  await addProject("a", options);
  expect(mocks.state.config.profiles).toEqual({});
  expect(mocks.service).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ op: "project.add" }));
});

it.skipIf(ON_WINDOWS)("does not replay a service mutation offline after an uncertain outcome", async () => {
  mocks.service.mockRejectedValue(new Error("operation outcome is unknown"));
  await expect(addProject("a", options)).rejects.toThrow("unknown");
  expect(mocks.state.config.profiles).toEqual({});
});

it.skipIf(ON_WINDOWS)("skips lease-taking preparation for repeated live registrations", async () => {
  await addProject("a", options);
  mocks.prepare.mockClear();
  mocks.service.mockResolvedValue({ v: 1, id: "id", ok: true, registered: true, applied: true });
  await addProject("a", options);
  expect(mocks.prepare).not.toHaveBeenCalled();
});

it.skipIf(ON_WINDOWS)("rejects oversized registrations before writing a service-incompatible profile", async () => {
  mocks.query.mockImplementation(async () => mocks.query.mock.calls.length % 2 === 1
    ? [{ _id: "project-a", name: "A".repeat(33000), alias: "A", organizationId: "org", organizationName: "Org" }]
    : { kind: "organization", organizationId: "org", projectIds: ["project-a"] });
  await expect(addProject("a", options)).rejects.toThrow(/large|snapshot|registration/i);
  expect(mocks.state.config.profiles).toEqual({});
});

it.skipIf(ON_WINDOWS)("repeats a live clone registration without reacquiring its execution lease", async () => {
  // A web setup's clone token (OS-2675) goes to the launcher for that clone only, never into config.toml.
  await addProject("a", { ...options, clone: "https://example.com/repo.git", cloneToken: "ghs_secret" });
  expect(mocks.prepare).toHaveBeenCalledWith(expect.objectContaining({ clone: "https://example.com/repo.git", token: "ghs_secret" }));
  expect(JSON.stringify(mocks.state.config)).not.toContain("ghs_secret");
  mocks.prepare.mockClear();
  await addProject("a", { ...options, clone: "https://example.com/repo.git" });
  expect(mocks.prepare).not.toHaveBeenCalled();
  // A team workspace's clones (OS-2687) go the same way, each with its own token.
  const repositories = [{ url: "https://github.com/acme/app.git", folder: "app", token: "ghs_app" }, { url: "https://github.com/acme/api.git", folder: "api", token: "ghs_api" }];
  mocks.state.config.profiles = {};
  mocks.inspect.mockReturnValue({ workspace: "/workspace", registrations: [] });
  await addProject("a", { ...options, repositories });
  expect(mocks.prepare).toHaveBeenCalledWith(expect.objectContaining({ repositories }));
  expect(JSON.stringify(mocks.state.config)).not.toContain("ghs_");
});


describe("create and register", () => {
  const creation = {
    url: options.url,
    apiKey: "control-secret",
    profileKey: "a",
    nonInteractive: true,
    create: true,
    org: "org",
    projectName: "New A",
    projectAlias: "NEW",
  };
  beforeEach(() => {
    mocks.query.mockImplementation(async (ref) => {
      switch (getFunctionName(ref)) {
        case "projects/core:listAccessible":
          return [];
        case "organizations/core:listForUser":
          return [{ _id: "org", name: "Org", slug: "org" }];
        case "apiKeys/core:currentScope":
          return { kind: "unscoped" };
      }
    });
    mocks.mutation.mockImplementation(async (ref) =>
      getFunctionName(ref) === "projects/core:create" ? "new-project" : { id: "worker-key-id", key: "worker-secret" }
    );
    mocks.client.mockImplementation(({ apiKey }) =>
      apiKey === "worker-secret"
        ? {
            query: vi.fn().mockResolvedValue({ kind: "organization", organizationId: "org", projectIds: ["new-project"] }),
            close: mocks.close,
          }
        : { query: mocks.query, mutation: mocks.mutation, close: mocks.close }
    );
  });
  it.skipIf(ON_WINDOWS)("returns the created identity on preparation failure without printing secrets", async () => {
    mocks.prepare.mockImplementation(() => { throw new Error("control-secret worker-secret"); });
    const result = await addProjectGuided("a", creation);
    expect(result).toMatchObject({ ok: false, projectId: "new-project", phase: "preparation", retrySafe: true });
    expect(console.log).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("secret");
  });
  it.skipIf(ON_WINDOWS)("saves a validated key before failed reconciliation and reuses it on retry", async () => {
    mocks.service.mockRejectedValue(new Error("connection lost"));
    const result = await addProjectGuided("a", creation);
    expect(result).toMatchObject({ ok: false, registered: true, phase: "registration", retrySafe: true });
    expect(mocks.state.config.profiles.a.api_key).toBe("worker-secret");
    mocks.mutation.mockClear();
    mocks.query.mockImplementation(async ref => {
      switch (getFunctionName(ref)) {
        case "projects/core:listAccessible": return [{ _id: "new-project", name: "New A", alias: "NEW", organizationId: "org", organizationName: "Org" }];
        case "apiKeys/core:currentScope": return { kind: "unscoped" };
        case "apiKeys/core:canReuseProjectKey": return true;
      }
    });
    mocks.service.mockResolvedValue({ applied: true });
    expect(await addProjectGuided("a", { ...options, apiKey: "control-secret", project: result.projectId })).toMatchObject({ ok: true, applied: true });
    expect(mocks.mutation).not.toHaveBeenCalled();
  });
  it.skipIf(ON_WINDOWS)("blocks blind retry when remote creation has no confirmed result", async () => {
    mocks.mutation.mockRejectedValue(new Error("control-secret"));
    expect(await addProjectGuided("a", creation)).toEqual({ ok: false, registered: false, applied: false, retrySafe: false, phase: "creation" });
    expect(console.log).not.toHaveBeenCalled();
  });
  it.skipIf(ON_WINDOWS)("blocks blind retry when worker key issuance has no confirmed result", async () => {
    mocks.mutation.mockImplementation(async ref => {
      if (getFunctionName(ref) === "projects/core:create") return "new-project";
      throw new Error("worker-secret");
    });
    expect(await addProjectGuided("a", creation)).toMatchObject({ ok: false, phase: "key", retrySafe: false, projectId: "new-project" });
    expect(mocks.state.config.profiles).toEqual({});
  });
  it.skipIf(ON_WINDOWS)("passes only the narrowed worker key to the running service", async () => {
    mocks.service.mockResolvedValue({ applied: true });
    await addProject("a", creation);
    expect(mocks.service).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        op: "project.add",
        registration: expect.objectContaining({
          profile: expect.objectContaining({ api_key: "worker-secret", project_id: "new-project" }),
        }),
      })
    );
    expect(JSON.stringify(mocks.service.mock.calls)).not.toContain("control-secret");
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain("worker-secret");
  });
  it.skipIf(ON_WINDOWS)("retains and reports remote identity after clone failure", async () => {
    mocks.prepare.mockImplementation(() => {
      throw new Error("Clone failed");
    });
    await expect(addProject("a", creation)).rejects.toThrow("Clone failed");
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("--project new-project"));
    expect(mocks.state.config.profiles).toEqual({});
    expect(mocks.mutation.mock.calls.length).toBe(1);
  });
  it.skipIf(ON_WINDOWS).each([true, false])("reuses a saved worker key only when the backend confirms its source link: %s", async (reusable) => {
    await addProject("a", creation);
    mocks.mutation.mockClear();
    mocks.query.mockImplementation(async (ref) => {
      switch (getFunctionName(ref)) {
        case "projects/core:listAccessible":
          return [{ _id: "new-project", name: "New A", alias: "NEW", organizationId: "org", organizationName: "Org" }];
        case "apiKeys/core:currentScope":
          return { kind: "unscoped" };
        case "apiKeys/core:canReuseProjectKey":
          return reusable;
      }
    });
    await addProject("a", { url: options.url, apiKey: "control-secret", profileKey: "a", project: "new-project", nonInteractive: true });
    expect(mocks.mutation.mock.calls.length).toBe(reusable ? 0 : 1);
    expect(mocks.state.config.profiles.a.api_key).toBe("worker-secret");
  });
  // The reuse test above has no environment key; this one checks the id rides along on issue and reuse.
  it.skipIf(ON_WINDOWS)("records the environment key that minted the worker key, and keeps it on reuse (OS-2668)", async () => {
    mocks.mutation.mockImplementation(async (ref) =>
      getFunctionName(ref) === "projects/core:create" ? "new-project" : { id: "worker-key-id", key: "worker-secret", environmentKeyId: "environment-key-id" }
    );
    await addProject("a", creation);
    expect(mocks.state.config.profiles.a.project_isolation).toMatchObject({ environment_key_id: "environment-key-id" });
    mocks.query.mockImplementation(async (ref) => {
      switch (getFunctionName(ref)) {
        case "projects/core:listAccessible": return [{ _id: "new-project", name: "New A", alias: "NEW", organizationId: "org", organizationName: "Org" }];
        case "apiKeys/core:currentScope": return { kind: "unscoped" };
        case "apiKeys/core:canReuseProjectKey": return true;
      }
    });
    await addProject("a", { url: options.url, apiKey: "control-secret", profileKey: "a", project: "new-project", nonInteractive: true });
    expect(mocks.state.config.profiles.a.project_isolation).toMatchObject({ environment_key_id: "environment-key-id" });
  });
  it("reads the launcher registry only off the event loop, so a service setup never blocks (CR round 1 #3)", async () => {
    mocks.syncInspects.count = 0;
    mocks.service.mockResolvedValue({ applied: true });
    await addProjectGuided("a", creation);
    mocks.service.mockRejectedValue(new ServiceUnavailableError("offline"));
    await addProject("b", { ...creation, profileKey: "b" }).catch(() => {});
    expect(mocks.syncInspects.count).toBe(0);
  });
  it.skipIf(ON_WINDOWS)("rejects invalid local input before creating a project", async () => {
    await expect(addProject("a", { ...creation, profileKey: "INVALID" })).rejects.toThrow("Invalid profile key");
    expect(mocks.mutation.mock.calls.length).toBe(0);
  });
  it("rejects paths outside the workspace before creating a project", async () => {
    await expect(addProject("/outside/a", creation)).rejects.toThrow(/direct child/);
    expect(mocks.mutation.mock.calls.length).toBe(0);
  });
});

describe("creation local preflight", () => {
  it.skipIf(ON_WINDOWS).each(["prompt-key", "selector", "overlap"])("rejects %s before creating remotely", async (scenario) => {
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    mocks.profilePrompt.mockResolvedValue("a");
    mocks.projectPrompt.mockResolvedValue("__create__");
    mocks.state.config.profiles.a = {
      name: "Existing",
      url: options.url,
      api_key: "existing",
      project_id: "other",
      paths: ["/workspace/a"],
    };
    mocks.query.mockImplementation(async (ref) => {
      switch (getFunctionName(ref)) {
        case "projects/core:listAccessible":
          return [];
        case "apiKeys/core:currentScope":
          return { kind: "unscoped" };
        case "organizations/core:listForUser":
          return [{ _id: "org", name: "Org", slug: "org" }];
      }
    });
    mocks.mutation.mockResolvedValue("new-project");
    await expect(
      addProject("a", {
        url: options.url,
        apiKey: "setup",
        create: scenario !== "selector",
        ...(scenario === "selector" ? {} : { org: "org", projectName: "New", projectAlias: "NEW" }),
        profileKey: scenario === "prompt-key" ? undefined : scenario === "overlap" ? "new" : "a",
      })
    ).rejects.toThrow(/Profile|overlap/);
    expect(mocks.mutation.mock.calls.length).toBe(0);
  });
});

it.skipIf(ON_WINDOWS)("rejects an unsuitable source before creating a remote project", async () => {
  mocks.query.mockImplementation(async (ref) => {
    switch (getFunctionName(ref)) {
      case "projects/core:listAccessible":
        return [];
      case "apiKeys/core:currentScope":
        return { kind: "unscoped" };
      case "apiKeys/core:validateWorkerSetupKey":
        throw new Error("Use a manual setup key");
      case "organizations/core:listForUser":
        return [{ _id: "org", name: "Org", slug: "org" }];
    }
  });
  mocks.mutation.mockResolvedValue("new-project");
  mocks.prepare.mockImplementation(() => {
    throw new Error("Reached workspace preparation");
  });
  await expect(
    addProject("a", {
      url: options.url,
      apiKey: "login-key",
      profileKey: "a",
      nonInteractive: true,
      create: true,
      org: "org",
      projectName: "New",
      projectAlias: "NEW",
    })
  ).rejects.toThrow("manual setup key");
  expect(mocks.mutation.mock.calls.length).toBe(0);
  expect(mocks.prepare).not.toHaveBeenCalled();
});

it.skipIf(ON_WINDOWS).each(["path", "profile-conflict", "workspace-overlap", "project-unavailable", "key-scope", "clone-mismatch"])("reports a safe specific registration reason: %s", async reason => {
  let directory = "a";
  let input: Parameters<typeof addProject>[1] = { ...options };
  if (reason === "path") directory = "nested/child";
  if (reason === "profile-conflict") mocks.state.config.profiles.a = { name: "Other", url: options.url, api_key: "secret", project_id: "other", paths: ["/other"] };
  if (reason === "workspace-overlap") mocks.state.config.profiles.other = { name: "Other", url: options.url, api_key: "secret", project_id: "other", paths: ["/workspace/a"] };
  if (reason === "project-unavailable") mocks.query.mockResolvedValue([]);
  if (reason === "key-scope") mocks.query.mockImplementation(async ref => getFunctionName(ref) === "projects/core:listAccessible" ? [{ _id: "project-a", name: "A", alias: "AA", organizationId: "org", organizationName: "Org" }] : { kind: "organization", organizationId: "other", projectIds: ["project-a"] });
  if (reason === "clone-mismatch") {
    await addProject("a", { ...options, clone: "https://example.com/first.git" });
    input = { ...options, clone: "https://example.com/second.git" };
  }
  expect(await addProjectGuided(directory, input)).toMatchObject({ ok: false, reason, retrySafe: true });
});

it.skipIf(ON_WINDOWS)("names the overlapping profile, its folder and the fix (OS-2298)", async () => {
  mocks.state.config.profiles["os-local"] = { name: "Other", url: options.url, api_key: "secret", project_id: "other", paths: ["/workspace/a"] };
  await expect(addProject("a", options)).rejects.toThrow('This folder overlaps /workspace/a, the folder of profile "os-local". Choose another folder, or remove that profile with convoy project remove os-local.');
  mocks.state.config.profiles["os-local"].paths = ["/workspace/b"];
  await expect(addProject("b-worktrees", options)).rejects.toThrow('This folder overlaps /workspace/b-worktrees, where profile "os-local" keeps its worktrees.');
});

// These registrations are isolated; the shared login is covered below.
describe.skipIf(ON_WINDOWS)("project login", () => {
  const identity = "a".repeat(64);
  const worker = (patch: object) => ({ profiles: [{ profile: "a", identity, status: "online", activeRuns: 0, ...patch }], pid: 1, stopping: false });
  beforeEach(() => { mocks.state.config = { profiles: { a: { paths: ["/workspace/a"], project_isolation: { identity } } } } as unknown as ConfigFile; });
  it("pauses a live project, runs only the login, then reloads and waits for online", async () => {
    const replies = [worker({ status: "failed", warning: "old" }), { applied: true }, { applied: true }, worker({ status: "connecting" }), worker({})];
    mocks.service.mockImplementation(async () => replies.shift());
    await loginProject("a", "codex", false, 5_000, 1);
    expect(mocks.service.mock.calls.map(([, request]) => request)).toEqual([
      { op: "status" }, { op: "reconcile", profile: "a", interrupt: true, pause: true },
      { op: "reconcile", profile: "a", interrupt: true }, { op: "status" }, { op: "status" }]);
    expect(mocks.shell).toHaveBeenCalledWith(identity, undefined, "codex");
  });
  it("keeps waiting through a runtime notice while the project connects", async () => {
    const replies = [worker({}), { applied: true }, { applied: true }, worker({ status: "connecting", warning: "Claude Code is not logged in for this project." }), worker({})];
    mocks.service.mockImplementation(async () => replies.shift());
    await loginProject("a", "codex", false, 5_000, 1);
    expect(replies).toEqual([]);
  });
  it("runs the Antigravity login inside an isolated project (OS-2475)", async () => {
    const replies = [worker({}), { applied: true }, { applied: true }, worker({})];
    mocks.service.mockImplementation(async () => replies.shift());
    await loginProject("a", "antigravity", false, 5_000, 1);
    expect(mocks.shell).toHaveBeenCalledWith(identity, undefined, "antigravity");
    await openProjectShell("a", undefined, undefined, "antigravity");
    expect(mocks.shell).toHaveBeenLastCalledWith(identity, undefined, "antigravity");
  });
  it("refuses to stop active runs without --interrupt", async () => {
    mocks.service.mockResolvedValue(worker({ activeRuns: 2 }));
    await expect(loginProject("a", "codex", false)).rejects.toThrow("Add --interrupt");
    expect(mocks.shell).not.toHaveBeenCalled();
  });
  it("resumes the project when the login fails", async () => {
    mocks.service.mockResolvedValueOnce(worker({})).mockResolvedValue({ applied: true });
    mocks.shell.mockRejectedValueOnce(new Error("Runtime login exited with status 1."));
    await expect(loginProject("a", "claude-code", false)).rejects.toThrow("status 1");
    expect(mocks.service.mock.calls.at(-1)?.[1]).toEqual({ op: "reconcile", profile: "a", interrupt: true });
  });
  it("only logs in when no service runs", async () => {
    await loginProject("a", "codex", false);
    expect(mocks.shell).toHaveBeenCalledWith(identity, undefined, "codex");
    expect(mocks.service).toHaveBeenCalledTimes(1);
  });
});

describe("shared Docker project paths (OS-2251)", () => {
  beforeEach(() => { mocks.state.mode = "shared"; mocks.state.managedMounts = ["/Users/me/code"]; });
  // A mount root is refused only when it is or would become a git repo (OS-2521).
  it.skipIf(ON_WINDOWS).each([["/Users/me/code", /Mount its parent/, "https://github.com/acme/app.git"], ["/home/node/app", /under \/workspace or a mounted folder/, undefined]])("refuses %s before contacting the backend", async (directory, message, clone) => {
    await expect(addProject(directory, { ...options, clone })).rejects.toThrow(message);
    await expect(addProjectGuided(directory, { ...options, clone })).resolves.toMatchObject({ ok: false, reason: "path" });
    expect(mocks.client).not.toHaveBeenCalled();
  });
});

describe("shared project shell and login (OS-2248)", () => {
  const profile = { url: "https://example.convex.cloud", api_key: "k", project_id: "p", paths: ["/code/a"], project_mode: "shared", project_organization: "org" };
  const identity = projectIdentity(profile.url, "org", "p");
  beforeEach(() => {
    mocks.state.mode = "shared";
    mocks.state.config = { profiles: { a: profile } } as unknown as ConfigFile;
    mocks.service.mockResolvedValue({ profiles: [{ profile: "a", identity, status: "online", activeRuns: 2 }], pid: 1, stopping: false });
  });
  it("logs in once for every project without pausing or reloading this one", async () => {
    await loginProject("a", "codex", false);
    expect(mocks.sharedShell).toHaveBeenCalledWith("/code/a", undefined, "codex");
    expect(mocks.service).not.toHaveBeenCalled();
    expect(mocks.shell).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("applies to every project in this environment"));
  });
  it("opens the shell in the project folder only for the confirmed identity", async () => {
    await openProjectShell("a", identity);
    expect(mocks.sharedShell).toHaveBeenCalledWith("/code/a", undefined, undefined);
    await expect(openProjectShell("a", "wrong-identity")).rejects.toThrow("registration changed");
    expect(mocks.sharedShell).toHaveBeenCalledTimes(1);
    expect(mocks.shell).not.toHaveBeenCalled();
  });
  it("reads account status from the runtimes' own status commands, never the launcher", async () => {
    const missing = { installed: false, login: "unknown" };
    mocks.runtimes.mockResolvedValue({ codex: { installed: true, login: "signed-in" }, "claude-code": missing, cursor: missing, opencode: missing });
    await expect(readProjectAccounts("a", identity)).resolves.toEqual({ codex: { status: "signed-in" }, "claude-code": { status: "unknown" } });
    expect(mocks.accounts).not.toHaveBeenCalled();
  });
});

describe.skipIf(ON_WINDOWS)("project check", () => {
  const identity = "a".repeat(64);
  beforeEach(() => {
    mocks.state.config = { profiles: { a: { url: "https://example.convex.cloud", api_key: "secret-key", paths: ["/workspace/a"], project_isolation: { identity } } } } as unknown as ConfigFile;
    mocks.check.mockResolvedValue({ sandbox: null, holder: null, runtimes: { codex: { state: "ready", home: true, loggedIn: true }, "claude-code": { state: "missing", home: false, loggedIn: false } } });
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  it.each([
    ["a scope", async () => ({ kind: "unscoped" }), "Backend accepts the project key"],
    ["a ConvexError", async () => { throw new ConvexError("Not authenticated"); }, "Backend rejected the project key"],
    ["a server error", async () => { throw new Error("Server Error"); }, "Backend returned an error"],
  ])("probes the backend with the key's currentScope query (%s)", async (_label, answer, label) => {
    mocks.probe.mockImplementation(answer);
    const result = await checkProject("a");
    expect(mocks.httpClient).toHaveBeenCalledWith(expect.objectContaining({ url: "https://example.convex.cloud", apiKey: "secret-key" }));
    expect(getFunctionName(mocks.probe.mock.calls[0][0])).toBe("apiKeys/core:currentScope");
    expect(result.checks.find(check => check.id === "backend")?.label).toBe(label);
    expect(JSON.stringify(result)).not.toContain("secret-key");
    expect(mocks.check).toHaveBeenCalledWith(identity);
  });
  it("skips the Antigravity login row on a managed Gemini key (OS-2476)", async () => {
    const facts = { state: "ready", home: true, loggedIn: false };
    mocks.check.mockResolvedValue({ sandbox: null, holder: null, runtimes: { codex: facts, "claude-code": facts, antigravity: facts } });
    expect((await checkProject("a")).checks.find(check => check.id === "antigravity-login")).toMatchObject({ status: "fail" });
    vi.spyOn(CredentialStore.prototype, "read").mockReturnValueOnce({ version: 1, generation: 1, bindings: {},
      antigravityBindings: { [identity]: { mode: "managed", name: "g" } },
      entries: { g: { id: "id", enabled: true, current: 1, provider: "gemini", revisions: [{ revision: 1, secret: "s", createdAt: 1 }] } } });
    expect((await checkProject("a")).checks.find(check => check.id === "antigravity-login")).toMatchObject({ status: "skip", label: "Antigravity uses managed credentials" });
  });
  it("keeps the Claude Code login row for a native default with extra keys (OS-2835)", async () => {
    const facts = { state: "ready", home: true, loggedIn: false };
    mocks.check.mockResolvedValue({ sandbox: null, holder: null, runtimes: { codex: facts, "claude-code": facts } });
    vi.spyOn(CredentialStore.prototype, "read").mockReturnValueOnce({ version: 1, generation: 1, bindings: {},
      claudeKeys: { [identity]: ["team"] },
      entries: { team: { id: "id", enabled: true, current: 1, aws: { provider: "mantle", region: "us-east-1" }, revisions: [{ revision: 1, secret: "s", createdAt: 1 }] } } });
    expect((await checkProject("a")).checks.find(check => check.id === "claude-code-login")).toMatchObject({ status: "fail" });
  });
  it("reports an unreachable backend", async () => {
    mocks.probe.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect((await checkProject("a")).checks.find(check => check.id === "backend")?.fix).toMatch(/^Cannot reach the Convoy backend/);
    mocks.probe.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    expect((await checkProject("a")).checks.find(check => check.id === "backend")?.fix).toMatch(/^Cannot reach the Convoy backend/);
  });
});

describe("shared project check (OS-2247)", () => {
  const profile = { url: "https://example.convex.cloud", api_key: "secret-key", project_id: "p", paths: ["/code/a"], project_mode: "shared", project_organization: "org" };
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "cv-shared-check-")); vi.stubEnv("HOME", home);
    mocks.state.mode = "shared";
    mocks.state.config = { profiles: { a: profile } } as unknown as ConfigFile;
    const missing = { installed: false, login: "unknown" };
    mocks.runtimes.mockResolvedValue({ codex: { installed: true, login: "signed-out" }, "claude-code": missing, cursor: missing, opencode: missing, antigravity: missing });
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); rmSync(home, { recursive: true, force: true }); });
  it("checks in-process without the launcher and reports the lease holder", async () => {
    const release = acquireLock(leasePath(projectIdentity(profile.url, "org", "p"), home), "connect");
    try {
      const result = await checkProject("a");
      expect(mocks.check).not.toHaveBeenCalled();
      expect(result.checks.map(check => check.id)).toEqual(["codex-installed", "codex-login", "claude-code-installed", "cursor-installed", "antigravity-installed", "opencode-installed", "lease", "backend"]);
      expect(result.checks.find(check => check.id === "lease")).toMatchObject({ status: "fail", label: "Project lease: held by a foreground connection" });
      expect(result.checks.find(check => check.id === "backend")?.status).toBe("pass");
    } finally { release(); }
  });
  it("reports a free lease without creating service state", async () => {
    expect((await checkProject("a")).checks.find(check => check.id === "lease")).toMatchObject({ status: "pass", label: "Project lease: free" });
    expect(existsSync(join(home, ".convoy"))).toBe(false);
  });
});

it.skipIf(ON_WINDOWS)("reads account status only for the confirmed isolated identity", async () => {
  await addProject("a", options);
  const identity = mocks.state.config.profiles.a.project_isolation!.identity;
  const result = { codex: { status: "signed-out" }, "claude-code": { status: "unknown" } };
  mocks.accounts.mockResolvedValue(result);
  await expect(readProjectAccounts("a", identity)).resolves.toEqual(result);
  expect(mocks.accounts).toHaveBeenCalledWith(identity);
  mocks.accounts.mockClear();
  await expect(readProjectAccounts("a", "wrong-identity")).rejects.toThrow("registration changed");
  expect(mocks.accounts).not.toHaveBeenCalled();
});

it("removes an isolated profile without the launcher when its registry is missing, so recovery works", async () => {
  mocks.state.launcher = false;
  mocks.state.config.profiles.old = { name: "Old", url: options.url, api_key: "k", project_id: "p", paths: ["/workspace/old"],
    project_isolation: { identity: "b".repeat(64), organization_id: "org" } };
  await removeProject("old", true);
  expect(mocks.state.config.profiles).toEqual({});
  expect(mocks.request).not.toHaveBeenCalled();
});

describe("shared project workflow", () => {
  let root: string;
  const sharedQuery = (scope: unknown) => mocks.query.mockImplementation(async (query) => getFunctionName(query) === "apiKeys/core:currentScope"
    ? scope : [{ _id: "project-a", name: "A", alias: "A", organizationId: "org", organizationName: "Org" }]);
  beforeEach(() => {
    mocks.state.mode = "shared";
    root = realpathSync(mkdtempSync(join(tmpdir(), "cv-shared-add-")));
    sharedQuery({ kind: "organization", organizationId: "org", projectIds: [] });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("registers an existing folder with the key as given and never calls the launcher", async () => {
    mkdirSync(join(root, "demo"));
    await addProject(join(root, "demo"), options);
    expect(mocks.state.config.profiles.a).toEqual({ name: "A", url: options.url, api_key: "secret", project_id: "project-a",
      paths: [join(root, "demo")], project_mode: "shared", project_organization: "org" });
    expect(mocks.inspect).not.toHaveBeenCalled();
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.mutation).not.toHaveBeenCalled();
    expect(mocks.query.mock.calls.map(([query]) => getFunctionName(query))).not.toContain("apiKeys/core:validateWorkerSetupKey");
  });
  // Closest is `enrollments.test.ts` "a managed folder is the project's saved one", which stops at the error these repair (OS-3358).
  describe("a Desktop project's folder", () => {
    const url = "https://example.convex.cloud", key = desktopProfileKey(url, "mac", "project-a"), other = desktopProfileKey(url, "mac", "project-b");
    let sales: string;
    const saved = (at = key) => mocks.state.config.profiles[at];
    beforeEach(async () => {
      updateEnrollment(root, "shared", url, () => ({ url, environmentId: "mac", apiKey: "secret" }));
      sales = join(root, "Sales"); mkdirSync(sales); writeFileSync(join(sales, "plan.txt"), "ours");
      await addProject(sales, { ...options, profileKey: key });
      mkdirSync(join(root, "Taxes"));
      mocks.state.config.profiles[other] = { ...saved(), name: "B", project_id: "project-b", paths: [join(root, "Taxes")], folder_id: folderIdentity(join(root, "Taxes")) };
      mocks.httpClient.mockReturnValue({ query: mocks.probe, mutation: mocks.mutation });
    });
    const problem = (at = key) => desktopProjectProblem(at, undefined, root)?.reason;

    it("moved, it is located again after a confirmation, and another folder needs its own", async () => {
      expect([saved().folder_id, problem(), problem(other)]).toEqual([folderIdentity(sales), undefined, undefined]);
      await expect(locateProject(key, join(root, "Taxes"), undefined, root)).rejects.toThrow(/is in place/);
      const moved = join(root, "Clients"); renameSync(sales, moved);
      expect([problem(), problem(other)]).toEqual(["missing", undefined]);

      const identity = folderIdentity(moved);
      expect(await locateProject(key, moved, undefined, root)).toEqual({ folder: moved, same: true, identity, saved: false });
      expect(saved().paths).toEqual([sales]);
      // Only the folder that was confirmed is saved, never one that took its path meanwhile.
      const fresh = join(root, "Fresh"); mkdirSync(fresh);
      expect(await locateProject(key, fresh, identity, root)).toEqual({ folder: fresh, same: false, identity: folderIdentity(fresh), saved: false });
      for (const folder of [join(root, "Taxes"), join(root, "Taxes", "2026"), root]) {
        if (!existsSync(folder)) mkdirSync(folder);
        await expect(locateProject(key, folder, folderIdentity(folder), root)).rejects.toThrow();
      }
      symlinkSync(moved, join(root, "Link"), "junction");
      await expect(locateProject(key, join(root, "Link"), identity, root)).rejects.toThrow(/link/);

      // Worktrees beside its repository are repaired on a best effort: a file with their folder's name stops nothing.
      execFileSync("git", ["init", "-q", moved]); writeFileSync(`${moved}-worktrees`, "");
      expect(await locateProject(key, moved, identity, root)).toMatchObject({ folder: moved, saved: true });
      expect([saved().paths, problem(), readFileSync(join(moved, "plan.txt"), "utf8")]).toEqual([[moved], undefined, "ours"]);
      // And again, now to a folder with other files.
      rmSync(moved, { recursive: true });
      await locateProject(key, fresh, folderIdentity(fresh), root);
      expect([saved().paths, saved().folder_id, problem()]).toEqual([[fresh], folderIdentity(fresh), undefined]);
      // Settings can change a healthy folder only while the path the user saw still matches.
      mkdirSync(sales);
      await expect(locateProject(key, sales, folderIdentity(sales), root, moved)).rejects.toThrow();
      expect(await locateProject(key, sales, folderIdentity(sales), root, fresh)).toMatchObject({ saved: true });
      expect(saved().paths).toEqual([sales]);
    });

    it("gone or replaced, it is created again empty, and no file is overwritten", async () => {
      await expect(recreateProject(key, root)).rejects.toThrow(/is in place/);
      renameSync(sales, join(root, "Kept"));
      expect(await recreateProject(key, root)).toEqual({ folder: sales });
      expect([readdirSync(sales), problem(), saved().folder_id]).toEqual([[], undefined, folderIdentity(sales)]);

      rmSync(sales, { recursive: true }); mkdirSync(sales); writeFileSync(join(sales, "theirs.txt"), "theirs");
      saved().folder_id = "1:1";
      expect(problem()).toBe("replaced");
      // Registering it again is no confirmation of the folder that is there now.
      await addProject(sales, { ...options, profileKey: key });
      expect(problem()).toBe("replaced");
      // The saved path holds someone else's files now, so the new folder goes beside the other managed ones.
      const { folder } = await recreateProject(key, root);
      expect([folder, readdirSync(folder), saved().paths]).toEqual([join(root, "Documents", "Convoy", "A"), [], [folder]]);
      // A folder it lay in that is a link now leads elsewhere, so nothing is made there.
      const inside = join(root, "Work", "Sales"), target = join(root, "Target");
      mkdirSync(target); symlinkSync(target, join(root, "Work"), "junction"); saved().paths = [inside]; rmSync(folder, { recursive: true });
      expect([await recreateProject(key, root), readdirSync(target)]).toEqual([{ folder }, []]);
      expect([readFileSync(join(sales, "theirs.txt"), "utf8"), readFileSync(join(root, "Kept", "plan.txt"), "utf8")]).toEqual(["theirs", "ours"]);
    });

    it("overlapping another project's, or a link, stops only its own project; a changed mapping stops the worker on the old one", () => {
      expect(desktopProjectProblem(key, join(root, "Before"), root)?.reason).toBe("relocated");
      saved(other).paths = [join(sales, "inner")];
      expect(problem()).toBe("overlap");
      saved(other).paths = [join(root, "Taxes")];
      renameSync(sales, join(root, "Moved")); symlinkSync(join(root, "Moved"), sales, "junction");
      expect([problem(), problem(other)]).toEqual(["unusable", undefined]);
      // A registration whose folder Desktop never checked keeps its own rules, so a machine with only the CLI sees no change.
      const { folder_id: _, ...unchecked } = { ...saved(), paths: ["/nowhere"] };
      mocks.state.config.profiles.byhand = unchecked; delete mocks.state.config.profiles[key];
      expect(problem("byhand")).toBeUndefined();
      mocks.state.config.profiles.byhand.folder_id = "1:1:1";
      expect(problem("byhand")).toBe("missing");
    });

    it("a registration from before folder identities gets its folder's from the service, and the check itself writes nothing", () => {
      delete saved().folder_id;
      expect([problem(), saved().folder_id]).toEqual([undefined, undefined]);
      expect(saveFolderIdentities(root, new Map())).toBe(true);
      expect(saved().folder_id).toBe(folderIdentity(sales));
      // macOS moves a folder's birth time back when an older modification time is set; a new folder is never older.
      const [inode, born] = folderIdentity(sales).split(":");
      const disk = folderIdentity(sales).split(":")[2];
      saved().folder_id = `${inode}:${BigInt(born) + 1n}:${disk}`;
      expect(problem()).toBeUndefined();
      saved().folder_id = `${inode}:${BigInt(born) - 1n}:${disk}`;
      expect(problem()).toBe("replaced");
      // Another disk has folders with the same inode, and older ones. The disk's number alone changes when it is mounted again.
      saved().folder_id = `${inode}:${BigInt(born) + 1n}:0`;
      expect(problem()).toBe("replaced");
      saved().folder_id = `${inode}:${born}:0`;
      expect(problem()).toBeUndefined();
    });

    // Closest is the one above, whose first try works (CR round 2 #7).
    it("an identity that couldn't be saved is kept, so a folder replaced before the next try is noticed", () => {
      delete saved().folder_id; delete saved(other).folder_id;
      const seen = new Map<string, string>(), ours = folderIdentity(sales);
      mocks.state.busy = true;
      try { expect(saveFolderIdentities(root, seen)).toBe(false); } finally { mocks.state.busy = false; }
      renameSync(sales, join(root, "Ours")); mkdirSync(sales);
      // The service goes by it already, before it is saved.
      expect([folderWatch(root, seen)()(key, sales), folderWatch(root, seen)()(other, join(root, "Taxes"))]).toEqual([expect.stringMatching(/another folder/), undefined]);
      expect(saveFolderIdentities(root, seen)).toBe(true);
      expect([saved().folder_id, problem(), problem(other)]).toEqual([ours, "replaced", undefined]);
    });

    // Closest is "gone or replaced", where the project has a saved folder already (CR round 2 #10).
    it("a folder that is swapped while the project is first set up is not taken", async () => {
      delete mocks.state.config.profiles[key];
      mocks.client.mockImplementationOnce((...args: unknown[]) => {
        renameSync(sales, join(root, "Ours")); mkdirSync(sales);
        return mocks.client.getMockImplementation()!(...args);
      });
      await expect(addProject(sales, { ...options, profileKey: key })).rejects.toThrow(/changed/);
      // Desktop chose it before it created the project, which takes longer.
      await expect(addProject(sales, { ...options, profileKey: key, folderId: folderIdentity(join(root, "Ours")) })).rejects.toThrow(/changed/);
      expect(saved()).toBeUndefined();
    });

    it("while config.toml is broken, the last valid one still tells a replaced folder", () => {
      const watch = folderWatch(root);
      expect(watch()(key, sales)).toBeUndefined();
      saved().folder_id = "1:1"; watch();
      mocks.state.broken = true;
      try {
        expect(watch()(key, sales)).toMatch(/another folder/);
        // A worker that starts meanwhile never read a valid one: the service just checked its folder.
        expect(folderWatch(root)()(key, sales)).toBeUndefined();
        expect(folderWatch(root)()(key, join(root, "Gone"))).toMatch(/missing/);
      } finally { mocks.state.broken = false; }
    });

    // Closest is the one below, whose list holds only what Desktop registered (OS-3412).
    it("the list adds the projects the CLI registered on the named server, each project once", async () => {
      const byhand = (project_id: string, folder: string, at = url) => ({ name: folder, url: at, api_key: "own", project_id, paths: [join(root, folder)], project_mode: "shared" as const, project_organization: "org" });
      const { profiles } = mocks.state.config;
      const { folder_id: _, ...ordinary } = { ...byhand("project-e", "Ordinary"), project_mode: undefined, folder_id: undefined };
      // Another server's Desktop project isn't this list's (CR OS-3412 round 1 #3).
      const elsewhere = { url: "https://dev.convex.cloud", environmentId: "mac" };
      updateEnrollment(root, "shared", elsewhere.url, () => ({ ...elsewhere, apiKey: "secret" }));
      profiles[desktopProfileKey(elsewhere.url, "mac", "project-c")] = byhand("project-c", "DevApi", elsewhere.url);
      Object.assign(profiles, { alias: { ...byhand("project-a", "Sales") }, zeta: byhand("project-c", "Api", `${url}/`), api: byhand("project-c", "Api"), dev: byhand("project-d", "Dev", "https://dev.convex.cloud"), ordinary });
      mocks.service.mockResolvedValueOnce({ profiles: [{ profile: "api", status: "online", activeRuns: 2 }], concurrency: 10 });
      const { projects } = await listDesktopProjects(root, { url, environmentId: "mac" });
      expect(projects.map(({ profileKey, projectId, source }) => [profileKey, projectId, source])).toEqual([[key, "project-a", undefined], [other, "project-b", undefined], ["api", "project-c", "cli"]]);
      // One row, but the CLI's profile of that project is still there after Desktop's goes (CR OS-3412 round 2 #6).
      expect(projects.map(({ hasCliProfile }) => hasCliProfile)).toEqual([true, undefined, undefined]);
      // The service answered and has no worker for it yet, so it is on its way (round 2 #7).
      expect(projects[0].status).toBe("stopped");
      for (const state of ["connecting", "online", "deleted"]) {
        mocks.service.mockResolvedValueOnce({ profiles: [], enrollments: [{ url, environmentId: "mac", state }] });
        expect((await listDesktopProjects(root, { url, environmentId: "mac" })).projects[0].status).toBe(state === "deleted" ? "stopped" : "connecting");
      }
      expect(projects[2]).toMatchObject({ name: "Api", folder: join(root, "Api"), status: "online", activeRuns: 2 });
      // Only an enrollment this computer still has, and only when Desktop names it.
      expect((await listDesktopProjects(root)).projects).toHaveLength(3);
      expect((await listDesktopProjects(root, { url, environmentId: "gone" })).projects).toEqual([]);
      delete profiles[desktopProfileKey(elsewhere.url, "mac", "project-c")];
      // Without a Desktop project each has its own limit, so the computer's number would do nothing.
      delete profiles[key]; delete profiles[other];
      expect(await listDesktopProjects(root, { url, environmentId: "mac" })).toMatchObject({ concurrency: undefined, projects: [{ profileKey: "alias" }, { profileKey: "api" }] });
    });

    it("disconnect keeps the files and the mapping, and reconnect uses both again", async () => {
      mocks.mutation.mockResolvedValueOnce(null);
      await disconnectProject(key, root);
      expect(mocks.mutation).toHaveBeenLastCalledWith(expect.anything(), { apiKey: "secret", projectId: "project-a", profileKey: key });
      expect([saved().disconnected, saved().paths, readdirSync(sales)]).toEqual([true, [sales], ["plan.txt"]]);
      expect(await listDesktopProjects(root)).toEqual({ concurrency: 10, applied: true, projects: [
        expect.objectContaining({ profileKey: key, folder: sales, status: "disconnected" }), expect.objectContaining({ profileKey: other, status: "stopped" })] });
      mocks.service.mockResolvedValueOnce({ profiles: [{ profile: other, status: "stopped", paused: true }], concurrency: 4 });
      expect(await listDesktopProjects(root)).toMatchObject({ concurrency: 10, applied: false, projects: [{}, { profileKey: other, status: "paused" }] });
      mocks.service.mockRejectedValueOnce(new Error("timed out"));
      expect(await listDesktopProjects(root)).toMatchObject({ applied: false, projects: [{}, { status: "stopped" }] });

      mocks.mutation.mockResolvedValueOnce("no_access");
      await expect(reconnectProject(key, root)).rejects.toThrow(/permission/);
      renameSync(sales, join(root, "Away"));
      await expect(reconnectProject(key, root)).rejects.toThrow(/project locate/);
      renameSync(join(root, "Away"), sales);
      expect(saved().disconnected).toBe(true);
      mocks.mutation.mockResolvedValueOnce("requested");
      await reconnectProject(key, root);
      expect([saved().disconnected, saved().paths]).toEqual([undefined, [sales]]);

      // Offline nothing changes here either, so the two sides can't disagree.
      mocks.mutation.mockRejectedValueOnce(new TypeError("fetch failed"));
      await expect(disconnectProject(key, root)).rejects.toThrow();
      expect(saved().disconnected).toBeUndefined();
      // Desktop shows this one too, so it names no command.
      await expect(disconnectProject("a", root)).rejects.toThrow("This computer has no such workspace. It may have been removed.");
    });

    /** What `project add` saves for a workspace, and with `older` what `convoy setup` saved before there were registrations. */
    const byhand = (project_id: string, folder: string, older = false): ConfigFile["profiles"][string] => ({ name: folder, url, api_key: "own", project_id, paths: [join(root, folder)],
      ...(!older && { project_mode: "shared" as const, project_organization: "org" }) });
    const mac = { url, environmentId: "mac" };
    /** Read again each time: a write replaces the object. */
    const profiles = () => mocks.state.config.profiles;

    // Closest are "moved", "gone or replaced" and "disconnect keeps", which cover only what Desktop registered (OS-3415).
    it("a workspace the CLI registered is changed, repaired, disconnected and reconnected the same way, and Convoy's server isn't asked", async () => {
      const api = join(root, "Api"), moved = join(root, "Moved");
      for (const folder of ["Api", "Next"]) mkdirSync(join(root, folder));
      Object.assign(profiles(), { api: byhand("project-c", "Api"), zeta: byhand("project-c", "Api"), older: byhand("project-c", "Api", true) });
      const names = ["api", "zeta", "older"], problems = () => names.map(problem);
      const row = async () => (await listDesktopProjects(root, mac)).projects.find(({ projectId }) => projectId === "project-c");
      // Without Desktop asking, nothing about it is saved.
      await listDesktopProjects(root);
      expect(profiles().api.folder_id).toBeUndefined();
      expect([await row(), profiles().api.folder_id]).toEqual([expect.not.objectContaining({ problem: expect.anything() }), folderIdentity(api)]);

      renameSync(api, moved); mkdirSync(api);
      expect(await row()).toMatchObject({ problem: "replaced" });
      // None of them has saved that folder's identity itself but the first, and none may run in the other one.
      expect(problems()).toEqual(["replaced", "replaced", "replaced"]);
      await disconnectProject("zeta", root);
      expect([profiles().api.disconnected, profiles().zeta.disconnected, (await row())?.status]).toEqual([true, true, "disconnected"]);
      await expect(reconnectProject("api", root)).rejects.toThrow(/project locate api/);
      // A repair alone leaves it disconnected, and both names follow.
      expect(await locateProject("api", moved, folderIdentity(moved), root)).toMatchObject({ same: true, saved: true });
      expect([profiles().api, profiles().zeta]).toEqual([1, 2].map(() => expect.objectContaining({ paths: [moved], folder_id: folderIdentity(moved), disconnected: true, api_key: "own" })));
      await reconnectProject("api", root);
      expect([profiles().api.disconnected, profiles().zeta.disconnected, Object.keys(profiles()).length]).toEqual([undefined, undefined, 5]);

      const next = join(root, "Next");
      await expect(locateProject("api", sales, folderIdentity(sales), root, moved)).rejects.toThrow(/overlaps/);
      await locateProject("api", next, folderIdentity(next), root, moved);
      expect([problems(), profiles().older.paths]).toEqual([[undefined, undefined, undefined], [next]]);
      // The older name works in each command as well.
      await disconnectProject("older", root);
      expect(names.map(name => profiles()[name].disconnected)).toEqual([true, true, true]);
      await reconnectProject("older", root);
      rmSync(next, { recursive: true });
      expect(await row()).toMatchObject({ problem: "missing", folder: next });
      expect(await recreateProject("api", root)).toEqual({ folder: next });
      expect(mocks.mutation).not.toHaveBeenCalled();
    });

    it("registered by both, it is disconnected and reconnected under each name, and adding it again never undoes Desktop's disconnect", async () => {
      profiles().alias = byhand("project-a", "Sales");
      mocks.mutation.mockResolvedValueOnce(null);
      await disconnectProject("alias", root);
      expect(mocks.mutation).toHaveBeenLastCalledWith(expect.anything(), { apiKey: "secret", projectId: "project-a", profileKey: key });
      expect([saved().disconnected, profiles().alias.disconnected]).toEqual([true, true]);
      await addProject(sales, { ...options, profileKey: "alias" });
      expect([saved().disconnected, profiles().alias.disconnected]).toEqual([true, true]);
      mocks.mutation.mockResolvedValueOnce("requested");
      await reconnectProject("alias", root);
      expect([saved().disconnected, profiles().alias.disconnected]).toEqual([undefined, undefined]);
      // Without Desktop's, the command in the terminal is the reconnect.
      delete profiles()[key]; profiles().alias.disconnected = true;
      await addProject(sales, { ...options, profileKey: "alias" });
      expect(profiles().alias.disconnected).toBeUndefined();
    });

    // Closest is "the list adds the projects the CLI registered", whose other profile has no folder in common (OS-3415).
    it("an older profile is the workspace's own only with its server, project and single folder; then it goes where the workspace goes", async () => {
      const others = { server: { ...byhand("project-a", "Sales", true), url: "https://dev.convex.cloud" }, project: byhand("project-x", "Elsewhere", true), folder: byhand("project-a", "Old", true),
        more: { ...byhand("project-a", "Sales", true), paths: [sales, join(root, "Notes")] } };
      Object.assign(profiles(), others, { older: { ...byhand("project-a", "Sales", true), url: `${url}/` } });
      delete profiles().more; delete profiles().server;
      const list = async () => (await listDesktopProjects(root, mac)).projects.map(({ profileKey, older, problem }) => ({ profileKey, older, problem }));
      expect(await list()).toEqual([{ profileKey: key, older: ["older"] }, { profileKey: other, older: undefined }]);
      for (const name of ["server", "more"] as const) {
        profiles()[name] = others[name];
        // It shares the folder with something else, which the workspace's own check reports.
        expect(await list()).toEqual([{ profileKey: key, older: ["older"], problem: "overlap" }, { profileKey: other, older: undefined }]);
        // Once Desktop stopped it for good, the folder is free.
        profiles()[name] = { ...others[name], disconnected: true };
        expect((await list())[0].problem).toBeUndefined();
        delete profiles()[name];
      }

      await disconnectProject(key, root);
      expect([profiles().older.disconnected, profiles().folder.disconnected]).toEqual([true, undefined]);
      mocks.mutation.mockResolvedValueOnce("requested");
      await reconnectProject(key, root);
      const next = join(root, "Next"); mkdirSync(next);
      await locateProject(key, next, folderIdentity(next), root, sales);
      expect([profiles().older, profiles().folder]).toEqual([expect.objectContaining({ paths: [next], folder_id: folderIdentity(next), api_key: "own" }), others.folder]);
      expect([profiles().older.disconnected, problem("older")]).toEqual([undefined, undefined]);
      mocks.mutation.mockResolvedValueOnce(null);
      await disconnectProject("older", root);
      expect(mocks.mutation).toHaveBeenLastCalledWith(expect.anything(), { apiKey: "secret", projectId: "project-a", profileKey: key });
      expect(saved().disconnected).toBe(true);
    });

    // Closest is the one about a workspace the CLI registered, where no service runs (CR OS-3415 round 1 #8).
    it("a service from before this leaves a CLI workspace's worker running, so its folder and connection stay as they are until a restart", async () => {
      for (const folder of ["Api", "Next"]) mkdirSync(join(root, folder));
      const next = join(root, "Next");
      profiles().api = byhand("project-c", "Api");
      const move = () => locateProject("api", next, folderIdentity(next), root, join(root, "Api"));
      for (const answer of [() => mocks.service.mockResolvedValue({ capabilities: ["desktop-pause-v2"] }), () => mocks.service.mockRejectedValue(new Error("timed out"))]) {
        answer();
        await expect(disconnectProject("api", root)).rejects.toThrow(/service/);
        await expect(move()).rejects.toThrow(/service/);
        // The same under its older name (CR OS-3415 round 2 #8).
        profiles().older = byhand("project-c", "Api", true);
        await expect(disconnectProject("older", root)).rejects.toThrow(/service/);
        await expect(locateProject("older", next, folderIdentity(next), root, join(root, "Api"))).rejects.toThrow(/service/);
        delete profiles().older;
        expect(profiles().api).toEqual(byhand("project-c", "Api"));
      }
      // Convoy itself refuses new starts for what Desktop registered.
      mocks.mutation.mockResolvedValueOnce(null);
      await disconnectProject(key, root);
      expect(saved().disconnected).toBe(true);
      mocks.service.mockResolvedValue({ capabilities: ["workspace-v1"] });
      await move(); await disconnectProject("api", root);
      expect(profiles().api).toMatchObject({ paths: [next], disconnected: true });
    });

    // Closest is "a folder is moved" above, where nothing else ever used the new one (CR OS-3415 round 2 #2, #5).
    it("a folder another workspace's connection still uses is given to nobody until that connection ended", async () => {
      const next = join(root, "Next"); mkdirSync(next);
      const move = () => locateProject(key, next, folderIdentity(next), root, sales);
      for (const folder of [next, `${next}-worktrees`, join(next, "inner")]) {
        const release = holdFolders({ profile: "x", url, project_id: "project-x", folders: [folder] }, root);
        await expect(move()).rejects.toThrow(/still uses/);
        release();
      }
      const own = holdFolders({ profile: key, url: `${url}/`, project_id: "project-a", folders: [sales] }, root);
      await move();
      // Its last turn still runs in the old one.
      await expect(locateProject(other, sales, folderIdentity(sales), root, join(root, "Taxes"))).rejects.toThrow(/still uses/);
      profiles().older = { ...byhand("project-x", "Sales", true), disconnected: true };
      await expect(reconnectProject("older", root)).rejects.toThrow(/still uses/);
      own();
      await reconnectProject("older", root);
      expect([saved().paths, foldersInUse(root)]).toEqual([[next], []]);
    });

    it("another workspace that took the key meanwhile gets no folder (CR OS-3415 round 2 #1)", async () => {
      const next = join(root, "Next"); mkdirSync(next); mkdirSync(join(root, "Api"));
      profiles().api = byhand("project-c", "Api");
      mocks.service.mockImplementationOnce(async () => { profiles().api = byhand("project-d", "Api"); return { capabilities: ["workspace-v1"] }; });
      await expect(locateProject("api", next, folderIdentity(next), root, join(root, "Api"))).rejects.toThrow(/changed/);
      expect(profiles().api.paths).toEqual([join(root, "Api")]);
    });

    // Closest is the one about a workspace the CLI registered, whose folder is in order at the first look (CR OS-3415 round 2 #3).
    it("a CLI workspace whose folder is a link or shared at the first look says so, and neither runs nor reconnects there", async () => {
      const api = join(root, "Api"), real = join(root, "Real");
      mkdirSync(real); symlinkSync(real, api, "junction");
      profiles().api = byhand("project-c", "Api");
      const row = async () => (await listDesktopProjects(root, mac)).projects.find(({ projectId }) => projectId === "project-c")?.problem;
      expect([problem("api"), await row(), problem("api")]).toEqual([undefined, "unusable", "unusable"]);
      await disconnectProject("api", root);
      await expect(reconnectProject("api", root)).rejects.toThrow(/project locate api/);
      // A folder there now is still not one that anybody confirmed.
      rmSync(api); mkdirSync(api);
      expect([await row(), problem("api")]).toEqual(["replaced", "replaced"]);
      await locateProject("api", api, folderIdentity(api), root);
      expect(await row()).toBeUndefined();

      profiles().api = byhand("project-c", "Api"); profiles().unrelated = byhand("project-x", "Api", true);
      expect([await row(), problem("api")]).toEqual(["overlap", "overlap"]);
      // The home folder can't be a Desktop project's, but the CLI allows it.
      delete profiles().unrelated; profiles().api = { ...byhand("project-c", "Api"), paths: [root] };
      for (const name of [key, other]) delete profiles()[name];
      expect([await row(), problem("api")]).toEqual([undefined, undefined]);
    });

    it("removing one name keeps the folder's identity for the others (CR OS-3415 round 2 #4)", async () => {
      mkdirSync(join(root, "Api"));
      Object.assign(profiles(), { api: byhand("project-c", "Api"), zeta: byhand("project-c", "Api"), older: byhand("project-c", "Api", true) });
      await listDesktopProjects(root, mac);
      renameSync(join(root, "Api"), join(root, "Away")); mkdirSync(join(root, "Api"));
      for (const gone of ["api", "zeta"]) {
        unregisterProject(gone);
        expect(Object.keys(profiles()).filter(name => ["api", "zeta", "older"].includes(name)).map(problem)).not.toContain(undefined);
      }
    });

    it("disconnected before this version, or before a name was added, every name is disconnected (CR OS-3415 round 2 #7)", async () => {
      Object.assign(profiles(), { older: byhand("project-a", "Sales", true), alias: byhand("project-a", "Sales") });
      saved().disconnected = true;
      expect(["older", "alias", other].map(isDisconnected)).toEqual([true, true, false]);
      await addProject(sales, { ...options, profileKey: "fresh" });
      expect([profiles().fresh.disconnected, isDisconnected("fresh")]).toEqual([true, true]);
      // Only its own: that older profile's flag says nothing about the workspace.
      delete saved().disconnected; for (const name of ["fresh", "alias"]) delete profiles()[name].disconnected;
      profiles().older.disconnected = true;
      expect(["older", "alias", key].map(isDisconnected)).toEqual([true, false, false]);
    });

    it("an older profile without a workspace keeps its other folders when its first one changes, and can't return to a folder that is taken", async () => {
      const old = join(root, "Old"), next = join(root, "Next");
      for (const folder of [old, next]) mkdirSync(folder);
      profiles().older = { ...byhand("project-x", "Old", true), paths: [old, join(root, "Notes")] };
      await locateProject("older", next, folderIdentity(next), root, old);
      expect(profiles().older.paths).toEqual([next, join(root, "Notes")]);
      await disconnectProject("older", root);
      expect(profiles().older.disconnected).toBe(true);
      saved(other).paths = [next];
      await expect(reconnectProject("older", root)).rejects.toThrow(/overlaps/);
    });
  });
  it("creates a missing folder relative to the current directory and repeats idempotently", async () => {
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(root);
    try {
      await addProject("new-project", options);
      expect(existsSync(join(root, "new-project"))).toBe(true);
      const saved = structuredClone(mocks.state.config);
      await addProject("new-project", options);
      expect(mocks.state.config).toEqual(saved);
    } finally { cwd.mockRestore(); }
  });
  // Closest test, "creates a missing folder", runs no git; this one needs a clone that fails.
  it("a clone git rejects names gh auth login and saves nothing (OS-2299)", async () => {
    await expect(addProject(join(root, "clone"), { ...options, clone: "https://127.0.0.1:1/acme/app.git" })).rejects.toThrow("gh auth login");
    expect(mocks.state.config.profiles).toEqual({});
  });
  it("a clone never blocks the event loop, so the service keeps its heartbeats (OS-2299 CR round 1 #1)", async () => {
    // A server in another process holds git's connection, then drops it, so git fails after a while.
    const server = spawn(process.execPath, ["-e", `const s = require("node:net").createServer(c => setTimeout(() => c.destroy(), 500));
s.listen(0, "127.0.0.1", () => console.log(s.address().port));`]);
    try {
      const port = await new Promise<string>(resolve => server.stdout.once("data", data => resolve(String(data).trim())));
      const order: string[] = [];
      const clone = addProject(join(root, "slow"), { ...options, clone: `https://127.0.0.1:${port}/acme/app.git` }).catch(() => { order.push("clone"); });
      await new Promise(resolve => setTimeout(resolve, 100)).then(() => order.push("timer"));
      await clone;
      expect(order).toEqual(["timer", "clone"]);
    } finally { server.kill(); }
  });
  it.skipIf(ON_WINDOWS)("refuses a symlinked path to a folder another project already uses", async () => {
    mkdirSync(join(root, "actual"));
    symlinkSync(join(root, "actual"), join(root, "alias"));
    mocks.state.config.profiles.other = { name: "Other", url: options.url, api_key: "k", project_id: "other",
      paths: [realpathSync(join(root, "actual"))], project_mode: "shared", project_organization: "org" };
    await expect(addProject(join(root, "alias"), options)).rejects.toThrow("overlaps");
    await expect(addProject(join(root, "alias", "nested"), options)).rejects.toThrow("overlaps");
  });
  // OS-2782: Windows registers shared projects once config.toml passes its check, and its folders match whatever their case.
  it("registers on Windows after checking config.toml, and refuses a case alias of another profile's folder", async () => {
    stubPlatform("win32");
    // A reply queued by an earlier test that failed on Windows must not stand in for the offline service.
    mocks.service.mockReset().mockRejectedValue(new ServiceUnavailableError("offline"));
    mkdirSync(join(root, "Demo"));
    mocks.state.config.profiles.other = { name: "Other", url: options.url, api_key: "k", project_id: "other",
      paths: [join(root, "Demo")], project_mode: "shared", project_organization: "org" };
    await expect(addProject(join(root, "demo", "sub"), options)).rejects.toThrow(`overlaps ${join(root, "Demo")}`);
    await addProject(join(root, "elsewhere"), options);
    expect(mocks.state.config.profiles.a.paths).toEqual([join(root, "elsewhere")]);
    expect(mocks.verify).toHaveBeenCalledWith(mocks.configPath);
    // An unsafe config.toml refuses before the backend, a clone or a folder.
    mocks.query.mockClear();
    mocks.verify.mockImplementationOnce(() => { throw new Error("Unsafe service state"); });
    await expect(addProject(join(root, "cloned"), { ...options, profileKey: "b", clone: "https://example.com/acme/app.git" })).rejects.toThrow("Unsafe service state");
    expect(mocks.query).not.toHaveBeenCalled();
    expect(existsSync(join(root, "cloned"))).toBe(false);
    // CR1 #3: shell, login and check read the registration through the same check, before anything runs.
    mocks.verify.mockImplementation(() => { throw new Error("Unsafe service state"); });
    await expect(openProjectShell("a")).rejects.toThrow("Unsafe service state");
    await expect(loginProject("a", "codex", false)).rejects.toThrow("Unsafe service state");
    await expect(checkProject("a")).rejects.toThrow("Unsafe service state");
    expect(mocks.sharedShell).not.toHaveBeenCalled();
    expect(mocks.runtimes).not.toHaveBeenCalled();
    mocks.verify.mockReset();
    // CR1 #6: a sandbox Windows can't honor refuses before the backend, not only at service start.
    mocks.state.config.profiles.a.isolated = true;
    await expect(addProject(join(root, "elsewhere"), options)).rejects.toThrow("isolated sandbox");
    expect(mocks.query).not.toHaveBeenCalled();
    // CR2 #6: and before shell, login, check or account status run anything for it.
    await expect(openProjectShell("a")).rejects.toThrow("isolated sandbox");
    await expect(loginProject("a", "codex", false)).rejects.toThrow("isolated sandbox");
    await expect(checkProject("a")).rejects.toThrow("isolated sandbox");
    expect(mocks.sharedShell).not.toHaveBeenCalled();
    expect(mocks.runtimes).not.toHaveBeenCalled();
    expect(mocks.probe).not.toHaveBeenCalled();
    // CR2 #1: the first save creates the config folder, then checks it, before the key is written.
    delete mocks.state.config.profiles.a;
    const folder = join(mocks.configPath, "..");
    rmSync(folder, { recursive: true, force: true });
    let created: boolean | undefined;
    mocks.verify.mockImplementationOnce(() => {}).mockImplementationOnce(() => { created = existsSync(folder); throw new Error("Unsafe service state: new folder"); });
    await expect(addProject(join(root, "third"), options)).rejects.toThrow("new folder");
    expect(created).toBe(true);
    expect(mocks.state.config.profiles.a).toBeUndefined();
    mocks.verify.mockReset();
  });
  // CR1 #8: a root's trailing separator hid every folder below it.
  it("treats a folder under a root profile folder as overlapping", async () => {
    mocks.state.config.profiles.other = { name: "Other", url: options.url, api_key: "k", project_id: "other",
      paths: [resolve("/")], project_mode: "shared", project_organization: "org" };
    await expect(addProject(join(root, "demo"), options)).rejects.toThrow(`overlaps ${resolve("/")}`);
  });
  it("refuses an alias of a registered project at a different folder", async () => {
    mocks.state.config.profiles.z = { name: "A", url: options.url, api_key: "secret", project_id: "project-a",
      paths: [join(root, "original")], project_mode: "shared", project_organization: "org" };
    await expect(addProject(join(root, "different"), options)).rejects.toThrow("already registered");
    expect(Object.keys(mocks.state.config.profiles)).toEqual(["z"]);
  });
  it("refuses a key that cannot see the project", async () => {
    sharedQuery({ kind: "organization", organizationId: "org", projectIds: ["other"] });
    await expect(addProject(join(root, "demo"), options)).rejects.toThrow("cannot see the project");
    expect(mocks.state.config.profiles).toEqual({});
  });
  it("refuses isolated registrations in a shared environment instead of running them unsandboxed", async () => {
    mocks.state.config.profiles.old = { name: "Old", url: options.url, api_key: "k", project_id: "p", paths: ["/workspace/old"],
      project_isolation: { identity: "b".repeat(64), organization_id: "org" } };
    await expect(addProject(join(root, "demo"), options)).rejects.toThrow("isolated registrations");
  });
  it("lists and removes shared registrations without the launcher", async () => {
    await addProject(join(root, "demo"), options);
    await listProjects(true);
    const rows = JSON.parse(vi.mocked(console.log).mock.calls.at(-1)![0]);
    expect(rows).toEqual([expect.objectContaining({ profile: "a", path: join(root, "demo"), status: "stopped" })]);
    expect(rows[0]).not.toHaveProperty("uid");
    await removeProject("a", true);
    expect(mocks.state.config.profiles).toEqual({});
    expect(mocks.inspect).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(existsSync(join(root, "demo"))).toBe(true);
  });
});
