import { describe, expect, test, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { createTestContext } from "../../convex-testing";
import { hashApiKey } from "../lib/access/apiKeys";
import { errors } from "./errors";
import { ONLINE_THRESHOLD_MS } from "./lib/constants";
import { extendThreadClaimLease } from "./threads/lib/cliThreadsRepo";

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
  const auth = await t.query(internal.apiKeys.core.validateByKey, { apiKey });
  if (!auth) throw new Error("key invalid");
  return auth.apiKeyId;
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
      vi.advanceTimersByTime(30_000);
      await beat("a");
      // The row Settings subscribes to is untouched by a healthy heartbeat.
      expect(await environmentRow()).toEqual(online);

      expect(await beat("clone")).toEqual({ status: "conflict", hostname: "devbox" });
      // A restarted service names the one it replaces.
      expect(await beat("b", "a")).toMatchObject({ status: "ok" });
      // A holder silent past the online window can be replaced.
      vi.advanceTimersByTime(ONLINE_THRESHOLD_MS + 1);
      expect(await beat("c")).toMatchObject({ status: "ok" });
    } finally {
      vi.useRealTimers();
    }
  });

  test("the offline sweep flips a silent environment offline with lastSeenAt; its next heartbeat brings it back", async () => {
    vi.useFakeTimers();
    try {
      const ctx = createTestContext();
      const { asUser, t } = await ctx.setupUser();
      const { apiKey, environmentId } = await enroll(t, asUser);
      await t.mutation(api.cli.environments.heartbeatByKey, { apiKey, instanceId: "a" });
      const beatAt = await t.run(async (db) => (await db.db.query("environmentHeartbeats").unique())?.lastHeartbeatAt);

      vi.advanceTimersByTime(ONLINE_THRESHOLD_MS + 1_000);
      await t.mutation(internal.cli.sessions.sweepOfflineSessions, {});
      expect(await asUser.query(api.cli.environments.listMine, {})).toEqual([expect.objectContaining({ isOnline: false, lastSeenAt: beatAt })]);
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

    await asUser.mutation(api.cli.environments.remove, { environmentId });

    expect(await t.query(internal.apiKeys.core.validateByKey, { apiKey })).toBeNull();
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
  const created = await setup.asUser.mutation(api.cli.environments.createTeam, { organizationId: setup.org._id, name: "Build box", projectId: setup.project._id });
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
      expect.objectContaining({ _id: environmentId, name: "Build box", enrolled: false, isOnline: false, projects: [{ _id: project._id, name: project.name }], createdByName: user.name }),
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
    expect(await asUser.query(api.cli.environments.listTeam, { organizationId: org._id })).toEqual([expect.objectContaining({ name: "CI box" })]);
    const result = await exchange(t, token);
    if (result.status !== "approved") throw new Error("not enrolled");
    const waiting = await asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Waiting", projectId: (await t.run((db) => db.db.query("projects").first()))!._id });

    await asUser.mutation(api.cli.environments.remove, { environmentId });
    await asUser.mutation(api.cli.environments.remove, { environmentId: waiting.environmentId });

    expect(await t.mutation(api.cli.environments.heartbeatByKey, { apiKey: result.apiKey, instanceId: "s1" })).toEqual({ status: "unauthorized" });
    expect(await exchange(t, waiting.enrollment.token)).toEqual({ status: "not_found" });
    expect(await t.run((db) => db.db.query("cliLoginRequests").collect())).toEqual([]);
    expect(await asUser.query(api.cli.environments.listTeam, { organizationId: org._id })).toEqual([]);

    const other = await asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Other", projectId: (await t.run((db) => db.db.query("projects").first()))!._id });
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
    await expect(member.asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "x", projectId: project._id })).rejects.toThrow(errors.ENVIRONMENTS_MANAGE_REQUIRED);
    await expect(member.asUser.mutation(api.cli.environments.rename, { environmentId, name: "x" })).rejects.toThrow(errors.ENVIRONMENTS_MANAGE_REQUIRED);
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
    await expect(asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Box", projectId: archived._id })).rejects.toThrow(errors.TEAM_ENVIRONMENT_PROJECT_INVALID);
    const active = await ctx.project(org._id, user._id);
    await t.run(async (db) => {
      for (let index = 0; index < 100; index += 1) {
        await db.db.insert("environments", { scope: "team", organizationId: org._id, projectIds: [active._id], createdBy: user._id, name: `E${index}`, mode: "isolated", createdAt: 0, isDeleted: false });
      }
    });
    await expect(asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Box", projectId: active._id })).rejects.toThrow(errors.TEAM_ENVIRONMENTS_LIMIT);

    await expect(asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: "Box", projectId: foreign._id })).rejects.toThrow(errors.TEAM_ENVIRONMENT_PROJECT_INVALID);
    await expect(asUser.mutation(api.cli.environments.createTeam, { organizationId: org._id, name: " ", projectId: foreign._id })).rejects.toThrow(errors.ENVIRONMENT_NAME_REQUIRED);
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
