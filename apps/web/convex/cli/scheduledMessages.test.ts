import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { createTestContext, type TestContext } from "../../convex-testing";
import {
  MAX_PENDING_SCHEDULED_MESSAGES,
  MAX_SCHEDULED_MESSAGE_CONTENT_LENGTH,
  MAX_SCHEDULE_HORIZON_MS,
  MIN_SELF_SCHEDULE_DELAY_MS,
} from "./lib/constants";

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
