import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { createTestContext, setupFakeTimers } from "../../../convex-testing";
import { MAX_SUBSCRIPTION_FAILURES } from "./lib/cliThreadsRepo";

setupFakeTimers();
afterEach(() => vi.unstubAllEnvs());

const PATHS = { paths: [{ id: "path-1", path: "/repo/path-1", label: "path-1" }] };
const childArgs = (profileId: Id<"cliProfiles">) => ({ profileId, pathId: "path-1", cliType: "claude-code" as const, content: "Fix the login bug" });

async function setup() {
  vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
  const ctx = createTestContext();
  const { user, project, asUser, t } = await ctx.setupProject();
  const key = await asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt: Date.now() + 86_400_000 });
  const profile = await ctx.cliProfile(user._id, project._id, PATHS);
  const session = await ctx.cliSession(profile._id, key.id);
  const spawner = await ctx.cliThread(user._id, project._id, profile._id, { status: "completed", pathId: "path-1", title: "Coordinator" });
  // The run's signed context names the caller (docs/specs/thread-subscriptions.md#subscribing).
  const { token } = await ctx.threadContext(user._id, project._id, spawner._id);
  const spawn = (subscribe?: ("finished" | "failed" | "stopped")[], options: { source?: Id<"cliThreads">; attributionToken?: string } = {}) => {
    const source = options.source ?? spawner._id;
    return asUser.mutation(api.cli.threads.groups.addThreadToGroup, {
      sourceThreadId: source, spawnedByThreadId: source, attributionToken: "attributionToken" in options ? options.attributionToken : token,
      ...(subscribe ? { subscribe } : {}), ...childArgs(profile._id),
    });
  };
  return { ctx, user, project, asUser, t, apiKey: key.key, profile, session, spawner, token, spawn };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** Ingest, then the deliveries it scheduled. */
async function drain(t: Setup["t"]) {
  for (let i = 0; i < 2; i++) {
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
  }
}

/** Start a run on the child and return its assistant message, with `reply` as its text. */
async function startRun(s: Setup, threadId: Id<"cliThreads">, reply?: string) {
  await s.t.run((c) => c.db.patch("cliThreads", threadId, {
    status: "streaming", processingState: "streaming", hasPendingUserMessages: false,
    claimedBySessionId: s.session._id,
  }));
  await s.t.run(async (c) => {
    const lease = await c.db.query("cliThreadClaimLeases").withIndex("by_threadId", (q) => q.eq("threadId", threadId)).unique();
    if (lease) await c.db.patch("cliThreadClaimLeases", lease._id, { expiresAt: Date.now() + 60_000 });
    else await c.db.insert("cliThreadClaimLeases", { threadId, expiresAt: Date.now() + 60_000 });
  });
  // The first message was claimed with the run.
  await s.t.run(async (c) => {
    for (const row of await c.db.query("cliMessages").withIndex("by_thread_and_createdAt", (q) => q.eq("threadId", threadId)).collect()) {
      if (row.role === "user" && row.processedAt === undefined) await c.db.patch("cliMessages", row._id, { processedAt: Date.now() });
    }
  });
  const message = await s.ctx.cliMessage(threadId, s.profile._id, { role: "assistant", status: "streaming", claimedBySessionId: s.session._id, runId: crypto.randomUUID() });
  await s.t.run((c) => c.db.patch("cliThreads", threadId, { activeAssistantMessageId: message._id }));
  if (reply) {
    await s.t.run((c) => c.db.insert("cliMessageChunks", {
      messageId: message._id, threadId, profileId: s.profile._id, chunkOrder: 0, type: "assistant", data: "{}",
      normalizedEvent: { kind: "text", text: reply }, timestamp: Date.now(), createdAt: Date.now(),
    }));
  }
  return message;
}

async function finishRun(s: Setup, threadId: Id<"cliThreads">, reply?: string) {
  const message = await startRun(s, threadId, reply);
  await s.t.mutation(api.cli.messages.complete, { messageId: message._id, sessionId: s.session._id, apiKey: s.apiKey });
  await drain(s.t);
}

async function failRun(s: Setup, threadId: Id<"cliThreads">, options: { drain?: boolean } = {}) {
  const message = await startRun(s, threadId);
  await s.t.mutation(api.cli.messages.fail, { messageId: message._id, sessionId: s.session._id, errorMessage: "Process exited with code 1", apiKey: s.apiKey });
  if (options.drain !== false) await drain(s.t);
  return message;
}

/** The subscription messages queued into `threadId`, as text. */
async function subscriptionMessages(s: Setup, threadId: Id<"cliThreads">) {
  return s.t.run(async (c) => {
    const rows = await c.db.query("cliMessages").withIndex("by_thread_and_role_and_createdAt", (q) => q.eq("threadId", threadId).eq("role", "user")).collect();
    const sent = rows.filter((row) => row.sentBy?.kind === "threadSubscription");
    return Promise.all(sent.map(async (row) => {
      const chunks = await c.db.query("cliMessageChunks").withIndex("by_thread_and_message_and_chunkOrder", (q) => q.eq("threadId", threadId).eq("messageId", row._id)).collect();
      return { sentBy: row.sentBy, text: chunks.map((chunk) => chunk.data).join("") };
    }));
  });
}

const getThread = (s: Setup, threadId: Id<"cliThreads">) => s.t.run((c) => c.db.get("cliThreads", threadId));

const firstLines = (messages: { text: string }[]) => messages.map((m) => m.text.split("\n")[0]);

describe("subscribing at creation (OS-3031)", () => {
  test("the caller's own thread is the subscriber, even when --source names another thread; events deduplicated", async () => {
    const s = await setup();
    const other = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, { status: "completed", pathId: "path-1" });
    const { threadId } = await s.spawn(["finished", "failed", "finished"], { source: other._id });
    expect((await getThread(s, threadId))?.subscribers).toEqual([{ threadId: s.spawner._id, events: ["finished", "failed"] }]);
    const { threadId: plain } = await s.spawn();
    expect((await getThread(s, plain))?.subscribers).toBeUndefined();
    // No --source at all: a plain create subscribes the caller too.
    const alone = await s.asUser.mutation(api.cli.threads.core.create, { ...childArgs(s.profile._id), attributionToken: s.token, subscribe: ["stopped"] });
    expect((await getThread(s, alone))?.subscribers).toEqual([{ threadId: s.spawner._id, events: ["stopped"] }]);
  });

  test("fails closed without a valid thread context, and creates no thread", async () => {
    const s = await setup();
    const before = (await s.t.run((c) => c.db.query("cliThreads").collect())).length;
    const noContext = /Subscribe from an agent's run in a Convoy thread/;
    await expect(s.spawn(["finished"], { attributionToken: undefined })).rejects.toThrow(noContext);
    await expect(s.spawn(["finished"], { attributionToken: "forged.token" })).rejects.toThrow(noContext);
    // The MCP endpoint's own token names no thread.
    const mcpClient = await s.t.run(async () => (await import("../../lib/access/threadContext")).signThreadContext({ kind: "mcpClient", userId: s.user._id, issuedAt: Date.now() }));
    await expect(s.spawn(["finished"], { attributionToken: mcpClient ?? undefined })).rejects.toThrow(noContext);
    vi.stubEnv("THREAD_CONTEXT_SECRET", "");
    await expect(s.spawn(["finished"])).rejects.toThrow(/THREAD_CONTEXT_SECRET/);
    expect((await s.t.run((c) => c.db.query("cliThreads").collect())).length).toBe(before);
  });

  test("refuses a caller thread outside the new thread's project, a workflow lane, and an empty event list", async () => {
    const s = await setup();
    const elsewhere = await s.ctx.project(s.project.organizationId, s.user._id);
    const outside = await s.ctx.cliThread(s.user._id, elsewhere._id, (await s.ctx.cliProfile(s.user._id, elsewhere._id))._id);
    const { token: outsideToken } = await s.ctx.threadContext(s.user._id, elsewhere._id, outside._id);
    await expect(s.spawn(["finished"], { attributionToken: outsideToken })).rejects.toThrow("A thread can subscribe only to threads in its own project");
    const { runId } = await s.ctx.workflowRun(s.user._id, s.project._id, s.profile._id);
    const lane = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, { workflowRunId: runId });
    const { token: laneToken } = await s.ctx.threadContext(s.user._id, s.project._id, lane._id);
    await expect(s.spawn(["finished"], { attributionToken: laneToken })).rejects.toThrow("A workflow's step thread can't subscribe");
    await expect(s.spawn([])).rejects.toThrow("Name at least one event to subscribe to");
  });
});

describe("subscribing over MCP (OS-3031)", () => {
  test("the request's thread context header names the subscriber; without it the create is refused", async () => {
    const s = await setup();
    const other = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, { status: "completed", pathId: "path-1" });
    const created = await s.ctx.mcpCall(s.apiKey, "create_thread", { sourceThreadId: other._id, content: "Fix it", subscribe: ["finished"] }, s.token) as { threadId: Id<"cliThreads"> };
    expect((await getThread(s, created.threadId))?.subscribers).toEqual([{ threadId: s.spawner._id, events: ["finished"] }]);
    await expect(s.ctx.mcpCall(s.apiKey, "create_thread", { sourceThreadId: other._id, content: "Fix it", subscribe: ["finished"] }))
      .rejects.toThrow("Subscribe from an agent's run in a Convoy thread");
  });
});

describe("delivery (OS-3031)", () => {
  test("a finished run messages the subscriber with the last reply, as a subscription, and reopens a Done subscriber", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["finished", "failed", "stopped"]);
    await s.t.run((c) => c.db.patch("cliThreads", s.spawner._id, { doneAt: Date.now(), isMarkedDone: true }));
    await finishRun(s, threadId, "Fixed it in auth.ts.");

    const messages = await subscriptionMessages(s, s.spawner._id);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.sentBy).toEqual({ kind: "threadSubscription", threadId });
    expect(messages[0]?.text).toContain(`Thread "Fix the login bug" (${threadId}) finished.`);
    expect(messages[0]?.text).toContain("Its last reply:\n\nFixed it in auth.ts.");
    expect(messages[0]?.text).toContain(`convoy threads unsubscribe ${threadId}`);
    const spawner = await getThread(s, s.spawner._id);
    expect(spawner?.status).toBe("pending");
    expect(spawner?.doneAt).toBeUndefined();
    // Completion keeps the subscription for the next run.
    expect((await getThread(s, threadId))?.subscribers).toHaveLength(1);
  });

  test("only the subscribed events are sent", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["failed"]);
    await finishRun(s, threadId, "Done.");
    expect(await subscriptionMessages(s, s.spawner._id)).toEqual([]);
    await failRun(s, threadId);
    expect(firstLines(await subscriptionMessages(s, s.spawner._id))).toEqual([`Thread "Fix the login bug" (${threadId}) failed: Process exited with code 1.`]);
  });

  test(`${MAX_SUBSCRIPTION_FAILURES} failed runs in a row end the subscription; a finished run resets the streak, whichever events were picked`, async () => {
    const s = await setup();
    // Only failures picked: a finished run still breaks the streak.
    const { threadId } = await s.spawn(["failed"]);
    for (let i = 0; i < MAX_SUBSCRIPTION_FAILURES - 1; i++) await failRun(s, threadId);
    await finishRun(s, threadId, "Recovered.");
    await failRun(s, threadId);
    expect((await getThread(s, threadId))?.subscribers).toHaveLength(1);
    for (let i = 0; i < MAX_SUBSCRIPTION_FAILURES - 1; i++) await failRun(s, threadId);
    expect((await getThread(s, threadId))?.subscribers).toBeUndefined();
    // Every failure, and no message for the unpicked finish.
    const messages = await subscriptionMessages(s, s.spawner._id);
    expect(messages).toHaveLength(2 * MAX_SUBSCRIPTION_FAILURES - 1);
    expect(messages.at(-1)?.text).toContain(`It failed ${MAX_SUBSCRIPTION_FAILURES} times in a row, so Convoy ended this thread's subscription to it.`);
    await failRun(s, threadId);
    expect(await subscriptionMessages(s, s.spawner._id)).toHaveLength(2 * MAX_SUBSCRIPTION_FAILURES - 1);

    // Failures not picked: the fifth still ends it, and only that one is sent.
    const { threadId: quiet } = await s.spawn(["finished"]);
    for (let i = 0; i < MAX_SUBSCRIPTION_FAILURES; i++) await failRun(s, quiet);
    expect((await getThread(s, quiet))?.subscribers).toBeUndefined();
    const quietMessages = (await subscriptionMessages(s, s.spawner._id)).filter((m) => m.sentBy?.kind === "threadSubscription" && m.sentBy.threadId === quiet);
    expect(quietMessages).toHaveLength(1);
    expect(quietMessages[0]?.text).toContain("so Convoy ended this thread's subscription to it.");
  });

  test("the streak is counted as runs settle: a Retry of a delivered failure and stops in between don't erase it", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["failed"]);
    for (let i = 0; i < MAX_SUBSCRIPTION_FAILURES - 1; i++) {
      const failed = await failRun(s, threadId);
      await s.asUser.mutation(api.cli.messages.retry, { messageId: failed._id });
      for (let stop = 0; stop < 4; stop++) {
        await startRun(s, threadId);
        await s.asUser.mutation(api.cli.threads.runControl.cancelProcessing, { threadId });
        await drain(s.t);
      }
    }
    await failRun(s, threadId);
    expect((await getThread(s, threadId))?.subscribers).toBeUndefined();
    const ends = (await subscriptionMessages(s, s.spawner._id)).filter((m) => m.text.includes("so Convoy ended"));
    expect(ends).toHaveLength(1);
  });

  test("the fifth failure freezes the cutoff: a later success can't undo it, and an earlier failure delivered late can't claim it", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["finished", "failed"]);
    for (let i = 0; i < MAX_SUBSCRIPTION_FAILURES - 2; i++) await failRun(s, threadId);
    // The fourth and fifth failures, then a success, all before any delivery runs.
    const fourth = await startRun(s, threadId);
    await s.t.mutation(api.cli.messages.fail, { messageId: fourth._id, sessionId: s.session._id, errorMessage: "Fourth error", apiKey: s.apiKey });
    vi.advanceTimersByTime(1);
    const fifth = await startRun(s, threadId);
    await s.t.mutation(api.cli.messages.fail, { messageId: fifth._id, sessionId: s.session._id, errorMessage: "Fifth error", apiKey: s.apiKey });
    vi.advanceTimersByTime(1);
    const after = await startRun(s, threadId, "Recovered.");
    await s.t.mutation(api.cli.messages.complete, { messageId: after._id, sessionId: s.session._id, apiKey: s.apiKey });
    await drain(s.t);

    expect((await getThread(s, threadId))?.subscribers).toBeUndefined();
    const latest = (await subscriptionMessages(s, s.spawner._id)).slice(MAX_SUBSCRIPTION_FAILURES - 2);
    expect(latest.map((m) => [m.text.split("\n")[0], m.text.includes("so Convoy ended")])).toEqual([
      [`Thread "Fix the login bug" (${threadId}) failed: Fourth error.`, false],
      [`Thread "Fix the login bug" (${threadId}) failed: Fifth error.`, true],
    ]);
  });

  test("a stop names who stopped it, does not break or extend the streak, and the subscriber's own stop is not sent", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["failed", "stopped"]);
    const other = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, { title: "Reviewer" });

    await startRun(s, threadId);
    await s.asUser.mutation(api.cli.threads.runControl.cancelProcessing, { threadId });
    await drain(s.t);
    await startRun(s, threadId);
    await s.t.mutation(api.cli.threads.runControl.cancelProcessing, { threadId, apiKey: s.apiKey, stoppedBy: { kind: "thread", threadId: other._id } });
    await drain(s.t);
    await startRun(s, threadId);
    await s.t.mutation(api.cli.threads.runControl.cancelProcessing, { threadId, apiKey: s.apiKey, stoppedBy: { kind: "thread", threadId: s.spawner._id } });
    await drain(s.t);
    // The subscriber's own stop without a source: its signed context names it.
    await startRun(s, threadId);
    await s.t.mutation(api.cli.threads.runControl.cancelProcessing, { threadId, apiKey: s.apiKey, attributionToken: s.token });
    await drain(s.t);
    // An API caller with no context is not known to be a person.
    await startRun(s, threadId);
    await s.t.mutation(api.cli.threads.runControl.cancelProcessing, { threadId, apiKey: s.apiKey });
    await drain(s.t);

    expect(firstLines(await subscriptionMessages(s, s.spawner._id))).toEqual([
      `Thread "Fix the login bug" (${threadId}) was stopped by the user.`,
      `Thread "Fix the login bug" (${threadId}) was stopped by thread "Reviewer" (${other._id}).`,
      `Thread "Fix the login bug" (${threadId}) was stopped.`,
    ]);
    // Stops between failures leave the streak alone.
    for (let i = 0; i < MAX_SUBSCRIPTION_FAILURES; i++) {
      await failRun(s, threadId);
      await startRun(s, threadId);
      await s.asUser.mutation(api.cli.threads.runControl.cancelProcessing, { threadId });
      await drain(s.t);
    }
    expect((await getThread(s, threadId))?.subscribers).toBeUndefined();
  });

  test("a run retried before delivery says so instead of reporting a bare failure", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["failed"]);
    const failed = await failRun(s, threadId, { drain: false });
    await s.asUser.mutation(api.cli.messages.retry, { messageId: failed._id });
    await drain(s.t);
    expect(firstLines(await subscriptionMessages(s, s.spawner._id))).toEqual([
      `Thread "Fix the login bug" (${threadId}) failed. Its run was retried before Convoy read it, so its error and reply are gone.`,
    ]);
  });

  test("a cut reply says so, even when its tail held no text", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["finished"]);
    const message = await startRun(s, threadId, "Early prose.");
    await s.t.run(async (c) => {
      for (let i = 1; i <= 45; i++) {
        await c.db.insert("cliMessageChunks", {
          messageId: message._id, threadId, profileId: s.profile._id, chunkOrder: i, type: "assistant", data: "{}",
          normalizedEvent: { kind: "tool-input", toolCallId: `t${i}`, toolName: "Bash", inputJson: "{}" }, timestamp: Date.now(), createdAt: Date.now(),
        });
      }
    });
    await s.t.mutation(api.cli.messages.complete, { messageId: message._id, sessionId: s.session._id, apiKey: s.apiKey });
    await drain(s.t);
    const [delivered] = await subscriptionMessages(s, s.spawner._id);
    expect(delivered?.text).toContain("Its last reply was cut. Open the thread in Convoy to read the whole run.");
  });

  test("unsubscribe drops a delivery already scheduled; the badge's call touches only its own thread's entry; only the owner may", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["finished"]);
    const message = await startRun(s, threadId, "Done.");
    await s.t.mutation(api.cli.messages.complete, { messageId: message._id, sessionId: s.session._id, apiKey: s.apiKey });
    // The ingest ran and scheduled the delivery; unsubscribe lands before it.
    vi.advanceTimersByTime(1);
    await s.t.finishInProgressScheduledFunctions();
    // A fork's copy of the badge names the fork, which is not subscribed.
    const fork = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id);
    expect(await s.asUser.mutation(api.cli.threads.subscriptions.unsubscribe, { threadId, subscriberThreadId: fork._id })).toBe(false);
    expect((await getThread(s, threadId))?.subscribers).toHaveLength(1);
    expect(await s.asUser.mutation(api.cli.threads.subscriptions.unsubscribe, { threadId, subscriberThreadId: s.spawner._id })).toBe(true);
    await drain(s.t);
    expect(await subscriptionMessages(s, s.spawner._id)).toEqual([]);
    expect((await getThread(s, threadId))?.subscribers).toBeUndefined();
    expect(await s.t.mutation(api.cli.threads.subscriptions.unsubscribe, { threadId, apiKey: s.apiKey })).toBe(false);

    const stranger = await s.ctx.user();
    await expect(s.ctx.asUser(stranger).mutation(api.cli.threads.subscriptions.unsubscribe, { threadId })).rejects.toThrow();
  });

  test("a deleted subscriber ends the subscription; a deleted child sends nothing", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["finished", "failed"]);
    await s.t.run((c) => c.db.patch("cliThreads", s.spawner._id, { isDeleted: true, deletedAt: Date.now() }));
    await finishRun(s, threadId, "Done.");
    expect((await getThread(s, threadId))?.subscribers).toBeUndefined();

    const fresh = await setup();
    const child = await fresh.spawn(["finished", "failed"]);
    await startRun(fresh, child.threadId);
    await fresh.asUser.mutation(api.cli.threads.core.remove, { threadId: child.threadId });
    await drain(fresh.t);
    expect(await subscriptionMessages(fresh, fresh.spawner._id)).toEqual([]);
  });
});
