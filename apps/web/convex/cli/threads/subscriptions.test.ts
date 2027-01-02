import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { withoutSystemFields } from "convex-helpers";
import { createTestContext, setupFakeTimers } from "../../../convex-testing";
import type { CliRunFailure } from "../../lib/contracts/validators";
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
  const spawn = (subscribe?: ("finished" | "failed" | "stopped" | "question")[], options: { source?: Id<"cliThreads">; attributionToken?: string } = {}) => {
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

async function failRun(s: Setup, threadId: Id<"cliThreads">, options: { drain?: boolean; failure?: CliRunFailure } = {}) {
  const message = await startRun(s, threadId);
  await s.t.mutation(api.cli.messages.fail, { messageId: message._id, sessionId: s.session._id, errorMessage: "Process exited with code 1", apiKey: s.apiKey, ...(options.failure ? { failure: options.failure } : {}) });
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
    // Later on, too: only the creator, however the source was named (a group here).
    const group = (await getThread(s, threadId))?.parentThreadId;
    const { threadId: grouped } = await s.asUser.mutation(api.cli.threads.groups.addThreadToGroup, {
      sourceThreadId: other._id, expectedContainerId: group, spawnedByThreadId: group, attributionToken: s.token, ...childArgs(s.profile._id),
    });
    const { token: sourceToken } = await s.ctx.threadContext(s.user._id, s.project._id, other._id);
    for (const child of [threadId, grouped]) {
      const subscribe = (attributionToken: string) => s.t.mutation(api.cli.threads.subscriptions.subscribe, { threadId: child, events: ["question"], attributionToken, apiKey: s.apiKey });
      await expect(subscribe(sourceToken)).rejects.toThrow("Only the thread that started that thread can subscribe to it");
      await subscribe(s.token);
      expect((await getThread(s, child))?.subscribers).toEqual([expect.objectContaining({ threadId: s.spawner._id, events: ["question"] })]);
    }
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
    await expect(s.spawn(["finished"], { attributionToken: outsideToken })).rejects.toThrow("A thread can subscribe only to threads in its own workspace");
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

  test.each(["finished", "failed"] as const)("a %s run's message lists its reply's files with their references, even with no text (OS-3466)", async (event) => {
    const s = await setup();
    const { threadId } = await s.spawn(["finished", "failed"]);
    const message = await startRun(s, threadId);
    const storageId = await s.t.run((c) => c.storage.store(new Blob(["report"])));
    await s.t.run((c) => c.db.patch("cliMessages", message._id, {
      attachments: [{ storageId, fileName: "report.pdf", fileSize: 6, contentType: "application/pdf", uploadedAt: 1 }],
    }));
    const run = { messageId: message._id, sessionId: s.session._id, apiKey: s.apiKey };
    if (event === "finished") await s.t.mutation(api.cli.messages.complete, run);
    else await s.t.mutation(api.cli.messages.fail, { ...run, errorMessage: "boom" });
    await drain(s.t);

    const [sent] = await subscriptionMessages(s, s.spawner._id);
    expect(sent?.text).toContain(`- report.pdf: ${message._id}:${storageId}`);
    expect(sent?.text).toContain("--reuse <reference>");
    expect(sent?.text).not.toContain("Its last reply:");
  });

  test("only the subscribed events are sent", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["failed"]);
    await finishRun(s, threadId, "Done.");
    expect(await subscriptionMessages(s, s.spawner._id)).toEqual([]);
    await failRun(s, threadId);
    expect(firstLines(await subscriptionMessages(s, s.spawner._id))).toEqual([`Thread "Fix the login bug" (${threadId}) failed: Process exited with code 1.`]);
  });

  // Closest is the test above, whose failure names no reason, so nothing is ever scheduled after it.
  test.each([
    { reason: "usageLimit", preference: "continueAfterUsageLimit" },
    { reason: "apiError", preference: "continueAfterApiError" },
  ] as const)("a failed thread that continues by itself ($reason) says when, in the message and in get_thread (OS-3486)", async ({ reason, preference }) => {
    const s = await setup();
    const { threadId } = await s.spawn(["failed"]);
    const read = () => s.ctx.mcpCall(s.apiKey, "get_thread", { threadId });
    const lastMessage = async () => (await subscriptionMessages(s, s.spawner._id)).at(-1)?.text;

    // Setting off; a message a person scheduled is not a continuation.
    await s.asUser.mutation(api.cli.scheduledMessages.schedule, { threadId, content: "Check again", sendAt: Date.now() + 60_000 });
    await failRun(s, threadId, { failure: { reason } });
    expect(await lastMessage()).not.toContain("continues by itself");
    expect(await read()).not.toHaveProperty("continuesAt");

    await s.asUser.mutation(api.users.preferences.upsert, { [preference]: true });
    await failRun(s, threadId, { failure: { reason } });
    const pending = await s.asUser.query(api.cli.scheduledMessages.listPending, { threadId });
    const { _id, sendAt } = pending.find((row) => row.sentBy?.kind === reason)!;
    expect(await lastMessage()).toContain(`failed: Process exited with code 1.\n\nIt continues by itself at ${new Date(sendAt).toISOString()}. Don't start a replacement.`);
    expect(await read()).toMatchObject({ status: "failed", continuesAt: sendAt });

    // A deleted profile can't receive the continuation, so its send drops the row.
    await s.t.run((c) => c.db.patch("cliProfiles", s.profile._id, { isDeleted: true }));
    expect(await read()).not.toHaveProperty("continuesAt");
    await s.t.run((c) => c.db.patch("cliProfiles", s.profile._id, { isDeleted: false }));

    // A thread that runs again drops the row at its send time, so it is no longer a promise.
    await startRun(s, threadId);
    expect(await read()).not.toHaveProperty("continuesAt");

    // Deleted between the failure and the delivery.
    await failRun(s, threadId, { drain: false });
    await s.asUser.mutation(api.cli.scheduledMessages.remove, { scheduledMessageId: _id });
    await drain(s.t);
    expect(await lastMessage()).not.toContain("continues by itself");

    // The machine was disconnected while the run finished; the coordinator is on another one.
    const other = await s.ctx.cliProfile(s.user._id, s.project._id, PATHS);
    await s.t.run((c) => c.db.patch("cliThreads", s.spawner._id, { profileId: other._id }));
    await failRun(s, threadId, { drain: false, failure: { reason } });
    await s.t.run((c) => c.db.patch("cliProfiles", s.profile._id, { isDeleted: true }));
    const sent = (await subscriptionMessages(s, s.spawner._id)).length;
    await drain(s.t);
    expect(await subscriptionMessages(s, s.spawner._id)).toHaveLength(sent + 1);
    expect(await lastMessage()).not.toContain("continues by itself");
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
    expect(quietMessages[0]?.text).not.toContain("threads subscribe");

    // The fifth failure still continues by itself: the last message says how to hear of that run.
    await s.asUser.mutation(api.users.preferences.upsert, { continueAfterApiError: true });
    const { threadId: continued } = await s.spawn(["failed"]);
    for (let i = 0; i < MAX_SUBSCRIPTION_FAILURES; i++) await failRun(s, continued, { failure: { reason: "apiError" } });
    const last = (await subscriptionMessages(s, s.spawner._id)).at(-1)?.text;
    expect(last).toContain("It continues by itself at ");
    expect(last).toContain(`ended this thread's subscription to it. To hear how it ends, subscribe again with \`convoy threads subscribe ${continued}\`.`);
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

  test("subscribing again doesn't revive events from before it: a delivery already scheduled, or one ingested late", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["finished"]);
    const subscribe = () => s.t.mutation(api.cli.threads.subscriptions.subscribe, { threadId, events: ["finished", "failed"], attributionToken: s.token, apiKey: s.apiKey });
    const first = await startRun(s, threadId, "Old.");
    await s.t.mutation(api.cli.messages.complete, { messageId: first._id, sessionId: s.session._id, apiKey: s.apiKey });
    vi.advanceTimersByTime(1);
    await s.t.finishInProgressScheduledFunctions();
    await s.asUser.mutation(api.cli.threads.subscriptions.unsubscribe, { threadId });
    await subscribe();
    await drain(s.t);
    await s.asUser.mutation(api.cli.threads.subscriptions.unsubscribe, { threadId });
    await failRun(s, threadId, { drain: false });
    vi.setSystemTime(Date.now() + 5);
    await subscribe();
    await drain(s.t);
    expect(await subscriptionMessages(s, s.spawner._id)).toEqual([]);
    // A finished run clears the failure streak, not the start.
    await failRun(s, threadId);
    await finishRun(s, threadId, "New.");
    expect(firstLines(await subscriptionMessages(s, s.spawner._id))).toEqual([expect.stringContaining("failed: Process exited"), expect.stringContaining("finished.")]);
    expect((await getThread(s, threadId))?.subscribers).toEqual([{ threadId: s.spawner._id, events: ["finished", "failed"], startsAt: expect.any(Number) }]);
  });

  test("a deleted caller is not recorded as the creator", async () => {
    const s = await setup();
    await s.t.run((c) => c.db.patch("cliThreads", s.spawner._id, { isDeleted: true, deletedAt: Date.now() }));
    const threadId = await s.asUser.mutation(api.cli.threads.core.create, { ...childArgs(s.profile._id), attributionToken: s.token });
    const child = await getThread(s, threadId);
    expect([child?.createdByThreadId, child?.spawnedByThreadId]).toEqual([undefined, undefined]);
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

const DATABASE = { question: "Which database?", header: "DB", options: [{ label: "Postgres", description: "Already in use" }, { label: "SQLite" }] };

/** The child's run waits on a request, as the CLI registers one. */
async function ask(s: Setup, threadId: Id<"cliThreads">, requestId: string, options: { kind?: "question" | "tool-approval" | "plan-approval"; payload?: Record<string, unknown> } = {}) {
  const message = await startRun(s, threadId);
  await s.t.mutation(api.cli.interactionRequests.create, {
    threadId, messageId: message._id, sessionId: s.session._id, requestId, kind: options.kind ?? "question",
    payloadJson: JSON.stringify(options.payload ?? { toolName: "AskUserQuestion", questions: [DATABASE] }), expiresAt: Date.now() + 60_000, apiKey: s.apiKey,
  });
  return message;
}

const getRequest = (s: Setup, threadId: Id<"cliThreads">, requestId: string) =>
  s.t.run((c) => c.db.query("cliInteractionRequests").withIndex("by_thread_and_requestId", (q) => q.eq("threadId", threadId).eq("requestId", requestId)).unique());

// The delivery tests above settle a run; a question needs a live one with a request row.
describe("questions (OS-3179)", () => {
  test("a question reaches the subscriber with its text, its request ID, and the rule to leave it to the user", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["question"]);
    await ask(s, threadId, "req-1");
    await drain(s.t);
    const [message, ...more] = await subscriptionMessages(s, s.spawner._id);
    expect(more).toEqual([]);
    expect(message?.sentBy).toEqual({ kind: "threadSubscription", threadId });
    expect(message?.text).toContain(`Thread "Fix the login bug" (${threadId}) asked a question and waits for the answer.`);
    expect(message?.text).toContain("[DB] Which database? (pick one, or write your own)\n- Postgres: Already in use\n- SQLite");
    expect(message?.text).toContain("Leave this question to the user");
    expect(message?.text).toContain(`convoy threads answer ${threadId} --request req-1 --answer "<answer>"`);
  });

  test("headers tell apart questions with the same text", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["question"]);
    await ask(s, threadId, "req-1", { payload: { questions: [{ ...DATABASE, id: "a", header: "Prod" }, { ...DATABASE, id: "b", header: "Test" }] } });
    await drain(s.t);
    const [message] = await subscriptionMessages(s, s.spawner._id);
    expect(message?.text).toContain("1. [Prod] Which database?");
    expect(message?.text).toContain("2. [Test] Which database?");
    expect(message?.text).toContain('--answer "<answer 1>" --answer "<answer 2>"');
  });

  test("a subscriber that didn't pick questions gets none", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["finished", "failed", "stopped"]);
    await ask(s, threadId, "req-1");
    await drain(s.t);
    expect(await subscriptionMessages(s, s.spawner._id)).toEqual([]);
  });

  test("what only a person may answer is never sent, listed or answered", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["question"]);
    const requests = {
      tool: { kind: "tool-approval", payload: { toolName: "Bash", questions: [DATABASE] } },
      plan: { kind: "plan-approval", payload: { plan: "Rewrite it" } },
      // Codex asks for MCP tool approval through an elicitation, whose kind is "question".
      elicitation: { kind: "question", payload: { elicitation: true, mode: "form", message: "Allow this tool?", questions: [DATABASE] } },
      secret: { kind: "question", payload: { questions: [DATABASE, { ...DATABASE, isSecret: true }] } },
      // The runtime keys answers by ID, else text, so these two would share one.
      ambiguous: { kind: "question", payload: { questions: [DATABASE, { ...DATABASE, header: "Test DB" }] } },
      // Antigravity cancels a label two of its options share.
      sameLabels: { kind: "question", payload: { questions: [{ ...DATABASE, isOther: false, options: [{ label: "Same" }, { label: "Same" }] }] } },
    } as const;
    for (const [requestId, request] of Object.entries(requests)) {
      await ask(s, threadId, requestId, request);
      await expect(s.t.mutation(api.cli.interactionRequests.answer, { threadId, requestId, answers: ["Postgres"], attributionToken: s.token, apiKey: s.apiKey }))
        .rejects.toThrow("Only a person can answer this request");
      expect((await getRequest(s, threadId, requestId))?.status).toBe("pending");
    }
    await drain(s.t);
    expect(await subscriptionMessages(s, s.spawner._id)).toEqual([]);
    expect(await s.t.query(api.cli.interactionRequests.listOpenQuestions, { threadId, apiKey: s.apiKey })).toEqual([]);
  });

  test("a question answered before its delivery runs is not sent", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["question"]);
    await ask(s, threadId, "req-1");
    await s.asUser.mutation(api.cli.interactionRequests.respond, { threadId, requestId: "req-1", responseJson: "{}" });
    await drain(s.t);
    expect(await subscriptionMessages(s, s.spawner._id)).toEqual([]);
  });

  test("subscribing later sends the open question once, however often the thread subscribes", async () => {
    const s = await setup();
    // No --source: the signed context alone names the spawner.
    const threadId = await s.asUser.mutation(api.cli.threads.core.create, { ...childArgs(s.profile._id), attributionToken: s.token });
    await ask(s, threadId, "req-1");
    await drain(s.t);
    const subscribe = (events: ("finished" | "question")[]) =>
      s.t.mutation(api.cli.threads.subscriptions.subscribe, { threadId, events, attributionToken: s.token, apiKey: s.apiKey });
    await subscribe(["finished"]);
    await drain(s.t);
    expect(await subscriptionMessages(s, s.spawner._id)).toEqual([]);

    await subscribe(["question"]);
    await subscribe(["question"]);
    await drain(s.t);
    await s.asUser.mutation(api.cli.threads.subscriptions.unsubscribe, { threadId });
    await subscribe(["question"]);
    await drain(s.t);
    expect(await subscriptionMessages(s, s.spawner._id)).toHaveLength(1);
    expect((await getThread(s, threadId))?.subscribers).toEqual([{ threadId: s.spawner._id, events: ["question"], startsAt: expect.any(Number) }]);
  });

  test("a question whose CLI is offline is not sent, from the event or a late subscription, and a later one still sends it", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["question"]);
    const setOnline = (isOnline: boolean) => s.t.run((c) => c.db.patch("cliSessions", s.session._id, { isOnline }));
    const subscribe = () => s.t.mutation(api.cli.threads.subscriptions.subscribe, { threadId, events: ["question"], attributionToken: s.token, apiKey: s.apiKey });
    await ask(s, threadId, "req-1");
    await setOnline(false);
    await drain(s.t);
    expect(await subscriptionMessages(s, s.spawner._id)).toEqual([]);
    await subscribe();
    await drain(s.t);
    expect(await subscriptionMessages(s, s.spawner._id)).toEqual([]);
    await setOnline(true);
    await subscribe();
    await drain(s.t);
    expect(await subscriptionMessages(s, s.spawner._id)).toHaveLength(1);
  });

  test("the suggested command quotes a provider's request ID", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["question"]);
    await ask(s, threadId, "a b'; $(id)");
    await drain(s.t);
    const [message] = await subscriptionMessages(s, s.spawner._id);
    expect(message?.text).toContain(`--request 'a b'\\''; $(id)' --answer`);
  });

  test("only the thread that started it can subscribe later", async () => {
    const s = await setup();
    const { threadId } = await s.spawn();
    const other = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id);
    const { token } = await s.ctx.threadContext(s.user._id, s.project._id, other._id);
    const subscribe = (attributionToken?: string) => s.t.mutation(api.cli.threads.subscriptions.subscribe, { threadId, events: ["question"], attributionToken, apiKey: s.apiKey });
    await expect(subscribe(token)).rejects.toThrow("Only the thread that started that thread can subscribe to it");
    await expect(subscribe()).rejects.toThrow("Subscribe from an agent's run in a Convoy thread");
    expect((await getThread(s, threadId))?.subscribers).toBeUndefined();
  });
});

describe("answering another thread's question (OS-3179)", () => {
  async function asked(questions: Record<string, unknown>[] = [DATABASE]) {
    const s = await setup();
    const { threadId } = await s.spawn();
    await ask(s, threadId, "req-1", { payload: { questions } });
    // Not the spawner and not subscribed: any thread of the same member may answer.
    const expert = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, { title: "Expert" });
    const { token } = await s.ctx.threadContext(s.user._id, s.project._id, expert._id);
    const answer = (answers: string[], options: { attributionToken?: string; requestId?: string } = {}) =>
      s.t.mutation(api.cli.interactionRequests.answer, {
        threadId, requestId: options.requestId ?? "req-1", answers, attributionToken: "attributionToken" in options ? options.attributionToken : token, apiKey: s.apiKey,
      });
    return { ...s, threadId, expert, expertToken: token, answer };
  }

  test("over MCP: an unsubscribed thread reads the open question, answers it, and is recorded; the CLI gets the card's response shape", async () => {
    const s = await asked([DATABASE, { id: "q2", question: "Which cache?", options: [], isOther: true }]);
    const thread = await s.ctx.mcpCall(s.apiKey, "get_thread", { threadId: s.threadId }) as { openQuestions: { requestId: string; questions: { question: string }[] }[] };
    expect(thread.openQuestions.map((row) => [row.requestId, row.questions.map((q) => q.question)])).toEqual([["req-1", ["Which database?", "Which cache?"]]]);

    await s.ctx.mcpCall(s.apiKey, "answer_thread_question", { threadId: s.threadId, requestId: "req-1", answers: ["Postgres", " Redis "] }, s.expertToken);
    const [row] = await s.t.query(api.cli.interactionRequests.listAnsweredBySession, { sessionId: s.session._id, apiKey: s.apiKey });
    expect(JSON.parse(row?.responseJson ?? "")).toEqual({ answers: { "Which database?": "Postgres", q2: " Redis " } });
    expect((await getRequest(s, s.threadId, "req-1"))?.answeredByThreadId).toBe(s.expert._id);
    expect((await getThread(s, s.threadId))?.hasPendingInteraction).toBe(false);
    expect(await s.ctx.mcpCall(s.apiKey, "get_thread", { threadId: s.threadId })).not.toHaveProperty("openQuestions");
    await expect(s.answer(["SQLite", "None"])).rejects.toThrow("This question is no longer open");
  });

  test("over MCP: the request ID is matched exactly, spaces included; an async question isn't listed while an approval waits", async () => {
    const s = await asked();
    await ask(s, s.threadId, " req-1 ");
    await ask(s, s.threadId, "async", { payload: { isBlocking: false, questions: [DATABASE] } });
    await ask(s, s.threadId, "approval", { kind: "tool-approval", payload: { toolName: "Bash" } });
    await s.ctx.mcpCall(s.apiKey, "answer_thread_question", { threadId: s.threadId, requestId: " req-1 ", answers: ["Postgres"] }, s.expertToken);
    expect((await getRequest(s, s.threadId, " req-1 "))?.status).toBe("answered");
    expect((await getRequest(s, s.threadId, "req-1"))?.status).toBe("pending");
    const thread = await s.ctx.mcpCall(s.apiKey, "get_thread", { threadId: s.threadId }) as { openQuestions: { requestId: string }[] };
    expect(thread.openQuestions.map((row) => row.requestId)).toEqual(["req-1"]);
  });

  test("unsubscribing stops later questions but not answering", async () => {
    const s = await setup();
    const { threadId } = await s.spawn(["question"]);
    await s.asUser.mutation(api.cli.threads.subscriptions.unsubscribe, { threadId });
    await ask(s, threadId, "req-1");
    await drain(s.t);
    expect(await subscriptionMessages(s, s.spawner._id)).toEqual([]);
    await s.t.mutation(api.cli.interactionRequests.answer, { threadId, requestId: "req-1", answers: ["Postgres"], attributionToken: s.token, apiKey: s.apiKey });
    expect((await getRequest(s, threadId, "req-1"))?.answeredByThreadId).toBe(s.spawner._id);
  });

  test("the caller must be a live thread of the owner, and not the one that asked", async () => {
    const s = await asked();
    const needsContext = /Answer from an agent's run in a Convoy thread/;
    await expect(s.answer(["Postgres"], { attributionToken: undefined })).rejects.toThrow(needsContext);
    await expect(s.answer(["Postgres"], { attributionToken: "forged.token" })).rejects.toThrow(needsContext);
    const { token: own } = await s.ctx.threadContext(s.user._id, s.project._id, s.threadId);
    await expect(s.answer(["Postgres"], { attributionToken: own })).rejects.toThrow("A thread can't answer its own question");
    const stranger = await s.ctx.user();
    await expect(s.ctx.asUser(stranger).mutation(api.cli.interactionRequests.answer, { threadId: s.threadId, requestId: "req-1", answers: ["Postgres"], attributionToken: s.expertToken })).rejects.toThrow("Not authorized");
    await s.t.run((c) => c.db.patch("cliThreads", s.expert._id, { isDeleted: true, deletedAt: Date.now() }));
    await expect(s.answer(["Postgres"])).rejects.toThrow(needsContext);
    expect((await getRequest(s, s.threadId, "req-1"))?.status).toBe("pending");
  });

  test("an option is matched exactly as written, spaces included; equal texts with their own IDs stay apart", async () => {
    const question = { question: "Which database?", isOther: false, options: [{ label: " Postgres " }, { label: "Postgres" }] };
    const s = await asked([{ ...question, id: "a" }, { ...question, id: "b" }]);
    await s.answer([" Postgres ", "Postgres"]);
    expect(JSON.parse((await getRequest(s, s.threadId, "req-1"))?.responseJson ?? "")).toEqual({ answers: { a: " Postgres ", b: "Postgres" } });
  });

  test("several labels are matched as written, commas and spaces included; a restricted question refuses anything else", async () => {
    const s = await asked([{ question: "Which ones?", multiSelect: true, isOther: false, options: [{ label: " A" }, { label: "A" }, { label: "B, C" }] }]);
    await expect(s.answer(["A, NoSQL"])).rejects.toThrow("only its own option labels");
    await s.answer([" A, B, C"]);
    expect(JSON.parse((await getRequest(s, s.threadId, "req-1"))?.responseJson ?? "")).toEqual({ answers: { "Which ones?": " A, B, C" } });
  });

  test("the CLI gets the answer to a request older than the 200 it was already sent", async () => {
    const s = await asked();
    const request = await getRequest(s, s.threadId, "req-1");
    if (!request) throw new Error("no request");
    const row = withoutSystemFields(request);
    await s.t.run(async (c) => {
      for (let i = 0; i < 200; i++) await c.db.insert("cliInteractionRequests", { ...row, requestId: `later-${i}`, status: "answered", responseJson: "{}", answeredAt: Date.now() - 1000 });
    });
    await s.answer(["Postgres"]);
    const sent = await s.t.query(api.cli.interactionRequests.listAnsweredBySession, { sessionId: s.session._id, apiKey: s.apiKey });
    expect(sent[0]?.requestId).toBe("req-1");
  });

  test("a bad request ID, answer list or option is refused, and so is an answer nobody would receive", async () => {
    const s = await asked([{ ...DATABASE, isOther: false }]);
    await expect(s.answer(["Postgres"], { requestId: "req-2" })).rejects.toThrow("Interaction request not found");
    await expect(s.answer([])).rejects.toThrow("Pass exactly one answer per question");
    await expect(s.answer(["  "])).rejects.toThrow("An answer must not be blank");
    await expect(s.answer(["MySQL"])).rejects.toThrow("only its own option labels");
    await s.t.run((c) => c.db.patch("cliSessions", s.session._id, { isOnline: false }));
    await expect(s.answer(["Postgres"])).rejects.toThrow("That thread's agent is offline");
    await s.t.run((c) => c.db.patch("cliSessions", s.session._id, { isOnline: true }));
    vi.advanceTimersByTime(61_000);
    await expect(s.answer(["Postgres"])).rejects.toThrow("This question is no longer open");
  });
});
