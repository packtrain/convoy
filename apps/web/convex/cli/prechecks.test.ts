import { beforeEach, describe, expect, test, vi } from "vitest";
import { createTestContext, setupFakeTimers } from "../../convex-testing";
import { buildPathEntry } from "../../convex-testing/builders";
import { api } from "../_generated/api";
import { enqueuePrecheck } from "../lib/prechecks";
import { hashApiKey } from "../lib/access/apiKeys";

const { validate, finish } = vi.hoisted(() => ({ validate: vi.fn(), finish: vi.fn() }));
vi.mock("../tasks/recurrences/core", () => ({ validateRecurrencePrecheck: validate, finishRecurrencePrecheck: finish }));
vi.mock("../automations/runs", () => ({ validateAutomationPrecheck: vi.fn(), finishAutomationPrecheck: vi.fn() }));

async function setup(checkTimeoutSeconds?: number) {
  const ctx = createTestContext();
  const { user, project, asUser, t } = await ctx.setupProject();
  const key = await asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt: Date.now() + 86_400_000 });
  const path = buildPathEntry({ path: "/repo" });
  const profile = await ctx.cliProfile(user._id, project._id, { paths: [path] });
  const session = await ctx.cliSession(profile._id, key.id, { appVersion: "0.258.0" });
  const task = await ctx.task(project._id, user._id);
  const id = await t.run(({ db }) => db.insert("taskRecurrences", {
    taskId: task._id, projectId: project._id, actingUserId: user._id, paused: false,
    rule: { every: 1, unit: "day", weekdays: [], dayOfMonth: 1, month: 0, time: "09:00" },
    timezone: "UTC", firstSlotAt: Date.now(), skippedSinceSpawn: 0, occurrenceIds: [],
    createdAt: Date.now(), updatedAt: Date.now(),
  }));
  const payload = { pathId: path.id, script: "exit 1", checkTimeoutSeconds, env: { TASK: "OS-1" } };
  const enqueue = () => t.run((runCtx) => enqueuePrecheck(runCtx, {
    ...payload, profileId: profile._id, source: { kind: "recurrence", id, requestId: "slot" },
  }));
  await enqueue();
  const ops = await t.run(({ db }) => db.query("cliPrechecks").collect());
  expect(ops).toHaveLength(1);
  const args = { opId: ops[0]._id, sessionId: session._id, apiKey: key.key };
  const move = () => t.run(({ db }) => db.patch("cliProfiles", profile._id, { paths: [{ ...path, path: "/other" }] }));
  return { ctx, t, asUser, args, profile, key, enqueue, move, payload: { ...payload, path: path.path } };
}

describe("threadless prechecks (worktreeOps.complete has no source or claim deadline)", () => {
  setupFakeTimers();
  beforeEach(() => {
    validate.mockResolvedValue(true);
    finish.mockClear();
  });

  test("deduplicates the request, delivers once and accepts only the claiming session", async () => {
    const { ctx, t, args, profile, key, enqueue, payload } = await setup(180);
    await enqueue();
    const list = { profileId: profile._id, apiKey: key.key };
    expect(await t.query(api.cli.prechecks.listPending, list)).toEqual([{ _id: args.opId }]);
    expect(await ctx.asUser(await ctx.user()).query(api.cli.prechecks.listPending, { profileId: profile._id })).toEqual([]);
    await t.run(async ({ db }) => {
      const project = (await db.get("projects", profile.projectId))!;
      const sourceKeyId = await db.insert("apiKeys", { name: "Team", kind: "environment", keyHash: await hashApiKey("machine"), keyPrefix: "machine", createdAt: Date.now() });
      await db.insert("apiKeys", {
        name: "Worker", kind: "project-worker", userId: profile.userId, sourceKeyId, keyHash: await hashApiKey("worker"), keyPrefix: "worker", createdAt: Date.now(),
        scope: { kind: "organization", organizationId: project.organizationId, projectIds: [project._id] },
      });
    });
    expect(await t.query(api.cli.prechecks.listPending, { ...list, apiKey: "worker" })).toEqual([]);
    const other = await ctx.cliSession(profile._id, key.id, { appVersion: "0.258.0" });
    expect(await t.mutation(api.cli.prechecks.claim, args)).toEqual(payload);
    expect(await t.mutation(api.cli.prechecks.claim, args)).toBeNull();
    expect(await t.query(api.cli.prechecks.listPending, list)).toEqual([]);
    await t.mutation(api.cli.prechecks.complete, { ...args, sessionId: other._id, exitCode: 0 });
    expect(finish).not.toHaveBeenCalled();
    const claimed = await t.run(({ db }) => db.get("cliPrechecks", args.opId));
    expect((claimed!.expiresAt - Date.now()) / 1000).toBeCloseTo(240, 0);
    await t.mutation(api.cli.prechecks.complete, { ...args, error: "timeout" });
    await t.mutation(api.cli.prechecks.complete, { ...args, exitCode: 0 });
    expect(finish).toHaveBeenCalledOnce();
    expect(finish.mock.calls[0][2]).toEqual({ error: "Timed out after 180 seconds" });
  });

  test.each(["claim", "complete"])("rejects a remapped path at %s", async (phase) => {
    const { t, args, move } = await setup();
    if (phase === "complete") expect(await t.mutation(api.cli.prechecks.claim, args)).not.toBeNull();
    await move();
    if (phase === "claim") expect(await t.mutation(api.cli.prechecks.claim, args)).toBeNull();
    await t.mutation(api.cli.prechecks.complete, { ...args, exitCode: 0 });
    expect(finish.mock.calls[0][2]).toEqual({ error: expect.any(String) });
  });

  // Closest is the remap above; a worktree keeps its own path when its repository moves (CR OS-3359 #12).
  test("a claim on a worktree names its repository, and fails without one", async () => {
    for (const parentPath of ["/moved", undefined]) {
      const { t, args, profile, payload } = await setup();
      const parent = buildPathEntry({ path: "/moved" });
      await t.run(({ db }) => db.patch("cliProfiles", profile._id, { paths: [...(parentPath ? [parent] : []), { ...profile.paths[0], kind: "worktree" as const, parentPathId: parent.id }] }));
      expect(await t.mutation(api.cli.prechecks.claim, args)).toEqual(parentPath ? { ...payload, checkTimeoutSeconds: 60, parentPath } : null);
      if (!parentPath) continue;
      await t.mutation(api.cli.prechecks.complete, { ...args, error: "moved" });
      expect(finish.mock.lastCall![2]).toEqual({ error: expect.stringContaining("no longer belongs") });
    }
    expect(finish).toHaveBeenCalledTimes(2);
  });

  test.each([false, true])("expires once without retry (claimed: %s)", async (claimed) => {
    const { t, args } = await setup();
    if (claimed) expect(await t.mutation(api.cli.prechecks.claim, args)).not.toBeNull();
    await vi.advanceTimersByTimeAsync((claimed ? 120_000 : 900_000) + 1000);
    await t.finishInProgressScheduledFunctions();
    expect(finish).toHaveBeenCalledOnce();
    expect(finish.mock.calls[0][2]).toEqual({ error: claimed ? "The CLI did not report a precheck result in time" : "No CLI claimed the precheck in time" });
    expect(await t.mutation(api.cli.prechecks.claim, args)).toBeNull();
    await t.mutation(api.cli.prechecks.complete, { ...args, exitCode: 0 });
    expect(finish).toHaveBeenCalledOnce();
  });

  // Closest is "expires once without retry", whose CLI is no Desktop computer that runs projects in turns.
  test("a claim between the deadline and its scheduled check still gets a check that may wait (OS-3357)", async () => {
    const { t, args, profile, payload } = await setup(60);
    const late = () => t.run(({ db }) => db.patch("cliPrechecks", args.opId, { expiresAt: Date.now() - 1 }));
    await t.run(async ({ db }) => {
      const session = (await db.get("cliSessions", args.sessionId))!;
      const environmentId = await db.insert("environments", { userId: profile.userId, scope: "user", name: "Mac", hostname: "mac", mode: "shared", availability: "all", apiKeyId: session.apiKeyId, isDeleted: false, createdAt: 0, isOnline: true, serviceInstanceId: "svc", managedSetup: true });
      await db.patch("cliProfiles", profile._id, { environmentId, onDemand: { instanceId: "svc", appVersion: "0.300.0" } });
    });
    await late();
    expect(await t.mutation(api.cli.prechecks.claim, args)).toEqual(payload);
    // Once claimed it has its own deadline, which no turn moves.
    await late();
    await t.mutation(api.cli.prechecks.complete, { ...args, exitCode: 0 });
    expect(finish.mock.calls[0][2]).toEqual({ error: expect.any(String) });
  });

  test("rejects old CLIs and keys other than the registered session key", async () => {
    const { ctx, t, asUser, args, profile, key } = await setup();
    const old = await ctx.cliSession(profile._id, key.id, { appVersion: "0.257.0" });
    expect(await t.mutation(api.cli.prechecks.claim, { ...args, sessionId: old._id })).toBeNull();
    const second = await asUser.mutation(api.apiKeys.core.create, {
      name: "Other key", expiresAt: Date.now() + 86_400_000,
    });
    expect(await t.mutation(api.cli.prechecks.claim, { ...args, apiKey: second.key })).toBeNull();
    expect(await t.mutation(api.cli.prechecks.claim, args)).not.toBeNull();
    validate.mockResolvedValue(false);
    await t.mutation(api.cli.prechecks.complete, { ...args, exitCode: 0 });
    expect(finish.mock.calls[0][2]).toEqual({ error: expect.any(String) });
  });
});
