import { describe, expect, test } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { createTestContext } from "../../convex-testing";

/**
 * The thread's last-used runtime selection is denormalized onto
 * `metadata.cli` at user-message-write time (OS-1454) so the composer's pills
 * render from the thread document instead of a scan over every message. These
 * tests assert the stored fold, not a client derivation.
 */

type StoredSelection = {
  lastUsedModel: string | null;
  lastUsedEffort: string | null;
  lastUsedMode: string | null;
};

async function setup() {
  const ctx = createTestContext();
  const { user, project, asUser, t } = await ctx.setupProject();
  const profile = await ctx.cliProfile(user._id, project._id, {
    paths: [{ id: "path-1", path: "/home/user/myproject", label: "myproject" }],
  });

  const createThread = (args: {
    cliType?: "claude-code" | "codex" | "antigravity";
    cliModel?: string;
    cliEffort?: string;
    cliMode?: string;
    content?: string;
  }) =>
    asUser.mutation(api.cli.threads.core.create, {
      profileId: profile._id,
      pathId: "path-1",
      cliType: args.cliType ?? "claude-code",
      content: args.content ?? "hello",
      cliModel: args.cliModel,
      cliEffort: args.cliEffort,
      cliMode: args.cliMode,
    });

  // Normalizes absent keys so assertions don't depend on how `t.run` serializes
  // `undefined` across the boundary.
  const readSelection = async (threadId: Id<"cliThreads">): Promise<StoredSelection | null> => {
    const cli = await t.run(async (runCtx) => {
      const thread = await runCtx.db.get("cliThreads", threadId);
      return thread?.metadata?.cli ?? null;
    });
    if (!cli) {
      return null;
    }
    return {
      lastUsedModel: cli.lastUsedModel ?? null,
      lastUsedEffort: cli.lastUsedEffort ?? null,
      lastUsedMode: cli.lastUsedMode ?? null,
    };
  };

  const readPlanSteps = (threadId: Id<"cliThreads">) =>
    t.run(async (runCtx) => {
      const thread = await runCtx.db.get("cliThreads", threadId);
      return thread?.metadata?.plan?.steps ?? null;
    });

  return { ctx, user, project, profile, asUser, t, createThread, readSelection, readPlanSteps };
}

describe("thread last-used CLI selection", () => {
  test("threads.create stamps the initial user message's selection", async () => {
    const { createThread, readSelection } = await setup();

    const threadId = await createThread({
      cliModel: "opus",
      cliEffort: "high",
      cliMode: "plan",
    });

    expect(await readSelection(threadId)).toEqual({
      lastUsedModel: "opus",
      lastUsedEffort: "high",
      lastUsedMode: "plan",
    });
  });

  test("a thread created without any selection stores no bag", async () => {
    const { createThread, readSelection } = await setup();

    const threadId = await createThread({});

    expect(await readSelection(threadId)).toBeNull();
  });

  test("messages.send overwrites the stored selection", async () => {
    const { asUser, createThread, readSelection } = await setup();

    const threadId = await createThread({
      cliModel: "opus",
      cliEffort: "high",
      cliMode: "plan",
    });
    await asUser.mutation(api.cli.messages.send, {
      threadId,
      content: "second",
      cliModel: "sonnet",
      cliEffort: "low",
      cliMode: "default",
    });

    expect(await readSelection(threadId)).toEqual({
      lastUsedModel: "sonnet",
      lastUsedEffort: "low",
      lastUsedMode: "default",
    });
  });

  test("a send that names a model but no effort clears the stored effort", async () => {
    const { asUser, createThread, readSelection } = await setup();

    const threadId = await createThread({ cliModel: "opus", cliEffort: "high" });
    await asUser.mutation(api.cli.messages.send, {
      threadId,
      content: "second",
      cliModel: "sonnet",
    });

    // Effort is only meaningful against the model it was picked with, so the
    // pair moves atomically rather than leaving "high" stranded on "sonnet".
    expect(await readSelection(threadId)).toEqual({
      lastUsedModel: "sonnet",
      lastUsedEffort: null,
      lastUsedMode: null,
    });
  });

  test("a send that omits the model keeps the stored model and effort", async () => {
    const { asUser, createThread, readSelection } = await setup();

    const threadId = await createThread({ cliModel: "opus", cliEffort: "high" });
    await asUser.mutation(api.cli.messages.send, { threadId, content: "second" });

    expect(await readSelection(threadId)).toEqual({
      lastUsedModel: "opus",
      lastUsedEffort: "high",
      lastUsedMode: null,
    });
  });

  test("a send that names only an effort keeps the stored model and replaces the effort", async () => {
    const { asUser, createThread, readSelection } = await setup();

    const threadId = await createThread({ cliModel: "opus", cliEffort: "high" });
    await asUser.mutation(api.cli.messages.send, { threadId, content: "second", cliEffort: "low" });

    expect(await readSelection(threadId)).toEqual({
      lastUsedModel: "opus",
      lastUsedEffort: "low",
      lastUsedMode: null,
    });
  });

  test("a send that omits the mode keeps the stored mode", async () => {
    const { asUser, createThread, readSelection } = await setup();

    const threadId = await createThread({ cliModel: "opus", cliMode: "plan" });
    await asUser.mutation(api.cli.messages.send, {
      threadId,
      content: "second",
      cliModel: "sonnet",
    });

    // `send`'s `cliMode` arg is optional, so a caller that simply omits it must
    // not blank the thread's remembered mode.
    expect(await readSelection(threadId)).toEqual({
      lastUsedModel: "sonnet",
      lastUsedEffort: null,
      lastUsedMode: "plan",
    });
  });

  test("a blank mode does not overwrite the stored mode", async () => {
    const { asUser, createThread, readSelection } = await setup();

    const threadId = await createThread({ cliModel: "opus", cliMode: "plan" });
    await asUser.mutation(api.cli.messages.send, {
      threadId,
      content: "second",
      cliMode: "   ",
    });

    // `cliMode` is stored on the message unnormalized (no server-side mode
    // catalog), and the fold makes it sticky — so a blank from a public `send`
    // would otherwise pin the composer to the default forever.
    expect(await readSelection(threadId)).toEqual({
      lastUsedModel: "opus",
      lastUsedEffort: null,
      lastUsedMode: "plan",
    });
  });

  test("stamping preserves a plan already stored on the thread", async () => {
    const { asUser, t, createThread, readSelection, readPlanSteps } = await setup();

    const threadId = await createThread({ cliModel: "opus" });
    await t.run(async (runCtx) => {
      const thread = await runCtx.db.get("cliThreads", threadId);
      await runCtx.db.patch("cliThreads", threadId, {
        metadata: {
          ...thread?.metadata,
          plan: { steps: [{ id: "1", text: "Alpha", status: "in-progress" }] },
        },
      });
    });

    await asUser.mutation(api.cli.messages.send, {
      threadId,
      content: "second",
      cliModel: "sonnet",
    });

    expect(await readPlanSteps(threadId)).toEqual([
      { id: "1", text: "Alpha", status: "in-progress" },
    ]);
    expect(await readSelection(threadId)).toEqual({
      lastUsedModel: "sonnet",
      lastUsedEffort: null,
      lastUsedMode: null,
    });
  });

  test("the plan fold preserves the stored selection", async () => {
    const { ctx, profile, asUser, t, createThread, readSelection, readPlanSteps } = await setup();

    const threadId = await createThread({ cliModel: "opus", cliEffort: "high", cliMode: "plan" });

    const apiKeyResult = await asUser.mutation(api.apiKeys.core.create, {
      name: "CLI Key",
      expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
    });
    const session = await ctx.cliSession(profile._id, apiKeyResult.id);
    const userMessageId = await t.run(async (runCtx) => {
      const message = await runCtx.db
        .query("cliMessages")
        .withIndex("by_thread_and_role_and_createdAt", (q) =>
          q.eq("threadId", threadId).eq("role", "user")
        )
        .first();
      return message?._id;
    });
    expect(userMessageId).toBeDefined();

    await t.mutation(api.cli.threads.runControl.claimThread, {
      threadId,
      sessionId: session._id,
      leaseMs: 60_000,
      apiKey: apiKeyResult.key,
    });
    const started = await t.mutation(api.cli.messages.startRunResponse, {
      threadId,
      sessionId: session._id,
      userMessageIds: [userMessageId as Id<"cliMessages">],
      apiKey: apiKeyResult.key,
    });
    await t.mutation(api.cli.messages.appendRunContent, {
      messageId: started.assistantMessageId,
      sessionId: session._id,
      apiKey: apiKeyResult.key,
      chunks: [
        {
          type: "assistant",
          data: JSON.stringify({
            type: "assistant",
            message: {
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: "tool_todo",
                  name: "TodoWrite",
                  input: { todos: [{ content: "Alpha", status: "in_progress" }] },
                },
              ],
            },
          }),
        },
      ],
    });

    expect(await readPlanSteps(threadId)).not.toBeNull();
    expect(await readSelection(threadId)).toEqual({
      lastUsedModel: "opus",
      lastUsedEffort: "high",
      lastUsedMode: "plan",
    });
  });

  test("removeQueued leaves the stored selection untouched", async () => {
    const { asUser, createThread, readSelection } = await setup();

    const threadId = await createThread({ cliModel: "opus", cliEffort: "high", cliMode: "plan" });
    const messageId = await asUser.mutation(api.cli.messages.send, {
      threadId,
      content: "second",
      cliModel: "sonnet",
      cliEffort: "low",
      cliMode: "default",
    });

    await asUser.mutation(api.cli.messages.removeQueued, { messageId });

    // The bag is a composer preselection hint, not a projection of the current
    // message set: removing a queued message restores its text into the
    // composer, so resetting the pills at that moment would be wrong.
    expect(await readSelection(threadId)).toEqual({
      lastUsedModel: "sonnet",
      lastUsedEffort: "low",
      lastUsedMode: "default",
    });
  });

  test("a send that omits the model inherits the remembered selection onto the message (OS-1894)", async () => {
    const { asUser, t, createThread } = await setup();

    const threadId = await createThread({ cliModel: "opus", cliEffort: "high", cliMode: "plan" });
    const messageId = await asUser.mutation(api.cli.messages.send, {
      threadId,
      content: "sent by another agent, no selection",
    });

    // Run-model resolution reads the latest user message, so a message that
    // names nothing must carry the thread's remembered selection — otherwise
    // the run falls back to the runtime's own default model.
    const message = await t.run((runCtx) => runCtx.db.get("cliMessages", messageId));
    expect(message?.cliModel).toBe("opus");
    expect(message?.cliEffort).toBe("high");
    expect(message?.cliMode).toBe("plan");
  });

  test("a send that names a model does not inherit the remembered effort", async () => {
    const { asUser, t, createThread } = await setup();

    const threadId = await createThread({ cliModel: "opus", cliEffort: "high" });
    const messageId = await asUser.mutation(api.cli.messages.send, {
      threadId,
      content: "second",
      cliModel: "sonnet",
    });

    const message = await t.run((runCtx) => runCtx.db.get("cliMessages", messageId));
    expect(message?.cliModel).toBe("sonnet");
    expect(message?.cliEffort).toBeUndefined();
  });

  // Agent callers (OS-2964): a dropped value would run on another model, and an
  // unknown mode on full access, so strict sends fail before any write.
  test("a strict send rejects a model, effort or mode the runtime would drop", async () => {
    const { asUser, t, createThread, readSelection } = await setup();
    const threadId = await createThread({ cliModel: "opus", cliEffort: "high", cliMode: "plan" });
    const strictSend = (selection: { cliModel?: string; cliEffort?: string; cliMode?: string }) =>
      asUser.mutation(api.cli.messages.send, { threadId, content: "follow-up", strictSelection: true, ...selection });

    await expect(strictSend({ cliModel: "not-real" })).rejects.toThrow('claude-code has no model "not-real"');
    await expect(strictSend({ cliEffort: "bogus" })).rejects.toThrow('claude-code has no effort "bogus" for opus');
    await expect(strictSend({ cliMode: "Plan" })).rejects.toThrow('claude-code has no mode "Plan"');
    const messages = await t.run((runCtx) =>
      runCtx.db.query("cliMessages").withIndex("by_thread_and_createdAt", (q) => q.eq("threadId", threadId)).collect()
    );
    expect(messages).toHaveLength(1);
    expect(await readSelection(threadId)).toEqual({ lastUsedModel: "opus", lastUsedEffort: "high", lastUsedMode: "plan" });

    const messageId = await strictSend({ cliModel: "sonnet-5-5", cliEffort: "low", cliMode: "default" });
    const message = await t.run((runCtx) => runCtx.db.get("cliMessages", messageId));
    expect(message).toMatchObject({ cliModel: "sonnet-5-5", cliEffort: "low", cliMode: "default" });
  });

  // Each runtime's own list: Antigravity runs anything but `default` without approvals.
  test("a strict send checks the mode and the effort against the thread's runtime and model", async () => {
    const { asUser, createThread, readSelection } = await setup();
    const strictSend = (threadId: Id<"cliThreads">, selection: { cliModel?: string; cliEffort?: string; cliMode?: string }) =>
      asUser.mutation(api.cli.messages.send, { threadId, content: "follow-up", strictSelection: true, ...selection });

    const agy = await createThread({ cliType: "antigravity", cliMode: "default" });
    await expect(strictSend(agy, { cliMode: "plan" })).rejects.toThrow('antigravity has no mode "plan". Use one of: agent, default');
    expect((await readSelection(agy))?.lastUsedMode).toBe("default");

    // Storage keeps `ultra` for any Codex model; GPT-6 Luna stops at `max`.
    const codex = await createThread({ cliType: "codex", cliModel: "gpt-6.3-astra", cliEffort: "ultra" });
    await expect(strictSend(codex, { cliModel: "gpt-6-luna", cliEffort: "ultra" })).rejects.toThrow('codex has no effort "ultra" for gpt-6-luna');
    const luna = await createThread({ cliType: "codex", cliModel: "gpt-6-luna", cliEffort: "max" });
    await expect(strictSend(luna, { cliEffort: "ultra" })).rejects.toThrow('codex has no effort "ultra" for gpt-6-luna');
  });

  test("a send on a thread with no remembered selection stores none", async () => {
    const { asUser, t, createThread } = await setup();

    const threadId = await createThread({});
    const messageId = await asUser.mutation(api.cli.messages.send, {
      threadId,
      content: "second",
    });

    const message = await t.run((runCtx) => runCtx.db.get("cliMessages", messageId));
    expect(message?.cliModel).toBeUndefined();
    expect(message?.cliEffort).toBeUndefined();
    expect(message?.cliMode).toBeUndefined();
  });

  test("editLastResend leaves the stored selection untouched", async () => {
    const { asUser, createThread, readSelection } = await setup();

    const threadId = await createThread({ cliModel: "opus", cliEffort: "high", cliMode: "plan" });
    const messageId = await asUser.mutation(api.cli.messages.send, {
      threadId,
      content: "second",
      cliModel: "sonnet",
    });

    await asUser.mutation(api.cli.messages.editLastResend, { messageId, content: "edited" });

    expect(await readSelection(threadId)).toEqual({
      lastUsedModel: "sonnet",
      lastUsedEffort: null,
      lastUsedMode: "plan",
    });
  });
});
