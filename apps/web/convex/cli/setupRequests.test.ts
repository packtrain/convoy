import { describe, expect, test, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { createTestContext } from "../../convex-testing";
import { connectedProject, stubGithubAppEnv } from "../../convex-testing/github";
import { buildProject, buildProjectMember } from "../../convex-testing/builders";
import { ProjectRole } from "../../lib/authz/roles";
import { hashApiKey } from "../lib/access/apiKeys";
import { errors } from "./errors";
import { errors as githubErrors } from "../integrations/github/errors";
import { getAppUrlBase } from "../lib/shared/appUrl";

const VERIFIER = "test-verifier-secret";
type Ctx = ReturnType<typeof createTestContext>;
type Setup = Awaited<ReturnType<Ctx["setupProject"]>>;

async function enroll({ t, asUser }: Pick<Setup, "t" | "asUser">, mode: "shared" | "isolated" = "shared") {
  const { challengeId } = await t.mutation(internal.cli.login.start, { verifierHash: await hashApiKey(VERIFIER), hostname: "devbox", purpose: "environment", mode });
  await asUser.mutation(api.cli.login.approve, { challengeId });
  const result = await t.mutation(internal.cli.login.poll, { challengeId, verifier: VERIFIER });
  if (result.status !== "approved" || !("environmentId" in result)) throw new Error(`not enrolled: ${result.status}`);
  const auth = await t.query(internal.apiKeys.core.validateByKey, { apiKey: result.apiKey });
  return { apiKey: result.apiKey, environmentId: result.environmentId, apiKeyId: auth!.apiKeyId as Id<"apiKeys"> };
}

describe("cli/setupRequests", () => {
  test("first use: Set up writes a pending request the service sees; register deletes it and the environment counts as set up", async () => {
    const ctx = createTestContext();
    const setup = await ctx.setupProject({ project: { alias: "OS" } });
    const { user, project, asUser, t } = setup;
    const { apiKey, apiKeyId, environmentId } = await enroll(setup);

    expect(await asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).toEqual({ projectName: project.name, projectAlias: "OS", environments: [
      expect.objectContaining({ _id: environmentId, name: "devbox", mode: "shared", request: null }),
    ] });
    expect(await asUser.query(api.cli.setupRequests.defaults, { environmentId, projectId: project._id })).toEqual({ profileKey: "os", folder: "~/convoy/os" });

    const requestId = await asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: project._id, profileKey: "os", folder: "~/convoy/os" });
    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey })).toEqual([
      { _id: requestId, projectId: project._id, profileKey: "os", folder: "~/convoy/os", source: "empty" },
    ]);
    expect((await asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments[0].request).toMatchObject({ status: "pending" });

    await t.mutation(internal.cli.sessions.register, { instanceId: "w1", userId: user._id, apiKeyId, projectId: project._id, profileKey: "os", paths: [{ path: "/home/me/convoy/os" }] });

    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey })).toEqual([]);
    expect((await asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments).toEqual([]);
    await expect(asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: project._id, profileKey: "os", folder: "~/convoy/os" }))
      .rejects.toThrow(errors.SETUP_ALREADY_DONE);
  });

  // The shared flow above can't take this: the folder, the worker key and its source all differ.
  test("isolated: Set up carries only the key; the worker key the environment key mints registers the profile and deletes the request", async () => {
    const ctx = createTestContext();
    const setup = await ctx.setupProject({ project: { alias: "OS" } });
    const { user, project, asUser, t } = setup;
    const { apiKey, environmentId } = await enroll(setup, "isolated");

    expect((await asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments).toEqual([
      expect.objectContaining({ _id: environmentId, mode: "isolated", request: null }),
    ]);
    expect(await asUser.query(api.cli.setupRequests.defaults, { environmentId, projectId: project._id })).toEqual({ profileKey: "os" });
    // A folder sent anyway is dropped: the service uses the key under its workspace root.
    const requestId = await asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: project._id, profileKey: "os", folder: "/srv/os" });
    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey })).toEqual([{ _id: requestId, projectId: project._id, profileKey: "os", source: "empty" }]);
    // Retry can switch to a clone (OS-2675): the launcher drops a failed clone, so nothing pins the URL.
    await t.mutation(api.cli.setupRequests.failByKey, { apiKey, requestId, error: "boom" });
    await asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: project._id, profileKey: "os", cloneUrl: "https://github.com/acme/os.git" });
    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey })).toEqual([
      { _id: requestId, projectId: project._id, profileKey: "os", source: "clone", cloneUrl: "https://github.com/acme/os.git" },
    ]);

    const worker = await t.mutation(api.apiKeys.core.createProjectKey, { apiKey, projectId: project._id });
    const workerKeyId = (await t.query(internal.apiKeys.core.validateByKey, { apiKey: worker.key }))!.apiKeyId;
    await t.mutation(internal.cli.sessions.register, { instanceId: "w1", userId: user._id, apiKeyId: workerKeyId, projectId: project._id, profileKey: "os", paths: [{ path: "/srv/convoy-projects/os" }] });

    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey })).toEqual([]);
    expect(await asUser.query(api.cli.profiles.listByProject, { projectId: project._id })).toEqual([
      expect.objectContaining({ profileKey: "os", environmentId, environment: { name: "devbox", mode: "isolated", scope: "user", isOnline: false } }),
    ]);
    // A taken key is also a taken folder: the next project's default moves on.
    const org = await ctx.organization(user._id, { slug: "acme" });
    const second = await ctx.project(org._id, user._id, { alias: "OS" });
    expect(await asUser.query(api.cli.setupRequests.defaults, { environmentId, projectId: second._id })).toEqual({ profileKey: "acme-os" });
  });

  test("a worker key minted from a manual key never joins an environment", async () => {
    const ctx = createTestContext();
    const setup = await ctx.setupProject();
    const { user, project, asUser, t } = setup;
    await enroll(setup, "isolated");
    const manual = await asUser.mutation(api.apiKeys.core.create, { name: "setup" });
    const worker = await t.mutation(api.apiKeys.core.createProjectKey, { apiKey: manual.key, projectId: project._id });
    await t.mutation(internal.cli.sessions.register, { instanceId: "w1", userId: user._id, apiKeyId: worker.id, projectId: project._id, profileKey: "os", paths: [{ path: "/srv/convoy-projects/os" }] });

    const [profile] = await asUser.query(api.cli.profiles.listByProject, { projectId: project._id });
    expect(profile).toMatchObject({ profileKey: "os" });
    expect(profile.environmentId).toBeUndefined();
  });

  test("a failed setup shows its error; Retry sets it pending again with the new values, Dismiss removes it", async () => {
    const ctx = createTestContext();
    const setup = await ctx.setupProject();
    const { project, asUser, t } = setup;
    const { apiKey, environmentId } = await enroll(setup);
    const requestId = await asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: project._id, profileKey: "os", folder: "/srv/os" });
    await expect(asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: project._id, profileKey: "os", folder: "/srv/os" }))
      .rejects.toThrow(errors.SETUP_ALREADY_PENDING);

    await t.mutation(api.cli.setupRequests.failByKey, { apiKey, requestId, error: "Profile already exists." });
    expect((await asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments[0].request).toEqual({
      _id: requestId, status: "failed", error: "Profile already exists.", profileKey: "os", folder: "/srv/os",
    });
    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey })).toEqual([]);

    // Retry can switch the source to a clone (OS-2299), and back.
    const cloneUrl = "https://github.com/acme/os.git";
    expect(await asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: project._id, profileKey: "os-2", folder: "/srv/os-2", cloneUrl })).toBe(requestId);
    expect((await asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments[0].request).toEqual({
      _id: requestId, status: "pending", profileKey: "os-2", folder: "/srv/os-2", cloneUrl,
    });
    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey })).toEqual([
      { _id: requestId, projectId: project._id, profileKey: "os-2", folder: "/srv/os-2", source: "clone", cloneUrl },
    ]);
    await t.mutation(api.cli.setupRequests.failByKey, { apiKey, requestId, error: "git clone failed." });
    await asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: project._id, profileKey: "os-2", folder: "/srv/os-2" });
    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey })).toEqual([
      { _id: requestId, projectId: project._id, profileKey: "os-2", folder: "/srv/os-2", source: "empty" },
    ]);

    await asUser.mutation(api.cli.setupRequests.remove, { requestId });
    expect((await asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments[0].request).toBeNull();
  });

  // Closest tests, "first use" and "a failed setup", send the folder and key this one must never need (OS-3155).
  test("managed: a Desktop computer is confirmed with the project alone, converges on one request and drops it on register", async () => {
    const ctx = createTestContext();
    const setup = await ctx.setupProject({ project: { alias: "OS", name: "Sales" } });
    const { user, org, project, asUser, t } = setup;
    const { apiKey, apiKeyId, environmentId } = await enroll(setup);
    const args = { environmentId, projectId: project._id };
    // A computer enrolled from the CLI keeps the manual popup.
    expect((await asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments[0]).not.toHaveProperty("managed");
    await expect(asUser.mutation(api.cli.setupRequests.createManaged, args)).rejects.toThrow(errors.SETUP_NOT_MANAGED);

    await t.mutation(api.cli.environments.enableManagedSetupByKey, { apiKey });
    await t.mutation(api.cli.environments.updateDesktopByKey, { apiKey, name: "Studio", preferredAgent: "codex" });
    expect(await t.query(api.cli.environments.desktopByKey, { apiKey })).toMatchObject({ name: "Studio", preferredAgent: "codex", runs: [], appUrl: getAppUrlBase() });
    await expect(t.query(api.cli.environments.desktopByKey, { apiKey: "invalid" })).rejects.toThrow();
    expect((await asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments[0]).toMatchObject({ managed: true, request: null });
    // The popup shows the folder the computer makes, cleaned up as the computer does.
    expect(await asUser.query(api.cli.setupRequests.defaults, args)).toEqual({ profileKey: "os", folder: "~/Documents/Convoy/Sales" });
    const odd = await ctx.project(org._id, user._id, { name: " ../Q1: plan. " });
    expect((await asUser.query(api.cli.setupRequests.defaults, { environmentId, projectId: odd._id })).folder).toBe("~/Documents/Convoy/-Q1- plan");
    await t.mutation(api.cli.environments.updateDesktopByKey, { apiKey, location: "/Volumes/Projects" });
    expect((await asUser.query(api.cli.setupRequests.defaults, args)).folder).toBe("/Volumes/Projects/Sales");
    const requestId = await asUser.mutation(api.cli.setupRequests.createManaged, args);
    expect(await asUser.mutation(api.cli.setupRequests.createManaged, args)).toBe(requestId);
    const sent = [{ _id: requestId, projectId: project._id, profileKey: "desktop", source: "managed", projectName: "Sales" }];
    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey })).toEqual(sent);
    await t.mutation(api.cli.setupRequests.failByKey, { apiKey, requestId, error: "boom" });
    expect(await asUser.mutation(api.cli.setupRequests.createManaged, args)).toBe(requestId);
    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey })).toEqual(sent);

    await t.mutation(internal.cli.sessions.register, { instanceId: "w1", userId: user._id, apiKeyId, projectId: project._id, profileKey: "desktop-abc", paths: [{ path: "/Users/me/Documents/Convoy/Sales" }] });
    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey })).toEqual([]);
    expect((await asUser.query(api.cli.profiles.listByProject, { projectId: project._id }))[0].preferredAgent).toBe("codex");
    await expect(asUser.mutation(api.cli.setupRequests.createManaged, args)).rejects.toThrow(errors.SETUP_ALREADY_DONE);
    // Another project is only offered; nothing is set up until its own confirmation.
    const other = await ctx.project(org._id, user._id, { name: "Marketing" });
    expect((await asUser.query(api.cli.setupRequests.listOffered, { projectId: other._id })).environments[0].request).toBeNull();
    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey })).toEqual([]);
  });

  test("managed: only the owner with CLI_THREAD can confirm, and only a shared user environment can turn it on", async () => {
    const ctx = createTestContext();
    const setup = await ctx.setupProject();
    const { project, t } = setup;
    const owner = await enroll(setup);
    const viewer = await ctx.setupUser();
    await t.run(async (db) => { await buildProjectMember(db.db, project._id, viewer.user._id, ProjectRole.VIEWER); });
    const viewers = await enroll(viewer);
    for (const { apiKey } of [owner, viewers]) await t.mutation(api.cli.environments.enableManagedSetupByKey, { apiKey });
    await expect(viewer.asUser.mutation(api.cli.setupRequests.createManaged, { environmentId: owner.environmentId, projectId: project._id })).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);
    await expect(viewer.asUser.mutation(api.cli.setupRequests.createManaged, { environmentId: viewers.environmentId, projectId: project._id })).rejects.toThrow();

    const isolated = await enroll(setup, "isolated");
    await t.mutation(api.cli.environments.enableManagedSetupByKey, { apiKey: isolated.apiKey });
    await t.mutation(api.cli.environments.enableManagedSetupByKey, { apiKey: "garbage" });
    await expect(setup.asUser.mutation(api.cli.setupRequests.createManaged, { environmentId: isolated.environmentId, projectId: project._id })).rejects.toThrow(errors.SETUP_NOT_MANAGED);
  });

  // The managed tests above only repeat managed requests; here another tab chose a folder (OS-3155 CR round 1 #5).
  test("managed: a request that chose its own folder is kept, pending or failed", async () => {
    const ctx = createTestContext();
    const setup = await ctx.setupProject();
    const { project, asUser, t } = setup;
    const { apiKey, environmentId } = await enroll(setup);
    await t.mutation(api.cli.environments.enableManagedSetupByKey, { apiKey });
    const args = { environmentId, projectId: project._id };
    const requestId = await asUser.mutation(api.cli.setupRequests.create, { ...args, profileKey: "mine", folder: "~/code/mine" });
    await expect(asUser.mutation(api.cli.setupRequests.createManaged, args)).rejects.toThrow(errors.SETUP_CHOSE_FOLDER);
    await t.mutation(api.cli.setupRequests.failByKey, { apiKey, requestId, error: "boom" });
    await expect(asUser.mutation(api.cli.setupRequests.createManaged, args)).rejects.toThrow(errors.SETUP_CHOSE_FOLDER);
    expect((await asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments[0].request).toMatchObject({ status: "failed", folder: "~/code/mine", profileKey: "mine" });
  });

  test("a key or folder already used on this environment gets the organization slug in front", async () => {
    const ctx = createTestContext();
    const setup = await ctx.setupProject({ project: { alias: "OS" } });
    const { user, project, asUser, t } = setup;
    const { apiKeyId, environmentId } = await enroll(setup);
    await t.mutation(internal.cli.sessions.register, { instanceId: "w1", userId: user._id, apiKeyId, projectId: project._id, profileKey: "os", paths: [{ path: "/home/me/convoy/os" }] });
    const org = await ctx.organization(user._id, { slug: "acme" });
    const second = await ctx.project(org._id, user._id, { alias: "OS" });

    expect(await asUser.query(api.cli.setupRequests.defaults, { environmentId, projectId: second._id })).toEqual({ profileKey: "acme-os", folder: "~/convoy/acme-os" });
  });

  test("offered only to the owner, only with CLI_THREAD; invalid input is rejected", async () => {
    const ctx = createTestContext();
    const setup = await ctx.setupProject();
    const { project, asUser, t } = setup;
    const { environmentId } = await enroll(setup);
    const other = await ctx.setupUser();
    const viewer = await ctx.setupUser();
    await t.run(async (db) => { await buildProjectMember(db.db, project._id, viewer.user._id, ProjectRole.VIEWER); });

    expect((await asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments.map((e) => e._id)).toEqual([environmentId]);
    expect((await other.asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments).toEqual([]);
    await expect(other.asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: project._id, profileKey: "os", folder: "/srv/os" }))
      .rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);
    await expect(asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: project._id, profileKey: "os" }))
      .rejects.toThrow(errors.SETUP_FOLDER_INVALID);
    await expect(asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: project._id, profileKey: "OS", folder: "/srv/os" }))
      .rejects.toThrow(errors.SETUP_PROFILE_KEY_INVALID);
    for (const folder of ["relative/os", "/srv/../etc", ""]) {
      await expect(asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: project._id, profileKey: "os", folder }))
        .rejects.toThrow(errors.SETUP_FOLDER_INVALID);
    }
    for (const cloneUrl of ["http://github.com/acme/os.git", "git@github.com:acme/os.git", "https://token@github.com/acme/os.git", "https://u:p@github.com/acme/os.git", "https://", ""]) {
      await expect(asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: project._id, profileKey: "os", folder: "/srv/os", cloneUrl }))
        .rejects.toThrow(errors.SETUP_CLONE_URL_INVALID);
    }
  });

  test("a viewer without CLI_THREAD is not offered their environment", async () => {
    const ctx = createTestContext();
    const owner = await ctx.setupProject();
    const viewer = await ctx.setupUser();
    await owner.t.run(async (db) => { await buildProjectMember(db.db, owner.project._id, viewer.user._id, ProjectRole.VIEWER); });
    const { environmentId } = await enroll(viewer);

    expect((await viewer.asUser.query(api.cli.setupRequests.listOffered, { projectId: owner.project._id })).environments).toEqual([]);
    await expect(viewer.asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: owner.project._id, profileKey: "os", folder: "/srv/os" }))
      .rejects.toThrow();
  });

  test("failByKey only touches a pending request of the key's own environment", async () => {
    const ctx = createTestContext();
    const setup = await ctx.setupProject();
    const { project, asUser, t } = setup;
    const mine = await enroll(setup);
    const other = await enroll(setup);
    const requestId = await asUser.mutation(api.cli.setupRequests.create, { environmentId: mine.environmentId, projectId: project._id, profileKey: "os", folder: "/srv/os" });

    await t.mutation(api.cli.setupRequests.failByKey, { apiKey: other.apiKey, requestId, error: "nope" });
    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey: mine.apiKey })).toHaveLength(1);
    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey: "garbage" })).toEqual([]);
  });

  test("settings lists every offered project with its state; deleting the environment drops its requests", async () => {
    const ctx = createTestContext();
    const setup = await ctx.setupProject({ project: { name: "Alpha" } });
    const { user, org, project, asUser, t } = setup;
    const { apiKey, apiKeyId, environmentId } = await enroll(setup);
    const beta = await ctx.project(org._id, user._id, { name: "Beta" });
    const gamma = await ctx.project(org._id, user._id, { name: "Gamma" });
    await t.mutation(internal.cli.sessions.register, { instanceId: "w1", userId: user._id, apiKeyId, projectId: project._id, profileKey: "a", paths: [{ path: "/home/me/convoy/a" }] });
    const failed = await asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: beta._id, profileKey: "b", folder: "~/convoy/b" });
    await t.mutation(api.cli.setupRequests.failByKey, { apiKey, requestId: failed, error: "boom" });
    await asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: gamma._id, profileKey: "g", folder: "~/convoy/g" });
    await ctx.project(org._id, user._id, { name: "Delta" });

    const rows: Array<{ name: string; state: string; folder?: string; error?: string }> = await asUser.query(api.cli.setupRequests.listProjects, { environmentId });
    expect(rows.map(({ name, state, folder, error }) => ({ name, state, folder, error }))).toEqual([
      { name: "Alpha", state: "ready", folder: "/home/me/convoy/a", error: undefined },
      { name: "Beta", state: "failed", folder: "~/convoy/b", error: "boom" },
      { name: "Delta", state: "none", folder: undefined, error: undefined },
      { name: "Gamma", state: "pending", folder: "~/convoy/g", error: undefined },
    ]);

    await asUser.mutation(api.cli.environments.remove, { environmentId });
    expect(await t.run(async (db) => db.db.query("setupRequests").collect())).toEqual([]);
  });
});

describe("cli/setupRequests round 1 fixes", () => {
  test("a second environment in a project never gets a profile key the caller already uses there (CR #2)", async () => {
    const ctx = createTestContext();
    const setup = await ctx.setupProject({ project: { alias: "OS" } });
    const { user, org, project, asUser, t } = setup;
    const laptop = await enroll(setup);
    const devbox = await enroll(setup);
    await t.run(async (db) => { await db.db.patch("organizations", org._id, { slug: "acme" }); });
    await t.mutation(internal.cli.sessions.register, { instanceId: "w1", userId: user._id, apiKeyId: laptop.apiKeyId, projectId: project._id, profileKey: "os", paths: [{ path: "/home/me/convoy/os", gitRemoteUrl: "git@github.com:acme/os.git" }] });

    // The clone URL comes from the owner's other profile here, as HTTPS (OS-2299).
    expect(await asUser.query(api.cli.setupRequests.defaults, { environmentId: devbox.environmentId, projectId: project._id }))
      .toEqual({ profileKey: "acme-os", folder: "~/convoy/acme-os", cloneUrl: "https://github.com/acme/os.git" });
    await expect(asUser.mutation(api.cli.setupRequests.create, { environmentId: devbox.environmentId, projectId: project._id, profileKey: "os", folder: "~/convoy/os" }))
      .rejects.toThrow(errors.SETUP_PROFILE_KEY_TAKEN);
  });

  test("the default skips a slug-prefixed key that is invalid or also taken (CR #15)", async () => {
    const ctx = createTestContext();
    const setup = await ctx.setupProject({ project: { alias: "OS" }, organization: { slug: "9lives" } });
    const { user, project, asUser, t } = setup;
    const laptop = await enroll(setup);
    const devbox = await enroll(setup);
    await t.mutation(internal.cli.sessions.register, { instanceId: "w1", userId: user._id, apiKeyId: laptop.apiKeyId, projectId: project._id, profileKey: "os", paths: [{ path: "/home/me/convoy/os" }] });

    expect(await asUser.query(api.cli.setupRequests.defaults, { environmentId: devbox.environmentId, projectId: project._id })).toEqual({ profileKey: "os-2", folder: "~/convoy/os-2" });
  });

  test("listOffered lists only environments not set up here; listByProject carries a profile's environment (CR #11)", async () => {
    const ctx = createTestContext();
    const setup = await ctx.setupProject();
    const { user, project, asUser, t } = setup;
    const laptop = await enroll(setup);
    const devbox = await enroll(setup);
    await t.mutation(internal.cli.sessions.register, { instanceId: "w1", userId: user._id, apiKeyId: laptop.apiKeyId, projectId: project._id, profileKey: "os", paths: [{ path: "/home/me/convoy/os" }] });
    await asUser.mutation(api.cli.environments.rename, { environmentId: laptop.environmentId, name: "Laptop" });

    expect((await asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments.map((e) => e._id)).toEqual([devbox.environmentId]);
    expect(await asUser.query(api.cli.profiles.listByProject, { projectId: project._id })).toEqual([
      expect.objectContaining({ profileKey: "os", environment: { name: "Laptop", mode: "shared", scope: "user", isOnline: false } }),
    ]);
  });

  test("the service's pending list drops a project the owner can no longer run threads in (CR #17)", async () => {
    const ctx = createTestContext();
    const setup = await ctx.setupProject();
    const { user, project, asUser, t } = setup;
    const { apiKey, environmentId } = await enroll(setup);
    await asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: project._id, profileKey: "os", folder: "/srv/os" });
    await t.run(async (db) => {
      const membership = await db.db.query("projectMembers").withIndex("by_project_and_user", (q) => q.eq("projectId", project._id).eq("userId", user._id)).unique();
      await db.db.patch("projectMembers", membership!._id, { role: ProjectRole.VIEWER });
    });

    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey })).toEqual([]);
  });

  test("settings lists only projects of organizations the user still belongs to (CR #14)", async () => {
    const ctx = createTestContext();
    const setup = await ctx.setupProject({ project: { name: "Alpha" } });
    const { user, asUser, t } = setup;
    const { environmentId } = await enroll(setup);
    const other = await ctx.setupOrg();
    await t.run(async (db) => {
      const orphan = await buildProject(db.db, other.org._id, other.user._id, { name: "Orphan" });
      await buildProjectMember(db.db, orphan._id, user._id, ProjectRole.MEMBER);
    });

    expect((await asUser.query(api.cli.setupRequests.listProjects, { environmentId })).map((row) => row.name)).toEqual(["Alpha"]);
  });

  // The isolated flow above has no GitHub integration; this needs the fake GitHub's connected project.
  test("isolated clone: a repository the project's GitHub integration links gets a read-only token for it alone (OS-2675)", async () => {
    vi.useFakeTimers();
    await stubGithubAppEnv();
    try {
      const setup = await connectedProject([]);
      const { project, asUser, t, user } = setup;
      const { apiKey, environmentId } = await enroll(setup, "isolated");
      const create = (cloneUrl: string) => asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: project._id, profileKey: "os", cloneUrl });
      const mint = (requestId: Id<"setupRequests">, key = apiKey) => t.action(api.integrations.github.cloneTokens.mintByKey, { apiKey: key, requestId });
      const requestId = await create("https://github.com/Acme/repo-1.git");

      const issued = await mint(requestId);
      expect(issued?.token).toMatch(/^installation-77-/);
      const body = JSON.parse(String(setup.github.fetchMock.mock.lastCall?.[1]?.body));
      expect(body).toEqual({ repository_ids: [1], permissions: { contents: "read", metadata: "read" } });

      // Another environment's key, a repository the project doesn't link, a failed request, or lost access: no token.
      const other = await enroll({ t, asUser });
      expect(await mint(requestId, other.apiKey)).toBeNull();
      await t.mutation(api.cli.setupRequests.failByKey, { apiKey, requestId, error: "boom" });
      expect(await mint(requestId)).toBeNull();
      await create("https://github.com/acme/elsewhere.git");
      expect(await mint(requestId)).toBeNull();
      // Only github.com's own repository: another host, a port, or a deeper path names something else (CR round 1 #8, #9).
      for (const url of ["https://gitlab.com/acme/repo-1.git", "https://github.com:8443/acme/repo-1.git", "https://github.com/acme/repo-1/tree/main"]) {
        await t.mutation(api.cli.setupRequests.failByKey, { apiKey, requestId, error: "boom" });
        await create(url);
        expect(await mint(requestId)).toBeNull();
      }
      await t.mutation(api.cli.setupRequests.failByKey, { apiKey, requestId, error: "boom" });
      await create("https://github.com/acme/repo-1");
      expect(await mint(requestId)).not.toBeNull();
      // GitHub refusing the installation token is a catalog message the popup shows.
      setup.github.state.failures.push({ match: /access_tokens$/, status: 422 });
      await expect(mint(requestId)).rejects.toThrow(githubErrors.CLONE_TOKEN_REFUSED);
      await t.run(async (db) => {
        const membership = await db.db.query("projectMembers").withIndex("by_project_and_user", (q) => q.eq("projectId", project._id).eq("userId", user._id)).unique();
        await db.db.patch("projectMembers", membership!._id, { role: ProjectRole.VIEWER });
      });
      expect(await mint(requestId)).toBeNull();
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  test("the default never falls back to a key it knows is taken (CR round 2 #2)", async () => {
    const ctx = createTestContext();
    const setup = await ctx.setupProject({ project: { alias: "OS" }, organization: { slug: "acme" } });
    const { project, asUser } = setup;
    const taken = ["os", "acme-os", ...Array.from({ length: 8 }, (_, index) => `os-${index + 2}`)];
    for (const profileKey of taken) {
      const { environmentId } = await enroll(setup);
      await asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: project._id, profileKey, folder: `/srv/${profileKey}` });
    }
    const last = await enroll(setup);
    expect(await asUser.query(api.cli.setupRequests.defaults, { environmentId: last.environmentId, projectId: project._id })).toEqual({ profileKey: "os-10", folder: "~/convoy/os-10" });
  });
});
