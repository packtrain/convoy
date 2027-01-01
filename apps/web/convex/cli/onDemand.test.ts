import { describe, expect, test, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { createTestContext, setupFakeTimers } from "../../convex-testing";
import { hashApiKey } from "../lib/access/apiKeys";
import { ProjectRole } from "../../lib/authz/roles";
import { enqueuePrecheck } from "../lib/prechecks";
import { claimPrecheck } from "./lib/cliPrechecksRepo";

setupFakeTimers();

const KEY = `desktop-${"1".repeat(32)}`, MANUAL_KEY = `desktop-${"2".repeat(32)}`;
const RUNTIME = { type: "claude-code" as const, version: "2.0.0", models: [] };

/** A Desktop computer whose service `svc-1` holds the environment. */
async function setup({ managed = true, mode = "shared" as "shared" | "isolated" } = {}) {
  const ctx = createTestContext();
  const base = await ctx.setupProject({ project: { alias: "OS" } });
  const { t, asUser, project, user } = base;
  const { challengeId } = await t.mutation(internal.cli.login.start, { verifierHash: await hashApiKey("v"), hostname: "mac", purpose: "environment", mode });
  await asUser.mutation(api.cli.login.approve, { challengeId });
  const result = await t.mutation(internal.cli.login.poll, { challengeId, verifier: "v" });
  if (result.status !== "approved" || !("environmentId" in result)) throw new Error("not enrolled");
  const { apiKey, environmentId } = result;
  if (managed) await t.mutation(api.cli.environments.enableManagedSetupByKey, { apiKey });
  const heartbeat = (instanceId = "svc-1", previousInstanceId?: string) => t.mutation(api.cli.environments.heartbeatByKey, { apiKey, instanceId, previousInstanceId });
  await heartbeat();
  const publish = (overrides: { instanceId?: string; projectId?: Id<"projects">; profileKey?: string; paths?: { path: string; gitRemoteUrl?: string }[]; availableClis?: unknown[]; appVersion?: string; refreshes?: Id<"cliProfiles">; configChanged?: boolean } = {}) => t.mutation(api.cli.onDemand.publishByKey, {
    apiKey, instanceId: "svc-1", projectId: project._id, profileKey: KEY, hostname: "mac",
    paths: [{ path: "/home/me/os", gitRemoteUrl: "git@github.com:acme/os.git" }], availableClis: [RUNTIME], appVersion: "0.300.0", ...overrides,
  });
  const published = async (overrides?: Parameters<typeof publish>[0]) => {
    const ack = await publish(overrides);
    if (ack.status !== "ok") throw new Error(`not published: ${ack.status}`);
    return ack.profileId;
  };
  const repair = (profileId: Id<"cliProfiles">) => t.mutation(api.cli.onDemand.repairWorkByKey, { apiKey, instanceId: "svc-1", profileId });
  /** What the project's worker sends. */
  const register = async (instanceId: string, overrides: { profileKey?: string; oneFolder?: boolean; serviceInstanceId?: string; paths?: { path: string; gitRemoteUrl?: string }[]; availableClis?: Doc<"cliProfiles">["lastKnownClis"] } = {}) => {
    const apiKeyId = (await t.run(({ db }) => db.get("environments", environmentId)))!.apiKeyId!;
    return (await t.mutation(internal.cli.sessions.register, { instanceId, userId: user._id, apiKeyId, projectId: project._id, profileKey: KEY, paths: [{ path: "/home/me/os" }], ...overrides })).sessionId;
  };
  const withdraw = () => t.mutation(api.cli.onDemand.withdrawByKey, { apiKey, instanceId: "svc-1", projectId: project._id, profileKey: KEY });
  const work = async (instanceId = "svc-1") => (await t.query(api.cli.onDemand.listWorkByKey, { apiKey, instanceId })).map((row) => row.profileId);
  const profile = async () => (await asUser.query(api.cli.profiles.listByProject, { projectId: project._id }))[0];
  const send = async (profileId: Id<"cliProfiles">) => {
    const pathId = (await t.run(({ db }) => db.get("cliProfiles", profileId)))!.paths[0].id;
    return asUser.mutation(api.cli.threads.core.create, { profileId, pathId, cliType: "claude-code", content: "Hi" });
  };
  /** The owner may still see the project, but run no threads in it. */
  const loseThreadAccess = () => t.run(async ({ db }) => {
    for (const member of await db.query("organizationMembers").collect()) await db.patch("organizationMembers", member._id, { role: "member" });
    for (const member of await db.query("projectMembers").collect()) {
      if (member.projectId === project._id) await db.patch("projectMembers", member._id, { role: ProjectRole.VIEWER });
    }
  });
  const disconnect = () => t.mutation(api.cli.onDemand.disconnectByKey, { apiKey, projectId: project._id, profileKey: KEY });
  const reconnect = () => t.mutation(api.cli.onDemand.reconnectByKey, { apiKey, projectId: project._id, profileKey: KEY });
  const claim = (threadId: Id<"cliThreads">, sessionId: Id<"cliSessions">) => t.mutation(api.cli.threads.runControl.claimThread, { threadId, sessionId, leaseMs: 60_000, apiKey });
  const start = async (threadId: Id<"cliThreads">, sessionId: Id<"cliSessions">) => {
    const queued = await t.query(api.cli.messages.listUnprocessedUserMessages, { threadId, apiKey });
    return (await t.mutation(api.cli.messages.startRunResponse, { threadId, sessionId, userMessageIds: queued.map((message) => message._id), apiKey }))!;
  };
  return { ...base, ctx, user, apiKey, environmentId, heartbeat, publish, published, repair, register, withdraw, work, profile, send, loseThreadAccess, disconnect, reconnect, claim, start };
}

/** A recurring task's check, waiting for the project's worker. */
async function queuePrecheck(s: Awaited<ReturnType<typeof setup>>, profileId: Id<"cliProfiles">, onPath?: string) {
  const pathId = onPath ?? (await s.profile()).paths[0].id;
  const task = await s.ctx.task(s.project._id, s.user._id);
  await s.t.run(async (runCtx) => {
    const id = await runCtx.db.insert("taskRecurrences", {
      taskId: task._id, projectId: s.project._id, actingUserId: s.user._id, paused: false,
      rule: { every: 1, unit: "day", weekdays: [], dayOfMonth: 1, month: 0, time: "09:00" },
      timezone: "UTC", firstSlotAt: Date.now(), skippedSinceSpawn: 0, occurrenceIds: [], createdAt: Date.now(), updatedAt: Date.now(),
    });
    await enqueuePrecheck(runCtx, { pathId, script: "exit 1", env: {}, profileId, source: { kind: "recurrence", id, requestId: "slot" } });
  });
}

describe("cli/onDemand publishing", () => {
  test("acknowledges the folder and runtimes without a session: the setup ends and every profile read says online", async () => {
    const s = await setup();
    await s.asUser.mutation(api.cli.setupRequests.createManaged, { environmentId: s.environmentId, projectId: s.project._id });

    const profileId = await s.published();

    expect(await s.t.query(api.cli.setupRequests.listPendingByKey, { apiKey: s.apiKey })).toEqual([]);
    const expected = { _id: profileId, isOnline: true, appVersion: "0.300.0", paths: [expect.objectContaining({ path: "/home/me/os" })] };
    const listed = await s.profile();
    expect(listed).toMatchObject({ ...expected, availableClis: [{ type: "claude-code", version: "2.0.0" }] });
    expect(listed).toMatchObject({ isSleeping: true });
    expect(listed.sessionStartedAt).toBeUndefined();
    expect(await s.asUser.query(api.cli.profiles.get, { profileId })).toMatchObject(expected);
    expect(await s.asUser.query(api.cli.profiles.listForUser, {})).toEqual([expect.objectContaining(expected)]);
    expect(await s.asUser.query(api.cli.sessions.listByProject, { projectId: s.project._id })).toEqual([]);
    // A retry after a lost answer keeps the profile and its path ids.
    expect(await s.published()).toBe(profileId);
    expect((await s.profile()).paths).toEqual(listed.paths);
  });

  test("availability follows the accepted heartbeat: silence, an older service and a withdrawal each end it", async () => {
    const s = await setup();
    const profileId = await s.published();

    vi.advanceTimersByTime(61_000);
    await s.t.mutation(internal.cli.sessions.sweepOfflineSessions, {});
    expect(await s.profile()).toMatchObject({ isOnline: false });
    expect((await s.profile()).appVersion).toBeUndefined();
    await s.heartbeat();
    expect(await s.profile()).toMatchObject({ isOnline: true });

    // A service that never publishes took over: only a session makes the profile online.
    await s.heartbeat("svc-old", "svc-1");
    expect(await s.profile()).toMatchObject({ isOnline: false });
    expect(await s.publish()).toEqual({ status: "not_accepted" });

    await s.heartbeat("svc-1", "svc-old");
    await s.send(profileId);
    expect(await s.work()).toEqual([profileId]);
    await s.withdraw();
    expect(await s.profile()).toMatchObject({ isOnline: false });
    expect(await s.work()).toEqual([]);
  });

  test("refuses manual and isolated setups, a lost role and another environment's profile", async () => {
    expect(await (await setup({ managed: false })).publish()).toEqual({ status: "unsupported" });
    expect(await (await setup({ mode: "isolated" })).publish()).toEqual({ status: "unsupported" });

    const s = await setup();
    // Only what Desktop registers: its own profile key and one folder, never the owner's hand-made profile.
    expect(await s.publish({ profileKey: "mine" })).toEqual({ status: "unsupported" });
    expect(await s.publish({ paths: [] })).toEqual({ status: "unsupported" });
    expect(await s.publish({ paths: [{ path: "/a" }, { path: "/b" }] })).toEqual({ status: "unsupported" });
    const manual = await s.ctx.cliProfile(s.user._id, s.project._id, { profileKey: MANUAL_KEY });
    expect(await s.publish({ profileKey: MANUAL_KEY })).toEqual({ status: "unsupported" });
    // A name someone chose, not one that Desktop derived.
    expect(await s.publish({ profileKey: "desktop-notes" })).toEqual({ status: "unsupported" });
    expect(await s.t.run(({ db }) => db.get("cliProfiles", manual._id))).not.toHaveProperty("onDemand");

    const other = await s.ctx.setupProject();
    expect(await s.publish({ projectId: other.project._id })).toEqual({ status: "no_access" });

    const profileId = await s.published();
    await s.t.run(async ({ db }) => {
      const apiKeyId = await db.insert("apiKeys", { name: "Other", userId: s.user._id, keyHash: "other", keyPrefix: "other", createdAt: 0 });
      const environmentId = await db.insert("environments", { userId: s.user._id, scope: "user", name: "Other", hostname: "other", mode: "shared", availability: "all", apiKeyId, isDeleted: false, createdAt: 0 });
      await db.patch("cliProfiles", profileId, { environmentId });
    });
    expect(await s.publish()).toEqual({ status: "unsupported" });
  });

  // Closest is the first test, whose runtime is one this backend knows whole.
  test("reads a newer CLI's runtimes as a registration does, and refuses ones it can't read", async () => {
    const s = await setup();
    await s.published({ availableClis: [{ ...RUNTIME, provider: "some-new-cloud", login: "signed-out", invented: true }] });
    expect((await s.profile()).availableClis).toEqual([expect.objectContaining({ type: "claude-code", provider: "unknown", login: "signed-out" })]);
    expect((await s.profile()).availableClis[0]).not.toHaveProperty("invented");
    // Its worker's own registration then says what is wrong.
    expect(await s.publish({ availableClis: [{ type: "not-a-cli", version: "1" }] })).toEqual({ status: "unsupported" });
    // Nor one that could not run anything: no runtime, or a CLI too old to register its worker.
    expect(await s.publish({ availableClis: [] })).toEqual({ status: "unsupported" });
    expect(await s.publish({ appVersion: "0.0.1" })).toEqual({ status: "unsupported" });
  });

  // Closest is the first test, whose SSH remote holds no secret.
  test("a remote's user and token are never stored, from a publish or a worker's registration (CR round 2 #1)", async () => {
    const s = await setup();
    const paths = [
      { path: "/a", gitRemoteUrl: "https://x-access-token:ghp_secret@github.com/acme/os.git" },
      { path: "/b", gitRemoteUrl: "https://ghp_secret@github.com/acme/os.git" },
      { path: "/c", gitRemoteUrl: "ssh://git:secret@github.com:22/acme/os.git" },
      { path: "/d", gitRemoteUrl: "git@github.com:acme/os.git" },
      { path: "/e", gitRemoteUrl: "https::https://me:secret@example.org/acme/os.git" },
      { path: "/f", gitRemoteUrl: "ext::fetch --token secret" },
    ];
    const remotes = async () => (await s.profile()).paths.map((path) => path.gitRemoteUrl);
    await s.published({ paths: paths.slice(0, 1) });
    expect(await remotes()).toEqual(["https://github.com/acme/os.git"]);
    await s.register("w1", { paths });
    expect(await remotes()).toEqual(["https://github.com/acme/os.git", "https://github.com/acme/os.git", "ssh://git@github.com:22/acme/os.git", "git@github.com:acme/os.git", "https::https://example.org/acme/os.git", undefined]);
  });

  // Closest is the test above, which stores nothing it would have to hide.
  test("a token stored before remotes were cleaned reaches no one, and the next report drops it (OS-3357 round 1 #2)", async () => {
    const s = await setup();
    const profileId = await s.published();
    const gitRemoteUrl = "https://ghp_secret@github.com/acme/os.git";
    const threadId = await s.send(profileId);
    const teammate = await s.ctx.user();
    await s.ctx.orgMember(s.project.organizationId, teammate._id, "member");
    await s.ctx.projectMember(s.project._id, teammate._id, "member");
    const stored = () => s.t.run(async ({ db }) => JSON.stringify((await db.get("cliProfiles", profileId))!.paths));
    await s.t.run(async ({ db }) => {
      const [folder] = (await db.get("cliProfiles", profileId))!.paths;
      const worktree = { id: "wt", path: "/home/me/wt", label: "wt", kind: "worktree" as const, parentPathId: folder.id, branch: "wt", gitRemoteUrl };
      await db.patch("cliProfiles", profileId, { paths: [{ ...folder, gitRemoteUrl }, worktree] });
      await db.patch("cliThreads", threadId, { sharedAt: Date.now(), pathId: "wt", git: { worktree: { parentPathId: folder.id, parentGitRemoteUrl: gitRemoteUrl, branch: "wt", status: "created" } } });
    });
    const seen = [
      await s.ctx.asUser(teammate).query(api.cli.profiles.get, { profileId }),
      await s.ctx.asUser(teammate).query(api.cli.threads.core.get, { threadId }),
      await s.profile(),
      await s.asUser.query(api.cli.profiles.listForUser, {}),
    ];
    for (const value of seen) expect(JSON.stringify(value)).toContain("https://github.com/acme/os.git");
    expect(JSON.stringify(seen)).not.toContain("ghp_secret");
    // The worker's own answers, which take the remote from the thread or else from the folder (round 2 #2).
    const sessionId = await s.register("w1", { paths: [{ path: "/home/me/os", gitRemoteUrl }] });
    await s.t.run(async ({ db }) => {
      const paths = (await db.get("cliProfiles", profileId))!.paths;
      await db.patch("cliProfiles", profileId, { paths: paths.map((path) => ({ ...path, gitRemoteUrl })) });
    });
    const forWorker = async () => JSON.stringify([
      await s.t.query(api.cli.worktrees.getExecutionWorkspace, { threadId, sessionId, apiKey: s.apiKey }),
      await s.t.query(api.cli.threads.lists.listPendingThreads, { profileId, apiKey: s.apiKey }),
    ]);
    expect(await s.t.mutation(api.cli.threads.runControl.claimThread, { threadId, sessionId, leaseMs: 60_000, apiKey: s.apiKey })).toBe(true);
    expect(await forWorker()).toContain("https://github.com/acme/os.git");
    expect(await forWorker()).not.toContain("ghp_secret");
    await s.t.run(async ({ db }) => {
      const worktree = (await db.get("cliThreads", threadId))!.git!.worktree!;
      await db.patch("cliThreads", threadId, { git: { worktree: { ...worktree, parentGitRemoteUrl: undefined } } });
    });
    expect(await forWorker()).toContain("https://github.com/acme/os.git");
    expect(await forWorker()).not.toContain("ghp_secret");
    await s.register("w1");
    expect(await stored()).not.toContain("ghp_secret");
    expect(await stored()).toContain('"id":"wt"');
  });
});

describe("cli/onDemand work", () => {
  test("a thread is listed only while a worker could claim it", async () => {
    const s = await setup();
    const profileId = await s.published();
    expect(await s.work()).toEqual([]);
    const threadId = await s.send(profileId);
    // A second message on the same thread adds no second row.
    await s.asUser.mutation(api.cli.messages.send, { threadId, content: "Again" });
    expect(await s.work()).toEqual([profileId]);
    expect(await s.t.run(({ db }) => db.query("onDemandWork").collect())).toHaveLength(1);
    expect(await s.work("svc-2")).toEqual([]);
    expect(await s.t.query(api.cli.onDemand.listWorkByKey, { apiKey: "convoy_wrong", instanceId: "svc-1" })).toEqual([]);

    const { keyId } = await s.t.run(async ({ db }) => ({ keyId: (await db.get("environments", s.environmentId))!.apiKeyId! }));
    const session = await s.ctx.cliSession(profileId, keyId);
    expect(await s.t.mutation(api.cli.threads.runControl.claimThread, { threadId, sessionId: session._id, leaseMs: 60_000, apiKey: s.apiKey })).toBe(true);
    expect(await s.work()).toEqual([]);
    // The worker died with the message unanswered.
    await s.t.mutation(internal.cli.sessions.disconnect, { sessionId: session._id, userId: s.user._id, apiKeyId: keyId });
    expect(await s.work()).toEqual([profileId]);

    await s.asUser.mutation(api.cli.threads.core.remove, { threadId });
    expect(await s.work()).toEqual([]);
  });

  test("work queued before the first publish is listed; held, deleted and container threads never are", async () => {
    const s = await setup();
    const profileId = await s.published();
    await s.withdraw();
    const pending = { hasPendingUserMessages: true, status: "pending" as const };
    const held = await s.ctx.cliThread(s.user._id, s.project._id, profileId, pending);
    const deleted = await s.ctx.cliThread(s.user._id, s.project._id, profileId, pending);
    const container = await s.ctx.cliThread(s.user._id, s.project._id, profileId, { ...pending, kind: "group" });
    await s.t.run(async ({ db }) => {
      await db.patch("cliThreads", held._id, { queueHeldAt: Date.now() });
      await db.patch("cliThreads", deleted._id, { isDeleted: true });
      expect((await db.get("cliThreads", container._id))?.hasPendingUserMessages).toBe(true);
    });
    await s.published();
    expect(await s.work()).toEqual([]);

    await s.ctx.cliThread(s.user._id, s.project._id, profileId, pending);
    expect(await s.work()).toEqual([]);
    await s.published();
    expect(await s.work()).toEqual([profileId]);
    // A retry seeds nothing twice.
    await s.published();
    expect(await s.t.run(({ db }) => db.query("onDemandWork").collect())).toHaveLength(1);
  });

  test("a message a dying worker claimed goes to the next worker once the session goes quiet, before the claim's lease ends", async () => {
    const s = await setup();
    const profileId = await s.published();
    const threadId = await s.send(profileId);
    const claim = (sessionId: Id<"cliSessions">) => s.t.mutation(api.cli.threads.runControl.claimThread, { threadId, sessionId, leaseMs: 120_000, apiKey: s.apiKey });
    expect(await claim(await s.register("w1"))).toBe(true);
    await s.published();
    expect(await s.work()).toEqual([]);

    vi.advanceTimersByTime(61_000);
    await s.heartbeat();
    await s.t.mutation(internal.cli.sessions.sweepOfflineSessions, {});
    expect(await s.work()).toEqual([profileId]);
    await s.asUser.mutation(api.cli.messages.send, { threadId, content: "Still there?" });
    expect(await s.work()).toEqual([profileId]);
    expect(await claim(await s.register("w2"))).toBe(true);
    expect(await s.work()).toEqual([]);
  });

  // Closest is the test above, where one service holds the environment throughout.
  test("after another service took over, the first one's worker can neither claim nor register again (CR round 2 #2)", async () => {
    const s = await setup();
    const profileId = await s.published();
    const old = await s.register("w1", { serviceInstanceId: "svc-1" });
    vi.advanceTimersByTime(61_000);
    await s.t.mutation(internal.cli.sessions.sweepOfflineSessions, {});
    const threadId = await s.send(profileId);
    const claim = (sessionId: Id<"cliSessions">, id = threadId) => s.t.mutation(api.cli.threads.runControl.claimThread, { threadId: id, sessionId, leaseMs: 120_000, apiKey: s.apiKey });
    // No service is there to wake.
    expect(await s.work()).toEqual([]);

    await s.heartbeat("svc-2");
    // Its computer wakes before the new service published (CR round 3 #2).
    expect(await s.t.mutation(api.cli.sessions.heartbeatByKey, { sessionId: old, apiKey: s.apiKey })).toBe("session_not_found");
    // Rows of a project the new service does not run never reach it (CR round 3 #5).
    expect(await s.work("svc-2")).toEqual([]);
    await s.send(profileId);
    expect(await s.work("svc-2")).toEqual([]);
    await s.published({ instanceId: "svc-2" });
    expect(await s.work("svc-2")).toEqual([profileId]);
    await expect(claim(old)).rejects.toThrow(/Session not found/);
    await expect(s.register("w1", { serviceInstanceId: "svc-1" })).rejects.toThrow(/SESSION_CONFLICT/);
    // A CLI that sends no service, or a `convoy connect` in a terminal, registers as before.
    const late = await s.register("w2", { serviceInstanceId: "svc-2" });
    expect(await claim(late)).toBe(true);
    // Its own service starting again leaves a run that still finishes alone.
    await s.heartbeat("svc-3", "svc-2");
    await s.published({ instanceId: "svc-3" });
    expect((await s.t.run(({ db }) => db.get("cliThreads", threadId)))!.claimedBySessionId).toBeDefined();

    // A takeover between the claim and the start of the run: the start is refused too (OS-3357).
    const next = await s.send(profileId);
    expect(await claim(late, next)).toBe(true);
    vi.advanceTimersByTime(61_000);
    await s.heartbeat("svc-4");
    const message = (await s.t.run(({ db }) => db.query("cliMessages").collect())).find((item) => item.threadId === next)!;
    await expect(s.t.mutation(api.cli.messages.startRunResponse, { threadId: next, sessionId: late, userMessageIds: [message._id], apiKey: s.apiKey })).rejects.toThrow(/Session not found/);
  });

  // Closest is "work queued before the first publish", where rows are only missing.
  test("a repair fixes rows that no longer match the queues and changes nothing else on the profile", async () => {
    const s = await setup();
    const profileId = await s.published();
    await s.t.run(({ db }) => db.patch("cliProfiles", profileId, { keyUsageLimits: [{ cliType: "codex", recordedAt: Date.now(), resetsAt: Date.now() + 86_400_000 }] }));
    const [queued, claimed] = [await s.send(profileId), await s.send(profileId)];
    const keyId = (await s.t.run(({ db }) => db.get("environments", s.environmentId)))!.apiKeyId!;
    const session = await s.ctx.cliSession(profileId, keyId);
    await s.t.run(async ({ db }) => {
      // Written past the repo files, as a missed hook would.
      await db.patch("cliThreads", claimed, { claimedBySessionId: session._id });
      const row = (await db.query("onDemandWork").collect()).find((item) => item.sourceId === queued)!;
      await db.delete("onDemandWork", row._id);
    });
    const before = await s.t.run(({ db }) => db.get("cliProfiles", profileId));
    await s.repair(profileId);
    expect((await s.t.run(({ db }) => db.query("onDemandWork").collect())).map((row) => row.sourceId)).toEqual([queued]);
    // Usage limits and runtimes are news from the worker, which this must not undo (CR round 2 #7, #8).
    expect(await s.t.run(({ db }) => db.get("cliProfiles", profileId))).toEqual(before);

    // More than one repair reads: it adds what it read and drops nothing it could not check (CR round 2 #12).
    const last = await s.t.run(async ({ db }) => {
      const op = { profileId, requestedBy: s.user._id, kind: "rescan" as const, pathId: "p", path: "/home/me/os", status: "pending" as const, createdAt: 0, updatedAt: 0 };
      for (let n = 0; n < 300; n++) await db.insert("cliWorktreeOps", op);
      const sourceId = await db.insert("cliWorktreeOps", op);
      await db.insert("onDemandWork", { environmentId: s.environmentId, instanceId: "svc-1", profileId, projectId: s.project._id, sourceId });
      return sourceId;
    });
    await s.repair(profileId);
    const rows = (await s.t.run(({ db }) => db.query("onDemandWork").collect())).map((row) => row.sourceId);
    expect(rows).toContain(last);
    expect(rows.length).toBeGreaterThan(200);
    expect(rows.length).toBeLessThan(300);
    // Held threads fill the oldest page; the runnable one behind them still wakes the worker (CR round 3 #4).
    await s.t.run(async ({ db }) => {
      for (const op of await db.query("cliWorktreeOps").collect()) await db.delete("cliWorktreeOps", op._id);
      const thread: Partial<Doc<"cliThreads">> = (await db.get("cliThreads", queued))!;
      delete thread._id; delete thread._creationTime;
      for (let n = 0; n < 256; n++) await db.insert("cliThreads", { ...(thread as Doc<"cliThreads">), queueHeldAt: 1, lastActivityAt: n });
      for (const row of await db.query("onDemandWork").collect()) await db.delete("onDemandWork", row._id);
    });
    await s.repair(profileId);
    expect(await s.work()).toEqual([profileId]);
    // Another service's profile is not this one's to repair.
    await s.heartbeat("svc-2", "svc-1");
    await s.t.run(async ({ db }) => { for (const row of await db.query("onDemandWork").collect()) await db.delete("onDemandWork", row._id); });
    await s.repair(profileId);
    expect(await s.t.run(({ db }) => db.query("onDemandWork").collect())).toEqual([]);
  });

  // Closest is the repair above, which writes no profile at all.
  test("a login change forgets only that sign-in's usage limits; a credential change forgets all (CR round 3 #6)", async () => {
    const s = await setup();
    const CODEX = { type: "codex" as const, version: "0.179.0" };
    const profileId = await s.published({ availableClis: [RUNTIME, CODEX] });
    const keyUsageLimits = [{ cliType: "codex" as const, key: "work", recordedAt: 1 }, { cliType: "codex" as const, recordedAt: 2 }, { cliType: "claude-code" as const, recordedAt: 3 }];
    await s.t.run(({ db }) => db.patch("cliProfiles", profileId, { keyUsageLimits }));
    const limits = async () => (await s.t.run(({ db }) => db.get("cliProfiles", profileId)))!.keyUsageLimits;
    await s.published({ availableClis: [{ ...RUNTIME, login: "signed-out" }, CODEX], refreshes: profileId });
    expect(await limits()).toEqual(keyUsageLimits.slice(0, 2));
    // Its worker starts at every turn; the publish above already dropped what a login change makes stale (OS-3357 round 1 #10).
    await s.register("w1");
    expect(await limits()).toEqual(keyUsageLimits.slice(0, 2));
    // The worker may notice a login change before the service does (round 2 #3).
    await s.register("w1", { availableClis: [{ ...RUNTIME, login: "signed-out" as const }, { ...CODEX, login: "signed-out" as const }] });
    expect(await limits()).toEqual(keyUsageLimits.slice(0, 1));
    await s.published({ availableClis: [{ ...RUNTIME, login: "signed-out" }, { ...CODEX, login: "signed-out" }], refreshes: profileId });
    expect(await limits()).toEqual(keyUsageLimits.slice(0, 1));
    await s.published({ availableClis: [RUNTIME, CODEX], refreshes: profileId, configChanged: true });
    expect(await limits()).toBeUndefined();
  });

  test("each project is listed once, and a project the owner can no longer run threads in is not", async () => {
    const s = await setup();
    const first = await s.published();
    const second = await s.ctx.project(s.project.organizationId, s.user._id, { alias: "TWO" });
    const secondProfile = await s.published({ projectId: second._id });
    await s.send(first);
    await s.send(first);
    await s.send(secondProfile);
    expect((await s.work()).sort()).toEqual([first, secondProfile].sort());

    await s.loseThreadAccess();
    expect(await s.work()).toEqual([secondProfile]);
    // Its own answer: `unsupported` would keep a worker always on for a project that may start nothing (OS-3358).
    expect(await s.publish()).toEqual({ status: "no_access" });
    expect(await s.repair(first)).toBe("no_access");
    expect(await s.repair(secondProfile)).toBe("ok");
    expect(await s.reconnect()).toBe("no_access");
  });

  test("a queued precheck and a worktree operation are listed until a worker takes them; a deleted profile lists nothing", async () => {
    const s = await setup();
    const profileId = await s.published();
    const pathId = (await s.profile()).paths[0].id;
    const opId = await s.asUser.mutation(api.cli.worktreeOps.enqueue, { profileId, kind: "rescan", pathId });
    expect(await s.work()).toEqual([profileId]);
    const keyId = (await s.t.run(({ db }) => db.get("environments", s.environmentId)))!.apiKeyId!;
    const session = await s.ctx.cliSession(profileId, keyId);
    await s.t.mutation(api.cli.worktreeOps.complete, { opId, sessionId: session._id, resultJson: "{}", apiKey: s.apiKey });
    expect(await s.work()).toEqual([]);

    await queuePrecheck(s, profileId);
    expect(await s.work()).toEqual([profileId]);
    await s.t.run(async (runCtx) => {
      const op = (await runCtx.db.query("cliPrechecks").first())!;
      await claimPrecheck(runCtx, op._id, session._id, op.expiresAt);
    });
    expect(await s.work()).toEqual([]);

    await s.send(profileId);
    expect(await s.work()).toEqual([profileId]);
    await s.asUser.mutation(api.cli.profiles.remove, { profileId });
    expect(await s.t.run(({ db }) => db.query("onDemandWork").collect())).toEqual([]);

  });

  test("a sleeping profile's thread reads as reachable and queued, and /usage may wake it", async () => {
    const s = await setup();
    const profileId = await s.published();
    const threadId = await s.send(profileId);
    await s.send(profileId);
    // No worker, so no session leads to them.
    const load = () => s.asUser.query(api.cli.environmentLoad.get, { environmentId: s.environmentId });
    expect(await load()).toMatchObject({ running: 0, queued: 2 });
    expect(await s.asUser.query(api.cli.threads.summaries.getSummary, { threadId })).toMatchObject({ targetOnline: true });
    expect((await s.asUser.query(api.cli.threads.summaries.listSummaries, { projectId: s.project._id, paginationOpts: { cursor: null, numItems: 5 } })).page[0]).toMatchObject({ targetOnline: true });
    await s.asUser.mutation(api.cli.messages.send, { threadId, content: "/usage", runtimeCommand: true });
    const sessionId = await s.register("w1");
    await s.claim(threadId, sessionId);
    expect(await load()).toMatchObject({ running: 1, queued: 1, projects: [{ projectId: s.project._id, running: 1 }] });
  });
});

// The test above wakes a current CLI for Claude Code; this command also depends on the sleeping CLI's version.
test.each([["0.291.0", false], ["0.292.0", true]])("Antigravity /usage on a sleeping profile, CLI %s: accepted %s", async (appVersion, accepted) => {
  const s = await setup();
  const profileId = await s.published({ appVersion });
  const pathId = (await s.t.run(({ db }) => db.get("cliProfiles", profileId)))!.paths[0].id;
  const created = s.asUser.mutation(api.cli.threads.core.create, { profileId, pathId, cliType: "antigravity", content: "/usage", runtimeCommand: true });
  await (accepted ? expect(created).resolves.toBeDefined() : expect(created).rejects.toThrow(/update the convoy cli/i));
  expect(await s.work()).toEqual(accepted ? [profileId] : []);
});

describe("cli/onDemand disconnecting one project (OS-3358)", () => {
  // Closest is the deleted-profile test above, which checks the work list and not what brings the profile back.
  test("nothing late brings a disconnected project back; an explicit reconnect restores its one profile, path and queue", async () => {
    const s = await setup();
    const profileId = await s.published();
    const { paths } = await s.profile();
    const threadId = await s.send(profileId);
    const profiles = () => s.t.run(({ db }) => db.query("cliProfiles").collect());
    const rounds = [
      { disconnect: () => s.asUser.mutation(api.cli.profiles.remove, { profileId }), reconnect: () => s.asUser.mutation(api.cli.setupRequests.createManaged, { environmentId: s.environmentId, projectId: s.project._id }) },
      { disconnect: s.disconnect, reconnect: s.reconnect },
    ];
    for (const { disconnect, reconnect } of rounds) {
      await disconnect();
      expect(await s.profile()).toBeUndefined();
      expect(await s.work()).toEqual([]);
      // A restarted service, a refresh, the hourly check and a worker that was already on its way.
      expect(await s.publish()).toEqual({ status: "disconnected" });
      expect(await s.publish({ refreshes: profileId })).toEqual({ status: "disconnected" });
      expect(await s.repair(profileId)).toBe("disconnected");
      await expect(s.register("late")).rejects.toThrow(/PROJECT_DISCONNECTED/);
      expect(await s.profile()).toBeUndefined();
      const refused = await s.t.fetch("/api/agent/register", { method: "POST", headers: { Authorization: `Bearer ${s.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ instanceId: "late", projectId: s.project._id, profileKey: KEY, appVersion: "0.300.0", paths: [{ path: "/home/me/os" }] }) });
      expect([refused.status, await refused.json()]).toEqual([409, expect.objectContaining({ code: "PROJECT_DISCONNECTED", error: expect.stringContaining("disconnected") })]);
      // Neither does a set-up in another folder, which outlives a disconnect, nor a reconnect that failed.
      const requestId = await s.t.run(({ db }) => db.insert("setupRequests", { environmentId: s.environmentId, userId: s.user._id, projectId: s.project._id, profileKey: "os", folder: "~/os", source: "empty", status: "pending" }));
      expect(await s.publish()).toEqual({ status: "disconnected" });
      await expect(s.register("late")).rejects.toThrow(/PROJECT_DISCONNECTED/);
      await expect(s.reconnect()).rejects.toThrow(/folder/);
      await s.disconnect();
      expect(await s.t.run(({ db }) => db.get("setupRequests", requestId))).not.toBeNull();
      await s.t.run(({ db }) => db.patch("setupRequests", requestId, { source: "managed", status: "failed" }));
      expect(await s.publish()).toEqual({ status: "disconnected" });

      // Disconnected again before the computer registered it: the reconnect no longer counts, nor would one that failed.
      await reconnect();
      await s.disconnect();
      expect(await s.publish()).toEqual({ status: "disconnected" });
      await reconnect();
      expect(await s.t.query(api.cli.setupRequests.listPendingByKey, { apiKey: s.apiKey })).toHaveLength(1);
      expect(await s.published()).toBe(profileId);
      expect(await profiles()).toHaveLength(1);
      expect((await s.profile()).paths).toEqual(paths);
      expect(await s.work()).toEqual([profileId]);
      expect(await s.t.query(api.cli.setupRequests.listPendingByKey, { apiKey: s.apiKey })).toEqual([]);
      // The delete's background cleanup runs late and must not touch the restored profile.
      const sessionId = await s.register(`w-${rounds.length}-${Math.random()}`);
      await s.t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await s.t.run(({ db }) => db.get("cliSessions", sessionId))).not.toBeNull();
      await s.t.mutation(internal.cli.sessions.disconnect, { sessionId, userId: s.user._id, apiKeyId: (await s.t.run(({ db }) => db.get("environments", s.environmentId)))!.apiKeyId! });
      await s.heartbeat();
    }
    expect(await s.asUser.query(api.cli.threads.core.get, { threadId })).toMatchObject({ profileId });
    // Nothing to reconnect: no second set-up request.
    expect(await s.reconnect()).toBe("connected");
    expect(await s.t.query(api.cli.setupRequests.listPendingByKey, { apiKey: s.apiKey })).toEqual([]);
  });

  // Closest is the relocation test below, whose new folder still holds the repository (CR round 3 #1, #3, #4).
  test.each(["empty", "of repositories"])("once a worker reports a new folder that is %s, nothing reaches the worktree beside the old one", async (what) => {
    const s = await setup();
    const profileId = await s.published();
    const [root] = (await s.profile()).paths, beside = "/home/me/os-worktrees/a";
    await s.t.run(({ db }) => db.patch("cliProfiles", profileId, { paths: [root, { id: "wt", path: beside, label: "a", kind: "worktree", parentPathId: root.id, branch: "a" }] }));
    const threadId = await s.asUser.mutation(api.cli.threads.core.create, { profileId, pathId: "wt", cliType: "claude-code", content: "Hi" });
    await s.t.run(({ db }) => db.patch("cliThreads", threadId, { git: { worktree: { parentPathId: root.id, branch: "a", status: "created", parentPath: "/home/me/os" } } }));
    await queuePrecheck(s, profileId, "wt");
    const opId = await s.asUser.mutation(api.cli.worktreeOps.enqueue, { profileId, kind: "revertWorkingFile", pathId: "wt", filePath: "a.ts" });
    await s.published({ paths: [{ path: "/new" }] });
    const sessionId = await s.register("w1", { paths: [{ path: "/new" }] });
    const args = { profileId, sessionId, apiKey: s.apiKey };
    // The request named the old repository, which a link may still lead to.
    expect(await s.t.query(api.cli.worktreeOps.listPending, { profileId, apiKey: s.apiKey })).toEqual([]);
    expect(await s.t.run(({ db }) => db.get("cliWorktreeOps", opId))).toMatchObject({ status: "failed" });

    await s.t.mutation(api.cli.profiles.syncRepos, { ...args, path: "/new", repos: what === "empty" ? [] : [{ path: "/new/other", relativePath: "other" }] });
    if (what === "empty") await s.t.mutation(api.cli.worktrees.sync, { ...args, scannedParentPaths: ["/new"], worktrees: [] });
    expect((await s.profile()).paths.map(({ path }) => path)).not.toContain(beside);
    const [precheck] = await s.t.run(({ db }) => db.query("cliPrechecks").collect());
    expect(await s.t.mutation(api.cli.prechecks.claim, { opId: precheck._id, sessionId, apiKey: s.apiKey })).toBeNull();
    await s.claim(threadId, sessionId);
    // An empty folder may still be a repository to the server; the CLI refuses it as a parent, so that thread fails.
    expect((await s.start(threadId, sessionId)).workspace).toMatchObject(what === "empty" ? { worktree: { parentPath: "/new" } } : { path: "/new", repoRemoved: true });
  });

  // Closest is the one above, on a computer whose managed setup is on; here turning it on failed (CR round 2 #8, #9).
  test("a computer the web can't set projects up on yet disconnects and reconnects one too, until it is deleted", async () => {
    const s = await setup({ managed: false });
    await s.register("w1");
    const { _id: profileId } = await s.profile();
    for (const disconnect of [s.disconnect, () => s.asUser.mutation(api.cli.profiles.remove, { profileId })]) {
      expect(await s.reconnect()).toBe("connected");
      await disconnect();
      // The service asks this when the project's worker was ended, so it learns of a Delete in the web app.
      expect(await s.publish()).toEqual({ status: "disconnected" });
      await expect(s.register("late")).rejects.toThrow(/PROJECT_DISCONNECTED/);
      expect(await s.reconnect()).toBe("requested");
      await s.register(`w-${Math.random()}`);
      expect((await s.profile())._id).toBe(profileId);
    }
    await s.asUser.mutation(api.cli.environments.remove, { environmentId: s.environmentId });
    await expect(s.reconnect()).rejects.toThrow(/environment/i);
  });

  // Closest is the turn below, which ends by itself; this one waits for an answer nobody may give (CR round 2 #3).
  test.each(["before", "after"])("a question asked %s its owner lost thread access gives the computer back", async (when) => {
    const s = await setup();
    const threadId = await s.send(await s.published());
    const sessionId = await s.register("w1");
    await s.claim(threadId, sessionId);
    const run = await s.start(threadId, sessionId);
    const args = { threadId, sessionId, apiKey: s.apiKey };
    const beat = () => s.t.mutation(api.cli.threads.runControl.heartbeatClaim, { ...args, leaseMs: 60_000 });
    const ask = () => s.t.mutation(api.cli.interactionRequests.create, { ...args, messageId: run.assistantMessageId, requestId: "q1", kind: "question", payloadJson: JSON.stringify({ toolName: "AskUserQuestion", questions: [] }), expiresAt: Date.now() + 60_000 });
    if (when === "before") {
      await ask();
      expect(await beat()).toBe(true);
      // A key that doesn't reach the project ends nothing.
      const elsewhere = await s.ctx.project(s.org._id, s.user._id, { name: "Other" });
      const { key } = await s.asUser.mutation(api.apiKeys.core.create, { name: "Other", expiresAt: Date.now() + 86_400_000, scope: { organizationId: s.org._id, projectIds: [elsewhere._id] } });
      await s.t.mutation(api.cli.threads.runControl.heartbeatClaim, { ...args, apiKey: key, leaseMs: 60_000 }).catch(() => {});
      expect(await s.t.run(({ db }) => db.get("cliThreads", threadId))).toMatchObject({ processingState: "streaming", hasPendingInteraction: true });
    }
    await s.loseThreadAccess();
    if (when === "after") { expect(await beat()).toBe(true); await ask(); }
    expect(await beat()).toBe(false);
    expect(await s.t.run(({ db }) => db.get("cliThreads", threadId))).toMatchObject({ status: "waiting_input", processingState: "idle" });
    expect(await s.t.query(api.cli.threads.runControl.isClaimActiveForSession, { ...args, messageId: run.assistantMessageId })).toBe(false);
  });

  test.each(["disconnected", "without thread access"])("a turn that runs when its project is %s finishes, and nothing starts after it", async (how) => {
    const s = await setup();
    const profileId = await s.published();
    const [running, claimed, waiting] = [await s.send(profileId), await s.send(profileId), await s.send(profileId)];
    const sessionId = await s.register("w1");
    expect(await s.claim(running, sessionId)).toBe(true);
    expect(await s.claim(claimed, sessionId)).toBe(true);
    // Its worktree is still being made when the project goes (CR round 3 #10).
    const [{ id: parentPathId }] = (await s.profile()).paths;
    await s.t.run(({ db }) => db.patch("cliThreads", running, { git: { worktree: { parentPathId, branch: "b", status: "pending" } } }));
    const run = await s.start(running, sessionId);

    if (how === "disconnected") await s.disconnect(); else await s.loseThreadAccess();
    await s.t.finishInProgressScheduledFunctions();

    const args = { sessionId, apiKey: s.apiKey };
    await s.t.mutation(api.cli.worktrees.resolveCreated, { ...args, threadId: running, path: "/home/me/os-worktrees/b", branch: "b" });
    expect(await s.t.query(api.cli.worktrees.getExecutionWorkspace, { ...args, threadId: running })).toMatchObject({ path: "/home/me/os-worktrees/b", worktree: { status: "created" } });
    await expect(s.t.mutation(api.cli.worktrees.resolveCreated, { ...args, threadId: claimed, path: "/x", branch: "b" })).rejects.toThrow();
    // Between the claim and the start, and before the claim.
    await expect(s.t.mutation(api.cli.messages.startRunResponse, { ...args, threadId: claimed, userMessageIds: (await s.t.run(({ db }) => db.query("cliMessages").collect())).filter((message) => message.threadId === claimed).map((message) => message._id) })).rejects.toThrow();
    await expect(s.claim(waiting, sessionId)).rejects.toThrow();
    expect(await s.t.mutation(api.cli.threads.runControl.releaseClaim, { ...args, threadId: claimed })).toBe(true);

    expect(await s.t.query(api.cli.threads.runControl.isClaimActiveForSession, { ...args, threadId: running, messageId: run.assistantMessageId })).toBe(true);
    await s.t.mutation(api.cli.messages.appendRunContent, { ...args, messageId: run.assistantMessageId, chunks: [{ type: "text", data: "done" }] });
    await s.t.mutation(api.cli.interactionRequests.create, { ...args, threadId: running, messageId: run.assistantMessageId, requestId: "q1", kind: "tool-approval", payloadJson: "{}", expiresAt: Date.now() + 1000 });
    await s.t.mutation(api.cli.interactionRequests.cancel, { ...args, threadId: running, requestId: "q1" });
    expect(await s.t.run(async ({ db }) => (await db.query("cliInteractionRequests").collect()).map(({ status }) => status))).toEqual(["cancelled"]);
    // The role no longer counts for this turn; what a key was limited to still does.
    const elsewhere = await s.ctx.project(s.org._id, s.user._id, { name: "Other" });
    const { key } = await s.asUser.mutation(api.apiKeys.core.create, { name: "Other", expiresAt: Date.now() + 86_400_000, scope: { organizationId: s.org._id, projectIds: [elsewhere._id] } });
    const foreign = { ...args, apiKey: key };
    for (const call of [
      () => s.t.mutation(api.cli.messages.complete, { ...foreign, messageId: run.assistantMessageId }),
      () => s.t.mutation(api.cli.messages.fail, { ...foreign, messageId: run.assistantMessageId, errorMessage: "x" }),
      () => s.t.mutation(api.cli.threads.runControl.releaseClaim, { ...foreign, threadId: running }),
      () => s.t.mutation(api.cli.threads.runControl.acknowledgeStop, { ...foreign, threadId: running, runId: run.runId, messageId: run.assistantMessageId }),
      () => s.t.mutation(api.cli.interactionRequests.create, { ...foreign, threadId: running, messageId: run.assistantMessageId, requestId: "q2", kind: "tool-approval", payloadJson: "{}", expiresAt: Date.now() + 1000 }),
      () => s.t.mutation(api.cli.interactionRequests.cancel, { ...foreign, threadId: running, requestId: "q1" }),
      () => s.t.mutation(api.cli.worktrees.resolveCreated, { ...foreign, threadId: running, path: "/x", branch: "b" }),
    ]) await expect(call()).rejects.toThrow(/authorized/i);
    await s.t.mutation(api.cli.messages.complete, { ...args, messageId: run.assistantMessageId });
    expect(await s.t.mutation(api.cli.threads.runControl.releaseClaim, { ...args, threadId: running })).toBe(true);
    const message = (id: Id<"cliMessages">) => s.t.run(({ db }) => db.get("cliMessages", id));
    expect(await message(run.assistantMessageId)).toMatchObject({ status: "completed" });
    const queued = await s.t.run(async ({ db }) => Promise.all([claimed, waiting].map((id) => db.get("cliThreads", id))));
    expect(queued).toEqual([expect.objectContaining({ status: "pending", hasPendingUserMessages: true }), expect.objectContaining({ status: "pending", hasPendingUserMessages: true })]);

    if (how !== "disconnected") return;
    // Its session goes once the turn ended, so the worker exits.
    vi.advanceTimersByTime(61_000);
    await s.t.finishInProgressScheduledFunctions();
    expect(await s.t.run(({ db }) => db.get("cliSessions", sessionId))).toBeNull();
  });

  // Closest is the turn above; deleting the whole computer keeps its hard stop.
  test.each(["connected", "disconnected", "just disconnected"])("deleting the computer stops the turn of a %s project at once", async (how) => {
    const s = await setup();
    const threadId = await s.send(await s.published());
    const sessionId = await s.register("w1");
    await s.claim(threadId, sessionId);
    const run = await s.start(threadId, sessionId);
    // Far less time than until a finishing turn is looked at again.
    const runJobs = async () => {
      for (let pass = 0; pass < 3; pass++) {
        vi.advanceTimersByTime(1);
        await s.t.finishInProgressScheduledFunctions();
      }
    };
    if (how !== "connected") await s.disconnect();
    // Else the disconnect's own cleanup runs after the delete, and must name it (CR OS-3156 #8).
    if (how !== "just disconnected") await runJobs();
    await s.asUser.mutation(api.cli.environments.remove, { environmentId: s.environmentId });
    await runJobs();
    expect(await s.t.run(({ db }) => db.get("cliMessages", run.assistantMessageId))).toMatchObject({ status: "failed", errorMessage: "Environment deleted" });
  });

  // Closest is "acknowledges the folder", whose folder never changes.
  test("a moved folder keeps its path id, and what was inside it moves along", async () => {
    const s = await setup();
    const profileId = await s.published();
    const [root] = (await s.profile()).paths;
    await s.t.run(({ db }) => db.patch("cliProfiles", profileId, { paths: [root,
      { id: "repo", path: "/home/me/os/api", label: "api", kind: "repo", parentPathId: root.id },
      { id: "wt", path: "/home/me/os-worktrees/x", label: "x", kind: "worktree", parentPathId: "repo", branch: "x" },
      { id: "win", path: "/home/me/os\\web", label: "web", kind: "repo", parentPathId: root.id }] }));
    const [onRepo, onWorktree] = await Promise.all(["repo", "wt"].map((pathId) => s.asUser.mutation(api.cli.threads.core.create, { profileId, pathId, cliType: "claude-code", content: "Hi" })));
    // Confirmed for the files at the old path, where another checkout may be by now.
    const revert = { profileId, kind: "revertWorkingFile" as const, filePath: "a.ts" };
    // The first page holds only requests that didn't move.
    await s.t.run(async ({ db }) => { for (let i = 0; i < 100; i++) await db.insert("cliWorktreeOps", { ...revert, requestedBy: s.user._id, pathId: "wt", path: "/home/me/os-worktrees/x", status: "pending", createdAt: Date.now(), updatedAt: Date.now() }); });
    await s.t.run(async ({ db }) => { for (let i = 0; i < 150; i++) await db.insert("cliWorktreeOps", { ...revert, requestedBy: s.user._id, pathId: "repo", path: "/home/me/os/api", status: "pending", createdAt: Date.now(), updatedAt: Date.now() }); });
    const ops = () => s.t.run(({ db }) => db.query("cliWorktreeOps").collect());
    const deliverable = () => s.t.query(api.cli.worktreeOps.listPending, { profileId, apiKey: s.apiKey });
    await s.published({ paths: [{ path: "/data/moved" }] });
    // Failed in batches, and none is handed out meanwhile.
    const moving = async () => (await ops()).filter((op) => op.pathId === "repo");
    expect([(await moving()).some((op) => op.status === "pending"), (await deliverable()).filter((op) => op.pathId === "repo")]).toEqual([true, []]);
    for (let page = 0; page < 3; page++) { vi.advanceTimersByTime(1); await s.t.finishInProgressScheduledFunctions(); }
    expect((await moving()).filter(({ status, error }) => status !== "failed" || !error?.includes("moved"))).toEqual([]);
    await s.t.run(async ({ db }) => { for (const op of await db.query("cliWorktreeOps").collect()) await db.delete("cliWorktreeOps", op._id); });
    const moved = [["/data/moved", root.id], ["/data/moved/api", "repo"], ["/home/me/os-worktrees/x", "wt"], ["/data/moved\\web", "win"]];
    expect((await s.profile()).paths.map(({ path, id }) => [path, id])).toEqual(moved);
    expect((await s.profile()).paths[0].label).toBe("moved");
    // The worker reports the same folder.
    await s.register("w1", { paths: [{ path: "/data/moved" }] });
    expect((await s.profile()).paths.map(({ path, id }) => [path, id])).toEqual(moved);

    const target = async (id: Id<"cliThreads">) => {
      const thread = (await s.t.query(api.cli.threads.lists.listPendingThreads, { profileId, apiKey: s.apiKey })).find((item) => item._id === id);
      return { path: thread?.workingDirectory, parent: thread?.worktree?.parentPath };
    };
    expect(await target(onRepo)).toEqual({ path: "/data/moved/api", parent: undefined });
    expect(await target(onWorktree)).toEqual({ path: "/home/me/os-worktrees/x", parent: "/data/moved/api" });
    // The worktree beside it may be anyone's by now, so its request names the repository it must belong to.
    await s.asUser.mutation(api.cli.worktreeOps.enqueue, { ...revert, pathId: "wt" });
    expect(await deliverable()).toEqual([expect.objectContaining({ path: "/home/me/os-worktrees/x", parentPath: "/data/moved/api" })]);
    // A repository the worker's scan doesn't find takes the requests on it along.
    await s.t.run(async ({ db }) => { for (let i = 0; i < 101; i++) await db.insert("cliWorktreeOps", { ...revert, requestedBy: s.user._id, pathId: "win", path: "/data/moved\\web", status: "pending", createdAt: Date.now(), updatedAt: Date.now() }); });
    await s.t.mutation(api.cli.profiles.syncRepos, { profileId, sessionId: await s.register("w1", { paths: [{ path: "/data/moved" }] }), path: "/data/moved", repos: [{ path: "/data/moved/api", relativePath: "api" }], apiKey: s.apiKey });
    expect((await deliverable()).map((op) => op.pathId)).toEqual(["wt"]);
    // Repos and worktrees that the new folder lacks: the old place may hold anyone's files, so their threads run in the folder.
    await s.t.run(({ db }) => db.patch("cliThreads", onWorktree, { git: { worktree: { parentPathId: "gone", branch: "x", status: "created", parentPath: "/home/me/os/api" } } }));
    await s.t.run(({ db }) => db.patch("cliProfiles", profileId, { paths: [{ ...root, path: "/data/moved" }] }));
    expect([await target(onRepo), await target(onWorktree)]).toEqual([{ path: "/data/moved", parent: undefined }, { path: "/data/moved", parent: undefined }]);
  });

  // Closest is the one above, whose key already says it has one folder (OS-3415).
  test("a workspace registered with the CLI moves the same way once its worker says it has one folder, and not before", async () => {
    const s = await setup();
    const at = (path: string, oneFolder?: boolean) => s.register("w1", { profileKey: "api", paths: [{ path }], oneFolder });
    await at("/home/me/os");
    const profileId = (await s.profile())._id;
    const threadId = await s.send(profileId);
    const runsIn = async () => (await s.t.query(api.cli.threads.lists.listPendingThreads, { profileId, apiKey: s.apiKey })).find((item) => item._id === threadId)?.workingDirectory;
    // Another folder under the same key may be another checkout, so the thread keeps its own.
    await at("/data/other");
    expect(await runsIn()).toBe("/home/me/os");
    await at("/home/me/os");
    const [root] = (await s.profile()).paths;
    await s.t.run(({ db }) => db.patch("cliThreads", threadId, { pathId: root.id }));
    await at("/data/moved", true);
    expect([(await s.profile()).paths.map(({ id, path }) => [id, path]), await runsIn()]).toEqual([[[root.id, "/data/moved"]], "/data/moved"]);
  });
});
