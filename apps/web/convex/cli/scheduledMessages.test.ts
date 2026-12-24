import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { createTestContext, type TestContext } from "../../convex-testing";
import type { CliRunFailure } from "../lib/contracts/validators";
import {
  MAX_PENDING_SCHEDULED_MESSAGES,
  MAX_SCHEDULED_MESSAGE_CONTENT_LENGTH,
  MAX_SCHEDULE_HORIZON_MS,
  MIN_SELF_SCHEDULE_DELAY_MS,
  CONTINUATION_CONTENT,
} from "./lib/constants";
import { extendThreadClaimLease } from "./threads/lib/cliThreadsRepo";

const HOUR = 60 * 60 * 1000;

async function setup() {
  const ctx = createTestContext();
  const { user, project, org, asUser, t } = await ctx.setupProject();
  const profile = await ctx.cliProfile(user._id, project._id);
  const thread = await ctx.cliThread(user._id, project._id, profile._id);
  const schedule = (args: { content?: string; sendAt?: number; threadId?: Id<"cliThreads"> } = {}) =>
    asUser.mutation(api.cli.scheduledMessages.schedule, {
      threadId: args.threadId ?? thread._id,
      content: args.content ?? "check usage",
      sendAt: args.sendAt ?? Date.now() + HOUR,
    });
  const userMessages = () =>
    t.run(async (run) =>
      (await run.db.query("cliMessages").collect()).filter((row) => row.threadId === thread._id && row.role === "user")
    );
  const row = (id: Id<"cliScheduledMessages">) => t.run((run) => run.db.get("cliScheduledMessages", id));
  const pending = () => asUser.query(api.cli.scheduledMessages.listPending, { threadId: thread._id });
  const drain = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  return { ctx, t, user, org, project, profile, thread, asUser, schedule, userMessages, row, pending, drain };
}

async function removeOwnerAccess(t: TestContext["t"], userId: Id<"users">, projectId: Id<"projects">, orgId: Id<"organizations">) {
  await t.run(async (run) => {
    for (const member of await run.db.query("projectMembers").collect()) {
      if (member.projectId === projectId && member.userId === userId) await run.db.delete("projectMembers", member._id);
    }
    for (const member of await run.db.query("organizationMembers").collect()) {
      if (member.organizationId === orgId && member.userId === userId) await run.db.delete("organizationMembers", member._id);
    }
  });
}

describe("scheduled thread messages (OS-2661)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("schedule lists the row, queues nothing, then fires as a normal queued message", async () => {
    const { schedule, pending, userMessages, drain, row, t, thread } = await setup();
    const sendAt = Date.now() + HOUR;
    const id = await schedule({ sendAt });

    expect(await pending()).toEqual([expect.objectContaining({ _id: id, content: "check usage", sendAt })]);
    expect(await userMessages()).toEqual([]);

    await drain();

    const [message] = await userMessages();
    expect(message?.processedAt).toBeUndefined();
    const chunks = await t.run(async (run) => (await run.db.query("cliMessageChunks").collect()).filter((chunk) => chunk.messageId === message?._id));
    expect(chunks.map((chunk) => chunk.data)).toEqual(["check usage"]);
    expect(message?.sentBy).toBeUndefined();
    expect((await row(id))?.sentAt).toBeDefined();
    expect(await pending()).toEqual([]);
    const after = await t.run((run) => run.db.get("cliThreads", thread._id));
    expect(after?.hasPendingUserMessages).toBe(true);
    expect(after?.status).toBe("pending");
  });

  test("an agent may schedule onto its own thread, which an immediate send still rejects", async () => {
    const { asUser, t, thread, userMessages, drain } = await setup();
    const { key: apiKey } = await asUser.mutation(api.apiKeys.core.create, {
      name: "MCP",
      expiresAt: Date.now() + 30 * 24 * HOUR,
    });
    const sentBy = { kind: "thread" as const, threadId: thread._id };

    await expect(t.mutation(api.cli.messages.send, { threadId: thread._id, content: "now", sentBy, apiKey })).rejects.toThrow(
      "To wake yourself later, pass sendAt"
    );
    // A self-send a moment ahead is the OS-1890 loop with a delay of nothing.
    await expect(
      t.mutation(api.cli.scheduledMessages.schedule, {
        threadId: thread._id,
        content: "wake up",
        sendAt: Date.now() + MIN_SELF_SCHEDULE_DELAY_MS - 1000,
        sentBy,
        apiKey,
      })
    ).rejects.toThrow("at least 5 minutes ahead");
    await t.mutation(api.cli.scheduledMessages.schedule, {
      threadId: thread._id,
      content: "wake up",
      sendAt: Date.now() + MIN_SELF_SCHEDULE_DELAY_MS + 1000,
      sentBy,
      apiKey,
    });
    await drain();

    expect((await userMessages()).map((message) => message.sentBy)).toEqual([sentBy]);
  });

  test("rejects a past or too-far send time, long content, another user's thread or sender, a group, a lane thread, and past the cap", async () => {
    const { ctx, schedule, user, project, profile, asUser, thread } = await setup();
    await expect(schedule({ sendAt: Date.now() - 1 })).rejects.toThrow("The send time must be in the future");
    await expect(schedule({ sendAt: Date.now() + MAX_SCHEDULE_HORIZON_MS + HOUR })).rejects.toThrow("at most a year ahead");
    await expect(schedule({ content: "x".repeat(MAX_SCHEDULED_MESSAGE_CONTENT_LENGTH + 1) })).rejects.toThrow(
      `at most ${MAX_SCHEDULED_MESSAGE_CONTENT_LENGTH} characters`
    );

    const other = await ctx.user();
    const theirs = await ctx.cliThread(other._id, project._id, profile._id);
    await expect(schedule({ threadId: theirs._id })).rejects.toThrow("Not authorized");
    await expect(
      asUser.mutation(api.cli.scheduledMessages.schedule, {
        threadId: thread._id,
        content: "hi",
        sendAt: Date.now() + HOUR,
        sentBy: { kind: "thread", threadId: theirs._id },
      })
    ).rejects.toThrow("Source thread not found");

    const { runId } = await ctx.workflowRun(user._id, project._id, profile._id);
    const lane = await ctx.cliThread(user._id, project._id, profile._id, { workflowRunId: runId, workflowLaneId: "lane-1" });
    await expect(schedule({ threadId: lane._id })).rejects.toThrow("Workflow threads cannot have scheduled messages");

    const group = await ctx.cliThread(user._id, project._id, profile._id, { kind: "group", status: "completed" });
    await expect(schedule({ threadId: group._id })).rejects.toThrow("Groups and workflow runs cannot receive messages");

    for (let index = 0; index < MAX_PENDING_SCHEDULED_MESSAGES; index++) {
      await schedule();
    }
    await expect(schedule()).rejects.toThrow(`at most ${MAX_PENDING_SCHEDULED_MESSAGES} scheduled messages`);
  });

  test("Send now queues it at once and cancels the job", async () => {
    const { asUser, schedule, userMessages, drain, pending } = await setup();
    const id = await schedule();

    await asUser.mutation(api.cli.scheduledMessages.sendNow, { scheduledMessageId: id });
    expect(await userMessages()).toHaveLength(1);
    expect(await pending()).toEqual([]);

    await drain();
    expect(await userMessages()).toHaveLength(1);
    await expect(asUser.mutation(api.cli.scheduledMessages.sendNow, { scheduledMessageId: id })).rejects.toThrow(
      "Scheduled message not found"
    );
  });

  test("Send now on a thread whose profile is gone fails, keeps the row, and the job drops it later", async () => {
    const { asUser, schedule, userMessages, drain, row, t, profile } = await setup();
    const id = await schedule();
    await t.run((run) => run.db.patch("cliProfiles", profile._id, { isDeleted: true }));

    await expect(asUser.mutation(api.cli.scheduledMessages.sendNow, { scheduledMessageId: id })).rejects.toThrow(
      "This thread can no longer receive messages"
    );
    expect((await row(id))?.scheduledFunctionId).toBeDefined();

    await drain();
    expect(await row(id)).toBeNull();
    expect(await userMessages()).toEqual([]);
  });

  test("listPending is empty for another user and for a signed-out caller", async () => {
    const { ctx, t, schedule, thread } = await setup();
    await schedule();
    const stranger = await ctx.user();

    expect(await ctx.asUser(stranger).query(api.cli.scheduledMessages.listPending, { threadId: thread._id })).toEqual([]);
    expect(await t.query(api.cli.scheduledMessages.listPending, { threadId: thread._id })).toEqual([]);
  });

  test("a fire releases a held queue, like any send (OS-1374)", async () => {
    const { schedule, drain, t, thread } = await setup();
    await schedule();
    await t.run((run) => run.db.patch("cliThreads", thread._id, { queueHeldAt: Date.now() }));

    await drain();
    expect((await t.run((run) => run.db.get("cliThreads", thread._id)))?.queueHeldAt).toBeUndefined();
  });

  test("deleting the thread cancels and deletes its pending rows", async () => {
    const { asUser, schedule, userMessages, drain, row, thread } = await setup();
    const id = await schedule();

    await asUser.mutation(api.cli.threads.core.remove, { threadId: thread._id });
    expect(await row(id)).toBeNull();
    await drain();
    expect(await userMessages()).toEqual([]);
  });

  test("Delete removes the row and cancels the job", async () => {
    const { asUser, schedule, userMessages, drain, row, ctx } = await setup();
    const id = await schedule();

    const stranger = await ctx.user();
    await expect(
      ctx.asUser(stranger).mutation(api.cli.scheduledMessages.remove, { scheduledMessageId: id })
    ).rejects.toThrow("Not authorized");

    await asUser.mutation(api.cli.scheduledMessages.remove, { scheduledMessageId: id });
    expect(await row(id)).toBeNull();
    await drain();
    expect(await userMessages()).toEqual([]);
  });

  test("firing after the thread was deleted sends nothing and drops the row", async () => {
    const { schedule, userMessages, drain, row, t, thread } = await setup();
    const id = await schedule();
    await t.run((run) => run.db.patch("cliThreads", thread._id, { isDeleted: true }));

    await drain();
    expect(await userMessages()).toEqual([]);
    expect(await row(id)).toBeNull();
  });

  test("firing after the profile was deleted sends nothing and drops the row", async () => {
    const { schedule, userMessages, drain, row, t, profile } = await setup();
    const id = await schedule();
    await t.run((run) => run.db.patch("cliProfiles", profile._id, { isDeleted: true }));

    await drain();
    expect(await userMessages()).toEqual([]);
    expect(await row(id)).toBeNull();
  });

  test("firing after the owner lost the project sends nothing and drops the row", async () => {
    const { schedule, userMessages, drain, row, t, user, project, org } = await setup();
    const id = await schedule();
    await removeOwnerAccess(t, user._id, project._id, org._id);

    await drain();
    expect(await userMessages()).toEqual([]);
    expect(await row(id)).toBeNull();
  });
});

describe("usage-limit continuation (OS-2662)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function setupFailingThread(options: { continueAfterUsageLimit?: boolean; continueAfterApiError?: boolean } = {}) {
    const base = await setup();
    const { ctx, t, asUser, profile, thread } = base;
    const { id: apiKeyId, key: apiKey } = await asUser.mutation(api.apiKeys.core.create, {
      name: "CLI Key",
      expiresAt: Date.now() + 30 * 24 * HOUR,
    });
    const session = await ctx.cliSession(profile._id, apiKeyId);
    if (Object.keys(options).length > 0) await asUser.mutation(api.users.preferences.upsert, options);
    const claimThread = () =>
      t.run(async (run) => {
        await run.db.patch("cliThreads", thread._id, {
          status: "streaming",
          claimedBySessionId: session._id,
          processingState: "streaming",
        });
        await extendThreadClaimLease(run, thread._id, Date.now() + 60_000);
      });
    // A fresh claimed run; `cliModel` is the model value the run used.
    const startRun = async (run: { cliModel?: string; cliType?: "claude-code" | "codex"; costRecordedAt?: number; codexModelState?: { model: string; source: "runtime" } } = {}) => {
      await claimThread();
      return ctx.cliMessage(thread._id, profile._id, {
        role: "assistant",
        status: "streaming",
        claimedBySessionId: session._id,
        ...run,
      });
    };
    // Each call is a fresh claimed run that fails.
    const fail = async (failure?: CliRunFailure, diagnostics?: string, run?: Parameters<typeof startRun>[0]) => {
      const message = await startRun(run);
      await t.mutation(api.cli.messages.fail, {
        messageId: message._id,
        sessionId: session._id,
        errorMessage: "You've hit your limit",
        apiKey,
        ...(failure ? { failure } : {}),
        ...(diagnostics ? { diagnostics } : {}),
      });
      return message._id;
    };
    const complete = async (message: Awaited<ReturnType<typeof startRun>>) => {
      await claimThread();
      await t.mutation(api.cli.messages.complete, { messageId: message._id, sessionId: session._id, apiKey });
    };
    const releaseClaim = () => t.mutation(api.cli.threads.runControl.releaseClaim, { threadId: thread._id, sessionId: session._id, apiKey });
    const keyUsageLimits = async () => (await asUser.query(api.cli.profiles.get, { profileId: profile._id }))?.keyUsageLimits;
    return { ...base, fail, startRun, complete, releaseClaim, keyUsageLimits };
  }

  test("with the setting off (the default), a usage-limit failure schedules nothing; the message keeps the reason (OS-2837)", async () => {
    const { fail, pending, asUser, thread } = await setupFailingThread();
    const usageLimit = await fail({ reason: "usageLimit", resetsAt: Date.now() + HOUR });
    expect(await pending()).toEqual([]);
    const apiError = await fail({ reason: "apiError" }, "reason=result_success detail=API Error: 529");
    // The CLI bounds diagnostics; the server caps them again (OS-2840).
    const other = await fail(undefined, "x".repeat(5000));

    const { envelopes } = await asUser.query(api.cli.messages.listEnvelopesByThread, { threadId: thread._id });
    const envelopeOf = (id: Id<"cliMessages">) => envelopes.find((envelope) => envelope._id === id);
    expect([usageLimit, apiError, other].map((id) => envelopeOf(id)?.failureReason)).toEqual(["usageLimit", "apiError", undefined]);
    expect(envelopeOf(usageLimit)?.errorDiagnostics).toBeUndefined();
    expect(envelopeOf(apiError)?.errorDiagnostics).toBe("reason=result_success detail=API Error: 529");
    expect(envelopeOf(other)?.errorDiagnostics).toHaveLength(2048);
  });

  test("a usage limit is remembered on the connection per runtime, key and model; other failures are not (OS-2974)", async () => {
    const { fail, keyUsageLimits, ctx, user, project, profile, asUser } = await setupFailingThread();
    const resetsAt = Date.now() + HOUR;
    await fail({ reason: "usageLimit", resetsAt, limitResetsAt: resetsAt, scope: "account" }, undefined, { cliModel: "opus-5-5@work" });
    await fail({ reason: "usageLimit", scope: "model" }, undefined, { cliModel: "opus-5-5" });
    // No scope (an older CLI) counts as model-only; Codex is scoped like Claude.
    await fail({ reason: "usageLimit" }, undefined, { cliType: "codex", cliModel: "gpt-5.3-codex-spark" });
    // Not recorded: an API error, a value that does not parse, a model-only limit without a model.
    await fail({ reason: "apiError" }, undefined, { cliModel: "sonnet-5-5" });
    await fail({ reason: "usageLimit", scope: "account" }, undefined, { cliModel: "nope@bad key" });
    await fail({ reason: "usageLimit", scope: "model" });
    // Codex served another model than the one asked for, so a model-only limit can't be placed.
    await fail({ reason: "usageLimit", scope: "model" }, undefined, { cliType: "codex", cliModel: "gpt-6-sol", codexModelState: { model: "gpt-6.3-astra", source: "runtime" } });
    const recordedAt = expect.any(Number);
    expect(await keyUsageLimits()).toEqual([
      { cliType: "claude-code", key: "work", resetsAt, recordedAt },
      { cliType: "claude-code", model: "opus-5-5", recordedAt },
      { cliType: "codex", model: "gpt-5.3-codex-spark", recordedAt },
    ]);
    // A new composer reads the list; another connection advertising the same key name stays clean.
    const lastKnownClis = [{ type: "claude-code" as const, version: "2.1.325", provider: "anthropic" as const, keys: [{ name: "work", provider: "anthropic" as const }] }];
    const other = await ctx.cliProfile(user._id, project._id, { profileKey: "other", lastKnownClis });
    const listed = await asUser.query(api.cli.profiles.listByProject, { projectId: project._id });
    expect(listed.find((row) => row._id === profile._id)?.keyUsageLimits).toHaveLength(3);
    const otherRow = listed.find((row) => row._id === other._id);
    expect(otherRow?.availableClis).toEqual(lastKnownClis);
    expect(otherRow?.keyUsageLimits).toBeUndefined();

    // A newer limit on the same scope replaces the older one; expired entries go on the next write.
    vi.setSystemTime(Date.now() + 2 * HOUR);
    const laterReset = Date.now() + 3 * HOUR;
    await fail({ reason: "usageLimit", limitResetsAt: laterReset, scope: "account" }, undefined, { cliModel: "sonnet-5-5@work" });
    expect(await keyUsageLimits()).toEqual([{ cliType: "claude-code", key: "work", resetsAt: laterReset, recordedAt }]);
  });

  test("a later successful run on the same key clears the limit; older, usage-free or other-scope runs do not (OS-2974)", async () => {
    const { fail, startRun, complete, keyUsageLimits } = await setupFailingThread();
    const before = await startRun({ cliModel: "opus-5-5@work", costRecordedAt: Date.now() });
    vi.setSystemTime(Date.now() + 1000);
    await fail({ reason: "usageLimit", scope: "account" }, undefined, { cliModel: "opus-5-5@work" });
    await fail({ reason: "usageLimit", scope: "model" }, undefined, { cliModel: "opus-5-5" });
    const limits = await keyUsageLimits();
    expect(limits).toHaveLength(2);
    vi.setSystemTime(Date.now() + 1000);

    // Claimed before the limit was recorded: older evidence.
    await complete(before);
    // No recorded usage (`/usage`, a script step); another key; another model on Default.
    await complete(await startRun({ cliModel: "opus-5-5@work" }));
    await complete(await startRun({ cliModel: "opus-5-5@other", costRecordedAt: Date.now() }));
    await complete(await startRun({ cliModel: "sonnet-5-5", costRecordedAt: Date.now() }));
    expect(await keyUsageLimits()).toEqual(limits);

    // Another model on the key clears its account-wide limit; the model's own run clears its model-only one.
    await complete(await startRun({ cliModel: "sonnet-5-5@work", costRecordedAt: Date.now() }));
    await complete(await startRun({ cliModel: "opus-5-5", costRecordedAt: Date.now() }));
    expect(await keyUsageLimits()).toBeUndefined();
  });

  test("with the setting on, it schedules a continuation 5 minutes after the reset, which fires as a usage-limit message", async () => {
    const { fail, pending, drain, userMessages, t, thread } = await setupFailingThread({ continueAfterUsageLimit: true });
    const resetsAt = Date.now() + 2 * HOUR;
    await fail({ reason: "usageLimit", resetsAt });

    expect(await pending()).toEqual([
      expect.objectContaining({ content: CONTINUATION_CONTENT, sendAt: resetsAt + 5 * 60_000, sentBy: { kind: "usageLimit" } }),
    ]);
    expect((await t.run((run) => run.db.get("cliThreads", thread._id)))?.status).toBe("failed");

    await drain();
    expect((await userMessages()).map((message) => message.sentBy)).toEqual([{ kind: "usageLimit" }]);
  });

  // Closest is the test above, whose thread has nothing queued behind the failed run.
  test("a continuation that fires runs before the queue its failed run held (OS-3288)", async () => {
    const { ctx, fail, drain, userMessages, asUser, t, thread, profile, releaseClaim } = await setupFailingThread({ continueAfterUsageLimit: true });
    const queued = await ctx.cliMessage(thread._id, profile._id, { role: "user" });
    await fail({ reason: "usageLimit", resetsAt: Date.now() + HOUR });
    await releaseClaim();
    const read = () => t.run((run) => run.db.get("cliThreads", thread._id));
    // `fire` drops the continuation of a thread that is no longer failed.
    expect(await read()).toMatchObject({ status: "failed", queueHeldAt: expect.any(Number) });

    await drain();
    expect(await read()).toMatchObject({ status: "pending", hasPendingUserMessages: true });
    expect((await read())?.queueHeldAt).toBeUndefined();
    const waiting = (await userMessages()).filter((message) => message.processedAt === undefined);
    expect(waiting.map((message) => message._id === queued._id ? "queued" : message.sentBy?.kind)).toEqual(["queued", "usageLimit"]);
    const offered = await asUser.query(api.cli.messages.listUnprocessedUserMessages, { threadId: thread._id });
    expect(offered.map((message) => message.sentBy?.kind)).toEqual(["usageLimit"]);
  });

  test("without a reset time it waits an hour; a reset already past waits only the 5 minutes", async () => {
    const { fail, pending, asUser } = await setupFailingThread({ continueAfterUsageLimit: true });
    await fail({ reason: "usageLimit" });
    const [first] = await pending();
    expect(first!.sendAt - first!.createdAt).toBe(HOUR);

    await asUser.mutation(api.cli.scheduledMessages.remove, { scheduledMessageId: first!._id });
    await fail({ reason: "usageLimit", resetsAt: Date.now() - HOUR });
    const [second] = await pending();
    expect(second!.sendAt - second!.createdAt).toBe(5 * 60_000);
  });

  test("skips a lane thread, a group, and a thread at the pending cap; a reset past the horizon waits an hour", async () => {
    const { ctx, t, user, project, profile, thread, schedule, pending } = await setupFailingThread({ continueAfterUsageLimit: true });
    const continueOn = (threadId: Id<"cliThreads">, resetsAt?: number) =>
      t.mutation(internal.cli.scheduledMessages.scheduleContinuation, { threadId, failure: { reason: "usageLimit", resetsAt } });
    const rowsOf = (threadId: Id<"cliThreads">) =>
      t.run(async (run) => (await run.db.query("cliScheduledMessages").collect()).filter((row) => row.threadId === threadId));

    const { runId } = await ctx.workflowRun(user._id, project._id, profile._id);
    const lane = await ctx.cliThread(user._id, project._id, profile._id, { workflowRunId: runId, workflowLaneId: "lane-1" });
    const group = await ctx.cliThread(user._id, project._id, profile._id, { kind: "group", status: "completed" });
    await continueOn(lane._id);
    await continueOn(group._id);
    expect(await rowsOf(lane._id)).toEqual([]);
    expect(await rowsOf(group._id)).toEqual([]);

    await continueOn(thread._id, Date.now() + MAX_SCHEDULE_HORIZON_MS + HOUR);
    const [far] = await pending();
    expect(far!.sendAt - far!.createdAt).toBe(HOUR);

    const other = await ctx.cliThread(user._id, project._id, profile._id);
    for (let index = 0; index < MAX_PENDING_SCHEDULED_MESSAGES; index++) {
      await schedule({ threadId: other._id });
    }
    await continueOn(other._id);
    expect((await rowsOf(other._id)).some((row) => row.sentBy?.kind === "usageLimit")).toBe(false);
  });

  test("a continuation is dropped unsent when the thread is no longer failed at its send time; Send now still sends", async () => {
    const { fail, pending, drain, userMessages, t, thread, asUser } = await setupFailingThread({ continueAfterUsageLimit: true });
    await fail({ reason: "usageLimit", resetsAt: Date.now() + HOUR });
    const [first] = await pending();
    // The user resumed by hand and that run finished.
    await t.run((run) => run.db.patch("cliThreads", thread._id, { status: "completed" }));

    await drain();
    expect(await userMessages()).toEqual([]);
    expect(await t.run((run) => run.db.get("cliScheduledMessages", first!._id))).toBeNull();

    await fail({ reason: "usageLimit", resetsAt: Date.now() + HOUR });
    await t.run((run) => run.db.patch("cliThreads", thread._id, { status: "completed" }));
    const [second] = await pending();
    await asUser.mutation(api.cli.scheduledMessages.sendNow, { scheduledMessageId: second!._id });
    expect((await userMessages()).map((message) => message.sentBy)).toEqual([{ kind: "usageLimit" }]);
  });

  // Closest is the fire-time drop above; this is the send-time drop, a different trigger (OS-2837).
  test("continuing a failed thread by hand drops its pending continuations, so the next failure schedules its own", async () => {
    const { fail, pending, asUser, thread, schedule } = await setupFailingThread({ continueAfterUsageLimit: true, continueAfterApiError: true });
    await fail({ reason: "usageLimit", resetsAt: Date.now() + 2 * HOUR });
    await fail({ reason: "apiError" });
    await schedule({ content: "check usage" });
    expect((await pending()).map((row) => row.sentBy?.kind)).toEqual(["apiError", undefined, "usageLimit"]);

    await asUser.mutation(api.cli.messages.send, { threadId: thread._id, content: "Continue where you stopped.", cliModel: "opus-5-5@mantle" });
    expect((await pending()).map((row) => row.content)).toEqual(["check usage"]);

    // The run on the new key hits its own limit: its reset is the one scheduled.
    const resetsAt = Date.now() + 3 * HOUR;
    await fail({ reason: "usageLimit", resetsAt });
    expect((await pending()).find((row) => row.sentBy?.kind === "usageLimit")?.sendAt).toBe(resetsAt + 5 * 60_000);
  });

  // Closest is the send above; these resume the thread without sending. An old timer left behind
  // would release the hold of a later failure that asked for no continuation.
  test.each(["Send now", "Retry", "Edit and resend"] as const)("%s on a failed thread drops its pending continuations too (OS-3288)", async (action) => {
    const { ctx, fail, pending, asUser, thread, profile, schedule, t } = await setupFailingThread({ continueAfterApiError: true });
    const message = await ctx.cliMessage(thread._id, profile._id, { role: "user", ...(action === "Send now" ? {} : { processedAt: Date.now(), runId: "run-1" }) });
    const failedId = await fail({ reason: "apiError" });
    await schedule({ content: "check usage" });
    expect((await pending()).map((row) => row.sentBy?.kind)).toEqual(["apiError", undefined]);

    if (action === "Send now") await asUser.mutation(api.cli.threads.runControl.releaseQueueHold, { threadId: thread._id });
    else if (action === "Retry") await asUser.mutation(api.cli.messages.retry, { messageId: failedId });
    else await asUser.mutation(api.cli.messages.editLastResend, { messageId: message._id, content: "again" });

    expect((await t.run((run) => run.db.get("cliThreads", thread._id)))?.status).toBe("pending");
    expect((await pending()).map((row) => row.content)).toEqual(["check usage"]);
  });

  test("a failure without the usage-limit reason schedules nothing, even with the setting on", async () => {
    const { fail, pending } = await setupFailingThread({ continueAfterUsageLimit: true });
    await fail();
    expect(await pending()).toEqual([]);
  });

  test("one pending continuation at a time, at most 3 in 24 hours, and the window slides", async () => {
    const { fail, pending, t } = await setupFailingThread({ continueAfterUsageLimit: true });
    const failAtLimit = () => fail({ reason: "usageLimit", resetsAt: Date.now() + HOUR });
    // Fired by hand: draining would also run unrelated jobs days ahead and move the clock. The
    // next run takes the fired message, so the thread's next failure leaves nothing queued.
    const fireAll = async () => {
      for (const { _id } of await pending()) {
        await t.mutation(internal.cli.scheduledMessages.fire, { scheduledMessageId: _id });
      }
      await t.run(async (run) => {
        for (const message of await run.db.query("cliMessages").collect()) {
          if (message.role === "user" && message.processedAt === undefined) await run.db.patch("cliMessages", message._id, { processedAt: Date.now() });
        }
      });
    };

    await failAtLimit();
    await failAtLimit();
    expect(await pending()).toHaveLength(1);

    for (let fired = 1; fired < 3; fired++) {
      await fireAll();
      await failAtLimit();
    }
    await fireAll();
    await failAtLimit();
    expect(await pending()).toEqual([]);

    vi.setSystemTime(Date.now() + 24 * HOUR + 1);
    await failAtLimit();
    expect(await pending()).toHaveLength(1);
  });

  // Same rules as the usage limit above; only the setting, the delays, and the cap differ.
  test("an API error backs off 5, 10, 15, 15, 15, 15 minutes behind its own setting, then the thread stays failed (OS-2798)", async () => {
    const { fail, pending, t, thread, userMessages, asUser } = await setupFailingThread({ continueAfterUsageLimit: true });
    await fail({ reason: "apiError" });
    expect(await pending()).toEqual([]);

    await asUser.mutation(api.users.preferences.upsert, { continueAfterApiError: true });
    const delays: number[] = [];
    for (let attempt = 0; attempt < 7; attempt++) {
      await fail({ reason: "apiError" });
      await fail({ reason: "apiError" });
      const rows = await pending();
      if (rows.length === 0) break;
      expect(rows).toEqual([expect.objectContaining({ content: CONTINUATION_CONTENT, sentBy: { kind: "apiError" } })]);
      delays.push((rows[0]!.sendAt - rows[0]!.createdAt) / 60_000);
      await t.mutation(internal.cli.scheduledMessages.fire, { scheduledMessageId: rows[0]!._id });
      await t.run(async (run) => {
        for (const message of await run.db.query("cliMessages").collect()) {
          if (message.role === "user" && message.processedAt === undefined) await run.db.patch("cliMessages", message._id, { processedAt: Date.now() });
        }
      });
    }
    expect(delays).toEqual([5, 10, 15, 15, 15, 15]);
    expect((await userMessages()).map((message) => message.sentBy)).toEqual(Array(6).fill({ kind: "apiError" }));

    // A fresh streak, dropped unsent once the user resumed by hand.
    vi.setSystemTime(Date.now() + 24 * HOUR);
    await fail({ reason: "apiError" });
    const [fresh] = await pending();
    expect(fresh!.sendAt - fresh!.createdAt).toBe(5 * 60_000);
    await t.run((run) => run.db.patch("cliThreads", thread._id, { status: "completed" }));
    await t.mutation(internal.cli.scheduledMessages.fire, { scheduledMessageId: fresh!._id });
    expect(await t.run((run) => run.db.get("cliScheduledMessages", fresh!._id))).toBeNull();
  });
});
