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
