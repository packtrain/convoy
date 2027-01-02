import { createHash } from "node:crypto";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { buildPathEntry, createTestContext } from "../../convex-testing";
import { hashApiKey } from "../lib/access/apiKeys";
import { MIN_SUPPORTED_CLI_VERSION } from "../lib/http/registerBody";
import { errors } from "./errors";
import { ONLINE_THRESHOLD_MS, STREAM_ENVIRONMENT_DELETED_REASON, STREAM_SPACE_REMOVED_REASON } from "./lib/constants";
import { extendThreadClaimLease } from "./threads/lib/cliThreadsRepo";
import { toEnvironmentLoadReport } from "../lib/contracts/validators";
import { LoadSampler } from "../../../cli/src/commands/service/load";
import { insertAutomationRun } from "../automations/lib/automationRunsRepo";
import { patchAutomation } from "../automations/lib/automationsRepo";
import { AGENT, getOptionalAuthenticatedAccess } from "../lib/access/auth";
import { hasProjectAccess } from "../lib/access/permissions";
import { readThreadContext, signThreadContext, TEAM_CONTEXT_OF_OTHER_KEY } from "../lib/access/threadContext";
import { ProjectPermission } from "../../lib/authz/permissions";
import { errors as watchErrors, errors as githubErrors } from "../integrations/github/errors";
import { teamCommitAuthor } from "../integrations/github/credentials";
import { connectedProject, drain, fakePullRequest, linkGithubAccount, signedWebhook, stubGithubAppEnv } from "../../convex-testing/github";

const VERIFIER = "test-verifier-secret";
type Ctx = ReturnType<typeof createTestContext>;
type T = Awaited<ReturnType<Ctx["setupUser"]>>["t"];
type AsUser = Awaited<ReturnType<Ctx["setupUser"]>>["asUser"];

async function enroll(t: T, asUser: AsUser, options: { hostname?: string; environmentId?: string } = {}) {
  const { challengeId } = await t.mutation(internal.cli.login.start, {
    verifierHash: await hashApiKey(VERIFIER),
    hostname: options.hostname ?? "devbox",
    purpose: "environment",
    mode: "shared",
    environmentId: options.environmentId,
  });
  await asUser.mutation(api.cli.login.approve, { challengeId });
  const result = await t.mutation(internal.cli.login.poll, { challengeId, verifier: VERIFIER });
  if (result.status !== "approved" || !("environmentId" in result)) throw new Error(`not enrolled: ${result.status}`);
  return { apiKey: result.apiKey, environmentId: result.environmentId, name: result.environmentName };
}

async function keyIdOf(t: T, apiKey: string): Promise<Id<"apiKeys">> {
  const auth = await t.query(internal.apiKeys.core.validateByKey, { apiKey, bridge: true });
  if (!auth) throw new Error("key invalid");
  return auth.apiKeyId;
}

/** Runs the jobs just scheduled and those they schedule, not the ones due later: a removal's turns and Guides fail there. */
async function runScheduled(t: T) {
  for (let pass = 0; pass < 3; pass++) {
    if (vi.isFakeTimers()) vi.advanceTimersByTime(1);
    else await new Promise((resolve) => setTimeout(resolve, 5));
    await t.finishInProgressScheduledFunctions();
  }
}

describe("cli/environments", () => {
  test("enroll creates the environment and a non-expiring environment key the agent bridge accepts", async () => {
    const ctx = createTestContext();
    const { user, asUser, t } = await ctx.setupUser();

    const { challengeId } = await t.mutation(internal.cli.login.start, { verifierHash: await hashApiKey(VERIFIER), hostname: "devbox", purpose: "environment", mode: "isolated" });
    expect(await asUser.query(api.cli.login.getByChallenge, { challengeId })).toMatchObject({ purpose: "environment" });
    await asUser.mutation(api.cli.login.approve, { challengeId });
    const result = await t.mutation(internal.cli.login.poll, { challengeId, verifier: VERIFIER });
    if (result.status !== "approved" || !("environmentId" in result)) throw new Error("unreachable");

    const auth = await t.query(internal.apiKeys.core.validateByKey, { apiKey: result.apiKey });
    expect(auth).toMatchObject({ userId: user._id, kind: "environment" });
    await t.run(async (db) => {
      const environment = await db.db.get("environments", result.environmentId);
      expect(environment).toMatchObject({ userId: user._id, name: "devbox", hostname: "devbox", mode: "isolated", scope: "user", availability: "all", isDeleted: false, apiKeyId: auth!.apiKeyId });
      expect((await db.db.get("apiKeys", auth!.apiKeyId))?.expiresAt).toBeUndefined();
      expect(await db.db.query("cliLoginRequests").collect()).toHaveLength(0);
    });
  });

  // Unlike the isolated enrollment above, desktop starts with no workspace and adds one after approval.
  test("desktop creates a named workspace once and respects existing memberships", async () => {
    const ctx = createTestContext();
    const { t, asUser } = await ctx.setupUser();
    const { apiKey } = await enroll(t, asUser);
    expect(await t.query(api.users.core.desktopAccount, { apiKey })).toEqual({ needsProject: true });
    const project = { organization: "North", name: "Sales", alias: "NS" };
    await expect(t.mutation(api.users.core.createDesktopProject, { apiKey, ...project, alias: "1" })).rejects.toThrow();
    await expect(t.mutation(api.users.core.createDesktopProject, { apiKey, ...project, name: "X" })).rejects.toThrow();
    await expect(t.mutation(api.users.core.createDesktopProject, { apiKey, ...project, organization: "A".repeat(61) })).rejects.toThrow();
    const id = await t.mutation(api.users.core.createDesktopProject, { apiKey, ...project });
    expect(await t.query(api.users.core.desktopAccount, { apiKey })).toEqual({ needsProject: false });
    expect(await t.query(api.projects.core.listAccessible, { apiKey })).toMatchObject([
      { _id: id, organizationName: "North", name: "Sales", alias: "NS" },
    ]);
    expect((await asUser.mutation(api.users.core.onboard, {})).setupPending).toBe(false);
    await expect(t.mutation(api.users.core.createDesktopProject, { apiKey, ...project })).rejects.toThrow();
    const member = await ctx.setupOrg();
    const existing = await enroll(member.t, member.asUser);
    expect(await member.t.query(api.users.core.desktopAccount, { apiKey: existing.apiKey })).toEqual({ needsProject: false });
    await expect(member.t.mutation(api.users.core.createDesktopProject, { apiKey: existing.apiKey, ...project })).rejects.toThrow();
  });

  test("environment keys are hidden under API keys", async () => {
    const ctx = createTestContext();
    const { asUser, t } = await ctx.setupUser();
    await enroll(t, asUser);
    await asUser.mutation(api.apiKeys.core.create, { name: "Manual" });

    const keys = await asUser.query(api.apiKeys.core.list, { paginationOpts: { numItems: 10, cursor: null } });
    expect(keys.page.map((key) => key.name)).toEqual(["Manual"]);
  });

  test("re-enroll on the user's live environment replaces its key and keeps its profiles", async () => {
    const ctx = createTestContext();
    const { user, project, asUser, t } = await ctx.setupProject();
    const first = await enroll(t, asUser);
    const firstKeyId = await keyIdOf(t, first.apiKey);
    const { profileId } = await t.mutation(internal.cli.sessions.register, { instanceId: "w1", userId: user._id, apiKeyId: firstKeyId, projectId: project._id, profileKey: "os" });
    await t.mutation(api.cli.environments.heartbeatByKey, { apiKey: first.apiKey, instanceId: "old-service" });

    const second = await enroll(t, asUser, { environmentId: first.environmentId, hostname: "devbox-2" });

    expect(second.environmentId).toBe(first.environmentId);
    expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: first.apiKey })).toBeNull();
    const secondKeyId = await keyIdOf(t, second.apiKey);
    await t.run(async (db) => {
      const environment = await db.db.get("environments", first.environmentId);
      expect(environment).toMatchObject({ apiKeyId: secondKeyId, hostname: "devbox-2" });
      expect(environment?.serviceInstanceId).toBeUndefined();
      expect(await db.db.get("cliProfiles", profileId)).toMatchObject({ isDeleted: false, environmentId: first.environmentId });
    });
    // The new service takes over without a conflict from the old holder, and learns the key that mints its workers now.
    expect(await t.mutation(api.cli.environments.heartbeatByKey, { apiKey: second.apiKey, instanceId: "new-service" })).toMatchObject({ status: "ok", apiKeyId: secondKeyId });
  });

  test("re-enroll naming a deleted or another user's environment creates a new one", async () => {
    const ctx = createTestContext();
    const { asUser, t } = await ctx.setupUser();
    const other = await ctx.setupUser();
    const deleted = await enroll(t, asUser);
    await asUser.mutation(api.cli.environments.remove, { environmentId: deleted.environmentId });
    const foreign = await enroll(other.t, other.asUser);

    expect((await enroll(t, asUser, { environmentId: deleted.environmentId })).environmentId).not.toBe(deleted.environmentId);
    expect((await enroll(t, asUser, { environmentId: foreign.environmentId })).environmentId).not.toBe(foreign.environmentId);
    expect((await enroll(t, asUser, { environmentId: "garbage" })).environmentId).toBeDefined();
    expect(await other.asUser.query(api.cli.environments.listMine, {})).toHaveLength(1);
  });

  test("register on an environment key stamps the environment on the profile and session", async () => {
    const ctx = createTestContext();
    const { user, project, asUser, t } = await ctx.setupProject();
    const { apiKey, environmentId } = await enroll(t, asUser);
    const manual = await asUser.mutation(api.apiKeys.core.create, { name: "Manual" });

    const onEnvironment = await t.mutation(internal.cli.sessions.register, { instanceId: "w1", userId: user._id, apiKeyId: await keyIdOf(t, apiKey), projectId: project._id, profileKey: "os" });
    const onManual = await t.mutation(internal.cli.sessions.register, { instanceId: "w2", userId: user._id, apiKeyId: manual.id, projectId: project._id, profileKey: "plain" });

    await t.run(async (db) => {
      expect((await db.db.get("cliProfiles", onEnvironment.profileId))?.environmentId).toBe(environmentId);
      expect((await db.db.get("cliSessions", onEnvironment.sessionId))?.environmentId).toBe(environmentId);
      expect((await db.db.get("cliProfiles", onManual.profileId))?.environmentId).toBeUndefined();
    });
  });

  test("a heartbeat stamps only its heartbeat row, and a second live service is a conflict (OS-2549)", async () => {
    vi.useFakeTimers();
    try {
      const ctx = createTestContext();
      const { asUser, t } = await ctx.setupUser();
      const { apiKey, environmentId } = await enroll(t, asUser);
      const beat = (instanceId: string, previousInstanceId?: string) =>
        t.mutation(api.cli.environments.heartbeatByKey, { apiKey, instanceId, previousInstanceId });
      const environmentRow = () => t.run(async (db) => db.db.get("environments", environmentId));

      expect(await beat("a")).toMatchObject({ status: "ok", environmentId, name: "devbox" });
      const online = await environmentRow();
      expect(online).toMatchObject({ isOnline: true, serviceInstanceId: "a" });
      expect(await asUser.query(api.cli.environments.listMine, {})).toMatchObject([
        { _id: environmentId, isOnline: true, projectCount: 0 },
      ]);
      vi.advanceTimersByTime(30_000);
      await beat("a");
      // The row Settings subscribes to is untouched by a healthy heartbeat.
      expect(await environmentRow()).toEqual(online);

      // A sample writes that row only when its level differs (OS-2672).
      const load = (level: "calm" | "busy") => t.mutation(api.cli.environments.heartbeatByKey, { apiKey, instanceId: "a", load: { ...sample(level, [{ projectId: "garbage", memoryBytes: 1 }]), fromANewerCli: true } });
      const heartbeatRow = () => t.run(async (db) => db.db.query("environmentHeartbeats").unique());
      expect(await load("busy")).toMatchObject({ status: "ok", acceptsLoad: true });
      const busy = await environmentRow();
      expect(busy).toEqual({ ...online, loadLevel: "busy" });
      const sampled = await heartbeatRow();
      expect(sampled).toMatchObject({ load: { environment: { cpu: { used: 3, total: 4 } }, projects: [] }, loadSampledAt: sampled!.lastHeartbeatAt });
      vi.advanceTimersByTime(30_000);
      await beat("a");
      // A sample that doesn't fit is dropped: a newer CLI's report never fails the heartbeat.
      const totals = sample("calm"), projectId = (await ctx.setupProject()).project._id;
      for (const load of ["text", { ...totals, level: "melting" }, { ...totals, environment: { memory: { used: 1, total: 0 } } }, { ...totals, environment: { cpu: { used: NaN, total: 4 } } },
        { ...totals, host: { memory: { used: -1, total: 4 } } }, { ...totals, environment: { cpu: { used: 1, total: Infinity } } }, { ...totals, environment: { stalled: { io: 125 } } },
        { ...totals, projects: [{ projectId, memoryBytes: Infinity }] }, { ...totals, projects: "none" }, { ...totals, environment: { cpu: { used: 99, total: 1 } } },
        { ...totals, environment: new ArrayBuffer(8) }]) {
        expect(await t.mutation(api.cli.environments.heartbeatByKey, { apiKey, instanceId: "a", load })).toMatchObject({ status: "ok" });
      }
      expect(await environmentRow()).toEqual(busy);
      const later = await heartbeatRow();
      expect(later).toMatchObject({ load: sampled!.load, loadSampledAt: sampled!.loadSampledAt });
      expect(later!.lastHeartbeatAt).toBeGreaterThan(sampled!.lastHeartbeatAt);
      // Rows past the cap or without a project go alone, whatever they measure. So does a field named like an object's own, or of a type JSON lacks.
      const rows = [{ projectId: 7, memoryBytes: 1 }, { projectId: "garbage", memoryBytes: -1 }, { projectId, memoryBytes: 3 }];
      await t.mutation(api.cli.environments.heartbeatByKey, { apiKey, instanceId: "a", load: { ...sample("busy"), environment: { memory: { used: 1, total: 2 }, constructor: "x" }, projects: [...rows, ...Array.from({ length: 127 }, () => ({ projectId, memoryBytes: 1 })), { projectId, memoryBytes: -1 }], later: BigInt(5) } });
      expect((await heartbeatRow())?.load?.environment).toEqual({ memory: { used: 1, total: 2 } });
      expect((await heartbeatRow())?.load?.projects).toHaveLength(128);
      // A service that can no longer measure doesn't hold its last level for good.
      for (let beats = 0; beats < 11; beats++) { vi.advanceTimersByTime(30_000); await beat("a"); }
      expect((await environmentRow())?.loadLevel).toBeUndefined();
      expect((await heartbeatRow())?.load).toBeUndefined();
      await load("busy");
      expect(await asUser.query(api.cli.environments.listMine, {})).toEqual([expect.objectContaining({ loadLevel: "busy" })]);

      expect(await beat("clone")).toEqual({ status: "conflict", hostname: "devbox" });
      // A restarted service names the one it replaces.
      expect(await beat("b", "a")).toMatchObject({ status: "ok" });
      // It may be an older CLI that measures nothing, so the last service's sample goes.
      expect((await environmentRow())?.loadLevel).toBeUndefined();
      expect((await heartbeatRow())?.load).toBeUndefined();
      // A holder silent past the online window can be replaced.
      vi.advanceTimersByTime(ONLINE_THRESHOLD_MS + 1);
      expect(await beat("c")).toMatchObject({ status: "ok" });
    } finally {
      vi.useRealTimers();
    }
  });

  // Closest is the heartbeat test above, which sends a hand-written sample; this keeps the CLI's own in step (OS-2672).
  test("what the CLI measures on this machine is stored as it was sent", async () => {
    const sampler = new LoadSampler({ folder: process.cwd(), workers: () => [{ url: "https://a.convex.cloud", projectId: "p1", pid: process.pid }] });
    const report = (await sampler.sample())!("https://a.convex.cloud");
    expect(report.environment.memory).toBeDefined();
    expect(toEnvironmentLoadReport(report, () => true)).toEqual(report);
  });

  test("the offline sweep flips a silent environment offline with lastSeenAt; its next heartbeat brings it back", async () => {
    vi.useFakeTimers();
    try {
      const ctx = createTestContext();
      const { asUser, t } = await ctx.setupUser();
      const { apiKey, environmentId } = await enroll(t, asUser);
      await t.mutation(api.cli.environments.heartbeatByKey, { apiKey, instanceId: "a", load: sample("overloaded") });
      expect(await asUser.query(api.cli.environments.listMine, {})).toEqual([expect.objectContaining({ loadLevel: "overloaded" })]);
      const beatAt = await t.run(async (db) => (await db.db.query("environmentHeartbeats").unique())?.lastHeartbeatAt);

      vi.advanceTimersByTime(ONLINE_THRESHOLD_MS + 1_000);
      await t.mutation(internal.cli.sessions.sweepOfflineSessions, {});
      const [offline] = await asUser.query(api.cli.environments.listMine, {});
      expect(offline).toMatchObject({ isOnline: false, lastSeenAt: beatAt });
      expect(offline.loadLevel).toBeUndefined();
      expect(await t.run(async (db) => db.db.query("environmentHeartbeats").collect())).toEqual([]);

      await t.mutation(api.cli.environments.heartbeatByKey, { apiKey, instanceId: "a" });
      expect(await asUser.query(api.cli.environments.listMine, {})).toEqual([expect.objectContaining({ isOnline: true })]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("heartbeat answers not_found on a key that is not an environment's and unauthorized on a deleted one", async () => {
    const ctx = createTestContext();
    const { asUser, t } = await ctx.setupUser();
    const manual = await asUser.mutation(api.apiKeys.core.create, { name: "Manual" });
    expect(await t.mutation(api.cli.environments.heartbeatByKey, { apiKey: manual.key, instanceId: "a" })).toEqual({ status: "not_found" });

    const { apiKey, environmentId } = await enroll(t, asUser);
    await asUser.mutation(api.cli.environments.remove, { environmentId });
    expect(await t.mutation(api.cli.environments.heartbeatByKey, { apiKey, instanceId: "a" })).toEqual({ status: "unauthorized" });
  });

  test("listMine shows name, mode, online state and set-up projects; rename changes the name", async () => {
    const ctx = createTestContext();
    const { user, project, asUser, t } = await ctx.setupProject();
    const { apiKey, environmentId } = await enroll(t, asUser);
    const apiKeyId = await keyIdOf(t, apiKey);
    await t.mutation(internal.cli.sessions.register, { instanceId: "w1", userId: user._id, apiKeyId, projectId: project._id, profileKey: "os" });
    await t.mutation(internal.cli.sessions.register, { instanceId: "w2", userId: user._id, apiKeyId, projectId: project._id, profileKey: "os-alias" });

    expect(await asUser.query(api.cli.environments.listMine, {})).toEqual([
      expect.objectContaining({ _id: environmentId, name: "devbox", mode: "shared", projectCount: 1, failedCount: 0 }),
    ]);
    // Worktrees cleanup kept as too large to save, summed over the environment's profiles.
    await t.run(async (db) => {
      const profiles = await db.db.query("cliProfiles").withIndex("by_environmentId_and_isDeleted", (q) => q.eq("environmentId", environmentId).eq("isDeleted", false)).collect();
      for (const profile of profiles) await db.db.patch("cliProfiles", profile._id, { oversizedWorktrees: [{ path: `/${profile._id}`, bytes: 6_000_000 }] });
    });
    expect(await asUser.query(api.cli.environments.listMine, {})).toEqual([expect.objectContaining({ oversizedWorktrees: { count: 2, bytes: 12_000_000 } })]);
    // A failed setup counts on the row, so it shows without expanding (OS-2298).
    const beta = await ctx.project(project.organizationId, user._id, { name: "Beta" });
    const requestId = await asUser.mutation(api.cli.setupRequests.create, { environmentId, projectId: beta._id, profileKey: "b", folder: "~/convoy/b" });
    await t.mutation(api.cli.setupRequests.failByKey, { apiKey, requestId, error: "boom" });
    expect(await asUser.query(api.cli.environments.listMine, {})).toEqual([expect.objectContaining({ failedCount: 1 })]);
    expect(await asUser.query(api.cli.environments.listMine, {})).toEqual([expect.objectContaining({ isOnline: false })]);
    await t.mutation(api.cli.environments.heartbeatByKey, { apiKey, instanceId: "a" });
    await asUser.mutation(api.cli.environments.rename, { environmentId, name: "  Work box " });
    expect(await asUser.query(api.cli.environments.listMine, {})).toEqual([expect.objectContaining({ name: "Work box", isOnline: true })]);
    await expect(asUser.mutation(api.cli.environments.rename, { environmentId, name: " " })).rejects.toThrow(errors.ENVIRONMENT_NAME_REQUIRED);
  });

  test("delete revokes the key, ends sessions, fails streaming turns and removes profiles", async () => {
    const ctx = createTestContext();
    const { user, project, asUser, t } = await ctx.setupProject();
    const { apiKey, environmentId } = await enroll(t, asUser);
    const apiKeyId = await keyIdOf(t, apiKey);
    const { sessionId, profileId } = await t.mutation(internal.cli.sessions.register, { instanceId: "w1", userId: user._id, apiKeyId, projectId: project._id, profileKey: "os" });
    const thread = await ctx.cliThread(user._id, project._id, profileId, { status: "streaming", processingState: "streaming" });
    const message = await ctx.cliMessage(thread._id, profileId, { role: "assistant", status: "streaming" });
    await t.run(async (db) => {
      await db.db.patch("cliThreads", thread._id, { activeAssistantMessageId: message._id, claimedBySessionId: sessionId });
      await extendThreadClaimLease(db, thread._id, Date.now() + 60_000);
    });

    expect((await t.query(api.cli.environments.desktopByKey, { apiKey })).runs).toMatchObject([
      { threadId: thread._id, projectId: project._id, agent: thread.cliType, title: thread.title },
    ]);
    await asUser.mutation(api.cli.environments.remove, { environmentId });

    expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey })).toBeNull();
    await runScheduled(t);
    await t.run(async (db) => {
      expect(await db.db.get("cliSessions", sessionId)).toBeNull();
      expect(await db.db.get("cliMessages", message._id)).toMatchObject({ status: "failed", errorMessage: "Environment deleted" });
      expect((await db.db.get("cliThreads", thread._id))?.claimedBySessionId).toBeUndefined();
      expect((await db.db.get("cliProfiles", profileId))?.isDeleted).toBe(true);
      expect((await db.db.get("environments", environmentId))?.isDeleted).toBe(true);
    });
    expect(await asUser.query(api.cli.environments.listMine, {})).toEqual([]);
  });

  test("unenroll deletes the environment with its own key, as Delete does; a deleted or other key changes nothing", async () => {
    const ctx = createTestContext();
    const { user, project, asUser, t } = await ctx.setupProject();
    const { apiKey } = await enroll(t, asUser);
    const { sessionId, profileId } = await t.mutation(internal.cli.sessions.register, { instanceId: "w1", userId: user._id, apiKeyId: await keyIdOf(t, apiKey), projectId: project._id, profileKey: "os" });
    const manual = await asUser.mutation(api.apiKeys.core.create, { name: "Manual" });
    expect(await t.mutation(api.cli.environments.removeByKey, { apiKey: manual.key })).toEqual({ status: "not_found" });

    expect(await t.mutation(api.cli.environments.removeByKey, { apiKey })).toEqual({ status: "ok" });

    expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey })).toBeNull();
    await runScheduled(t);
    await t.run(async (db) => {
      expect(await db.db.get("cliSessions", sessionId)).toBeNull();
      expect((await db.db.get("cliProfiles", profileId))?.isDeleted).toBe(true);
    });
    expect(await asUser.query(api.cli.environments.listMine, {})).toEqual([]);
    expect(await t.mutation(api.cli.environments.removeByKey, { apiKey })).toEqual({ status: "unauthorized" });
  });

  test("only the owner can rename or delete", async () => {
    const ctx = createTestContext();
    const { asUser, t } = await ctx.setupUser();
    const other = await ctx.setupUser();
    const { environmentId } = await enroll(t, asUser);

    await expect(other.asUser.mutation(api.cli.environments.remove, { environmentId })).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);
    await expect(other.asUser.mutation(api.cli.environments.rename, { environmentId, name: "x" })).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);
  });
});

/** `enroll --token`: split the token and post it to the poll as the CLI does. */
async function exchange(t: T, token: string, mode: "shared" | "isolated" = "isolated", hostname = "build-box") {
  const [challengeId, verifier] = token.split(".");
  return t.mutation(internal.cli.login.poll, { challengeId, verifier, mode, hostname, purpose: "team-environment" });
}

async function setupTeamEnvironment(ctx: Ctx) {
  const setup = await ctx.setupProject();
  const created = await setup.asUser.mutation(api.cli.environments.createTeam, { organizationId: setup.org._id, name: "Build box", projects: [setup.project._id] });
  return { ...setup, ...created, token: created.enrollment.token };
}

describe("team environments (docs/specs/cli-team-environments.md)", () => {
  test("an admin adds one that waits for its machine; the token enrolls an isolated machine once, with a key that acts as no user", async () => {
    const ctx = createTestContext();
    const { user, project, asUser, t, org, environmentId, token, enrollment } = await setupTeamEnvironment(ctx);
    // Nobody types a code for a team token (CR round 1 #14).
    expect((await t.run((db) => db.db.query("cliLoginRequests").first()))?.userCode).toBeUndefined();
    expect(enrollment.expiresAt).toBeGreaterThan(Date.now() + 59 * 60_000);
    expect(await asUser.query(api.cli.environments.listTeam, { organizationId: org._id })).toEqual([
      expect.objectContaining({ _id: environmentId, name: "Build box", enrolled: false, isOnline: false, allProjects: false, projects: [{ _id: project._id, name: project.name, alias: project.alias, connected: false }], createdByName: user.name }),
    ]);

    const result = await exchange(t, token);
    if (result.status !== "approved") throw new Error(`not enrolled: ${result.status}`);
    expect(result).toMatchObject({ environmentId, environmentName: "Build box", scope: "team" });
    expect(result.email).toBeUndefined();
    expect(await exchange(t, token)).toEqual({ status: "not_found" });

    await t.run(async (db) => {
      const environment = await db.db.get("environments", environmentId);
      expect(environment).toMatchObject({ scope: "team", organizationId: org._id, projectIds: [project._id], createdBy: user._id, mode: "isolated", hostname: "build-box" });
      const key = await db.db.get("apiKeys", environment!.apiKeyId!);
      expect(key).toMatchObject({ kind: "environment", name: "Environment (Build box)" });
      expect(key?.userId).toBeUndefined();
      expect(key?.expiresAt).toBeUndefined();
    });
    // No user behind the key: every user-resolving path refuses it.
    expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: result.apiKey })).toBeNull();
    await expect(t.query(api.apiKeys.core.currentScope, { apiKey: result.apiKey })).rejects.toThrow("Not authenticated");
    await expect(t.mutation(api.apiKeys.core.createProjectKey, { apiKey: result.apiKey, projectId: project._id })).rejects.toThrow("Not authenticated");
    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey: result.apiKey })).toEqual([]);

    expect(await t.mutation(api.cli.environments.heartbeatByKey, { apiKey: result.apiKey, instanceId: "s1" })).toMatchObject({ status: "ok", environmentId, name: "Build box" });
    expect(await asUser.query(api.cli.environments.listTeam, { organizationId: org._id })).toEqual([
      expect.objectContaining({ enrolled: true, isOnline: true, hostname: "build-box" }),
    ]);
    // A team environment is not anyone's user environment.
    expect(await asUser.query(api.cli.environments.listMine, {})).toEqual([]);
  });

  test("a shared machine is refused without using the token, and an expired token is refused", async () => {
    const ctx = createTestContext();
    const { t, token, environmentId } = await setupTeamEnvironment(ctx);

    await expect(exchange(t, token, "shared")).rejects.toThrow(errors.TEAM_ENVIRONMENT_NEEDS_ISOLATED);
    const [challengeId, verifier] = token.split(".");
    await expect(t.mutation(internal.cli.login.poll, { challengeId, verifier, purpose: "team-environment" })).rejects.toThrow(errors.TEAM_ENVIRONMENT_NEEDS_ISOLATED);
    expect(await exchange(t, `${challengeId}.wrong`)).toEqual({ status: "not_found" });

    expect(await exchange(t, token)).toMatchObject({ status: "approved", environmentId });

    const later = await setupTeamEnvironment(ctx);
    await t.run(async (db) => {
      const request = await db.db.query("cliLoginRequests").first();
      await db.db.patch("cliLoginRequests", request!._id, { expiresAt: Date.now() - 1 });
    });
    expect(await exchange(t, later.token)).toEqual({ status: "expired" });
  });

  test("New command replaces the earlier token, and works until the machine first connects, revoking a key nobody used (CR round 1 #3, #4)", async () => {
    const ctx = createTestContext();
    const { asUser, t, token, environmentId } = await setupTeamEnvironment(ctx);
    const second = await asUser.mutation(api.cli.environments.createEnrollmentToken, { environmentId });
    expect(await exchange(t, token)).toEqual({ status: "not_found" });

    // The machine got the key but never saved it.
    const lost = await exchange(t, second.token);
    if (lost.status !== "approved") throw new Error("not enrolled");
    const third = await asUser.mutation(api.cli.environments.createEnrollmentToken, { environmentId });
    expect(await t.mutation(api.cli.environments.heartbeatByKey, { apiKey: lost.apiKey, instanceId: "s1" })).toEqual({ status: "unauthorized" });

    const enrolled = await exchange(t, third.token);
    if (enrolled.status !== "approved") throw new Error("not enrolled");
    expect(await t.mutation(api.cli.environments.heartbeatByKey, { apiKey: enrolled.apiKey, instanceId: "s2" })).toMatchObject({ status: "ok" });
    await expect(asUser.mutation(api.cli.environments.createEnrollmentToken, { environmentId })).rejects.toThrow(errors.TEAM_ENVIRONMENT_ENROLLED);
  });

  test("personal requests naming the environment never shield a replaced token (CR round 2 #1)", async () => {
    const ctx = createTestContext();
    const { asUser, t, environmentId } = await setupTeamEnvironment(ctx);
    // The unauthenticated /start accepts any environmentId on a personal request.
    for (let index = 0; index < 16; index += 1) {
      await t.mutation(internal.cli.login.start, { verifierHash: await hashApiKey(VERIFIER), purpose: "environment", mode: "isolated", environmentId });
    }
    const first = await asUser.mutation(api.cli.environments.createEnrollmentToken, { environmentId });
    const second = await asUser.mutation(api.cli.environments.createEnrollmentToken, { environmentId });

    expect(await exchange(t, first.token)).toEqual({ status: "not_found" });
    expect(await exchange(t, second.token)).toMatchObject({ status: "approved", environmentId });
  });

  test("a personal browser approval passed off as a team token mints nothing and stays pollable (CR round 1 #1)", async () => {
    const ctx = createTestContext();
    const { asUser, t } = await ctx.setupUser();
    const { challengeId } = await t.mutation(internal.cli.login.start, { verifierHash: await hashApiKey(VERIFIER), hostname: "devbox", purpose: "environment", mode: "isolated" });
    await asUser.mutation(api.cli.login.approve, { challengeId });

    expect(await exchange(t, `${challengeId}.${VERIFIER}`)).toEqual({ status: "not_found" });
    expect(await t.run((db) => db.db.query("environments").collect())).toEqual([]);
    expect(await t.mutation(internal.cli.login.poll, { challengeId, verifier: VERIFIER })).toMatchObject({ status: "approved", email: expect.any(String) });
  });

  test("the HTTP poll route passes the machine's mode and hostname through (CR round 1 #19)", async () => {
    const ctx = createTestContext();
    const { t, token, environmentId } = await setupTeamEnvironment(ctx);
    const [challengeId, verifier] = token.split(".");
    const response = await t.fetch("/api/cli/login/poll", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challengeId, verifier, mode: "isolated", hostname: "http-box", purpose: "team-environment" }),
    });
    expect(await response.json()).toMatchObject({ status: "approved", environmentId, scope: "team" });
    expect((await t.run((db) => db.db.get("environments", environmentId)))?.hostname).toBe("http-box");
  });

  test("team tokens do not count against the browser login cap (CR round 1 #4)", async () => {
    const ctx = createTestContext();
    const { t, environmentId } = await setupTeamEnvironment(ctx);
    await t.run(async (db) => {
      for (let index = 0; index < 500; index += 1) {
        await db.db.insert("cliLoginRequests", { challengeId: `c${index}`, verifierHash: "h", status: "approved", purpose: "team-environment", environmentId, createdAt: Date.now(), expiresAt: Date.now() + 60_000 });
      }
    });
    await expect(t.mutation(internal.cli.login.start, { verifierHash: await hashApiKey(VERIFIER) })).resolves.toMatchObject({ challengeId: expect.any(String) });
  });

  test("expired browser rows awaiting the janitor don't let /start past 500 live requests (CR round 2 #6)", async () => {
    const ctx = createTestContext();
    const { t } = ctx;
    await t.run(async (db) => {
      const now = Date.now();
      for (let index = 0; index < 2; index += 1) {
        await db.db.insert("cliLoginRequests", { challengeId: `old${index}`, userCode: `OLD${index}`, verifierHash: "h", status: "pending", createdAt: now, expiresAt: now - 1 });
      }
      for (let index = 0; index < 500; index += 1) {
        await db.db.insert("cliLoginRequests", { challengeId: `live${index}`, userCode: `L${index}`, verifierHash: "h", status: "pending", purpose: "environment", createdAt: now, expiresAt: now + 60_000 });
      }
    });
    await expect(t.mutation(internal.cli.login.start, { verifierHash: await hashApiKey(VERIFIER) })).rejects.toThrow();
  });

  test("rename keeps the name; delete revokes the key and unused tokens, and unenroll deletes with the team key", async () => {
    const ctx = createTestContext();
    const { asUser, t, org, environmentId, token } = await setupTeamEnvironment(ctx);
    await asUser.mutation(api.cli.environments.rename, { environmentId, name: "CI box" });
    expect(await asUser.query(api.cli.environments.listTeam, { organizationId: org._id })).toEqual([expect.objectContaining({ name: "CI box", worktreeCleanup: { enabled: true, idleDays: 7 } })]);
    // Worktree cleanup (docs/specs/cli-worktrees.md#automatic-cleanup): 1 to 30 idle days, and it can be turned off.
    await asUser.mutation(api.cli.environments.setWorktreeCleanup, { environmentId, enabled: false, idleDays: 30 });
    expect(await asUser.query(api.cli.environments.listTeam, { organizationId: org._id })).toEqual([expect.objectContaining({ worktreeCleanup: { enabled: false, idleDays: 30 } })]);
    for (const idleDays of [0, 31, 2.5]) {
      await expect(asUser.mutation(api.cli.environments.setWorktreeCleanup, { environmentId, enabled: true, idleDays })).rejects.toThrow(errors.WORKTREE_CLEANUP_IDLE_DAYS_INVALID);
    }
    const result = await exchange(t, token);
    if (result.status !== "approved") throw new Error("not enrolled");
    const waiting = await asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Waiting", projects: [(await t.run((db) => db.db.query("projects").first()))!._id] });

    await asUser.mutation(api.cli.environments.remove, { environmentId });
    await asUser.mutation(api.cli.environments.remove, { environmentId: waiting.environmentId });

    expect(await t.mutation(api.cli.environments.heartbeatByKey, { apiKey: result.apiKey, instanceId: "s1" })).toEqual({ status: "unauthorized" });
    expect(await exchange(t, waiting.enrollment.token)).toEqual({ status: "not_found" });
    expect(await t.run((db) => db.db.query("cliLoginRequests").collect())).toEqual([]);
    expect(await asUser.query(api.cli.environments.listTeam, { organizationId: org._id })).toEqual([]);

    const other = await asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Other", projects: [(await t.run((db) => db.db.query("projects").first()))!._id] });
    const enrolled = await exchange(t, other.enrollment.token);
    if (enrolled.status !== "approved") throw new Error("not enrolled");
    expect(await t.mutation(api.cli.environments.removeByKey, { apiKey: enrolled.apiKey })).toEqual({ status: "ok" });
    expect(await asUser.query(api.cli.environments.listTeam, { organizationId: org._id })).toEqual([]);
  });

  test("only owners and admins manage them; a demoted admin's token stops working", async () => {
    const ctx = createTestContext();
    const { t, org, project, environmentId } = await setupTeamEnvironment(ctx);
    const stranger = await ctx.setupUser();
    // A stranger can't tell a team environment's id from any other (CR round 1 #11).
    await expect(stranger.asUser.mutation(api.cli.environments.rename, { environmentId, name: "x" })).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);
    const member = await ctx.setupUser();
    await ctx.orgMember(org._id, member.user._id, "member");
    const admin = await ctx.setupUser();
    const adminMembership = await ctx.orgMember(org._id, admin.user._id, "admin");

    await expect(member.asUser.query(api.cli.environments.listTeam, { organizationId: org._id })).rejects.toThrow(errors.ENVIRONMENTS_MANAGE_REQUIRED);
    // Organization settings warns while the backend has no secret, and says so to nobody else (OS-3376).
    try {
      for (const [secret, present] of [["", false], ["test-thread-context-secret", true]] as const) {
        vi.stubEnv("THREAD_CONTEXT_SECRET", secret);
        expect(await admin.asUser.query(api.cli.environments.hasThreadContextSecret, { organizationId: org._id })).toBe(present);
        await expect(member.asUser.query(api.cli.environments.hasThreadContextSecret, { organizationId: org._id })).rejects.toThrow(errors.ENVIRONMENTS_MANAGE_REQUIRED);
      }
    } finally {
      vi.unstubAllEnvs();
    }
    await expect(member.asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "x", projects: [project._id] })).rejects.toThrow(errors.ENVIRONMENTS_MANAGE_REQUIRED);
    await expect(member.asUser.mutation(api.cli.environments.rename, { environmentId, name: "x" })).rejects.toThrow(errors.ENVIRONMENTS_MANAGE_REQUIRED);
    await expect(member.asUser.mutation(api.cli.environments.setWorktreeCleanup, { environmentId, enabled: false, idleDays: 7 })).rejects.toThrow(errors.ENVIRONMENTS_MANAGE_REQUIRED);
    await expect(member.asUser.mutation(api.cli.environments.remove, { environmentId })).rejects.toThrow(errors.ENVIRONMENTS_MANAGE_REQUIRED);
    await expect(member.asUser.mutation(api.cli.environments.createEnrollmentToken, { environmentId })).rejects.toThrow(errors.ENVIRONMENTS_MANAGE_REQUIRED);

    const fromAdmin = await admin.asUser.mutation(api.cli.environments.createEnrollmentToken, { environmentId });
    await t.run((db) => db.db.patch("organizationMembers", adminMembership._id, { role: "member" }));
    expect(await exchange(t, fromAdmin.token)).toEqual({ status: "not_found" });
  });

  test("the project must be an active one of the organization, and an organization has at most 100 (CR round 1 #8, #12)", async () => {
    const ctx = createTestContext();
    const { asUser, org, user, t } = await ctx.setupProject();
    const elsewhere = await ctx.organization(user._id);
    const foreign = await ctx.project(elsewhere._id, user._id);
    const archived = await ctx.project(org._id, user._id, { isArchived: true });
    await expect(asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Box", projects: [archived._id] })).rejects.toThrow(errors.TEAM_ENVIRONMENT_PROJECT_INVALID);
    const active = await ctx.project(org._id, user._id);
    await t.run(async (db) => {
      for (let index = 0; index < 100; index += 1) {
        await db.db.insert("environments", { scope: "team", organizationId: org._id, projectIds: [active._id], createdBy: user._id, name: `E${index}`, mode: "isolated", createdAt: 0, isDeleted: false });
      }
    });
    await expect(asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Box", projects: [active._id] })).rejects.toThrow(errors.TEAM_ENVIRONMENTS_LIMIT);

    await expect(asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Box", projects: [foreign._id] })).rejects.toThrow(errors.TEAM_ENVIRONMENT_PROJECT_INVALID);
    await expect(asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: " ", projects: [foreign._id] })).rejects.toThrow(errors.ENVIRONMENT_NAME_REQUIRED);
    // A selection: never empty, every project valid, at most 100 (OS-2690).
    await t.run(async (db) => {
      for (const environment of await db.db.query("environments").collect()) await db.db.delete("environments", environment._id);
    });
    await expect(asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Box", projects: [] })).rejects.toThrow(errors.TEAM_ENVIRONMENT_PROJECT_INVALID);
    await expect(asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Box", projects: [active._id, foreign._id] })).rejects.toThrow(errors.TEAM_ENVIRONMENT_PROJECT_INVALID);
    await expect(asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Box", projects: [active._id, archived._id] })).rejects.toThrow(errors.TEAM_ENVIRONMENT_PROJECT_INVALID);
    const many = await Promise.all(Array.from({ length: 101 }, () => ctx.project(org._id, user._id)));
    await expect(asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Box", projects: many.map((p) => p._id) })).rejects.toThrow(errors.TEAM_ENVIRONMENT_PROJECTS_LIMIT);
    const { environmentId } = await asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Box", projects: [active._id, active._id] });
    expect(await t.run((db) => db.db.get("environments", environmentId))).toMatchObject({ projectIds: [active._id] });
  });

  test("a browser enrollment naming a team environment's id creates a user environment and leaves the team one alone", async () => {
    const ctx = createTestContext();
    const { asUser, t, environmentId } = await setupTeamEnvironment(ctx);

    const enrolled = await enroll(t, asUser, { environmentId });

    expect(enrolled.environmentId).not.toBe(environmentId);
    await t.run(async (db) => {
      expect((await db.db.get("environments", environmentId))?.apiKeyId).toBeUndefined();
    });
  });
});

const GB = 1024 ** 3;
/** One machine sample: 6 of 8 GB and 3 of 4 cores used. */
const sample = (level: "calm" | "busy" | "overloaded", projects: Array<{ projectId: string; memoryBytes: number; cpuCores?: number }> = []) => ({
  level, hostKind: "machine" as const, environment: { cpu: { used: 3, total: 4 }, memory: { used: 6 * GB, total: 8 * GB } }, projects,
});

/** An enrolled, online team environment for project OS, connected by its admin, with Bob a project member. */
async function connectedTeamEnvironment(ctx: Ctx, existing?: Awaited<ReturnType<Ctx["setupProject"]>>) {
  const setup = existing ?? await ctx.setupProject({ project: { alias: "OS" } });
  const { asUser, t, org, project } = setup;
  const { environmentId, enrollment } = await asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Build box", projects: [project._id] });
  const enrolled = await exchange(t, enrollment.token);
  if (enrolled.status !== "approved") throw new Error("not enrolled");
  await t.mutation(api.cli.environments.heartbeatByKey, { apiKey: enrolled.apiKey, instanceId: "s1" });
  await asUser.mutation(api.cli.environments.connectProject, { environmentId, projectId: project._id });
  const bob = await ctx.setupUser();
  await ctx.orgMember(org._id, bob.user._id, "member");
  await ctx.projectMember(project._id, bob.user._id, "member");
  return { ...setup, environmentId, machineKey: enrolled.apiKey, bob };
}

/** A Space's profile key: the alias and eight hex characters of the member's id. */
const spaceKey = (userId: Id<"users">) => `os-${createHash("sha256").update(userId).digest("hex").slice(0, 8)}`;

/** The service's first use for one member: mint their worker key, then register on it as the launcher's worker does. */
async function registerWorkspace(t: T, machineKey: string, requestId: Id<"setupRequests">, userId: Id<"users">, projectId: Id<"projects">) {
  // The request's own key, as the service registers it.
  const profileKey = (await t.run(async (db) => db.db.get("setupRequests", requestId)))!.profileKey;
  const worker = await t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: machineKey, requestId });
  const workerKeyId = await keyIdOf(t, worker.key);
  const session = await t.mutation(internal.cli.sessions.register, {
    instanceId: `w-${profileKey}`, userId, apiKeyId: workerKeyId, projectId, profileKey, paths: [{ path: `/srv/convoy-projects/${profileKey}` }],
  });
  return { ...session, worker, workerKeyId, profileKey };
}

/** A personal laptop profile of `userId` in the project, online on its own key, with a pending thread. */
async function laptop(ctx: Ctx, t: T, asUser: AsUser, userId: Id<"users">, projectId: Id<"projects">) {
  const key = await asUser.mutation(api.apiKeys.core.create, { name: "Laptop" });
  const { sessionId, profileId } = await t.mutation(internal.cli.sessions.register, {
    instanceId: "laptop", userId, apiKeyId: key.id, projectId, profileKey: "laptop", paths: [{ path: "/Users/me/os" }],
  });
  const thread = await ctx.cliThread(userId, projectId, profileId, { hasPendingUserMessages: true, status: "pending" });
  await ctx.cliMessage(thread._id, profileId, { role: "user", content: [{ type: "text", data: "private", timestamp: 1 }], createdAt: 1, updatedAt: 1 });
  return { key, sessionId, profileId, thread };
}

describe("team environments slice 2: connect once, a private workspace per member (OS-2685)", () => {
  test("a project admin connects an allowed environment; a member can't; connecting sets nothing up", async () => {
    const ctx = createTestContext();
    const { asUser, t, org, project, user } = await ctx.setupProject({ project: { alias: "OS" } });
    const { environmentId } = await asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Build box", projects: [project._id] });
    const other = await ctx.project(org._id, user._id);
    const elsewhere = await asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Other box", projects: [other._id] });
    const member = await ctx.setupUser();
    await ctx.orgMember(org._id, member.user._id, "member");
    await ctx.projectMember(project._id, member.user._id, "member");

    expect(await asUser.query(api.cli.environments.listForProject, { projectId: project._id })).toEqual([
      { _id: environmentId, name: "Build box", isOnline: false, enrolled: false, connected: false },
    ]);
    await expect(member.asUser.query(api.cli.environments.listForProject, { projectId: project._id })).rejects.toThrow(errors.PROJECT_ENVIRONMENTS_MANAGE_REQUIRED);
    await expect(member.asUser.mutation(api.cli.environments.connectProject, { environmentId, projectId: project._id })).rejects.toThrow(errors.PROJECT_ENVIRONMENTS_MANAGE_REQUIRED);
    await expect(asUser.mutation(api.cli.environments.connectProject, { environmentId: elsewhere.environmentId, projectId: project._id })).rejects.toThrow(errors.TEAM_ENVIRONMENT_NOT_ALLOWED);

    await asUser.mutation(api.cli.environments.connectProject, { environmentId, projectId: project._id });
    await asUser.mutation(api.cli.environments.connectProject, { environmentId, projectId: project._id });
    expect(await asUser.query(api.cli.environments.listForProject, { projectId: project._id })).toEqual([expect.objectContaining({ connected: true })]);
    await t.run(async (db) => {
      expect((await db.db.get("environments", environmentId))).toMatchObject({ connectedProjectIds: [project._id] });
      expect(await db.db.query("setupRequests").collect()).toEqual([]);
      expect(await db.db.query("cliProfiles").collect()).toEqual([]);
    });
    // Not offered before its machine enrolls.
    expect((await member.asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments).toEqual([]);
  });

  test("each member's first use converges on one request, mints a worker key for that member alone, and registers a private profile", async () => {
    const ctx = createTestContext();
    const { asUser, t, org, project, user, environmentId, machineKey, bob } = await connectedTeamEnvironment(ctx);

    expect((await bob.asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments).toEqual([
      { _id: environmentId, name: "Build box", mode: "isolated", scope: "team", isOnline: true, request: null },
    ]);
    const [first, again] = await Promise.all([
      asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id }),
      asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id }),
    ]);
    expect(again).toBe(first);
    const bobs = await bob.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey: machineKey })).toEqual(expect.arrayContaining([
      { _id: first, projectId: project._id, profileKey: spaceKey(user._id), source: "clone", executionIdentity: { kind: "member", userId: user._id } },
      { _id: bobs, projectId: project._id, profileKey: spaceKey(bob.user._id), source: "clone", executionIdentity: { kind: "member", userId: bob.user._id } },
    ]));

    // A retry replaces the earlier key, so a member holds one per project; the answer names whose key it is.
    const earlier = await t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: machineKey, requestId: first });
    expect(earlier).toMatchObject({ organizationId: org._id, projectId: project._id, executionIdentity: { kind: "member", userId: user._id } });
    const alice = await registerWorkspace(t, machineKey, first, user._id, project._id);
    expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: earlier.key, bridge: true })).toBeNull();
    expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: alice.worker.key, bridge: true })).toMatchObject({
      userId: user._id, apiKeyScope: { kind: "organization", organizationId: org._id, projectIds: [project._id] }, kind: "project-worker",
    });
    // Bob's request can't mint Alice's key, nor can a member's own key mint one.
    await expect(t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: alice.worker.key, requestId: bobs })).rejects.toThrow(errors.SETUP_REQUEST_NOT_FOUND);

    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey: machineKey })).toEqual([expect.objectContaining({ _id: bobs })]);
    expect(await asUser.query(api.cli.profiles.listByProject, { projectId: project._id })).toEqual([
      expect.objectContaining({ _id: alice.profileId, profileKey: alice.profileKey, environmentId, environment: { name: "Build box", mode: "isolated", scope: "team", isOnline: true } }),
    ]);
    expect((await asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments).toEqual([]);
    await expect(asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id })).rejects.toThrow(errors.SETUP_ALREADY_DONE);
    // Bob never sees Alice's profile.
    expect(await bob.asUser.query(api.cli.profiles.listByProject, { projectId: project._id })).toEqual([]);

    // A stranger and a viewer are never offered it, and can't start a workspace.
    const viewer = await ctx.setupUser();
    await ctx.orgMember(org._id, viewer.user._id, "member");
    await ctx.projectMember(project._id, viewer.user._id, "viewer");
    expect((await viewer.asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments).toEqual([]);
    await expect(viewer.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id })).rejects.toThrow();
  });

  test("the machine's pending list and its key mint drop a member who lost CLI_THREAD; failing or canceling a setup revokes its key, unless its workspace may still start", async () => {
    const ctx = createTestContext();
    const { t, project, environmentId, machineKey, bob } = await connectedTeamEnvironment(ctx);
    const requestId = await bob.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
    const failed = await t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: machineKey, requestId });
    await t.mutation(api.cli.setupRequests.failByKey, { apiKey: machineKey, requestId, error: "boom" });
    expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: failed.key, bridge: true })).toBeNull();
    expect((await bob.asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments[0].request).toMatchObject({ status: "failed", error: "boom" });
    expect(await bob.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id })).toBe(requestId);
    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey: machineKey })).toEqual([expect.objectContaining({ _id: requestId })]);

    // A workspace that registered on the machine but couldn't start keeps its key, so it is ready if it starts late (OS-3361).
    const carol = await ctx.setupUser();
    await ctx.orgMember(project.organizationId, carol.user._id, "member");
    await ctx.projectMember(project._id, carol.user._id, "member");
    const crashed = await carol.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
    const late = await t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: machineKey, requestId: crashed });
    await t.mutation(api.cli.setupRequests.failByKey, { apiKey: machineKey, requestId: crashed, error: "couldn't start", registered: true });
    expect((await carol.asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments[0].request).toMatchObject({ status: "failed", error: "couldn't start" });
    await t.mutation(internal.cli.sessions.register, {
      instanceId: "late", userId: carol.user._id, apiKeyId: await keyIdOf(t, late.key), projectId: project._id, profileKey: spaceKey(carol.user._id), paths: [{ path: "/p" }],
    });
    expect((await carol.asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments).toEqual([]);

    // A key minted before Cancel is gone with the request, so a late worker can't register on it (CR round 1 #5).
    const canceled = await t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: machineKey, requestId });
    await bob.asUser.mutation(api.cli.setupRequests.remove, { requestId });
    expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: canceled.key, bridge: true })).toBeNull();

    const again = await bob.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
    await t.run(async (db) => {
      const membership = await db.db.query("projectMembers").filter((q) => q.eq(q.field("userId"), bob.user._id)).first();
      await db.db.patch("projectMembers", membership!._id, { role: "viewer" });
    });
    expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey: machineKey })).toEqual([]);
    await expect(t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: machineKey, requestId: again })).rejects.toThrow(errors.SETUP_REQUEST_NOT_FOUND);
  });

  test("a Space registers only on its request's key, and no other key takes its profile; a demoted member's worker can't register (CR round 1 #2, #5)", async () => {
    const ctx = createTestContext();
    const { asUser, t, project, user, environmentId, machineKey, bob } = await connectedTeamEnvironment(ctx);
    const own = await laptop(ctx, t, asUser, user._id, project._id);
    const requestId = await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
    const worker = await t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: machineKey, requestId });
    const workerKeyId = await keyIdOf(t, worker.key);
    const register = (apiKeyId: Id<"apiKeys">, profileKey: string, instanceId = profileKey) =>
      t.mutation(internal.cli.sessions.register, { instanceId, userId: user._id, apiKeyId, projectId: project._id, profileKey, paths: [{ path: "/p" }], force: true });

    // The worker key can't take the laptop's profile, nor register under a key its request didn't reserve.
    await expect(register(workerKeyId, "laptop")).rejects.toThrow(errors.PROFILE_OF_OTHER_ENVIRONMENT);
    await expect(register(workerKeyId, "other")).rejects.toThrow(errors.SETUP_REQUEST_NOT_FOUND);
    const space = await register(workerKeyId, spaceKey(user._id));
    // A personal key can't take the Space's profile.
    await expect(register(own.key.id, spaceKey(user._id), "personal")).rejects.toThrow(errors.PROFILE_OF_OTHER_ENVIRONMENT);
    // Reconnecting on the same key works while the member may run threads, and stops when they may not.
    expect((await register(workerKeyId, spaceKey(user._id), "again")).profileId).toBe(space.profileId);
    await t.run(async (db) => db.db.patch("environments", environmentId, { connectedProjectIds: [] }));
    await expect(register(workerKeyId, spaceKey(user._id), "disconnected")).rejects.toThrow(errors.TEAM_ENVIRONMENT_NOT_CONNECTED);
    await t.run(async (db) => db.db.patch("environments", environmentId, { connectedProjectIds: [project._id] }));

    const bobRequest = await bob.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
    const bobWorker = await t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: machineKey, requestId: bobRequest });
    await t.run(async (db) => {
      const membership = await db.db.query("projectMembers").filter((q) => q.eq(q.field("userId"), bob.user._id)).first();
      await db.db.patch("projectMembers", membership!._id, { role: "viewer" });
    });
    await expect(t.mutation(internal.cli.sessions.register, {
      instanceId: "late", userId: bob.user._id, apiKeyId: await keyIdOf(t, bobWorker.key), projectId: project._id, profileKey: spaceKey(bob.user._id), paths: [{ path: "/p" }],
    })).rejects.toThrow();
  });

  test("a Space's worker key acts only through the agent bridge, on its own sessions and profile, never as the member elsewhere (CR round 1 #1)", async () => {
    const ctx = createTestContext();
    const { asUser, t, project, user, environmentId, machineKey, bob } = await connectedTeamEnvironment(ctx);
    const own = await laptop(ctx, t, asUser, user._id, project._id);
    const requestId = await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
    const space = await registerWorkspace(t, machineKey, requestId, user._id, project._id);
    const apiKey = space.worker.key;

    // Not the HTTP API, MCP, a task, or minting keys.
    expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey })).toBeNull();
    expect(await t.query(api.tasks.core.listTypes, { projectId: project._id, apiKey })).toEqual([]);
    await expect(t.mutation(api.apiKeys.core.createProjectKey, { apiKey, projectId: project._id })).rejects.toThrow("Not authenticated");
    // The bridge works on its own profile and sees only that one.
    expect(await t.query(api.apiKeys.core.currentScope, { apiKey })).toMatchObject({ projectIds: [project._id] });
    expect((await t.query(api.cli.profiles.listByProject, { projectId: project._id, apiKey })).map((profile) => profile._id)).toEqual([space.profileId]);

    // The laptop's threads, messages and sessions stay out of its reach.
    expect(await t.query(api.cli.threads.lists.listPendingThreads, { profileId: own.profileId, apiKey })).toEqual([]);
    expect(await t.query(api.cli.messages.listUnprocessedUserMessages, { threadId: own.thread._id, apiKey })).toEqual([]);
    await expect(t.mutation(api.cli.threads.runControl.claimThread, { threadId: own.thread._id, sessionId: own.sessionId, leaseMs: 60_000, apiKey })).rejects.toThrow();
    expect(await t.mutation(api.cli.sessions.heartbeatByKey, { sessionId: own.sessionId, apiKey })).toBe("session_not_found");
    expect(await t.mutation(api.cli.sessions.heartbeatByKey, { sessionId: space.sessionId, apiKey })).toBe("ok");

    // Draft uploads serve `convoy threads`, not the worker; a teammate's shared thread on this machine stays out (CR round 2 #5).
    await expect(t.mutation(api.cli.messages.generateMessageAttachmentUploadUrl, { projectId: project._id, apiKey })).rejects.toThrow("Not authenticated");
    const bobs = await registerWorkspace(t, machineKey, await bob.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id }), bob.user._id, project._id);
    const shared = await ctx.cliThread(bob.user._id, project._id, bobs.profileId, { sharedAt: 1 });
    expect(await t.query(api.cli.threads.summaries.getSummary, { threadId: shared._id, apiKey: bobs.worker.key })).not.toBeNull();
    expect(await t.query(api.cli.threads.summaries.getSummary, { threadId: shared._id, apiKey })).toBeNull();
  });

  // Closest is the registration test above; it registers live keys on fresh instance IDs only.
  test("a Space's key disconnects and reconnects only its own session, fails once revoked, and dies with its Space (CR round 2 #1-#4)", async () => {
    const ctx = createTestContext();
    const { asUser, t, project, user, environmentId, machineKey, bob } = await connectedTeamEnvironment(ctx);
    const own = await laptop(ctx, t, asUser, user._id, project._id);
    const requestId = await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
    const space = await registerWorkspace(t, machineKey, requestId, user._id, project._id);
    const register = (apiKeyId: Id<"apiKeys">, profileKey: string, instanceId: string) =>
      t.mutation(internal.cli.sessions.register, { instanceId, userId: user._id, apiKeyId, projectId: project._id, profileKey, paths: [{ path: "/p" }], force: true });
    const disconnect = (sessionId: Id<"cliSessions">, apiKeyId: Id<"apiKeys">) =>
      t.mutation(internal.cli.sessions.disconnect, { sessionId, userId: user._id, apiKeyId });
    const activeProfiles = () => t.run(async (db) => (await db.db.query("cliProfiles").collect()).filter((profile) => !profile.isDeleted).map((profile) => profile._id));

    // #1: the HTTP disconnect leaves the laptop's session alone.
    expect(await disconnect(own.sessionId, space.workerKeyId)).toBe(false);
    // #2: neither key takes the other's session by its instance ID.
    await expect(register(space.workerKeyId, space.profileKey, "laptop")).rejects.toThrow(errors.SESSION_OF_OTHER_KEY);
    await expect(register(own.key.id, "laptop", `w-${space.profileKey}`)).rejects.toThrow(errors.SESSION_OF_OTHER_KEY);
    await t.run(async (db) => {
      expect(await db.db.get("cliSessions", own.sessionId)).toMatchObject({ apiKeyId: own.key.id, profileId: own.profileId });
      expect(await db.db.get("cliSessions", space.sessionId)).toMatchObject({ apiKeyId: space.workerKeyId, profileId: space.profileId });
    });
    // A legacy session that names no owner keeps it too (CR round 3 #3).
    await t.run(async (db) => db.db.patch("cliSessions", own.sessionId, { userId: undefined }));
    const bobKey = await bob.asUser.mutation(api.apiKeys.core.create, { name: "Laptop" });
    await expect(t.mutation(internal.cli.sessions.register, { instanceId: "laptop", userId: bob.user._id, apiKeyId: bobKey.id, projectId: project._id, profileKey: "bobs", paths: [{ path: "/p" }] }))
      .rejects.toThrow(errors.SESSION_OF_OTHER_KEY);
    expect(await disconnect(space.sessionId, space.workerKeyId)).toBe(true);

    // #4: deleting the Space revokes its key, so Delete → Use leaves one live key.
    await asUser.mutation(api.cli.profiles.remove, { profileId: space.profileId });
    expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: space.worker.key, bridge: true })).toBeNull();
    const next = await registerWorkspace(t, machineKey, await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id }), user._id, project._id);
    expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: next.worker.key, bridge: true })).not.toBeNull();

    // #3: a key revoked after the HTTP check registers nothing.
    await asUser.mutation(api.cli.profiles.remove, { profileId: next.profileId });
    const late = await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
    const lateKeyId = await keyIdOf(t, (await t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: machineKey, requestId: late })).key);
    await asUser.mutation(api.cli.setupRequests.remove, { requestId: late });
    await expect(register(lateKeyId, space.profileKey, "late")).rejects.toThrow(errors.API_KEY_REVOKED);
    expect(await activeProfiles()).toEqual([own.profileId]);
    // Nor does it disconnect the laptop (CR round 3 #1).
    expect(await disconnect(own.sessionId, lateKeyId)).toBe(false);
    expect(await t.run(async (db) => db.db.get("cliSessions", own.sessionId))).not.toBeNull();
  });

  // Closest is Delete → Use above; it never fills the machine, so every key is in the revocation scan.
  test("a machine holds at most 128 worker keys, as the service runs at most 128 workspaces; a member's remint doesn't count twice (CR round 3 #2)", async () => {
    const ctx = createTestContext();
    const { asUser, t, org, project, environmentId, machineKey, bob } = await connectedTeamEnvironment(ctx);
    const requestId = await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
    await t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: machineKey, requestId });
    await t.run(async (db) => {
      const sourceKeyId = (await db.db.get("environments", environmentId))!.apiKeyId!;
      for (let index = 0; index < 127; index++) {
        await db.db.insert("apiKeys", { name: `w${index}`, keyHash: `h${index}`, keyPrefix: "sk", createdAt: 1, scope: undefined, kind: "project-worker", sourceKeyId, userId: bob.user._id });
      }
    });
    await t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: machineKey, requestId });
    const bobs = await bob.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
    await expect(t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: machineKey, requestId: bobs })).rejects.toThrow(errors.TEAM_ENVIRONMENT_FULL);

    // Requests are capped the same way, so the machine's pending list always reads them all (CR round 3 #7).
    await t.run(async (db) => {
      for (let index = 0; index < 126; index++) {
        await db.db.insert("setupRequests", { environmentId, userId: bob.user._id, projectId: project._id, profileKey: `x${index}`, source: "empty", status: "pending" });
      }
    });
    const carol = await ctx.setupUser();
    await ctx.orgMember(org._id, carol.user._id, "member");
    await ctx.projectMember(project._id, carol.user._id, "member");
    await expect(carol.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id })).rejects.toThrow(errors.TEAM_ENVIRONMENT_FULL);
    expect(await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id })).toBe(requestId);
  });

  test("a member's worker claims only their own threads, and only while the environment is connected", async () => {
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const ctx = createTestContext();
      const { asUser, t, project, user, environmentId, machineKey, bob } = await connectedTeamEnvironment(ctx);
      const aliceRequest = await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
      const bobRequest = await bob.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
      const alice = await registerWorkspace(t, machineKey, aliceRequest, user._id, project._id);
      const bobs = await registerWorkspace(t, machineKey, bobRequest, bob.user._id, project._id);
      const thread = await ctx.cliThread(user._id, project._id, alice.profileId, { hasPendingUserMessages: true, status: "pending" });
      const message = await ctx.cliMessage(thread._id, alice.profileId, { role: "user", content: [{ type: "text", data: "hi", timestamp: 1 }], createdAt: 1, updatedAt: 1 });
      const claim = (sessionId: Id<"cliSessions">, apiKey: string) => t.mutation(api.cli.threads.runControl.claimThread, { threadId: thread._id, sessionId, leaseMs: 60_000, apiKey });
      const start = () => t.mutation(api.cli.messages.startRunResponse, { threadId: thread._id, sessionId: alice.sessionId, userMessageIds: [message._id], apiKey: alice.worker.key });

      // Bob's worker can't take Alice's thread, on his session or hers.
      await expect(claim(bobs.sessionId, bobs.worker.key)).rejects.toThrow();
      await expect(claim(alice.sessionId, bobs.worker.key)).rejects.toThrow();

      await t.run(async (db) => db.db.patch("environments", environmentId, { connectedProjectIds: [] }));
      await expect(claim(alice.sessionId, alice.worker.key)).rejects.toThrow(errors.TEAM_ENVIRONMENT_NOT_CONNECTED);
      await t.run(async (db) => db.db.patch("environments", environmentId, { connectedProjectIds: [project._id] }));

      expect(await claim(alice.sessionId, alice.worker.key)).toBe(true);
      // Run start checks the connection too (CR round 1 #17).
      await t.run(async (db) => db.db.patch("environments", environmentId, { connectedProjectIds: [] }));
      await expect(start()).rejects.toThrow(errors.TEAM_ENVIRONMENT_NOT_CONNECTED);
      await t.run(async (db) => db.db.patch("environments", environmentId, { connectedProjectIds: [project._id] }));
      const started = await start();
      // OS-2686: the context names Alice's worker key, so only her Space's agent can present it.
      expect(started.threadContext).toEqual(expect.any(String));

      // Deleting the environment fails the run and removes both workspaces' profiles.
      await asUser.mutation(api.cli.environments.remove, { environmentId });
      await runScheduled(t);
      await t.run(async (db) => {
        expect(await db.db.get("cliMessages", started.assistantMessageId)).toMatchObject({ status: "failed", errorMessage: "Environment deleted" });
        expect((await db.db.query("cliProfiles").collect()).every((profile) => profile.isDeleted)).toBe(true);
      });
      expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: alice.worker.key, bridge: true })).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("team environments slice 3: the agent uses Convoy as the agent for the member (OS-2686)", () => {
  /** Alice's Space with a running turn on a thread, and Bob's Space beside it. */
  async function runningTurn(ctx: Ctx) {
    const setup = await connectedTeamEnvironment(ctx);
    const { asUser, t, project, user, environmentId, machineKey, bob } = setup;
    const alice = await registerWorkspace(t, machineKey, await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id }), user._id, project._id);
    const bobs = await registerWorkspace(t, machineKey, await bob.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id }), bob.user._id, project._id);
    const thread = await ctx.cliThread(user._id, project._id, alice.profileId, { hasPendingUserMessages: true, status: "pending" });
    const task = await ctx.task(project._id, user._id);
    const turn = async () => {
      const userMessageId = await asUser.mutation(api.cli.messages.send, { threadId: thread._id, content: "work on the task", cliModel: "opus" });
      await t.mutation(api.cli.threads.runControl.claimThread, { threadId: thread._id, sessionId: alice.sessionId, leaseMs: 60_000, apiKey: alice.worker.key });
      const started = await t.mutation(api.cli.messages.startRunResponse, { threadId: thread._id, sessionId: alice.sessionId, userMessageIds: [userMessageId], apiKey: alice.worker.key });
      if (!started.threadContext) throw new Error("no thread context");
      return { ...started, threadContext: started.threadContext, credential: `sk_agent_${started.threadContext}` };
    };
    return { ...setup, alice, bobs, thread, task, turn };
  }

  test("with its run's context the agent comments and changes tasks over the CLI and MCP, credited to the agent for the member", async () => {
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const ctx = createTestContext();
      const { asUser, t, org, user, task, thread, environmentId, turn, alice } = await runningTurn(ctx);
      const run = await turn();
      const attribution = { kind: "thread", threadId: thread._id, messageId: run.assistantMessageId, model: "opus", environment: { environmentId, name: "Build box" } };

      await t.mutation(api.tasks.comments.create, { taskId: task._id, content: "CLI", apiKey: run.credential, attributionToken: run.threadContext });
      await t.mutation(api.tasks.core.update, { id: task._id, status: "In Progress", apiKey: run.credential, attributionToken: run.threadContext });
      await ctx.mcpCall(run.credential, "create_task_comment", { taskId: task._id, content: "MCP" }, run.threadContext);
      await asUser.mutation(api.tasks.comments.create, { taskId: task._id, content: "Manual" });

      const { page } = await asUser.query(api.tasks.comments.listByTask, { taskId: task._id, paginationOpts: { numItems: 10, cursor: null } });
      expect(page.map((comment) => [comment.content, comment.authorId, comment.attribution])).toEqual([
        ["Manual", user._id, undefined],
        ["MCP", user._id, expect.objectContaining(attribution)],
        ["CLI", user._id, expect.objectContaining(attribution)],
      ]);
      expect(await asUser.query(api.tasks.core.getById, { id: task._id })).toMatchObject({ status: "In Progress" });
      // Project resolution for `convoy` takes the credential too (CR round 1 #18).
      expect((await t.query(api.projects.core.listAccessible, { apiKey: run.credential })).map((project) => project.role.name)).toEqual(["member"]);

      // MCP lists only the tools the credential works on, without the repeat it can't write (CR round 1 #5, #9).
      const response = await t.fetch("/api/mcp", { method: "POST", headers: { Authorization: `Bearer ${run.credential}`, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
      const tools = ((await response.json()) as { result: { tools: { name: string; description: string; inputSchema: { properties: Record<string, unknown> } }[] } }).result.tools;
      expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["create_task_comment", "move_tasks_to_list", "list_checklists", "list_projects"]));
      expect(tools.map((tool) => tool.name)).not.toContain("create_thread");
      // Artifact tools under both names; nothing its credential always fails on (CR pre-PR round 1 #5).
      expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["create_artifact", "get_artifact", "list_artifacts", "create_task_artifact", "get_task_artifact"]));
      // Moving takes the credential too, over MCP and `convoy tasks move` (CR pre-PR round 2 #4).
      expect(tools.map((tool) => tool.name)).toContain("move_task");
      await t.mutation(api.tasks.core.move.toPosition, { taskIds: [task._id], parentId: null, apiKey: run.credential });
      // Into a section by name, as MCP and `convoy tasks move --section` resolve it (CR pre-PR round 3 #3).
      const sectionId = await asUser.mutation(api.tasks.sections.create, { projectId: task.projectId, name: "Doing" });
      expect((await t.query(api.tasks.sections.list, { projectId: task.projectId, apiKey: run.credential })).map((section) => section._id)).toEqual([sectionId]);
      await ctx.mcpCall(run.credential, "move_task", { taskId: task._id, section: "Doing" });
      expect(await asUser.query(api.tasks.core.getById, { id: task._id })).toMatchObject({ sectionId });
      // auto-merge is neither offered nor described (CR pre-PR round 2 #6).
      const watch = tools.find((tool) => tool.name === "watch_pull_request")!;
      expect(watch.inputSchema.properties).not.toHaveProperty("autoMerge");
      expect(watch.description).not.toContain("autoMerge");
      await expect(ctx.mcpCall(run.credential, "watch_pull_request", { threadId: thread._id, autoMerge: "squash" })).rejects.toThrow("auto-merge");
      // Folders are not offered either, so naming one is refused, by either tool name (docs/specs/project-artifacts.md#mcp).
      for (const name of ["move_artifact", "move_task_artifact"]) {
        await expect(ctx.mcpCall(run.credential, name, { artifactId: "artifact_1", folderId: null })).rejects.toThrow("artifact folders");
      }
      // Neither offered nor described (CR round 2 #4).
      for (const name of ["create_task", "update_task"]) {
        const tool = tools.find((candidate) => candidate.name === name)!;
        expect(tool.inputSchema.properties).not.toHaveProperty("recurrence");
        expect(tool.description).not.toContain("`recurrence`");
      }
      await expect(ctx.mcpCall(run.credential, "list_threads", {})).rejects.toThrow("Unknown tool");

      // On the URL the worker supplies, by task ref, credited to the agent, and stamping the worker key's use (CR round 3 #4, #5).
      await t.run(async (db) => db.db.patch("apiKeys", alice.workerKeyId, { lastUsedAt: 1 }));
      const scoped = (method: string, params: unknown) => t.fetch(`/api/mcp?project=${org.slug}/OS`, { method: "POST",
        headers: { Authorization: `Bearer ${run.credential}`, "Content-Type": "application/json", "X-Convoy-Thread-Context": run.threadContext },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((answer) => answer.json() as Promise<{ result?: { tools?: unknown[] }; error?: unknown }>);
      expect((await scoped("initialize", {})).result).toBeDefined();
      expect((await scoped("tools/list", {})).result?.tools).toHaveLength(tools.length);
      expect((await scoped("tools/call", { name: "update_task", arguments: { taskId: `OS-${task.refNumber}`, status: "In Review" } })).error).toBeUndefined();
      expect(await asUser.query(api.tasks.core.getById, { id: task._id })).toMatchObject({ status: "In Review" });
      const statusChanges = await t.run(async (db) => (await db.db.query("taskActivityLogs").collect()).filter((entry) => entry.eventType === "status_changed"));
      // The run's two status changes merge into one entry, the agent's for the member.
      expect(statusChanges.map((entry) => [entry.userId, entry.attribution?.kind, entry.attribution?.kind === "thread" && entry.attribution.messageId]))
        .toEqual([[user._id, "thread", run.assistantMessageId]]);
      expect((await t.run(async (db) => db.db.get("apiKeys", alice.workerKeyId)))?.lastUsedAt).toBeGreaterThan(1);
      await expect(ctx.mcpCall(run.credential, "create_task", { title: "Repeats", recurrence: { every: "day" } })).rejects.toThrow("can't set a repeat");
      expect(await t.run(async (db) => (await db.db.query("tasks").collect()).length)).toBe(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("the agent never holds the bridge's key: its credential claims no thread and reads no queue (CR round 1 #1)", async () => {
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const ctx = createTestContext();
      const { t, user, project, turn, alice } = await runningTurn(ctx);
      const run = await turn();
      const second = await ctx.cliThread(user._id, project._id, alice.profileId, { hasPendingUserMessages: true, status: "pending" });
      await ctx.cliMessage(second._id, alice.profileId, { role: "user", content: [{ type: "text", data: "queued", timestamp: 1 }], createdAt: 1, updatedAt: 1 });

      // The worker's own key still runs the bridge.
      expect(await t.query(api.cli.messages.listUnprocessedUserMessages, { threadId: second._id, apiKey: alice.worker.key })).toHaveLength(1);
      // The agent's credential does none of it, and the old `<key>~<context>` form is no key at all.
      expect(await t.query(api.cli.messages.listUnprocessedUserMessages, { threadId: second._id, apiKey: run.credential })).toEqual([]);
      expect(await t.query(api.cli.threads.lists.listPendingThreads, { profileId: alice.profileId, apiKey: run.credential })).toEqual([]);
      await expect(t.mutation(api.cli.threads.runControl.claimThread, { threadId: second._id, sessionId: alice.sessionId, leaseMs: 60_000, apiKey: run.credential })).rejects.toThrow();
      expect(await t.query(api.tasks.core.listTypes, { projectId: project._id, apiKey: `${alice.worker.key}~${run.threadContext}` })).toEqual([]);
      // Nor do the bridge's HTTP routes take it as the worker (CR pre-PR round 1 #1).
      expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: run.credential, bridge: true })).toBeNull();
      const post = (path: string, body: object) => t.fetch(path, { method: "POST", headers: { Authorization: `Bearer ${run.credential}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      expect((await post("/api/agent/register", { instanceId: "agent", projectId: project._id, appVersion: MIN_SUPPORTED_CLI_VERSION, force: true, profileKey: alice.profileKey, paths: [{ path: "/p" }] })).status).toBe(401);
      expect((await post("/api/agent/disconnect", { sessionId: alice.sessionId })).status).toBe(401);
      expect(await t.run(async (db) => db.db.get("cliSessions", alice.sessionId))).toMatchObject({ isOnline: true });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("the agent acts at most as a project member, only in its own project, and reaches nothing outside tasks, artifacts, Guides and PR watches", async () => {
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const ctx = createTestContext();
      const { asUser, t, org, project, user, turn } = await runningTurn(ctx);
      const run = await turn();
      // Alice is a project admin; her agent is not.
      await t.run(async (db) => {
        const access = await getOptionalAuthenticatedAccess(db, run.credential, AGENT);
        expect(access?.principal.teamWorker?.run).toMatchObject({ messageId: run.assistantMessageId });
        expect(await hasProjectAccess(db, user._id, project._id, ProjectPermission.PROJECT_UPDATE)).toBe(true);
        expect(await hasProjectAccess(db, access!.principal, project._id, ProjectPermission.PROJECT_UPDATE)).toBe(false);
        expect(await hasProjectAccess(db, access!.principal, project._id, ProjectPermission.TASK_UPDATE)).toBe(true);
      });
      await expect(t.mutation(api.projects.core.setArchived, { id: project._id, isArchived: true, apiKey: run.credential })).rejects.toThrow("Not authenticated");
      // Another project of Alice's is out of reach, and so are her threads, laptop or Space.
      const other = await ctx.project(org._id, user._id);
      const otherTask = await ctx.task(other._id, user._id);
      expect(await t.query(api.tasks.core.getById, { id: otherTask._id, apiKey: run.credential })).toBeNull();
      const own = await laptop(ctx, t, asUser, user._id, project._id);
      expect(await t.query(api.cli.threads.summaries.getSummary, { threadId: own.thread._id, apiKey: run.credential })).toBeNull();
      await expect(t.mutation(api.integrations.github.pullRequestWatches.unwatch, { threadId: own.thread._id, apiKey: run.credential })).rejects.toThrow(watchErrors.WATCH_THREAD_NOT_FOUND);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("a call is refused without the context, from another member's Space, after its turn or claim, and with a personal key", async () => {
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const ctx = createTestContext();
      const { asUser, t, user, project, task, thread, turn, alice, bobs } = await runningTurn(ctx);
      const run = await turn();
      const listTypes = (apiKey: string) => t.query(api.tasks.core.listTypes, { projectId: project._id, apiKey });
      expect(await listTypes(run.credential)).not.toEqual([]);
      expect(await listTypes(alice.worker.key)).toEqual([]);
      expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: run.credential })).toMatchObject({ userId: user._id, apiKeyId: alice.workerKeyId, agentThreadContext: run.threadContext });
      // A worker key over MCP, even with a live context: Alice's own, or Bob's with hers.
      for (const key of [alice.worker.key, bobs.worker.key]) {
        expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: key })).toBeNull();
        await expect(ctx.mcpCall(key, "list_tasks", {}, run.threadContext)).rejects.toThrow("Invalid or expired API key");
      }
      // A personal key paired with a team context.
      const own = await laptop(ctx, t, asUser, user._id, project._id);
      await expect(t.mutation(api.tasks.comments.create, { taskId: task._id, content: "x", apiKey: own.key.key, attributionToken: run.threadContext })).rejects.toThrow(TEAM_CONTEXT_OF_OTHER_KEY);
      await expect(ctx.mcpCall(own.key.key, "create_task_comment", { taskId: task._id, content: "x" }, run.threadContext)).rejects.toThrow(TEAM_CONTEXT_OF_OTHER_KEY);
      // A move to another folder records no attribution, and still refuses it.
      const folderId = await asUser.mutation(api.artifacts.artifactFolders.create, { projectId: project._id, name: "Design" });
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Spec" });
      await expect(t.mutation(api.artifacts.artifacts.moveTaskArtifact, { artifactId, taskId: null, folderId, apiKey: own.key.key, attributionToken: run.threadContext })).rejects.toThrow(TEAM_CONTEXT_OF_OTHER_KEY);

      // A lapsed claim ends it before cleanup runs (CR round 1 #2).
      await t.run(async (db) => extendThreadClaimLease(db, thread._id, Date.now() - 1));
      expect(await listTypes(run.credential)).toEqual([]);
      await t.run(async (db) => extendThreadClaimLease(db, thread._id, Date.now() + 60_000));

      // The turn ends and a new one runs: the old context fails, the new one works.
      await t.mutation(api.cli.messages.complete, { messageId: run.assistantMessageId, sessionId: alice.sessionId, apiKey: alice.worker.key });
      expect(await listTypes(run.credential)).toEqual([]);
      const next = await turn();
      expect(await listTypes(run.credential)).toEqual([]);
      expect(await listTypes(next.credential)).not.toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

async function setProjectRole(t: T, projectId: Id<"projects">, userId: Id<"users">, role: "project-admin" | "member" | "viewer") {
  await t.run(async (db) => {
    const membership = await db.db.query("projectMembers").withIndex("by_project_and_user", (q) => q.eq("projectId", projectId).eq("userId", userId)).first();
    if (membership) await db.db.patch("projectMembers", membership._id, { role });
    else await db.db.insert("projectMembers", { projectId, userId, role, addedAt: 1 });
  });
}

describe("team environments slice 3.5: inspect and remove one member's Space (OS-2871)", () => {
  /** An admin (the owner), and Alice and Bob, members each running a turn in their own Space. */
  async function twoRunningSpaces(ctx: Ctx) {
    const setup = await connectedTeamEnvironment(ctx);
    const { t, org, project, environmentId, machineKey, bob } = setup;
    const alice = await ctx.setupUser();
    await ctx.orgMember(org._id, alice.user._id, "member");
    await ctx.projectMember(project._id, alice.user._id, "member");
    const space = async (member: typeof alice) => {
      const requestId = await member.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
      const registered = await registerWorkspace(t, machineKey, requestId, member.user._id, project._id);
      const thread = await ctx.cliThread(member.user._id, project._id, registered.profileId, { hasPendingUserMessages: true, status: "pending" });
      const userMessageId = await member.asUser.mutation(api.cli.messages.send, { threadId: thread._id, content: "work", cliModel: "opus" });
      await t.mutation(api.cli.threads.runControl.claimThread, { threadId: thread._id, sessionId: registered.sessionId, leaseMs: 60_000, apiKey: registered.worker.key });
      const run = await t.mutation(api.cli.messages.startRunResponse, { threadId: thread._id, sessionId: registered.sessionId, userMessageIds: [userMessageId], apiKey: registered.worker.key });
      return { ...registered, thread, run, credential: `sk_agent_${run.threadContext}` };
    };
    return { ...setup, alice, aliceSpace: await space(alice), bobSpace: await space(bob) };
  }

  test("admins list each member's Space and setup state, with no paths or threads; members and other projects' admins can't", async () => {
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const ctx = createTestContext();
      const { asUser, t, org, project, environmentId, machineKey, alice, bob } = await twoRunningSpaces(ctx);
      const carol = await ctx.setupUser();
      await ctx.orgMember(org._id, carol.user._id, "member");
      await ctx.projectMember(project._id, carol.user._id, "member");
      const failed = await carol.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
      await t.mutation(api.cli.setupRequests.failByKey, { apiKey: machineKey, requestId: failed, error: "Launcher refused: disk full" });

      // Cleanup left two worktrees in Alice's Space: admins see how many and how large, not where.
      await t.run(async (db) => {
        const profile = await db.db.query("cliProfiles").withIndex("by_environmentId_and_isDeleted", (q) => q.eq("environmentId", environmentId).eq("isDeleted", false)).filter((q) => q.eq(q.field("userId"), alice.user._id)).first();
        await db.db.patch("cliProfiles", profile!._id, { oversizedWorktrees: [{ path: "/a", bytes: 6_000_000 }, { path: "/b", bytes: 7_000_000 }] });
      });
      // The project's own Space, set up for its automations, is marked so the dialog never shows it as a member.
      const serviceAccount = await t.run(async (db) => {
        const userId = await db.db.insert("users", { email: "", name: "Workspace", serviceProjectId: project._id, createdAt: 1, updatedAt: 1 });
        await db.db.insert("setupRequests", { environmentId, userId, projectId: project._id, profileKey: "svc", source: "clone", executionKind: "project", status: "pending" });
        return userId;
      });
      const all = await asUser.query(api.cli.environments.listSpaces, { environmentId });
      expect(all.filter((row) => row.isProjectAccount).map((row) => row.userId)).toEqual([serviceAccount]);
      await t.run(async (db) => {
        const request = await db.db.query("setupRequests").withIndex("by_environmentId_and_projectId_and_userId", (q) => q.eq("environmentId", environmentId).eq("projectId", project._id).eq("userId", serviceAccount)).unique();
        await db.db.delete("setupRequests", request!._id);
      });
      const rows = await asUser.query(api.cli.environments.listSpaces, { environmentId });
      expect(rows.find((row) => row.userId === alice.user._id)?.oversizedWorktrees).toEqual({ count: 2, bytes: 13_000_000 });
      const byMember = (list: typeof rows) => Object.fromEntries(list.map((row) => [row.userId, [row.projectName, row.projectAlias, row.state, row.isOnline, row.error]]));
      expect(byMember(rows)).toEqual({
        [alice.user._id]: [project.name, project.alias, "ready", true, undefined],
        [bob.user._id]: [project.name, project.alias, "ready", true, undefined],
        [carol.user._id]: [project.name, project.alias, "failed", false, "Launcher refused: disk full"],
      });
      // Who and what state only: no folder, profile key or thread.
      for (const row of rows) expect(Object.keys(row).filter((key) => !["userId", "userName", "userEmail", "projectId", "projectName", "projectAlias", "state", "error", "isOnline", "lastConnectedAt", "oversizedWorktrees", "isProjectAccount"].includes(key))).toEqual([]);
      // A project admin who is no org admin sees the project's Spaces through Project settings.
      await setProjectRole(t, project._id, bob.user._id, "project-admin");
      expect((await bob.asUser.query(api.cli.environments.listSpaces, { environmentId, projectId: project._id })).map((row) => row.userId).sort()).toEqual([alice.user._id, bob.user._id, carol.user._id].sort());
      // Without a project, only an org admin; a member, and an admin of another project, see nothing.
      await expect(bob.asUser.query(api.cli.environments.listSpaces, { environmentId })).rejects.toThrow(errors.SPACES_MANAGE_REQUIRED);
      await expect(alice.asUser.query(api.cli.environments.listSpaces, { environmentId, projectId: project._id })).rejects.toThrow(errors.SPACES_MANAGE_REQUIRED);
      const other = await ctx.project(org._id, carol.user._id);
      await setProjectRole(t, other._id, carol.user._id, "project-admin");
      await expect(carol.asUser.query(api.cli.environments.listSpaces, { environmentId, projectId: other._id })).rejects.toThrow(errors.SPACES_MANAGE_REQUIRED);
      const stranger = await ctx.setupUser();
      await expect(stranger.asUser.query(api.cli.environments.listSpaces, { environmentId })).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("removing Alice's Space while Bob works revokes only hers; she sets it up again while she may, and not once offboarded", async () => {
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const ctx = createTestContext();
      const { asUser, t, project, environmentId, machineKey, alice, aliceSpace, bobSpace, bob } = await twoRunningSpaces(ctx);
      const listTypes = (apiKey: string) => t.query(api.tasks.core.listTypes, { projectId: project._id, apiKey });
      const queued = await ctx.cliThread(alice.user._id, project._id, aliceSpace.profileId, { hasPendingUserMessages: true, status: "pending" });
      expect(await listTypes(aliceSpace.credential)).not.toEqual([]);

      // A member can't remove a teammate's Space.
      await expect(bob.asUser.mutation(api.cli.environments.removeSpace, { environmentId, projectId: project._id, userId: alice.user._id })).rejects.toThrow(errors.SPACES_MANAGE_REQUIRED);
      await asUser.mutation(api.cli.environments.removeSpace, { environmentId, projectId: project._id, userId: alice.user._id });
      await runScheduled(t);

      await t.run(async (db) => {
        expect(await db.db.get("cliMessages", aliceSpace.run.assistantMessageId)).toMatchObject({ status: "failed", errorMessage: STREAM_SPACE_REMOVED_REASON });
        expect(await db.db.get("cliProfiles", aliceSpace.profileId)).toMatchObject({ isDeleted: true });
        expect(await db.db.get("cliMessages", bobSpace.run.assistantMessageId)).toMatchObject({ status: "streaming" });
        expect(await db.db.get("cliProfiles", bobSpace.profileId)).toMatchObject({ isDeleted: false });
      });
      // Her worker key and her agent's credential fail; Bob's keep working.
      expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: aliceSpace.worker.key, bridge: true })).toBeNull();
      expect(await listTypes(aliceSpace.credential)).toEqual([]);
      expect(await listTypes(bobSpace.credential)).not.toEqual([]);
      // He may run no more threads, but the turn he has keeps its result (CR OS-3156 #6).
      const next = await ctx.cliThread(bob.user._id, project._id, bobSpace.profileId, { hasPendingUserMessages: true, status: "pending" });
      await setProjectRole(t, project._id, bob.user._id, "viewer");
      await expect(t.mutation(api.cli.threads.runControl.claimThread, { threadId: next._id, sessionId: bobSpace.sessionId, leaseMs: 60_000, apiKey: bobSpace.worker.key })).rejects.toThrow();
      await t.mutation(api.cli.messages.complete, { messageId: bobSpace.run.assistantMessageId, sessionId: bobSpace.sessionId, apiKey: bobSpace.worker.key });
      expect(await t.run((db) => db.db.get("cliMessages", bobSpace.run.assistantMessageId))).toMatchObject({ status: "completed" });
      expect(await asUser.query(api.cli.environments.listSpaces, { environmentId })).toEqual([expect.objectContaining({ userId: bob.user._id })]);

      // Still a member: her next use sets the Space up again, in the same folder, and the queued thread stays on the old profile.
      const again = await registerWorkspace(t, machineKey, await alice.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id }), alice.user._id, project._id);
      expect(again.profileKey).toBe(aliceSpace.profileKey);
      expect(again.profileId).not.toBe(aliceSpace.profileId);
      await expect(t.mutation(api.cli.threads.runControl.claimThread, { threadId: queued._id, sessionId: again.sessionId, leaseMs: 60_000, apiKey: again.worker.key })).rejects.toThrow();

      // Offboarded: removed and out of the project, she can't set one up or register on a key minted before.
      await asUser.mutation(api.cli.environments.removeSpace, { environmentId, projectId: project._id, userId: alice.user._id });
      const late = await alice.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
      const lateKey = await t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: machineKey, requestId: late });
      await t.run(async (db) => {
        const membership = await db.db.query("projectMembers").withIndex("by_project_and_user", (q) => q.eq("projectId", project._id).eq("userId", alice.user._id)).unique();
        await db.db.delete("projectMembers", membership!._id);
      });
      await expect(alice.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id })).rejects.toThrow();
      await expect(t.mutation(internal.cli.sessions.register, {
        instanceId: "late", userId: alice.user._id, apiKeyId: await keyIdOf(t, lateKey.key), projectId: project._id, profileKey: aliceSpace.profileKey, paths: [{ path: "/p" }],
      })).rejects.toThrow();
      // Removing her pending setup as an admin also revokes the key it minted.
      await asUser.mutation(api.cli.environments.removeSpace, { environmentId, projectId: project._id, userId: alice.user._id });
      expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: lateKey.key, bridge: true })).toBeNull();
      expect(await t.run(async (db) => db.db.get("setupRequests", late))).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Closest is the removal test above; it removes the Space itself, not the member, so membership never changes.
  test("removing a member from the project, or from the organization, removes their Spaces there: the worker's next call is refused", async () => {
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    vi.useFakeTimers();
    try {
      const ctx = createTestContext();
      const { asUser, t, org, project, user, environmentId, machineKey, alice, aliceSpace, bob, bobSpace } = await twoRunningSpaces(ctx);
      const second = await ctx.project(org._id, user._id);
      await t.run(async (db) => {
        const environment = (await db.db.get("environments", environmentId))!;
        if (environment.scope === "team") await db.db.patch("environments", environmentId, { projectIds: [project._id, second._id], connectedProjectIds: [project._id, second._id] });
      });
      await setProjectRole(t, second._id, alice.user._id, "member");
      const aliceSecond = await registerWorkspace(t, machineKey, await alice.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: second._id }), alice.user._id, second._id);
      const heartbeat = (space: { sessionId: Id<"cliSessions">; worker: { key: string } }) =>
        t.mutation(api.cli.sessions.heartbeatByKey, { sessionId: space.sessionId, apiKey: space.worker.key });
      // The membership mutation schedules the removal.
      const settle = async () => {
        vi.advanceTimersByTime(1);
        await t.finishInProgressScheduledFunctions();
      };
      const run = (space: typeof bobSpace) => t.run(async (db) => db.db.get("cliMessages", space.run.assistantMessageId));

      // Added back before the removal ran: her Space stays (CR pre-PR round 1 #6).
      await asUser.mutation(api.projects.members.remove, { projectId: second._id, userId: alice.user._id });
      await setProjectRole(t, second._id, alice.user._id, "member");
      await settle();
      expect(await heartbeat(aliceSecond)).toBe("ok");

      // Out of the project: Bob's worker is refused and his turn fails; Alice's Spaces keep working.
      await asUser.mutation(api.projects.members.remove, { projectId: project._id, userId: bob.user._id });
      await settle();
      expect(await heartbeat(bobSpace)).toBe("unauthorized");
      await runScheduled(t);
      expect(await run(bobSpace)).toMatchObject({ status: "failed", errorMessage: STREAM_SPACE_REMOVED_REASON });
      expect(await t.run(async (db) => db.db.get("cliProfiles", bobSpace.profileId))).toMatchObject({ isDeleted: true });
      expect(await heartbeat(aliceSpace)).toBe("ok");
      expect(await heartbeat(aliceSecond)).toBe("ok");

      // Out of the organization: every project's Space goes, and a pending setup with its key.
      await setProjectRole(t, second._id, bob.user._id, "member");
      const pending = await bob.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: second._id });
      const pendingKey = await t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: machineKey, requestId: pending });
      await asUser.mutation(api.organizations.members.remove, { organizationId: org._id, userId: alice.user._id });
      // Only projects where the member has a Space get a job, not every project of the organization (CR pre-PR round 2 #2).
      const third = await ctx.project(org._id, user._id);
      // A personal environment's setup there is no team Space (CR pre-PR round 3 #2).
      const personal = await enroll(t, bob.asUser);
      await t.run(async (db) => {
        await db.db.insert("setupRequests", { environmentId: personal.environmentId as Id<"environments">, userId: bob.user._id, projectId: third._id, profileKey: "own", source: "clone", status: "pending" });
      });
      const jobs = async (userId: Id<"users">) => (await t.run(async (db) => db.db.system.query("_scheduled_functions").collect()))
        .filter((job) => job.name.includes("removeMemberSpaces") && job.state.kind === "pending" && (job.args[0] as { userId: string }).userId === userId)
        .map((job) => (job.args[0] as { projectId: string }).projectId).sort();
      expect(await jobs(alice.user._id)).toEqual([project._id, second._id].sort());
      await asUser.mutation(api.organizations.members.remove, { organizationId: org._id, userId: bob.user._id });
      expect(await jobs(bob.user._id)).toEqual([second._id]);
      await settle();
      expect(await heartbeat(aliceSpace)).toBe("unauthorized");
      expect(await heartbeat(aliceSecond)).toBe("unauthorized");
      await runScheduled(t);
      expect(await run(aliceSpace)).toMatchObject({ status: "failed", errorMessage: STREAM_SPACE_REMOVED_REASON });
      expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: pendingKey.key, bridge: true })).toBeNull();
      expect(await t.run(async (db) => db.db.get("setupRequests", pending))).toBeNull();
      expect(await asUser.query(api.cli.environments.listSpaces, { environmentId })).toEqual([]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  // Closest is the removal test above; it removes as the org owner only, and in one project.
  test("removeSpace: a project admin removes in their project only; another project's admin, a stranger and a user environment get nothing", async () => {
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const ctx = createTestContext();
      const { asUser, t, org, project, user, environmentId, machineKey, alice, aliceSpace, bob, bobSpace } = await twoRunningSpaces(ctx);
      // A second allowed project, where Alice has a Space too and Carol is its admin.
      const second = await ctx.project(org._id, user._id);
      await t.run(async (db) => {
        const environment = (await db.db.get("environments", environmentId))!;
        if (environment.scope === "team") await db.db.patch("environments", environmentId, { projectIds: [project._id, second._id], connectedProjectIds: [project._id, second._id] });
      });
      await setProjectRole(t, second._id, alice.user._id, "member");
      const carol = await ctx.setupUser();
      await ctx.orgMember(org._id, carol.user._id, "member");
      await setProjectRole(t, second._id, carol.user._id, "project-admin");
      const aliceSecond = await registerWorkspace(t, machineKey, await alice.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: second._id }), alice.user._id, second._id);
      const remove = (as: typeof asUser, projectId: Id<"projects">, userId: Id<"users">, environment = environmentId) =>
        as.mutation(api.cli.environments.removeSpace, { environmentId: environment, projectId, userId });

      // Carol administers the second project only.
      await expect(remove(carol.asUser, project._id, alice.user._id)).rejects.toThrow(errors.SPACES_MANAGE_REQUIRED);
      const stranger = await ctx.setupUser();
      await expect(remove(stranger.asUser, project._id, alice.user._id)).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);
      const personal = await enroll(t, asUser);
      await expect(remove(asUser, project._id, alice.user._id, personal.environmentId as Id<"environments">)).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);
      await remove(carol.asUser, second._id, alice.user._id);
      expect((await t.run(async (db) => db.db.get("cliProfiles", aliceSecond.profileId)))?.isDeleted).toBe(true);
      expect((await t.run(async (db) => db.db.get("cliProfiles", aliceSpace.profileId)))?.isDeleted).toBe(false);

      // Bob, made a project admin, removes Alice's Space in the first project; his own turn finishes.
      await setProjectRole(t, project._id, bob.user._id, "project-admin");
      await remove(bob.asUser, project._id, alice.user._id);
      expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: aliceSpace.worker.key, bridge: true })).toBeNull();
      await t.mutation(api.cli.messages.complete, { messageId: bobSpace.run.assistantMessageId, sessionId: bobSpace.sessionId, apiKey: bobSpace.worker.key });
      expect(await t.run(async (db) => db.db.get("cliMessages", bobSpace.run.assistantMessageId))).toMatchObject({ status: "completed" });

      // A deleted project's Space reads as such, as listTeam drops it.
      await t.run(async (db) => db.db.patch("projects", project._id, { isDeleted: true }));
      expect((await asUser.query(api.cli.environments.listSpaces, { environmentId })).map((row) => row.projectName)).toEqual(["Deleted workspace"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Closest is the removal test above; it sets up again on one machine, where the default key is always free.
  test("setting up again after removal reuses the key the member's Space had on that machine, fallback included", async () => {
    const ctx = createTestContext();
    const { asUser, t, org, project, user, environmentId, machineKey } = await connectedTeamEnvironment(ctx);
    const created = await asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Second box", projects: [project._id] });
    const enrolled = await exchange(t, created.enrollment.token);
    if (enrolled.status !== "approved") throw new Error("not enrolled");
    await asUser.mutation(api.cli.environments.connectProject, { environmentId: created.environmentId, projectId: project._id });
    const keyOf = async (requestId: Id<"setupRequests">) => (await t.run(async (db) => db.db.get("setupRequests", requestId)))!.profileKey;
    /** Set up on one machine and register under the request's own key, as the service does. */
    const setUp = async (environment: Id<"environments">, key: string) => {
      const requestId = await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId: environment, projectId: project._id });
      const profileKey = await keyOf(requestId);
      const worker = await t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: key, requestId });
      await t.mutation(internal.cli.sessions.register, {
        instanceId: `w-${environment}`, userId: user._id, apiKeyId: await keyIdOf(t, worker.key), projectId: project._id, profileKey, paths: [{ path: `/srv/${profileKey}` }],
      });
      return profileKey;
    };
    expect(await setUp(environmentId, machineKey)).toBe(spaceKey(user._id));
    const fallback = await setUp(created.environmentId, enrolled.apiKey);
    expect(fallback).not.toBe(spaceKey(user._id));

    await asUser.mutation(api.cli.environments.removeSpace, { environmentId, projectId: project._id, userId: user._id });
    await asUser.mutation(api.cli.environments.removeSpace, { environmentId: created.environmentId, projectId: project._id, userId: user._id });
    // The second machine first: its registration is under the fallback, so that is what it asks for.
    expect(await keyOf(await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId: created.environmentId, projectId: project._id }))).toBe(fallback);
  });

  // Closest is the test below; there the other machine stays enrolled (CR round 3 #1).
  test("after Delete and Add again on the same machine, the member's first use gets their default key back", async () => {
    const ctx = createTestContext();
    const { asUser, t, org, project, user, environmentId, machineKey } = await connectedTeamEnvironment(ctx);
    const first = await registerWorkspace(t, machineKey, await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id }), user._id, project._id);
    await asUser.mutation(api.cli.environments.remove, { environmentId });
    await runScheduled(t);
    const added = await asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Build box", projects: [project._id] });
    if ((await exchange(t, added.enrollment.token)).status !== "approved") throw new Error("not enrolled");
    await asUser.mutation(api.cli.environments.connectProject, { environmentId: added.environmentId, projectId: project._id });
    const requestId = await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId: added.environmentId, projectId: project._id });
    expect((await t.run(async (db) => db.db.get("setupRequests", requestId)))?.profileKey).toBe(first.profileKey);
  });

  // Closest is the test above; there both machines are set up before either removal (CR round 2 #1).
  test("a first use on another machine leaves the removed Space's key to its own machine", async () => {
    const ctx = createTestContext();
    const { asUser, t, org, project, user, environmentId, machineKey } = await connectedTeamEnvironment(ctx);
    const created = await asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Second box", projects: [project._id] });
    const enrolled = await exchange(t, created.enrollment.token);
    if (enrolled.status !== "approved") throw new Error("not enrolled");
    await asUser.mutation(api.cli.environments.connectProject, { environmentId: created.environmentId, projectId: project._id });
    const first = await registerWorkspace(t, machineKey, await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id }), user._id, project._id);
    await asUser.mutation(api.cli.environments.removeSpace, { environmentId, projectId: project._id, userId: user._id });
    const second = await registerWorkspace(t, enrolled.apiKey, await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId: created.environmentId, projectId: project._id }), user._id, project._id);
    expect(second.profileKey).not.toBe(first.profileKey);
    // Back on the first machine, while the second stays set up.
    const again = await registerWorkspace(t, machineKey, await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id }), user._id, project._id);
    expect(again.profileKey).toBe(first.profileKey);
  });

  // Closest is the removal test above; there the session is online, so its turn fails in the same transaction.
  test("a turn held by an offline session of the removed Space fails with the removal's reason, not the profile Delete's (CR round 1 #13)", async () => {
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    vi.useFakeTimers();
    try {
      const ctx = createTestContext();
      const { asUser, t, project, environmentId, alice, aliceSpace } = await twoRunningSpaces(ctx);
      await t.run(async (db) => db.db.patch("cliSessions", aliceSpace.sessionId, { isOnline: false }));
      // A disconnect's prompt counts it with Bob's online one (CR OS-2691 round 2 #3).
      expect(await asUser.query(api.cli.environments.countRunningThreads, { environmentId })).toEqual([{ projectId: project._id, running: 2 }]);
      await asUser.mutation(api.cli.environments.removeSpace, { environmentId, projectId: project._id, userId: alice.user._id });
      // Only the cleanup removal schedules, not the lease's watchdog.
      vi.advanceTimersByTime(1);
      await t.finishInProgressScheduledFunctions();
      expect(await t.run(async (db) => db.db.get("cliMessages", aliceSpace.run.assistantMessageId))).toMatchObject({ status: "failed", errorMessage: STREAM_SPACE_REMOVED_REASON });
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  /** twoRunningSpaces with a second connected project WEB, where Bob has a Space too, and Carol's setup in OS waiting with its key minted. */
  async function twoConnectedProjects(ctx: Ctx) {
    const setup = await twoRunningSpaces(ctx);
    const { asUser, t, org, project, user, environmentId, machineKey, bob } = setup;
    const web = await ctx.project(org._id, user._id, { alias: "WEB" });
    await asUser.mutation(api.cli.environments.setProjects, { environmentId, projects: [project._id, web._id], disconnect: [] });
    await asUser.mutation(api.cli.environments.connectProject, { environmentId, projectId: web._id });
    await ctx.projectMember(web._id, bob.user._id, "member");
    const bobWeb = await registerWorkspace(t, machineKey, await bob.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: web._id }), bob.user._id, web._id);
    const carol = await ctx.setupUser();
    await ctx.orgMember(org._id, carol.user._id, "member");
    await ctx.projectMember(project._id, carol.user._id, "member");
    const pending = await carol.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
    const pendingKey = await t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: machineKey, requestId: pending });
    const heartbeat = (space: { sessionId: Id<"cliSessions">; worker: { key: string } }) => t.mutation(api.cli.sessions.heartbeatByKey, { sessionId: space.sessionId, apiKey: space.worker.key });
    const turn = (space: { run: { assistantMessageId: Id<"cliMessages"> } }) => t.run((db) => db.db.get("cliMessages", space.run.assistantMessageId));
    const environment = () => t.run(async (db) => {
      const row = await db.db.get("environments", environmentId);
      return row?.scope === "team" ? { allowed: row.projectIds, connected: row.connectedProjectIds } : null;
    });
    return { ...setup, web, bobWeb, carol, pending, pendingKey, heartbeat, turn, environment };
  }

  // Closest are the Space list's access checks above; load is also for members, and hides other projects' names (OS-2672).
  test("everyone who can use the environment sees its load; a project is named only for who can see it", async () => {
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const ctx = createTestContext();
      const { asUser, t, org, project, web, environmentId, machineKey, bob, bobWeb, carol } = await twoConnectedProjects(ctx);
      const target = { environmentId, projectId: project._id };
      const measured = sample("busy", [{ projectId: project._id, memoryBytes: 2 * GB, cpuCores: 1 }, { projectId: web._id, memoryBytes: 3 * GB, cpuCores: 1.5 }]);
      await t.mutation(api.cli.environments.heartbeatByKey, { apiKey: machineKey, instanceId: "s1", load: measured });
      // Waits for Bob's WEB worker.
      await ctx.cliThread(bob.user._id, web._id, bobWeb.profileId, { hasPendingUserMessages: true, status: "pending" });
      const os = { projectId: project._id, name: project.name, memoryBytes: 2 * GB, cpuCores: 1, running: 2 };
      const webRow = { projectId: web._id, name: web.name, memoryBytes: 3 * GB, cpuCores: 1.5, running: 0 };
      const totals = { hostKind: "machine", environment: measured.environment };
      const shared = { level: "busy", running: 2, queued: 1, totals, other: { memoryBytes: GB, cpuCores: 0.5 } };

      // The org owner names no project; Bob is in both; Carol only in OS.
      expect(await asUser.query(api.cli.environmentLoad.get, { environmentId })).toMatchObject({ ...shared, projects: [webRow, os] });
      expect(await bob.asUser.query(api.cli.environmentLoad.get, target)).toMatchObject({ ...shared, projects: [webRow, os] });
      const carols = await carol.asUser.query(api.cli.environmentLoad.get, target);
      expect(carols).toMatchObject({ ...shared, projects: [os], otherProjects: { count: 1, memoryBytes: 3 * GB, cpuCores: 1.5, running: 0 } });
      expect(JSON.stringify(carols)).not.toContain(web._id);

      expect(await carol.asUser.query(api.cli.environmentLoad.listByProject, { projectId: project._id })).toEqual([
        { _id: environmentId, name: "Build box", mode: "isolated", scope: "team", isOnline: true, level: "busy", running: 2, queued: 1, totals, sampledAt: expect.any(Number) },
      ]);
      expect((await carol.asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments).toEqual([expect.objectContaining({ loadLevel: "busy" })]);
      expect(await bob.asUser.query(api.cli.profiles.listByProject, { projectId: web._id })).toEqual([
        expect.objectContaining({ environment: { name: "Build box", mode: "isolated", scope: "team", isOnline: true, loadLevel: "busy" } }),
      ]);
      expect(await asUser.query(api.cli.environments.listTeam, { organizationId: org._id })).toEqual([expect.objectContaining({ loadLevel: "busy" })]);
      expect(await asUser.query(api.cli.environments.listForProject, { projectId: web._id })).toEqual([expect.objectContaining({ loadLevel: "busy" })]);

      // Carol without a project, or naming one she isn't in; a viewer; a stranger; and a Space's own key.
      const viewer = await ctx.setupUser();
      await ctx.orgMember(org._id, viewer.user._id, "member");
      await ctx.projectMember(project._id, viewer.user._id, "viewer");
      const stranger = await ctx.setupUser();
      const refused: Array<[AsUser, { environmentId: Id<"environments">; projectId?: Id<"projects"> }]> = [
        [carol.asUser, { environmentId }], [carol.asUser, { environmentId, projectId: web._id }], [viewer.asUser, target], [stranger.asUser, target],
      ];
      for (const [as, args] of refused) await expect(as.query(api.cli.environmentLoad.get, args)).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);
      await expect(viewer.asUser.query(api.cli.environmentLoad.listByProject, { projectId: project._id })).rejects.toThrow();
      await expect(t.query(api.cli.environmentLoad.listByProject, { projectId: web._id, apiKey: bobWeb.worker.key })).rejects.toThrow();
      // A member demoted to viewer keeps the profile of their Space, without the machine's load.
      await setProjectRole(t, web._id, bob.user._id, "viewer");
      const [kept] = await bob.asUser.query(api.cli.profiles.listByProject, { projectId: web._id });
      expect(kept.environment).toEqual({ name: "Build box", mode: "isolated", scope: "team" });
      await setProjectRole(t, web._id, bob.user._id, "member");

      // Disconnected: members lose it, its admin still sees the machine it may connect again.
      const spaceLevel = async () => (await bob.asUser.query(api.cli.profiles.listByProject, { projectId: project._id })).map(({ environment }) => environment?.loadLevel);
      expect(await spaceLevel()).toEqual(["busy"]);
      await asUser.mutation(api.cli.environments.disconnectProject, target);
      // Before the scheduled cleanup removes the Space.
      expect(await spaceLevel()).toEqual([undefined]);
      await expect(carol.asUser.query(api.cli.environmentLoad.get, target)).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);
      await setProjectRole(t, project._id, carol.user._id, "project-admin");
      expect(await carol.asUser.query(api.cli.environmentLoad.get, target)).toMatchObject({ level: "busy" });

      // A user environment is its owner's alone, and offered in every project of theirs.
      const personal = await enroll(t, bob.asUser);
      await expect(asUser.query(api.cli.environmentLoad.get, { environmentId: personal.environmentId })).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);
      const unmeasured = await bob.asUser.query(api.cli.environmentLoad.get, { environmentId: personal.environmentId });
      expect(unmeasured).toEqual({ running: 0, queued: 0, projects: [] });
      expect((await bob.asUser.query(api.cli.environmentLoad.listByProject, { projectId: web._id })).map(({ name }) => name).sort()).toEqual(["Build box", "devbox"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  /** `copies` more of this Space's profile and session, each running `turns` turns, with a profile row near the 1 MiB cap, as a long worktree list makes it. */
  async function copyBusySpace(t: T, space: { profileId: Id<"cliProfiles">; sessionId: Id<"cliSessions">; thread: { _id: Id<"cliThreads"> }; run: { assistantMessageId: Id<"cliMessages"> } }, copies: number, turns: number) {
    const bare = <D extends { _id: unknown; _creationTime: number }>(row: D | null) => {
      const { _id: _, _creationTime: __, ...rest } = row!;
      void _; void __;
      return rest;
    };
    for (let copy = 0; copy < copies; copy++) {
      await t.run(async ({ db }) => {
        const [profile, session, thread, message] = [bare(await db.get("cliProfiles", space.profileId)), bare(await db.get("cliSessions", space.sessionId)),
          bare(await db.get("cliThreads", space.thread._id)), bare(await db.get("cliMessages", space.run.assistantMessageId))];
        const profileId = await db.insert("cliProfiles", { ...profile, profileKey: `busy-${copy}`, hostname: "x".repeat(900_000) });
        const sessionId = await db.insert("cliSessions", { ...session, profileId, instanceId: `busy-${copy}` });
        for (let turn = 0; turn < turns; turn++) {
          const threadId = await db.insert("cliThreads", { ...thread, profileId, claimedBySessionId: sessionId, streamWatchdogId: undefined });
          await db.patch("cliThreads", threadId, { activeAssistantMessageId: await db.insert("cliMessages", { ...message, threadId, claimedBySessionId: sessionId }) });
        }
      });
    }
  }

  // Closest is the member-removal test above; it removes one member's Spaces, this every member's in one project (OS-2691).
  test("a project admin disconnects their project: every Space, key and setup there goes, another project keeps working, and reconnecting gives each member their own folder back", async () => {
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const ctx = createTestContext();
      const { asUser, t, project, web, environmentId, machineKey, alice, aliceSpace, bob, bobSpace, bobWeb, carol, pending, pendingKey, heartbeat, turn, environment } = await twoConnectedProjects(ctx);
      const target = { environmentId, projectId: project._id };
      // Carol runs WEB as its admin: no right over OS here.
      await ctx.projectMember(web._id, carol.user._id, "project-admin");
      await expect(carol.asUser.mutation(api.cli.environments.disconnectProject, target)).rejects.toThrow(errors.PROJECT_ENVIRONMENTS_MANAGE_REQUIRED);
      await expect(carol.asUser.query(api.cli.environments.countRunningThreads, target)).rejects.toThrow(errors.SPACES_MANAGE_REQUIRED);
      await expect(carol.asUser.query(api.cli.environments.countRunningThreads, { environmentId })).rejects.toThrow(errors.SPACES_MANAGE_REQUIRED);

      await setProjectRole(t, project._id, bob.user._id, "project-admin");
      expect(await bob.asUser.query(api.cli.environments.countRunningThreads, target)).toEqual([{ projectId: project._id, running: 2 }]);
      // Bob's agent waits for his answer: a disconnect ends that turn without failing it, so it isn't counted (CR round 1 #7).
      await t.mutation(api.cli.interactionRequests.create, {
        threadId: bobSpace.thread._id, messageId: bobSpace.run.assistantMessageId, sessionId: bobSpace.sessionId, apiKey: bobSpace.worker.key,
        requestId: "q1", kind: "question", payloadJson: JSON.stringify({ question: "Which branch?" }), expiresAt: Date.now() + 60_000,
      });
      expect(await asUser.query(api.cli.environments.countRunningThreads, { environmentId })).toEqual([{ projectId: project._id, running: 1 }]);
      await bob.asUser.mutation(api.cli.environments.disconnectProject, target);
      // Refused at once, before any job ran.
      expect(await heartbeat(aliceSpace)).toBe("unauthorized");
      await runScheduled(t);

      expect(await turn(aliceSpace)).toMatchObject({ status: "failed", errorMessage: STREAM_ENVIRONMENT_DELETED_REASON });
      expect(await turn(bobSpace)).toMatchObject({ status: "completed" });
      for (const space of [aliceSpace, bobSpace]) {
        expect(await heartbeat(space)).toBe("unauthorized");
        expect(await t.run((db) => db.db.get("cliProfiles", space.profileId))).toMatchObject({ isDeleted: true, deletedBy: bob.user._id });
      }
      expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: pendingKey.key, bridge: true })).toBeNull();
      expect(await t.run((db) => db.db.get("setupRequests", pending))).toBeNull();
      expect(await heartbeat(bobWeb)).toBe("ok");
      expect(await environment()).toEqual({ allowed: [project._id, web._id], connected: [web._id] });
      expect(await bob.asUser.query(api.cli.environments.countRunningThreads, target)).toEqual([]);

      // Nothing starts there until a project admin connects again.
      await expect(alice.asUser.mutation(api.cli.setupRequests.createTeam, target)).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);
      expect((await alice.asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments).toEqual([]);
      expect((await bob.asUser.query(api.cli.setupRequests.listOffered, { projectId: web._id })).environments).toEqual([]);
      await bob.asUser.mutation(api.cli.environments.disconnectProject, target);

      await bob.asUser.mutation(api.cli.environments.connectProject, target);
      expect(await asUser.query(api.cli.environments.listSpaces, target)).toEqual([]);
      const again = await registerWorkspace(t, machineKey, await alice.asUser.mutation(api.cli.setupRequests.createTeam, target), alice.user._id, project._id);
      expect(again.profileKey).toBe(aliceSpace.profileKey);
      expect(again.profileId).not.toBe(aliceSpace.profileId);
      expect(await heartbeat(aliceSpace)).toBe("unauthorized");
      const bobAgain = await registerWorkspace(t, machineKey, await bob.asUser.mutation(api.cli.setupRequests.createTeam, target), bob.user._id, project._id);
      expect(bobAgain.profileKey).toBe(bobSpace.profileKey);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Closest is the disconnect test above; this changes the allowed list, as the org admin only.
  test("Edit projects allows more without connecting them, disconnects a connected one left out, and never stores an empty selection", async () => {
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const ctx = createTestContext();
      const { asUser, t, org, user, project, web, environmentId, aliceSpace, bob, bobWeb, heartbeat, turn, environment } = await twoConnectedProjects(ctx);
      const set = (projects: "all" | Id<"projects">[], as = asUser, disconnect: Id<"projects">[] = []) => as.mutation(api.cli.environments.setProjects, { environmentId, projects, disconnect });
      await setProjectRole(t, project._id, bob.user._id, "project-admin");
      await expect(set("all", bob.asUser)).rejects.toThrow(errors.ENVIRONMENTS_MANAGE_REQUIRED);
      const stranger = await ctx.setupProject();
      await expect(set("all", stranger.asUser)).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);
      await expect(set([])).rejects.toThrow(errors.TEAM_ENVIRONMENT_PROJECT_INVALID);
      await expect(set([project._id, stranger.project._id])).rejects.toThrow(errors.TEAM_ENVIRONMENT_PROJECT_INVALID);
      const personal = await enroll(t, asUser);
      await expect(asUser.mutation(api.cli.environments.setProjects, { environmentId: personal.environmentId as Id<"environments">, projects: "all", disconnect: [] })).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);

      // All keeps every connection; an archived project stays allowed but is never added.
      const docs = await ctx.project(org._id, user._id, { alias: "DOCS" });
      await set("all");
      expect(await environment()).toEqual({ allowed: [], connected: [project._id, web._id] });
      await t.run((db) => db.db.patch("projects", docs._id, { isArchived: true }));
      await expect(set([project._id, docs._id])).rejects.toThrow(errors.TEAM_ENVIRONMENT_PROJECT_INVALID);
      await t.run((db) => db.db.patch("projects", web._id, { isArchived: true }));

      // Back to a selection without OS: refused until the admin confirmed losing OS (CR round 1 #3), then WEB is untouched.
      await expect(set([web._id], asUser, [web._id])).rejects.toThrow(errors.TEAM_ENVIRONMENT_CONNECTIONS_CHANGED);
      expect(await environment()).toEqual({ allowed: [], connected: [project._id, web._id] });
      await set([web._id, web._id], asUser, [project._id]);
      await runScheduled(t);
      expect(await environment()).toEqual({ allowed: [web._id], connected: [web._id] });
      expect(await turn(aliceSpace)).toMatchObject({ status: "failed", errorMessage: STREAM_ENVIRONMENT_DELETED_REASON });
      expect(await heartbeat(aliceSpace)).toBe("unauthorized");
      expect(await heartbeat(bobWeb)).toBe("ok");
      expect(await asUser.query(api.cli.environments.listForProject, { projectId: project._id })).toEqual([]);

      // Allowed again, it waits for its project admin.
      await set([project._id, web._id]);
      expect(await environment()).toEqual({ allowed: [project._id, web._id], connected: [web._id] });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Closest is the disconnect test above; here the project mutation schedules it, for each environment.
  test("archiving or deleting a project disconnects it from every environment; unarchiving reconnects none", async () => {
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    vi.useFakeTimers();
    try {
      const ctx = createTestContext({ transactionLimits: true });
      const { asUser, t, org, project, web, environmentId, aliceSpace, bobWeb, heartbeat, turn, environment } = await twoConnectedProjects(ctx);
      const other = await asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Second box", projects: "all" });
      for (const projectId of [project._id, web._id]) await asUser.mutation(api.cli.environments.connectProject, { environmentId: other.environmentId, projectId });
      const second = () => t.run(async (db) => (await db.db.get("environments", other.environmentId) as { connectedProjectIds?: string[] }).connectedProjectIds);
      const pass = async () => { vi.advanceTimersByTime(1); await t.finishInProgressScheduledFunctions(); };
      const settle = async () => { for (let i = 0; i < 10; i++) await pass(); };
      // A busy machine: reading every profile, or settling every turn, in the disconnect's own transaction would pass
      // Convex's limits and undo it (CR round 2 #1), for the small project on it too (CR round 3 #1).
      await copyBusySpace(t, aliceSpace, 20, 20);
      expect(await asUser.query(api.cli.environments.countRunningThreads, { environmentId })).toEqual([{ projectId: project._id, running: 402 }]);

      // Each environment goes on its own: a connection made after its pass stays (CR round 1 #2).
      await asUser.mutation(api.projects.core.setArchived, { id: web._id, isArchived: true });
      await pass();
      expect(await heartbeat(bobWeb)).toBe("unauthorized");
      await asUser.mutation(api.cli.environments.connectProject, { environmentId, projectId: web._id });
      await settle();
      expect(await environment()).toMatchObject({ connected: [project._id, web._id] });
      expect(await second()).toEqual([project._id]);

      // Unarchived at once: still disconnected everywhere, never on some machines only.
      await asUser.mutation(api.projects.core.setArchived, { id: web._id, isArchived: false });
      await asUser.mutation(api.projects.core.setArchived, { id: web._id, isArchived: true });
      await asUser.mutation(api.projects.core.setArchived, { id: web._id, isArchived: false });
      await settle();
      expect(await environment()).toEqual({ allowed: [project._id, web._id], connected: [project._id] });
      expect(await heartbeat(aliceSpace)).toBe("ok");

      await asUser.mutation(api.projects.core.remove, { id: project._id });
      await pass();
      expect(await heartbeat(aliceSpace)).toBe("unauthorized");
      await settle();
      expect(await turn(aliceSpace)).toMatchObject({ status: "failed", errorMessage: STREAM_ENVIRONMENT_DELETED_REASON });
      expect(await t.run(async (db) => (await db.db.query("cliMessages").collect()).filter((message) => message.status === "streaming"))).toEqual([]);
      // Still listed as allowed: dropping a deleted project could empty the list, which means every project.
      expect(await environment()).toEqual({ allowed: [project._id, web._id], connected: [] });
      expect(await second()).toEqual([]);
      expect(await t.run(async (db) => (await Promise.all((await db.db.query("cliSessions").collect()).map((session) => db.db.get("cliProfiles", session.profileId)))).filter((profile) => profile?.projectId === project._id))).toEqual([]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });
});

describe("team environments slice 4: the project's repositories are cloned, and each thread gets a worktree from GitHub (OS-2687)", () => {
  /** A connected team environment in a project whose GitHub integration links acme/repo-1. */
  async function linkedSpace() {
    await stubGithubAppEnv();
    const linked = await connectedProject([]);
    const team = await connectedTeamEnvironment(linked.ctx, linked);
    /** Links one more of the installation's repositories, as Integrations settings does. */
    const link = async (id: number) => {
      linked.github.addRepository({ id });
      await team.t.run(async (db) => {
        const first = (await db.db.get("integrationRepositoryLinks", linked.repositoryLinkId))!;
        const repositoryId = await db.db.insert("integrationRepositories", { organizationId: team.org._id, provider: "github", host: "github.com", providerRepositoryId: id,
          owner: "acme", name: `repo-${id}`, isPrivate: true, htmlUrl: `https://github.com/acme/repo-${id}`, syncStatus: "synced" });
        await db.db.insert("integrationRepositoryLinks", { organizationId: first.organizationId, projectId: first.projectId, repositoryId, provider: "github",
          github: first.github, status: "active", generation: first.generation, connectedBy: first.connectedBy, connectedAt: first.connectedAt });
      });
    };
    return { ...team, ctx: linked.ctx, github: linked.github, link };
  }

  test("a Space's setup clones every linked repository, one at the root or each in its folder, with a read-only token for it alone", async () => {
    vi.useFakeTimers();
    try {
      const { t, asUser, project, environmentId, machineKey, bob, github, link } = await linkedSpace();
      const requestId = await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
      // "clone" with no URL: the old CLI refuses it instead of setting up an empty folder.
      expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey: machineKey })).toEqual([expect.objectContaining({ _id: requestId, source: "clone" })]);
      expect((await t.query(api.cli.setupRequests.listPendingByKey, { apiKey: machineKey }))[0]).not.toHaveProperty("cloneUrl");
      const mint = (key = machineKey, id = requestId) => t.action(api.integrations.github.cloneTokens.mintTeamByKey, { apiKey: key, requestId: id });

      expect(await mint()).toEqual([{ url: "https://github.com/acme/repo-1.git", folder: ".", token: expect.stringMatching(/^installation-77-/) }]);
      expect(JSON.parse(String(github.fetchMock.mock.lastCall?.[1]?.body))).toEqual({ repository_ids: [1], permissions: { contents: "read", metadata: "read" } });
      await link(2);
      const tokens = (await mint())!;
      expect(tokens.map(({ url, folder }) => [url, folder])).toEqual([["https://github.com/acme/repo-1.git", "repo-1"], ["https://github.com/acme/repo-2.git", "repo-2"]]);
      expect(new Set(tokens.map(({ token }) => token)).size).toBe(2);
      github.state.failures.push({ match: /access_tokens$/, status: 422 });
      await expect(mint()).rejects.toThrow("GitHub refused Convoy access to acme/repo-");

      // Another machine's key, a personal key, a failed request and a member who lost CLI_THREAD get nothing.
      const personal = await asUser.mutation(api.apiKeys.core.create, { name: "Laptop" });
      expect(await mint(personal.key)).toBeNull();
      const bobRequest = await bob.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
      await t.mutation(api.cli.setupRequests.failByKey, { apiKey: machineKey, requestId: bobRequest, error: "boom" });
      expect(await mint(machineKey, bobRequest)).toBeNull();
      // Retry makes a request stored before cloning (source "empty") a clone.
      await t.run(async (db) => db.db.patch("setupRequests", bobRequest, { source: "empty" }));
      await bob.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id });
      expect(await t.run(async (db) => (await db.db.get("setupRequests", bobRequest))?.source)).toBe("clone");
      await t.run(async (db) => {
        const membership = await db.db.query("projectMembers").withIndex("by_project_and_user", (q) => q.eq("projectId", project._id).eq("userId", bob.user._id)).first();
        await db.db.patch("projectMembers", membership!._id, { role: "viewer" });
      });
      expect(await mint(machineKey, bobRequest)).toBeNull();
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  test("the Space's git asks for a token per command: a linked repository's, only while its turn runs and only with the agent's credential", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const { t, asUser, project, user, org, environmentId, machineKey, github, ctx, link } = await linkedSpace();
      vi.stubEnv("GITHUB_APP_BOT_USER_ID", "4242");
      const alice = await registerWorkspace(t, machineKey, await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id }), user._id, project._id);
      // Alice starts a thread in her clone of acme/repo-1, whose setup script the admin saved.
      const root = (await t.run(async (db) => db.db.get("cliProfiles", alice.profileId)))!.paths[0];
      await t.run(async (db) => {
        await db.db.patch("cliProfiles", alice.profileId, { paths: [{ ...root, gitRemoteUrl: "https://github.com/acme/repo-1.git" }] });
        await db.db.insert("projectWorktreeSetups", { projectId: project._id, repoKey: "acme/repo-1", script: "npm ci", revision: 1, createdBy: user._id, updatedBy: user._id, createdAt: 1, updatedAt: 1 });
      });
      await t.run(async (db) => db.db.patch("cliSessions", alice.sessionId, { appVersion: "0.263.0" }));
      const threadId = await asUser.mutation(api.cli.threads.core.create, { profileId: alice.profileId, pathId: root.id, cliType: "claude-code", content: "git log -1" });
      const startRun = async (id: Id<"cliThreads">) => {
        const userMessageIds = await t.run(async (db) => (await db.db.query("cliMessages").withIndex("by_thread_and_createdAt", (q) => q.eq("threadId", id)).collect())
          .filter((m) => m.role === "user" && m.processedAt === undefined).map((m) => m._id));
        await t.mutation(api.cli.threads.runControl.claimThread, { threadId: id, sessionId: alice.sessionId, leaseMs: 60_000, apiKey: alice.worker.key });
        return t.mutation(api.cli.messages.startRunResponse, { threadId: id, sessionId: alice.sessionId, userMessageIds, apiKey: alice.worker.key });
      };
      const started = await startRun(threadId);
      const credential = `sk_agent_${started.threadContext}`;
      const ask = (apiKey: string, name = "repo-1", owner = "acme") => t.action(api.integrations.github.credentials.mintForRun, { apiKey, owner, name });
      const minted = () => JSON.parse(String(github.fetchMock.mock.calls.findLast(([url]) => String(url).endsWith("/access_tokens"))?.[1]?.body));

      // Commits name the App's bot (OS-2688).
      expect(started.commitAuthor).toEqual({ name: "convoy-test[bot]", email: "4242+convoy-test[bot]@users.noreply.github.com" });
      // An id that isn't a number, such as the bot's login pasted in, sets no author and says why (CR round 1 #14).
      vi.stubEnv("GITHUB_APP_BOT_USER_ID", "convoy-test[bot]");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      expect(teamCommitAuthor()).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("GITHUB_APP_BOT_USER_ID"));
      warn.mockRestore();
      // A member's run pushes, with no Linked GitHub account: the token writes to this one repository.
      expect(await ask(credential)).toStrictEqual({ token: expect.stringMatching(/^installation-77-/), expiresAt: expect.any(Number) });
      expect(minted()).toEqual({ repository_ids: [1], permissions: { contents: "write", metadata: "read" } });
      // The bot pushed, but the PR is opened as the member's Linked GitHub account (OS-2689).
      const openPr = (apiKey: string) => t.action(api.integrations.github.pullRequestCreation.create, { threadId, owner: "acme", name: "repo-1", head: "topic", title: "Fix", apiKey });
      await expect(openPr(credential)).rejects.toThrow(githubErrors.CREATE_PR_ACCOUNT_REQUIRED);
      await linkGithubAccount(asUser, github, org._id, { id: 42, login: "alice-gh" });
      expect(await openPr(credential)).toMatchObject({ pullRequest: "acme/repo-1#1", attached: true });
      expect(github.state.pulls.get(1)?.[0].author).toEqual({ id: 42, login: "alice-gh" });
      // The bridge's worker key acts for no one.
      await expect(openPr(alice.worker.key)).rejects.toThrow("Not authenticated");
      // Only create-pr reaches the member's account: auto-merge from a Space stays refused (CR round 1 #1).
      const requests = github.state.requests.length;
      await expect(t.action(api.integrations.github.pullRequestWatches.watch, { threadId, autoMerge: "squash", apiKey: credential })).rejects.toThrow("Not authenticated");
      expect(github.state.requests.slice(requests).filter((request) => request.startsWith("POST /graphql"))).toEqual([]);
      // The setup script gets a context of its own, which only reads (CR round 1 #1).
      expect(started.worktreeSetup).toMatchObject({ status: "approved", script: "npm ci", threadContext: expect.any(String) });
      const setupContext = started.worktreeSetup?.status === "approved" ? started.worktreeSetup.threadContext : undefined;
      expect(await ask(`sk_agent_${setupContext}`)).toStrictEqual({ token: expect.stringMatching(/^installation-77-/), expiresAt: expect.any(Number), readOnlyReason: githubErrors.PUSH_WORKTREE_SETUP });
      // A context that can't push can't open a PR as the member either (CR round 1 #2).
      await expect(openPr(`sk_agent_${setupContext}`)).rejects.toThrow(githubErrors.createPullRequestReadOnly(githubErrors.PUSH_WORKTREE_SETUP));
      expect(minted().permissions).toEqual({ contents: "read", metadata: "read" });
      // A context signed before pushing existed, still live after a deploy, never writes (CR round 3 #1).
      const signed = await readThreadContext(started.threadContext);
      if (signed?.kind !== "thread") throw new Error("expected a thread context");
      const { git, ...legacy } = signed;
      expect(git).toBe("write");
      expect(await ask(`sk_agent_${await signThreadContext(legacy)}`)).toStrictEqual({ token: expect.stringMatching(/^installation-77-/), expiresAt: expect.any(Number), readOnlyReason: githubErrors.PUSH_RUN_PREDATES });
      await expect(openPr(`sk_agent_${await signThreadContext(legacy)}`)).rejects.toThrow(githubErrors.createPullRequestReadOnly(githubErrors.PUSH_RUN_PREDATES));
      expect(minted().permissions).toEqual({ contents: "read", metadata: "read" });
      // Any repository the project links, each with a token of its own (CR round 3 #6).
      await link(2);
      expect(await ask(credential, "repo-2")).toStrictEqual({ token: expect.stringMatching(/^installation-77-/), expiresAt: expect.any(Number) });
      expect(minted()).toEqual({ repository_ids: [2], permissions: { contents: "write", metadata: "read" } });
      // Names match as GitHub's do; a repository the project doesn't link gets nothing.
      expect(await ask(credential, "REPO-1", "Acme")).not.toBeNull();
      expect(await ask(credential, "elsewhere")).toBeNull();
      // GitHub refusing the app says so, naming the repository (CR round 1 #16).
      github.state.failures.push({ match: /access_tokens$/, status: 422 });
      await expect(ask(credential)).rejects.toThrow(githubErrors.cloneTokenRefusedFor("acme/repo-1"));
      // The bridge's worker key and a personal key prove no run.
      expect(await ask(alice.worker.key)).toBeNull();
      expect(await ask((await asUser.mutation(api.apiKeys.core.create, { name: "Laptop" })).key)).toBeNull();
      // Once the turn ends, its context and the setup's get nothing.
      await t.mutation(api.cli.messages.complete, { messageId: started.assistantMessageId, sessionId: alice.sessionId, apiKey: alice.worker.key });
      expect(await ask(credential)).toBeNull();
      expect(await ask(`sk_agent_${setupContext}`)).toBeNull();

      // However the thread started, a member's run pushes; an older CLI, or one that reports no version, would hand setup
      // the turn's context, so that turn reads only (CR round 2 #3).
      for (const appVersion of ["0.262.3", undefined]) {
        await t.run(async (db) => db.db.patch("cliSessions", alice.sessionId, { appVersion }));
        const outdatedThread = await asUser.mutation(api.cli.threads.core.create, { profileId: alice.profileId, pathId: root.id, cliType: "claude-code", content: "push it" });
        const outdated = await startRun(outdatedThread);
        expect(await ask(`sk_agent_${outdated.threadContext}`)).toStrictEqual({ token: expect.stringMatching(/^installation-77-/), expiresAt: expect.any(Number), readOnlyReason: githubErrors.pushNeedsCliUpdate("0.263.0") });
        const requests = github.state.requests.length;
        await expect(t.action(api.integrations.github.pullRequestCreation.create, { threadId: outdatedThread, owner: "acme", name: "repo-1", head: "next", title: "Fix", apiKey: `sk_agent_${outdated.threadContext}` }))
          .rejects.toThrow(githubErrors.createPullRequestReadOnly(githubErrors.pushNeedsCliUpdate("0.263.0")));
        expect(github.state.requests.length).toBe(requests);
        expect(minted().permissions).toEqual({ contents: "read", metadata: "read" });
        await t.mutation(api.cli.messages.complete, { messageId: outdated.assistantMessageId, sessionId: alice.sessionId, apiKey: alice.worker.key });
      }
      const automated = await ctx.cliThread(user._id, project._id, alice.profileId, { hasPendingUserMessages: true, status: "pending" });
      await ctx.cliMessage(automated._id, alice.profileId, { role: "user", content: [{ type: "text", data: "push it", timestamp: 1 }], createdAt: 1, updatedAt: 1 });
      const other = `sk_agent_${(await startRun(automated._id)).threadContext}`;
      expect(await ask(other)).toStrictEqual({ token: expect.stringMatching(/^installation-77-/), expiresAt: expect.any(Number) });
      expect(minted().permissions).toEqual({ contents: "write", metadata: "read" });
      // Authorization is checked again on every token: a member made a viewer mid-turn gets none (CR round 2 #6).
      await t.run(async (db) => {
        const membership = await db.db.query("projectMembers").withIndex("by_project_and_user", (q) => q.eq("projectId", project._id).eq("userId", user._id)).first();
        await db.db.patch("projectMembers", membership!._id, { role: "viewer" });
      });
      expect(await ask(other)).toBeNull();
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  test("a Space's thread always runs in a new worktree from origin, on a branch of its own; only the folder holding its repositories is refused", async () => {
    const ctx = createTestContext();
    const { t, asUser, project, user, environmentId, machineKey } = await connectedTeamEnvironment(ctx);
    const alice = await registerWorkspace(t, machineKey, await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id }), user._id, project._id);
    const profile = (await t.run(async (db) => db.db.get("cliProfiles", alice.profileId)))!;
    const root = profile.paths[0];
    const create = (worktree?: { parentPathId: string; branch: string; baseRef?: string; startFromOrigin?: boolean }, pathId = root.id) =>
      asUser.mutation(api.cli.threads.core.create, { profileId: alice.profileId, pathId, cliType: "claude-code", content: "hi", title: "Fix login", ...(worktree && { worktree }) });
    const worktreeOf = async (threadId: Id<"cliThreads">) => (await t.run(async (db) => db.db.get("cliThreads", threadId)))?.git?.worktree;

    // An empty Space (no repository yet) has nothing to fetch, whatever a workflow or agent seeded (CR round 2 #3).
    expect(await worktreeOf(await create())).toBeUndefined();
    expect(await worktreeOf(await create({ parentPathId: root.id, branch: "feat/seeded" }))).toBeUndefined();
    const remote = "https://github.com/acme/repo-1.git";
    await t.run(async (db) => db.db.patch("cliProfiles", alice.profileId, { paths: [{ ...root, gitRemoteUrl: remote }] }));
    // Any starter that names no worktree (MCP, `convoy threads create`, a recurrence) gets one, on a branch no other thread has.
    const first = await worktreeOf(await create());
    const second = await worktreeOf(await create());
    expect(first).toMatchObject({ parentPathId: root.id, startFromOrigin: true, status: "pending", branch: expect.stringMatching(/^feat\/fix-login-[a-z0-9]{5}$/) });
    expect(second?.branch).not.toBe(first?.branch);
    // Without a title, as `convoy threads create` sends, the prompt names the branch (CR round 3 #3).
    const untitled = await asUser.mutation(api.cli.threads.core.create, { profileId: alice.profileId, pathId: root.id, cliType: "claude-code", content: "Fix signup" });
    expect((await worktreeOf(untitled))?.branch).toMatch(/^feat\/fix-signup-[a-z0-9]{5}$/);
    // A named worktree starts from origin whatever the starter sent, and never from the local HEAD.
    const named = await worktreeOf(await create({ parentPathId: root.id, branch: "feat/x", baseRef: "HEAD", startFromOrigin: false }));
    expect(named).toMatchObject({ branch: "feat/x", startFromOrigin: true });
    expect(named).not.toHaveProperty("baseRef");

    // An existing worktree path, as a fork uses, passes; the folder holding several repositories is refused.
    await t.run(async (db) => db.db.patch("cliProfiles", alice.profileId, { paths: [
      { ...root, gitRemoteUrl: undefined },
      { id: "repo-a", path: `${root.path}/repo-1`, label: "repo-1", kind: "repo", parentPathId: root.id, gitRemoteUrl: remote },
      { id: "wt", path: `${root.path}-worktrees/feat-x`, label: "feat/x", kind: "worktree", parentPathId: "repo-a", branch: "feat/x", gitRemoteUrl: remote },
    ] }));
    await expect(create()).rejects.toThrow(errors.TEAM_THREAD_NEEDS_WORKTREE);
    expect(await worktreeOf(await create(undefined, "repo-a"))).toMatchObject({ parentPathId: "repo-a", startFromOrigin: true });
    expect(await worktreeOf(await create(undefined, "wt"))).toMatchObject({ status: "created", branch: "feat/x" });
  });

  // New case: the test above is about worktrees, and its sessions report no agents.
  test("a new thread names an agent its online Space offers; an unknown list, an offline Space and a personal machine take any (OS-3362)", async () => {
    const ctx = createTestContext();
    const { t, asUser, project, user, environmentId, machineKey } = await connectedTeamEnvironment(ctx);
    const alice = await registerWorkspace(t, machineKey, await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id }), user._id, project._id);
    const mine = await laptop(ctx, t, asUser, user._id, project._id);
    const report = (sessionId: Id<"cliSessions">, ...types: ("claude-code" | "codex")[]) =>
      t.run(async (db) => db.db.patch("cliSessions", sessionId, { availableClis: types.map((type) => ({ type, version: "2.0.0" })) }));
    const create = async (profileId: Id<"cliProfiles">, cliType: "github-copilot" | "codex") => {
      const profile = (await t.run(async (db) => db.db.get("cliProfiles", profileId)))!;
      return asUser.mutation(api.cli.threads.core.create, { profileId, pathId: profile.paths[0].id, cliType, content: "hi" });
    };

    await create(alice.profileId, "github-copilot");
    await report(alice.sessionId, "claude-code", "codex");
    await report(mine.sessionId, "claude-code");
    await create(alice.profileId, "codex");
    await create(mine.profileId, "github-copilot");
    await expect(create(alice.profileId, "github-copilot")).rejects.toThrow("Copilot isn't available on this team environment. Pick an agent it offers: Claude Code, Codex.");
    await t.run(async (db) => db.db.patch("cliSessions", alice.sessionId, { isOnline: false }));
    await create(alice.profileId, "github-copilot");
  });

  // No closer test: workflows/runs/lifecycle.test.ts has no team environment, and its shared-checkout test supplies the worktree.
  test("a workflow run started in a Space without a worktree gets one, shared by its lanes and new for each run (CR round 2 #2)", async () => {
    vi.useFakeTimers();
    try {
      const ctx = createTestContext();
      const { t, asUser, project, user, environmentId, machineKey } = await connectedTeamEnvironment(ctx);
      const alice = await registerWorkspace(t, machineKey, await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id }), user._id, project._id);
      const root = (await t.run(async (db) => db.db.get("cliProfiles", alice.profileId)))!.paths[0];
      await t.run(async (db) => {
        await db.db.patch("cliProfiles", alice.profileId, { paths: [{ ...root, gitRemoteUrl: "https://github.com/acme/repo-1.git" }] });
        await db.db.patch("cliSessions", alice.sessionId, { availableClis: [{ type: "claude-code", version: "2.0.0" }] });
      });
      const lane = (laneId: string) => ({ laneId, name: laneId, type: "single" as const, defaults: { cliType: "claude-code" as const, mode: "act" as const } });
      const step = (laneId: string) => ({ stepId: `step-${laneId}`, laneId, action: { type: "prompt" as const, content: { displayContent: "go" } } });
      const workflowId = await asUser.mutation(api.workflows.core.create, { projectId: project._id, name: "Ship it",
        definition: { lanes: [lane("a"), lane("b")], stages: [{ stageId: "s1", name: "Work", steps: [step("a"), step("b")] }] } });
      const laneBranches = async () => {
        const { runId } = await asUser.mutation(api.workflows.runs.core.start, { workflowId, profileId: alice.profileId, pathId: root.id });
        await t.finishAllScheduledFunctions(() => vi.runAllTimers());
        return t.run(async (db) => {
          const threads = await db.db.query("cliThreads").filter((q) => q.eq(q.field("workflowRunId"), runId)).collect();
          return threads.filter((thread) => thread.kind !== "group").map((thread) => thread.git?.worktree);
        });
      };
      const first = await laneBranches();
      expect(first).toHaveLength(2);
      expect(first[0]).toMatchObject({ branch: expect.stringMatching(/^feat\/ship-it-[a-z0-9]{5}$/), startFromOrigin: true, status: "pending" });
      expect(first[1]?.branch).toBe(first[0]?.branch);
      expect((await laneBranches())[0]?.branch).not.toBe(first[0]?.branch);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("team environments slice 4.5: automatic Guides run as the project's service account (OS-2921, OS-2922)", () => {
  const REMOTE = "git@github.com:acme/repo-1.git";
  const guideAction = { kind: "generate_pr_guide" as const, composer: { cliType: "claude-code" as const } };
  const prOpened = { kind: "pull_request.opened" as const, conditions: [] };

  /** linkedSpace's setup, with a Run as Project Guide Automation saved by the project admin. */
  async function projectRunSetup() {
    await stubGithubAppEnv();
    const linked = await connectedProject([]);
    const team = await connectedTeamEnvironment(linked.ctx, linked);
    const automationId = await team.asUser.mutation(api.automations.core.create, {
      projectId: team.project._id, name: "Guide PRs", trigger: prOpened, actions: [guideAction], runAs: "project",
    });
    const account = (await team.t.run(async (db) => db.db.query("users").withIndex("by_serviceProjectId", (q) => q.eq("serviceProjectId", team.project._id)).unique()))!;
    /** The machine sets up the account's Space and its worker registers with a clone of acme/repo-1. */
    const registerSpace = async (remote: string | null = REMOTE) => {
      const [request] = await team.t.query(api.cli.setupRequests.listPendingByKey, { apiKey: team.machineKey });
      const worker = await team.t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: team.machineKey, requestId: request._id });
      const workerKeyId = await keyIdOf(team.t, worker.key);
      const root = `/srv/convoy-projects/${request.profileKey}`;
      const session = await team.t.mutation(internal.cli.sessions.register, {
        // A worker's own per process, so a new Space's never matches the removed one's.
        instanceId: `project-space-${request._id}`, userId: account._id, apiKeyId: workerKeyId, projectId: team.project._id, profileKey: request.profileKey,
        paths: [{ path: root, ...(remote ? { gitRemoteUrl: remote } : {}) }],
      });
      return { ...session, request, worker, root };
    };
    /** Links one more of the installation's repositories, as Integrations settings does. */
    const link = async (id: number) => {
      linked.github.addRepository({ id });
      await team.t.run(async (db) => {
        const first = (await db.db.get("integrationRepositoryLinks", linked.repositoryLinkId))!;
        const repositoryId = await db.db.insert("integrationRepositories", { organizationId: team.org._id, provider: "github", host: "github.com", providerRepositoryId: id,
          owner: "acme", name: `repo-${id}`, isPrivate: true, htmlUrl: `https://github.com/acme/repo-${id}`, syncStatus: "synced" });
        await db.db.insert("integrationRepositoryLinks", { organizationId: first.organizationId, projectId: first.projectId, repositoryId, provider: "github",
          github: first.github, status: "active", generation: first.generation, connectedBy: first.connectedBy, connectedAt: first.connectedAt });
      });
    };
    const openPull = async (number: number) => {
      const now = Date.now();
      linked.github.state.pulls.get(1)!.push(fakePullRequest(number, { createdAt: now, updatedAt: now }));
      await signedWebhook(team.t, "pull_request", { action: "opened", installation: { id: 77 }, repository: { id: 1 }, pull_request: { number } });
      await drain(team.t, 20_000);
    };
    const runs = () => team.t.run((db) => db.db.query("automationRuns").withIndex("by_automationId", (q) => q.eq("automationId", automationId)).collect());
    const grants = () => team.t.run((db) => db.db.query("projectGrants").withIndex("by_automationId", (q) => q.eq("automationId", automationId)).collect());
    return { ...team, ctx: linked.ctx, github: linked.github, repositoryLinkId: linked.repositoryLinkId, automationId, account, registerSpace, openPull, runs, grants, link };
  }

  /** The worker claims the thread and starts its turn; the agent's credential is the turn's context. */
  async function startTurn(t: T, space: { sessionId: Id<"cliSessions">; worker: { key: string } }, threadId: Id<"cliThreads">) {
    const userMessageIds = await t.run(async (db) => (await db.db.query("cliMessages").withIndex("by_thread_and_createdAt", (q) => q.eq("threadId", threadId)).collect()).filter((m) => m.role === "user").map((m) => m._id));
    const claimed = await t.mutation(api.cli.threads.runControl.claimThread, { threadId, sessionId: space.sessionId, leaseMs: 60_000, apiKey: space.worker.key });
    if (!claimed) return null;
    const started = await t.mutation(api.cli.messages.startRunResponse, { threadId, sessionId: space.sessionId, userMessageIds, apiKey: space.worker.key });
    return { ...started, userMessageIds, credential: `sk_agent_${started.threadContext}` };
  }

  test("with no member online, a pull request opened during setup is queued, then Guided in the project's Space as the project: one repository read, only its own Guide submitted, and a pause stops it all", { timeout: 60_000 }, async () => {
    vi.useFakeTimers();
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const { t, asUser, project, environmentId, account, registerSpace, openPull, runs, grants, github, user, machineKey, ctx } = await projectRunSetup();
      // The account: no email, no token, no membership, and the project keeps the environment it picked.
      expect(account).toMatchObject({ name: "Workspace", email: "", serviceProjectId: project._id });
      expect(account.tokenIdentifier).toBeUndefined();
      expect(await t.run(async (db) => hasProjectAccess(db, account._id, project._id, ProjectPermission.PROJECT_VIEW))).toBe(false);
      expect((await t.run((db) => db.db.get("projects", project._id)))?.serviceEnvironmentId).toBe(environmentId);
      expect((await grants()).map(({ integration, resource, action }) => `${integration}/${resource}/${action}`).sort()).toEqual(["convoy/pull_request_guide/submit", "github/repository/read"]);
      expect(await asUser.query(api.automations.core.projectWorkspace, { projectId: project._id })).toEqual({ environmentName: "Build box", state: "setting_up" });

      // The machine sees the project's identity, never a member's.
      const [pending] = await t.query(api.cli.setupRequests.listPendingByKey, { apiKey: machineKey });
      expect(pending.executionIdentity).toEqual({ kind: "project", projectId: project._id, userId: account._id });

      await openPull(3);
      expect(await runs()).toEqual([expect.objectContaining({ outcome: "queued", actingUserId: account._id })]);
      expect(await t.run((db) => db.db.query("cliThreads").collect())).toHaveLength(0);

      const space = await registerSpace();
      expect(space.worker.executionIdentity).toEqual({ kind: "project", projectId: project._id, userId: account._id });
      await drain(t, 20_000);
      expect(await asUser.query(api.automations.core.projectWorkspace, { projectId: project._id })).toEqual({ environmentName: "Build box", state: "ready" });
      const [thread] = await t.run((db) => db.db.query("cliThreads").collect());
      expect(thread).toMatchObject({ userId: account._id, profileId: space.profileId, pullRequestGuide: expect.anything(), isBackground: true });
      expect(await runs()).toEqual([expect.objectContaining({ outcome: "ran", threadId: thread._id, actingUserId: account._id })]);
      const [guide] = await t.run((db) => db.db.query("integrationPullRequestGuides").collect());
      expect(guide).toMatchObject({ threadId: thread._id, requesterId: account._id, status: "writing" });
      // No member's inbox hears about it, and no member can pick its profile.
      expect((await t.query(api.cli.profiles.listByProject, { projectId: project._id, apiKey: (await asUser.mutation(api.apiKeys.core.create, { name: "Laptop" })).key })).map((p) => p._id)).not.toContain(space.profileId);

      const run = (await startTurn(t, space, thread._id))!;
      const ask = (name: string) => t.action(api.integrations.github.credentials.mintForRun, { apiKey: run.credential, owner: "acme", name });
      // A project run never pushes, though a member's run does (OS-2688).
      expect(await ask("repo-1")).toStrictEqual({ token: expect.stringMatching(/^installation-77-/), expiresAt: expect.any(Number), readOnlyReason: githubErrors.PUSH_PROJECT_RUN });
      // Read only, whatever a grant says: a push fails at GitHub.
      expect(JSON.parse(String(github.fetchMock.mock.lastCall?.[1]?.body))).toEqual({ repository_ids: [1], permissions: { contents: "read", metadata: "read" } });
      // Nothing outside its grants: tasks, comments, other functions, the MCP endpoint.
      expect(await t.query(api.tasks.core.listByProject, { projectId: project._id, apiKey: run.credential })).toEqual([]);
      const task = (await ctx.task(project._id, user._id))._id;
      await expect(t.mutation(api.tasks.comments.create, { taskId: task, content: "x", apiKey: run.credential })).rejects.toThrow("Not authenticated");
      await expect(t.query(api.integrations.github.guides.readForRun, { threadId: thread._id, apiKey: run.credential })).rejects.toThrow("Not authenticated");
      const mcp = await t.fetch("/api/mcp", { method: "POST", headers: { Authorization: `Bearer ${run.credential}`, "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
      expect(mcp.status).toBe(401);
      // No member's account opens a PR for it (OS-2689).
      await expect(t.action(api.integrations.github.pullRequestCreation.create, { threadId: thread._id, owner: "acme", name: "repo-1", head: "topic", title: "Fix", apiKey: run.credential }))
        .rejects.toThrow(githubErrors.CREATE_PR_PROJECT_RUN);

      // Pausing revokes: the next token, the next submit and the next run start are refused.
      await asUser.mutation(api.automations.core.setPaused, { automationId: thread.automationId!, paused: true });
      expect(await grants()).toEqual([]);
      expect(await ask("repo-1")).toBeNull();
      await expect(t.action(api.integrations.github.guides.submit, { threadId: thread._id, failure: "late", apiKey: run.credential })).rejects.toThrow("This automation's permissions were revoked");
      await expect(t.mutation(api.cli.messages.startRunResponse, { threadId: thread._id, sessionId: space.sessionId, userMessageIds: run.userMessageIds, apiKey: space.worker.key })).rejects.toThrow("This automation's permissions were revoked");

      // Resumed, the Guide's own submit works; a member's key never reaches the account's thread.
      await asUser.mutation(api.automations.core.setPaused, { automationId: thread.automationId!, paused: false });
      expect(await t.action(api.integrations.github.guides.submit, { threadId: thread._id, failure: "No diff to explain", apiKey: run.credential })).toEqual({ status: "accepted", guideId: guide._id });
      expect((await t.run((db) => db.db.get("integrationPullRequestGuides", guide._id)))?.status).toBe("failed");
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  test("a revoked grant blocks queued work: the claim holds the thread and fails its Guide with why", { timeout: 60_000 }, async () => {
    vi.useFakeTimers();
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const { t, asUser, automationId, registerSpace, openPull } = await projectRunSetup();
      const space = await registerSpace();
      await openPull(5);
      const [thread] = await t.run((db) => db.db.query("cliThreads").collect());
      await asUser.mutation(api.automations.core.remove, { automationId });
      expect(await startTurn(t, space, thread._id)).toBeNull();
      expect((await t.run((db) => db.db.get("cliThreads", thread._id)))?.queueHeldAt).toEqual(expect.any(Number));
      const [guide] = await t.run((db) => db.db.query("integrationPullRequestGuides").collect());
      expect(guide).toMatchObject({ status: "failed", failureReason: "This automation's permissions were revoked" });
      expect(await t.run((db) => db.db.query("projectGrants").collect())).toEqual([]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  test("only a project admin saves a project run, only for Guides, only with a connected environment, and the grants follow every change", async () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
    await stubGithubAppEnv();
    const linked = await connectedProject([]);
    const team = await connectedTeamEnvironment(linked.ctx, linked);
    const { t, asUser, project, bob, environmentId } = team;
    const create = (as: AsUser, actions: unknown[]) =>
      as.mutation(api.automations.core.create, { projectId: project._id, name: "Guides", trigger: prOpened, actions: actions as never, runAs: "project" });
    await expect(create(bob.asUser, [guideAction])).rejects.toThrow("Only a workspace admin can run an automation as the workspace");
    const profile = await linked.ctx.cliProfile(team.user._id, project._id, { paths: [buildPathEntry({ gitRemoteUrl: REMOTE })] });
    const memberComposer = { prompt: { displayContent: "Review" }, profileId: profile._id, pathId: profile.paths[0].id, cliType: "claude-code" as const, workspace: "worktree" as const };
    await expect(create(asUser, [{ kind: "start_thread", composer: memberComposer, background: true }])).rejects.toThrow("Run as Workspace runs only the Generate a PR Guide action");
    await expect(create(asUser, [{ kind: "generate_pr_guide", composer: memberComposer }])).rejects.toThrow("A workspace run uses the automation space");
    await t.run(async (db) => db.db.patch("environments", environmentId, { connectedProjectIds: [] }));
    await expect(create(asUser, [guideAction])).rejects.toThrow("Run as Workspace needs a team environment connected to this workspace");
    await t.run(async (db) => db.db.patch("environments", environmentId, { connectedProjectIds: [project._id] }));

    const automationId = await create(asUser, [guideAction]);
    const grants = () => t.run((db) => db.db.query("projectGrants").withIndex("by_automationId", (q) => q.eq("automationId", automationId)).collect());
    expect(await grants()).toHaveLength(2);
    // A second project run reuses the account and its Space.
    await create(asUser, [guideAction]);
    expect(await t.run(async (db) => (await db.db.query("users").withIndex("by_serviceProjectId", (q) => q.eq("serviceProjectId", project._id)).collect()).length)).toBe(1);
    expect(await t.run(async (db) => (await db.db.query("setupRequests").collect()).filter((request) => request.executionKind === "project").length)).toBe(1);
    // A member who saved it can't change, pause, resume or delete it; Bob saving a member rule elsewhere is unaffected.
    await t.run(async (db) => db.db.patch("automations", automationId, { actingUserId: bob.user._id }));
    await expect(bob.asUser.mutation(api.automations.core.setPaused, { automationId, paused: true })).rejects.toThrow("Only a workspace admin");
    await expect(bob.asUser.mutation(api.automations.core.update, { automationId, name: "Mine" })).rejects.toThrow("Only a workspace admin");
    // Switching to Me drops the grants; switching back needs the runtime-only composer again.
    await asUser.mutation(api.automations.core.update, { automationId, runAs: "member", actions: [{ kind: "generate_pr_guide", composer: memberComposer }] });
    expect(await grants()).toEqual([]);
    await asUser.mutation(api.automations.core.update, { automationId, runAs: "project", actions: [guideAction] });
    expect(await grants()).toHaveLength(2);
    await asUser.mutation(api.automations.core.remove, { automationId });
    expect(await grants()).toEqual([]);
  });

  // Review round 1 (CR OS-2921): the replay, revocation and recovery edges.
  test("a queued event replays only as the project: a switch to Me drops it, a failed setup turns it into a skip, and a full page dispatches again", { timeout: 60_000 }, async () => {
    vi.useFakeTimers();
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const { t, asUser, project, automationId, registerSpace, openPull, runs, machineKey, ctx, user } = await projectRunSetup();
      await openPull(3);
      const [queued] = await runs();
      expect(queued.outcome).toBe("queued");
      // A compact event: the review threads are read again when it runs (CR #5).
      expect(queued.queued?.subject).not.toHaveProperty("reviewThreads");
      // Switched to Me while the Space set up: the event never runs as a member (CR #2).
      const profile = await ctx.cliProfile(user._id, project._id, { paths: [buildPathEntry({ gitRemoteUrl: REMOTE })] });
      const memberComposer = { prompt: { displayContent: "" }, profileId: profile._id, pathId: profile.paths[0].id, cliType: "claude-code" as const, workspace: "worktree" as const };
      await asUser.mutation(api.automations.core.update, { automationId, runAs: "member", actions: [{ kind: "generate_pr_guide", composer: memberComposer }] });
      await registerSpace();
      await drain(t, 20_000);
      expect(await t.run((db) => db.db.query("cliThreads").collect())).toEqual([]);
      expect(await runs()).toEqual([expect.objectContaining({ outcome: "skipped", reason: "unavailable", missing: "grant" })]);

      // A failed setup turns what waited into skips that say why (CR #3).
      await asUser.mutation(api.automations.core.update, { automationId, runAs: "project", actions: [guideAction] });
      await t.run(async (db) => {
        for (const row of await db.db.query("cliProfiles").collect()) if (row.userId !== user._id) await db.db.patch("cliProfiles", row._id, { isDeleted: true });
      });
      await asUser.mutation(api.automations.core.retryProjectWorkspace, { projectId: project._id });
      await openPull(4);
      const [request] = await t.query(api.cli.setupRequests.listPendingByKey, { apiKey: machineKey });
      expect(request).toBeDefined();
      await t.mutation(api.cli.setupRequests.failByKey, { apiKey: machineKey, requestId: request._id, error: "clone failed" });
      await drain(t, 1_000);
      expect((await runs()).find((row) => row.aboutLabel.includes("#4"))).toMatchObject({ outcome: "skipped", reason: "unavailable", missing: "workspace", error: "clone failed" });
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  test("a queued run survives the 100-run history, and a dispatch of more than a page schedules the rest", { timeout: 60_000 }, async () => {
    vi.useFakeTimers();
    try {
      const { t, project, automationId, openPull, runs } = await projectRunSetup();
      await openPull(3);
      const [real] = await runs();
      const { about, queued } = real;
      await t.run(async (db) => db.db.delete("automationRuns", real._id));
      await t.run(async (db) => {
        await db.db.insert("automationRuns", { automationId, projectId: project._id, about, aboutLabel: "first", outcome: "queued", queued: queued as never });
        for (let index = 0; index < 99; index++) await db.db.insert("automationRuns", { automationId, projectId: project._id, about, aboutLabel: `r${index}`, outcome: "skipped", reason: "failed" });
        await db.db.patch("automations", automationId, { runCount: 100 });
      });
      await t.run(async (db) => insertAutomationRun(db, { automationId, projectId: project._id, about, aboutLabel: "new", outcome: "skipped", reason: "failed" }, 100));
      const rows = await t.run((db) => db.db.query("automationRuns").withIndex("by_automationId", (q) => q.eq("automationId", automationId)).collect());
      expect(rows.map((row) => row.aboutLabel)).toContain("first");
      expect(rows).toHaveLength(100);

      await t.run(async (db) => {
        for (let index = 0; index < 250; index++) await db.db.insert("automationRuns", { automationId, projectId: project._id, about, aboutLabel: `q${index}`, outcome: "queued", queued: queued as never });
        await db.db.patch("automations", automationId, { paused: true });
      });
      await t.mutation(internal.automations.runs.dispatchQueued, { projectId: project._id });
      await drain(t, 5_000);
      const left = await t.run((db) => db.db.query("automationRuns").withIndex("by_projectId_and_outcome", (q) => q.eq("projectId", project._id).eq("outcome", "queued")).collect());
      expect(left).toEqual([]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  test("a multi-repository Space queues events until its repositories are reported, then Guides in the pull request's own clone", { timeout: 60_000 }, async () => {
    vi.useFakeTimers();
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const { t, registerSpace, openPull, runs, link } = await projectRunSetup();
      await link(2);
      const space = await registerSpace(null);
      await drain(t, 5_000);
      await openPull(3);
      expect(await runs()).toEqual([expect.objectContaining({ outcome: "queued" })]);
      await t.mutation(api.cli.profiles.syncRepos, { profileId: space.profileId, sessionId: space.sessionId, path: space.root, apiKey: space.worker.key, repos: [
        { path: `${space.root}/repo-1`, relativePath: "repo-1", gitRemoteUrl: REMOTE },
        { path: `${space.root}/repo-2`, relativePath: "repo-2", gitRemoteUrl: "git@github.com:acme/repo-2.git" },
      ] });
      await drain(t, 20_000);
      const [thread] = await t.run((db) => db.db.query("cliThreads").collect());
      expect(thread?.git?.worktree?.parentPath).toBe(`${space.root}/repo-1`);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  test("revocation reaches the worktree report and an unlinked repository; a run-limit pause keeps started Guides going; setup scripts need no approval", { timeout: 60_000 }, async () => {
    vi.useFakeTimers();
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const { t, asUser, project, user, automationId, registerSpace, openPull, link, repositoryLinkId, bob } = await projectRunSetup();
      await t.run(async (db) => db.db.insert("projectWorktreeSetups", { projectId: project._id, repoKey: "acme/repo-1", script: "npm ci", revision: 1, createdBy: user._id, updatedBy: user._id, createdAt: 1, updatedAt: 1 }));
      const space = await registerSpace();
      // The admin who saved it leaves: the project's run goes on (OS-2922).
      await t.run(async (db) => {
        const membership = await db.db.query("projectMembers").withIndex("by_project_and_user", (q) => q.eq("projectId", project._id).eq("userId", user._id)).first();
        await db.db.delete("projectMembers", membership!._id);
      });
      await openPull(3);
      const [thread] = await t.run((db) => db.db.query("cliThreads").collect());
      // A member's key reaches neither the account's thread nor its profile.
      const bobsKey = (await bob.asUser.mutation(api.apiKeys.core.create, { name: "Laptop" })).key;
      await expect(t.mutation(api.cli.threads.runControl.claimThread, { threadId: thread._id, sessionId: space.sessionId, leaseMs: 60_000, apiKey: bobsKey })).rejects.toThrow();
      const run = (await startTurn(t, space, thread._id))!;
      // On a team environment the repository's setup script runs without a member's approval.
      expect(run.worktreeSetup).toMatchObject({ status: "approved", script: "npm ci" });
      await link(2);
      const ask = (name: string) => t.action(api.integrations.github.credentials.mintForRun, { apiKey: run.credential, owner: "acme", name });
      expect(await ask("repo-2")).toBeNull();

      // The run limit pauses it: started Guides keep their grants (CR #12).
      await t.run(async (db) => patchAutomation(db, automationId, { paused: true, pauseReason: "run_limit" }));
      expect(await ask("repo-1")).not.toBeNull();
      // A pause by hand stops the worktree report too (CR #7).
      await t.run(async (db) => patchAutomation(db, automationId, { paused: false, pauseReason: undefined }));
      await asUser.mutation(api.automations.core.setPaused, { automationId, paused: true }).catch(() => undefined);
      await t.run(async (db) => patchAutomation(db, automationId, { paused: true }));
      await expect(t.mutation(api.cli.worktrees.resolveCreated, { threadId: thread._id, sessionId: space.sessionId, path: "/srv/w", branch: "b", apiKey: space.worker.key })).rejects.toThrow("This automation's permissions were revoked");

      // Unlinking the pull request's repository revokes too (CR #6).
      await t.run(async (db) => patchAutomation(db, automationId, { paused: false }));
      expect(await ask("repo-1")).not.toBeNull();
      await t.run(async (db) => db.db.patch("integrationRepositoryLinks", repositoryLinkId, { status: "disconnected" } as never));
      expect(await ask("repo-1")).toBeNull();
      await expect(t.mutation(api.cli.worktrees.resolveCreated, { threadId: thread._id, sessionId: space.sessionId, path: "/srv/w", branch: "b", apiKey: space.worker.key })).rejects.toThrow("This automation's permissions were revoked");
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  test("a removed project Space comes back with Retry; only admins retry, and only they read the setup error", { timeout: 60_000 }, async () => {
    vi.useFakeTimers();
    try {
      const { t, asUser, project, bob, registerSpace, machineKey } = await projectRunSetup();
      const [request] = await t.query(api.cli.setupRequests.listPendingByKey, { apiKey: machineKey });
      await t.mutation(api.cli.setupRequests.failByKey, { apiKey: machineKey, requestId: request._id, error: "clone failed" });
      expect(await bob.asUser.query(api.automations.core.projectWorkspace, { projectId: project._id })).toEqual({ environmentName: "Build box", state: "failed" });
      expect(await asUser.query(api.automations.core.projectWorkspace, { projectId: project._id })).toEqual({ environmentName: "Build box", state: "failed", error: "clone failed" });
      await expect(bob.asUser.mutation(api.automations.core.retryProjectWorkspace, { projectId: project._id })).rejects.toThrow("Only a workspace admin");
      await asUser.mutation(api.automations.core.retryProjectWorkspace, { projectId: project._id });
      const space = await registerSpace();
      // Removed from Workspaces: Retry sets it up again with no edit to the rule.
      await t.run(async (db) => db.db.patch("cliProfiles", space.profileId, { isDeleted: true }));
      expect(await asUser.query(api.automations.core.projectWorkspace, { projectId: project._id })).toBeNull();
      await asUser.mutation(api.automations.core.retryProjectWorkspace, { projectId: project._id });
      expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey: machineKey })).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  // Review round 2 (CR OS-2921): archive, a submit across Space removal, history, and the queue's edges.
  test("archiving revokes a run-limited project run, and a submit whose Space was removed during its GitHub read writes nothing (CR round 2 #1, #2)", { timeout: 60_000 }, async () => {
    vi.useFakeTimers();
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const { t, asUser, project, environmentId, account, automationId, registerSpace, openPull, grants } = await projectRunSetup();
      const space = await registerSpace();
      await openPull(3);
      const [thread] = await t.run((db) => db.db.query("cliThreads").collect());
      const run = (await startTurn(t, space, thread._id))!;
      const ask = () => t.action(api.integrations.github.credentials.mintForRun, { apiKey: run.credential, owner: "acme", name: "repo-1" });
      await t.run(async (db) => patchAutomation(db, automationId, { paused: true, pauseReason: "run_limit" }));
      expect(await ask()).not.toBeNull();
      await asUser.mutation(api.projects.core.setArchived, { id: project._id, isArchived: true });
      expect(await grants()).toEqual([]);
      expect(await ask()).toBeNull();

      await asUser.mutation(api.projects.core.setArchived, { id: project._id, isArchived: false });
      await asUser.mutation(api.automations.core.setPaused, { automationId, paused: false });
      const context = await t.query(internal.integrations.github.guides.getSubmitContext, { threadId: thread._id, apiKey: run.credential });
      await asUser.mutation(api.cli.environments.removeSpace, { environmentId, projectId: project._id, userId: account._id });
      await expect(t.mutation(internal.integrations.github.guides.complete, {
        guideId: context.guideId, threadId: thread._id, repositoryLinkId: context.repositoryLinkId, generation: context.generation, steps: [], apiKey: run.credential,
      })).rejects.toThrow();
      expect((await t.run((db) => db.db.get("integrationPullRequestGuides", context.guideId)))?.status).not.toBe("ready");
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  test("a run fanned out as Project stays one after a switch to Me, credited to no one; only admins read a setup error in the history (CR round 2 #3, #4, #11)", { timeout: 60_000 }, async () => {
    vi.useFakeTimers();
    try {
      const { t, asUser, bob, project, automationId, user, ctx, machineKey, openPull, runs, repositoryLinkId } = await projectRunSetup();
      await openPull(3);
      const [queued] = await runs();
      const profile = await ctx.cliProfile(user._id, project._id, { paths: [buildPathEntry({ gitRemoteUrl: REMOTE })] });
      const memberComposer = { prompt: { displayContent: "" }, profileId: profile._id, pathId: profile.paths[0].id, cliType: "claude-code" as const, workspace: "worktree" as const };
      await t.mutation(internal.automations.fanout.fanOut, { triggerKind: "pull_request.opened", pullRequestId: (queued.queued!.subject as { id: Id<"integrationPullRequests"> }).id, eventId: queued.queued!.eventId, linkId: repositoryLinkId });
      await asUser.mutation(api.automations.core.update, { automationId, runAs: "member", actions: [{ kind: "generate_pr_guide", composer: memberComposer }] });
      await drain(t, 5_000);
      expect(await t.run((db) => db.db.query("cliThreads").collect())).toEqual([]);
      const dropped = (await runs()).find((row) => row.missing === "grant");
      expect(dropped).toMatchObject({ outcome: "skipped", reason: "unavailable" });
      expect(dropped?.actingUserId).toBeUndefined();

      await asUser.mutation(api.automations.core.update, { automationId, runAs: "project", actions: [guideAction] });
      const [request] = await t.query(api.cli.setupRequests.listPendingByKey, { apiKey: machineKey });
      await t.mutation(api.cli.setupRequests.failByKey, { apiKey: machineKey, requestId: request._id, error: "clone failed in /srv/convoy-projects" });
      await drain(t, 1_000);
      await openPull(4);
      const history = (as: AsUser) => as.query(api.automations.core.runs, { automationId, paginationOpts: { numItems: 20, cursor: null } });
      const errors = (page: { page: { missing?: string; error?: string }[] }) => page.page.filter((row) => row.missing === "workspace").map((row) => row.error);
      expect(errors(await history(asUser))).toEqual(["clone failed in /srv/convoy-projects", "clone failed in /srv/convoy-projects"]);
      expect(errors(await history(bob.asUser))).toEqual([undefined, undefined]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  test("removing the Space skips what waited for it, a late failure skips only what queued before it, and an empty report ends the wait (CR round 2 #5, #6, #7)", { timeout: 60_000 }, async () => {
    vi.useFakeTimers();
    try {
      const { t, asUser, project, environmentId, account, openPull, runs, registerSpace } = await projectRunSetup();
      await openPull(3);
      await asUser.mutation(api.cli.environments.removeSpace, { environmentId, projectId: project._id, userId: account._id });
      await drain(t, 1_000);
      expect(await runs()).toEqual([expect.objectContaining({ outcome: "skipped", reason: "unavailable", missing: "workspace" })]);

      const failedAt = Date.now();
      vi.advanceTimersByTime(1_000);
      await asUser.mutation(api.automations.core.retryProjectWorkspace, { projectId: project._id });
      await openPull(4);
      await t.mutation(internal.automations.runs.skipQueued, { projectId: project._id, error: "the earlier attempt", before: failedAt });
      expect((await runs()).find((row) => row.aboutLabel.includes("#4"))).toMatchObject({ outcome: "queued" });

      // A Space whose folder holds no clone reports so: the event waits no longer.
      const space = await registerSpace(null);
      await drain(t, 5_000);
      expect((await runs()).find((row) => row.aboutLabel.includes("#4"))).toMatchObject({ outcome: "queued" });
      await t.mutation(api.cli.profiles.syncRepos, { profileId: space.profileId, sessionId: space.sessionId, path: space.root, apiKey: space.worker.key, repos: [] });
      await drain(t, 5_000);
      expect((await runs()).find((row) => row.aboutLabel.includes("#4"))).toMatchObject({ outcome: "skipped", reason: "unavailable", missing: "checkout" });
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  // Review round 3 (CR OS-2921): removal's reach, a replacement Space, unclaimed Guides, reconnects and the summary.
  test("only a removal of the project's own Space skips its queue, and a replacement Space never replays what came before it (CR round 3 #1, #2)", { timeout: 60_000 }, async () => {
    vi.useFakeTimers();
    try {
      const { t, asUser, project, environmentId, account, openPull, runs, registerSpace } = await projectRunSetup();
      await openPull(3);
      const other = await t.run(async (db) => {
        const { _id: _, _creationTime: __, apiKeyId: ___, ...rest } = (await db.db.get("environments", environmentId))!;
        return db.db.insert("environments", { ...rest, name: "Other box" } as never);
      });
      await asUser.mutation(api.cli.environments.removeSpace, { environmentId: other, projectId: project._id, userId: account._id });
      await drain(t, 1_000);
      expect(await runs()).toEqual([expect.objectContaining({ outcome: "queued" })]);

      // Removed, set up again and registered before the removal's skip ran: the old event is skipped, not run.
      await asUser.mutation(api.cli.environments.removeSpace, { environmentId, projectId: project._id, userId: account._id });
      await asUser.mutation(api.automations.core.retryProjectWorkspace, { projectId: project._id });
      await registerSpace();
      await t.mutation(internal.automations.runs.dispatchQueued, { projectId: project._id });
      await drain(t, 20_000);
      expect(await t.run((db) => db.db.query("cliThreads").collect())).toEqual([]);
      expect(await runs()).toEqual([expect.objectContaining({ outcome: "skipped", reason: "unavailable", missing: "workspace" })]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  test("removing the Space fails its unclaimed Guide; a reported Space stays reported across a reconnect; a late skip leaves a newer last run (CR round 3 #3, #4, #5)", { timeout: 60_000 }, async () => {
    vi.useFakeTimers();
    try {
      const { t, asUser, project, environmentId, account, automationId, openPull, runs, registerSpace } = await projectRunSetup();
      let space = await registerSpace();
      await openPull(3);
      const [guide] = await t.run((db) => db.db.query("integrationPullRequestGuides").collect());
      expect(guide.status).toBe("writing");
      await asUser.mutation(api.cli.environments.removeSpace, { environmentId, projectId: project._id, userId: account._id });
      await runScheduled(t);
      expect((await t.run((db) => db.db.get("integrationPullRequestGuides", guide._id)))).toMatchObject({ status: "failed", failureReason: "Space removed by an admin" });

      await asUser.mutation(api.automations.core.retryProjectWorkspace, { projectId: project._id });
      space = await registerSpace(null);
      await t.mutation(api.cli.profiles.syncRepos, { profileId: space.profileId, sessionId: space.sessionId, path: space.root, apiKey: space.worker.key, repos: [] });
      await drain(t, 5_000);
      await t.run(async (db) => db.db.patch("cliSessions", space.sessionId, { isOnline: false }));
      await openPull(4);
      expect((await runs()).find((row) => row.aboutLabel.includes("#4"))).toMatchObject({ outcome: "skipped", missing: "checkout" });

      // Two waiting events either side of a late failure's cutoff: the newer stays the last run.
      await t.run(async (db) => {
        for (const row of await db.db.query("cliProfiles").collect()) if (row.userId === account._id) await db.db.patch("cliProfiles", row._id, { isDeleted: true });
      });
      await asUser.mutation(api.automations.core.retryProjectWorkspace, { projectId: project._id });
      await openPull(5);
      const cutoff = Date.now() + 1;
      vi.advanceTimersByTime(1_000);
      await openPull(6);
      await t.mutation(internal.automations.runs.skipQueued, { projectId: project._id, error: "clone failed", before: cutoff });
      expect((await runs()).find((row) => row.aboutLabel.includes("#5"))).toMatchObject({ outcome: "skipped" });
      expect((await runs()).find((row) => row.aboutLabel.includes("#6"))).toMatchObject({ outcome: "queued" });
      expect((await t.run((db) => db.db.get("automations", automationId)))?.lastRun?.outcome).toBe("queued");
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  // Closest are the removal tests above; they remove the one Space, so the environment stays connected (OS-2691).
  test("disconnecting the project skips queued events, fails its unclaimed Guide and leaves no service request to start; a reconnect replays nothing", { timeout: 60_000 }, async () => {
    vi.useFakeTimers();
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const { t, asUser, project, environmentId, machineKey, openPull, runs, registerSpace } = await projectRunSetup();
      const target = { environmentId, projectId: project._id };
      const pull = async (number: number) => (await runs()).find((row) => row.aboutLabel.includes(`#${number}`));
      await openPull(3);
      const [stale] = await t.query(api.cli.setupRequests.listPendingByKey, { apiKey: machineKey });
      await asUser.mutation(api.cli.environments.disconnectProject, target);
      await drain(t, 1_000);
      expect(await pull(3)).toMatchObject({ outcome: "skipped", reason: "unavailable", missing: "workspace" });
      expect(await t.query(api.cli.setupRequests.listPendingByKey, { apiKey: machineKey })).toEqual([]);
      await expect(t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: machineKey, requestId: stale._id })).rejects.toThrow(errors.SETUP_REQUEST_NOT_FOUND);
      await openPull(4);
      expect(await pull(4)).toMatchObject({ outcome: "skipped", missing: "workspace" });
      await expect(asUser.mutation(api.automations.core.retryProjectWorkspace, { projectId: project._id })).rejects.toThrow("Run as Workspace needs a team environment");

      const reconnect = async () => {
        await asUser.mutation(api.cli.environments.connectProject, target);
        await asUser.mutation(api.automations.core.retryProjectWorkspace, { projectId: project._id });
      };
      // Queued for a Space that registers, then disconnected and set up again before the event's run started (CR round 1 #1).
      await reconnect();
      await openPull(6);
      expect(await pull(6)).toMatchObject({ outcome: "queued" });
      await registerSpace();
      await t.mutation(internal.automations.runs.dispatchQueued, { projectId: project._id });
      expect(await pull(6)).toBeUndefined();
      await asUser.mutation(api.cli.environments.disconnectProject, target);
      // The disconnect's own job, ahead of the event's run.
      await t.mutation(internal.cli.profiles.endEnvironmentProfiles, { environmentId, projectIds: [project._id], before: Date.now() + 1_000, reason: STREAM_ENVIRONMENT_DELETED_REASON });
      vi.setSystemTime(Date.now() + 1_000);
      await reconnect();
      const space = await registerSpace();
      await drain(t, 20_000);
      expect(await t.run((db) => db.db.query("cliThreads").collect())).toEqual([]);
      expect(await pull(6)).toMatchObject({ outcome: "skipped", reason: "unavailable", missing: "workspace" });
      await openPull(5);
      const [guide] = await t.run((db) => db.db.query("integrationPullRequestGuides").collect());
      expect(guide.status).toBe("writing");
      // Another Guide's agent waits for an answer: no worker can resume it, so it fails too (CR round 2 #2).
      await openPull(7);
      const parked = (await t.run((db) => db.db.query("integrationPullRequestGuides").collect())).find((row) => row.number === 7)!;
      const run = (await startTurn(t, space, parked.threadId))!;
      await t.mutation(api.cli.interactionRequests.create, { threadId: parked.threadId, messageId: run.assistantMessageId, sessionId: space.sessionId, apiKey: space.worker.key,
        requestId: "q1", kind: "question", payloadJson: JSON.stringify({ question: "Which base?" }), expiresAt: Date.now() + 600_000 });
      await asUser.mutation(api.cli.environments.disconnectProject, target);
      await drain(t, 2_000);
      for (const { _id } of [guide, parked]) {
        expect(await t.run((db) => db.db.get("integrationPullRequestGuides", _id))).toMatchObject({ status: "failed", failureReason: STREAM_ENVIRONMENT_DELETED_REASON });
      }
      expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: space.worker.key, bridge: true })).toBeNull();
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  test("one rule queues at most 100 events; once they settle the history trims to 100 and keeps the new run; deleting the rule leaves no row (CR round 2 #8, #9)", { timeout: 60_000 }, async () => {
    vi.useFakeTimers();
    try {
      const { t, asUser, project, automationId, openPull, runs } = await projectRunSetup();
      await openPull(3);
      const [first] = await runs();
      const { about, queued } = first;
      await t.run(async (db) => {
        for (let index = 0; index < 100; index++) await db.db.insert("automationRuns", { automationId, projectId: project._id, about, aboutLabel: `r${index}`, outcome: "skipped", reason: "failed" });
        for (let index = 0; index < 99; index++) await db.db.insert("automationRuns", { automationId, projectId: project._id, about, aboutLabel: `q${index}`, outcome: "queued", queued: queued as never });
        await db.db.patch("automations", automationId, { runCount: 200 });
      });
      await openPull(4);
      expect((await runs()).find((row) => row.aboutLabel.includes("#4"))).toMatchObject({ outcome: "skipped", reason: "unavailable", missing: "workspace" });
      expect((await runs()).filter((row) => row.outcome === "queued")).toHaveLength(100);

      await t.mutation(internal.automations.runs.skipQueued, { projectId: project._id, error: "clone failed" });
      await drain(t, 1_000);
      await t.run(async (db) => insertAutomationRun(db, { automationId, projectId: project._id, about, aboutLabel: "new", outcome: "skipped", reason: "failed" }, (await db.db.get("automations", automationId))!.runCount!));
      const rows = await runs();
      expect(rows).toHaveLength(100);
      expect(rows.map((row) => row.aboutLabel)).toContain("new");

      await t.run(async (db) => {
        for (let index = 0; index < 100; index++) await db.db.insert("automationRuns", { automationId, projectId: project._id, about, aboutLabel: `p${index}`, outcome: "queued", queued: queued as never });
      });
      await asUser.mutation(api.automations.core.remove, { automationId });
      await drain(t, 1_000);
      expect(await runs()).toEqual([]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });
});

// Closest are slice 2's tests; their fixture allows one project, and these need two or all on one machine.
describe("team environments slice 7: several projects on one machine (OS-2690)", () => {
  /** An enrolled machine allowing `projects`, with project WEB beside OS; Alice admins both and Bob is a member of both. */
  async function sharedMachine(ctx: Ctx, projects: "both" | "all") {
    const setup = await ctx.setupProject({ project: { alias: "OS" } });
    const { asUser, t, org, project, user } = setup;
    const web = await ctx.project(org._id, user._id, { alias: "WEB" });
    const { environmentId, enrollment } = await asUser.mutation(api.cli.environments.createTeam, {
      organizationId: org._id, name: "Build box", projects: projects === "all" ? "all" : [project._id, web._id],
    });
    const enrolled = await exchange(t, enrollment.token);
    if (enrolled.status !== "approved") throw new Error("not enrolled");
    await t.mutation(api.cli.environments.heartbeatByKey, { apiKey: enrolled.apiKey, instanceId: "s1" });
    const bob = await ctx.setupUser();
    await ctx.orgMember(org._id, bob.user._id, "member");
    for (const id of [project._id, web._id]) await ctx.projectMember(id, bob.user._id, "member");
    const connect = (projectId: Id<"projects">) => asUser.mutation(api.cli.environments.connectProject, { environmentId, projectId });
    const rows = () => t.run(async (db) => ({ requests: await db.db.query("setupRequests").collect(), profiles: await db.db.query("cliProfiles").collect() }));
    return { ...setup, web, environmentId, machineKey: enrolled.apiKey, bob, connect, rows };
  }

  test("each allowed project connects on its own; neither allowing nor connecting sets anything up", async () => {
    const ctx = createTestContext();
    const { asUser, org, project, web, environmentId, bob, connect, rows } = await sharedMachine(ctx, "both");
    await connect(project._id);
    expect(await asUser.query(api.cli.environments.listTeam, { organizationId: org._id })).toEqual([expect.objectContaining({
      allProjects: false, projects: expect.arrayContaining([{ _id: project._id, name: project.name, alias: "OS", connected: true }, { _id: web._id, name: web.name, alias: "WEB", connected: false }]),
    })]);
    // WEB is allowed but not connected: its members are offered nothing and can't start a Space.
    expect((await bob.asUser.query(api.cli.setupRequests.listOffered, { projectId: web._id })).environments).toEqual([]);
    await expect(bob.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: web._id })).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);
    await connect(web._id);
    expect((await bob.asUser.query(api.cli.setupRequests.listOffered, { projectId: web._id })).environments).toEqual([expect.objectContaining({ _id: environmentId })]);
    expect(await rows()).toEqual({ requests: [], profiles: [] });
  });

  test("a member in two projects gets two Spaces with their own keys, folders and profiles, and a run in one can't act in the other", async () => {
    vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    try {
      const ctx = createTestContext();
      const { asUser, t, org, project, web, user, environmentId, machineKey, bob, connect } = await sharedMachine(ctx, "both");
      await connect(project._id);
      await connect(web._id);
      const space = async (who: { asUser: AsUser; userId: Id<"users"> }, projectId: Id<"projects">) =>
        registerWorkspace(t, machineKey, await who.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId }), who.userId, projectId);
      const aliceOs = await space({ asUser, userId: user._id }, project._id);
      const aliceWeb = await space({ asUser, userId: user._id }, web._id);
      const bobOs = await space({ asUser: bob.asUser, userId: bob.user._id }, project._id);

      const spaces = [aliceOs, aliceWeb, bobOs];
      expect(new Set(spaces.map((s) => s.profileKey)).size).toBe(3);
      expect(new Set(spaces.map((s) => s.workerKeyId)).size).toBe(3);
      expect(aliceWeb.profileKey).toMatch(/^web-/);
      // Each worker key is scoped to its own project, and its bridge sees only its own profile there.
      for (const [entry, projectId] of [[aliceOs, project._id], [aliceWeb, web._id], [bobOs, project._id]] as const) {
        expect(await t.query(api.apiKeys.core.currentScope, { apiKey: entry.worker.key })).toMatchObject({ organizationId: org._id, projectIds: [projectId] });
        expect((await t.query(api.cli.profiles.listByProject, { projectId, apiKey: entry.worker.key })).map((p) => p._id)).toEqual([entry.profileId]);
      }
      await expect(t.query(api.cli.profiles.listByProject, { projectId: web._id, apiKey: aliceOs.worker.key })).rejects.toThrow();
      expect((await asUser.query(api.cli.profiles.listByProject, { projectId: web._id })).map((p) => p._id)).toEqual([aliceWeb.profileId]);

      // A turn in OS: its agent works in OS, and reaches nothing in WEB.
      const thread = await ctx.cliThread(user._id, project._id, aliceOs.profileId, { hasPendingUserMessages: true, status: "pending" });
      const webThread = await ctx.cliThread(user._id, web._id, aliceWeb.profileId, { hasPendingUserMessages: true, status: "pending" });
      const userMessageId = await asUser.mutation(api.cli.messages.send, { threadId: thread._id, content: "work", cliModel: "opus" });
      await t.mutation(api.cli.threads.runControl.claimThread, { threadId: thread._id, sessionId: aliceOs.sessionId, leaseMs: 60_000, apiKey: aliceOs.worker.key });
      const started = await t.mutation(api.cli.messages.startRunResponse, { threadId: thread._id, sessionId: aliceOs.sessionId, userMessageIds: [userMessageId], apiKey: aliceOs.worker.key });
      const credential = `sk_agent_${started.threadContext}`;
      expect(await t.query(api.tasks.core.listTypes, { projectId: project._id, apiKey: credential })).not.toEqual([]);
      expect(await t.query(api.tasks.core.listTypes, { projectId: web._id, apiKey: credential })).toEqual([]);
      const webTask = await ctx.task(web._id, user._id);
      await expect(t.mutation(api.tasks.comments.create, { taskId: webTask._id, content: "x", apiKey: credential })).rejects.toThrow();
      // Nor does OS's worker claim Alice's own WEB thread.
      await expect(t.mutation(api.cli.threads.runControl.claimThread, { threadId: webThread._id, sessionId: aliceOs.sessionId, leaseMs: 60_000, apiKey: aliceOs.worker.key })).rejects.toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Closest is slice 3.5's "setting up again after removal reuses the key"; it has one project, so no alias can move to another.
  test("a removed Space keeps its key from another project that takes its old alias; its own project gets it back (CR round 2 #1)", { timeout: 60_000 }, async () => {
    const ctx = createTestContext({ transactionLimits: true });
    const { asUser, t, project, web, user, environmentId, machineKey, connect, bob } = await sharedMachine(ctx, "both");
    await connect(project._id);
    await connect(web._id);
    const first = await registerWorkspace(t, machineKey, await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id }), user._id, project._id);
    // A long removal history on the machine, newer than Alice's Space and heavy enough to pass 16 MiB if read whole (CR round 3 #1, #2).
    const template = (await t.run((db) => db.db.get("cliProfiles", first.profileId)))!;
    const shape = Object.fromEntries(Object.entries(template).filter(([field]) => !field.startsWith("_"))) as Omit<typeof template, "_id" | "_creationTime">;
    const paths = Array.from({ length: 100 }, (_, index) => ({ id: `p${index}`, path: `/srv/convoy-projects/${"x".repeat(300)}/${index}`, label: "x" }));
    for (let batch = 0; batch < 16; batch += 1) {
      await t.run(async (db) => {
        for (let index = 0; index < 32; index += 1) {
          await db.db.insert("cliProfiles", { ...shape, userId: bob.user._id, profileKey: `old-${batch}-${index}`, paths, isDeleted: true, deletedAt: 1 });
        }
      });
    }
    // Removed last: the newest removal, though the oldest profile.
    await asUser.mutation(api.cli.environments.removeSpace, { environmentId, projectId: project._id, userId: user._id });
    await t.run(async (db) => {
      await db.db.patch("projects", project._id, { alias: "NEWOS" });
      await db.db.patch("projects", web._id, { alias: "OS" });
    });
    // The machine still holds the removed registration under its old key, so WEB, now OS, gets another.
    const webRequest = await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: web._id });
    const keyOf = async (id: Id<"setupRequests">) => (await t.run((db) => db.db.get("setupRequests", id)))!.profileKey;
    expect(await keyOf(webRequest)).not.toBe(first.profileKey);
    expect(await keyOf(await asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id }))).toBe(first.profileKey);
  });

  test("all projects allows one added later and takes no worker slot until first use; another organization's admin gets nothing", async () => {
    const ctx = createTestContext();
    const { asUser, org, user, environmentId, connect, rows, bob, project } = await sharedMachine(ctx, "all");
    const later = await ctx.project(org._id, user._id);
    await ctx.projectMember(later._id, bob.user._id, "member");
    expect(await asUser.query(api.cli.environments.listForProject, { projectId: later._id })).toEqual([expect.objectContaining({ _id: environmentId, connected: false })]);
    expect(await asUser.query(api.cli.environments.listTeam, { organizationId: org._id })).toEqual([expect.objectContaining({ allProjects: true, projects: [] })]);
    await connect(later._id);
    expect(await asUser.query(api.cli.environments.listTeam, { organizationId: org._id })).toEqual([expect.objectContaining({ allProjects: true, projects: [{ _id: later._id, name: later.name, alias: later.alias, connected: true }] })]);
    expect(await rows()).toEqual({ requests: [], profiles: [] });
    // Members of the connected project are offered it and start a Space; an allowed project not connected gets nothing (CR round 1 #11).
    expect((await bob.asUser.query(api.cli.setupRequests.listOffered, { projectId: later._id })).environments).toEqual([expect.objectContaining({ _id: environmentId })]);
    expect(await bob.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: later._id })).toBeTruthy();
    expect((await bob.asUser.query(api.cli.setupRequests.listOffered, { projectId: project._id })).environments).toEqual([]);
    await expect(bob.asUser.mutation(api.cli.setupRequests.createTeam, { environmentId, projectId: project._id })).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);

    const stranger = await ctx.setupProject();
    await expect(stranger.asUser.mutation(api.cli.environments.connectProject, { environmentId, projectId: stranger.project._id })).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);
    expect(await stranger.asUser.query(api.cli.environments.listForProject, { projectId: stranger.project._id })).toEqual([]);
    await ctx.orgMember(org._id, stranger.user._id, "member");
    await expect(stranger.asUser.query(api.cli.environments.listSpaces, { environmentId, projectId: stranger.project._id })).rejects.toThrow(errors.SPACES_MANAGE_REQUIRED);
  });

  test("two projects' service accounts get their own Spaces on the machine, apart from each other and from members", async () => {
    const ctx = createTestContext();
    const { t, project, web, user, environmentId, machineKey, connect } = await sharedMachine(ctx, "both");
    await connect(project._id);
    await connect(web._id);
    const accounts = await t.run(async (db) => Promise.all([project._id, web._id].map(async (projectId) => {
      await db.db.patch("projects", projectId, { serviceEnvironmentId: environmentId });
      return db.db.insert("users", { email: "", name: "Workspace", serviceProjectId: projectId, createdAt: 0, updatedAt: 0 });
    })));
    for (const [index, projectId] of [project._id, web._id].entries()) {
      await t.mutation(internal.cli.setupRequests.requestProjectSpace, { projectId, environmentId, userId: accounts[index] });
    }
    const pending = await t.query(api.cli.setupRequests.listPendingByKey, { apiKey: machineKey });
    expect(pending.map((request) => request.executionIdentity)).toEqual(expect.arrayContaining([
      { kind: "project", projectId: project._id, userId: accounts[0] },
      { kind: "project", projectId: web._id, userId: accounts[1] },
    ]));
    const minted = await Promise.all(pending.map((request) => t.mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey: machineKey, requestId: request._id })));
    expect(new Set(minted.map((key) => key.id)).size).toBe(2);
    expect(new Set(pending.map((request) => request.profileKey)).size).toBe(2);
    // Each key, checked against the request it was minted for (CR round 2 #8): that project's account, scoped to it alone.
    for (const [index, request] of pending.entries()) {
      const key = minted[index];
      const account = accounts[request.projectId === project._id ? 0 : 1];
      expect(key).toMatchObject({ projectId: request.projectId, executionIdentity: { kind: "project", projectId: request.projectId, userId: account } });
      expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey: key.key, bridge: true })).toMatchObject({ userId: account, apiKeyScope: { projectIds: [request.projectId] } });
      expect(account).not.toBe(user._id);
      // Its bridge reaches nothing in the other project.
      const other = request.projectId === project._id ? web._id : project._id;
      await expect(t.query(api.cli.profiles.listByProject, { projectId: other, apiKey: key.key })).rejects.toThrow();
    }
  });

  test("the machine reports which runtimes have an organization key, only on a team environment, and the heartbeat echoes it", async () => {
    const ctx = createTestContext();
    const { asUser, t, org, machineKey } = await sharedMachine(ctx, "both");
    const beat = () => t.mutation(api.cli.environments.heartbeatByKey, { apiKey: machineKey, instanceId: "s1" });
    expect(await beat()).toMatchObject({ status: "ok", teamKeyRuntimes: null });
    expect((await asUser.query(api.cli.environments.listTeam, { organizationId: org._id }))[0].teamKeyRuntimes).toBeUndefined();
    await t.mutation(api.cli.environments.reportTeamKeysByKey, { apiKey: machineKey, runtimes: ["codex", "claude-code", "codex"] });
    expect(await beat()).toMatchObject({ teamKeyRuntimes: ["claude-code", "codex"] });
    expect((await asUser.query(api.cli.environments.listTeam, { organizationId: org._id }))[0].teamKeyRuntimes).toEqual(["claude-code", "codex"]);
    await t.mutation(api.cli.environments.reportTeamKeysByKey, { apiKey: machineKey, runtimes: [] });
    expect((await asUser.query(api.cli.environments.listTeam, { organizationId: org._id }))[0].teamKeyRuntimes).toEqual([]);

    // A user environment's key reports nothing and its heartbeat carries no field.
    const personal = await enroll(t, asUser, {});
    expect(await t.mutation(api.cli.environments.heartbeatByKey, { apiKey: personal.apiKey, instanceId: "p1" })).not.toHaveProperty("teamKeyRuntimes");
    await expect(t.mutation(api.cli.environments.reportTeamKeysByKey, { apiKey: personal.apiKey, runtimes: ["codex"] })).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);
    await expect(t.mutation(api.cli.environments.reportTeamKeysByKey, { apiKey: "sk_user_bogus", runtimes: ["codex"] })).rejects.toThrow(errors.ENVIRONMENT_NOT_FOUND);
  });
});
