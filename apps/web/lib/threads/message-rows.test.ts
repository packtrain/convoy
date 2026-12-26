import { describe, expect, test } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import {
  canBranchFromReply,
  forkDividerAnchor,
  findLatestRowMessage,
  findLatestRowUserMessage,
  isInlineSteeredMessage,
  splitQueueStrip,
} from "./message-rows";

const id = (value: string) => value as Id<"cliMessages">;

const USER_1 = { _id: id("user-1"), role: "user" as const };
const ASSISTANT_1 = { _id: id("assistant-1"), role: "assistant" as const };
const STEER_1 = { _id: id("steer-1"), role: "user" as const, steeredAt: 1 };
const STEER_2 = { _id: id("steer-2"), role: "user" as const, steeredAt: 2 };

describe("isInlineSteeredMessage", () => {
  test("only a user message with a steer stamp renders inline", () => {
    expect(isInlineSteeredMessage({ role: "user", steeredAt: 1 })).toBe(true);
    expect(isInlineSteeredMessage({ role: "user" })).toBe(false);
    // An assistant message is never a steer, stamp or not.
    expect(isInlineSteeredMessage({ role: "assistant", steeredAt: 1 })).toBe(false);
  });
});

describe("findLatestRowMessage", () => {
  test("returns the newest message when nothing was steered", () => {
    expect(findLatestRowMessage([USER_1, ASSISTANT_1], false)?._id).toBe("assistant-1");
  });

  test("skips a steer stored after the run it steered into", () => {
    // The real shape of a steered turn: the user typed mid-stream, so their
    // message is newer than the assistant message it was injected into — but
    // it renders inside that assistant turn, which stays the last visible row.
    expect(findLatestRowMessage([USER_1, ASSISTANT_1, STEER_1], false)?._id).toBe("assistant-1");
  });

  test("skips consecutive steers", () => {
    expect(findLatestRowMessage([ASSISTANT_1, STEER_1, STEER_2], false)?._id).toBe("assistant-1");
  });

  test("skips messages queued behind the run while the strip shows them (OS-3288)", () => {
    const queued = { _id: id("queued-1"), role: "user" as const };
    expect(findLatestRowMessage([USER_1, ASSISTANT_1, queued], true)?._id).toBe("assistant-1");
    // Outside the strip a queued message is an ordinary bubble.
    expect(findLatestRowMessage([USER_1, ASSISTANT_1, queued], false)?._id).toBe("queued-1");
  });

  test("is undefined for an empty thread and for steers only", () => {
    expect(findLatestRowMessage([], false)).toBeUndefined();
    expect(findLatestRowMessage([STEER_1], false)).toBeUndefined();
  });
});

describe("splitQueueStrip", () => {
  const queued = { _id: id("queued-1"), role: "user" as const };
  const resumed = { _id: id("resumed"), role: "user" as const, queueFirst: true };
  const ids = (split: ReturnType<typeof splitQueueStrip>) => [split.rows, split.strip].map((part) => part.map((message) => message._id));

  test("before the CLI starts a continuation it is a bubble, and the queue behind it stays in the strip (OS-3288)", () => {
    expect(ids(splitQueueStrip([ASSISTANT_1, queued, resumed], false))).toEqual([["assistant-1", "resumed"], ["queued-1"]]);
    expect(findLatestRowMessage([ASSISTANT_1, resumed, queued], false)?._id).toBe("resumed");
  });

  test("behind a live run both wait in the strip; with neither, a queued message is a bubble", () => {
    expect(ids(splitQueueStrip([ASSISTANT_1, queued, resumed], true))).toEqual([["assistant-1"], ["queued-1", "resumed"]]);
    expect(ids(splitQueueStrip([ASSISTANT_1, queued, { ...resumed, processedAt: 1 }], false))).toEqual([["assistant-1", "queued-1", "resumed"], []]);
  });
});

describe("findLatestRowUserMessage", () => {
  test("goes by when messages ran, as the server does: a queued message can run after a later continuation (OS-3288)", () => {
    const ran = (name: string, processedAt?: number) => ({ _id: id(name), role: "user" as const, processedAt });
    expect(findLatestRowUserMessage([ran("queued", 9), ran("continue", 5)])?._id).toBe("queued");
    expect(findLatestRowUserMessage([ran("first", 9), ran("second", 9)])?._id).toBe("second");
    expect(findLatestRowUserMessage([ran("waiting"), ran("continue", 5)])?._id).toBe("waiting");
  });

  test("returns the newest user message when nothing was steered", () => {
    expect(findLatestRowUserMessage([USER_1, ASSISTANT_1])?._id).toBe("user-1");
  });

  test("falls back past a steer to the newest editable bubble", () => {
    // Without this the Edit action keys to the steer, which renders no bubble,
    // so it appears on nothing at all.
    expect(findLatestRowUserMessage([USER_1, ASSISTANT_1, STEER_1])?._id).toBe("user-1");
  });

  test("is undefined when every user message was steered", () => {
    expect(findLatestRowUserMessage([ASSISTANT_1, STEER_1])).toBeUndefined();
  });
});

describe("forkDividerAnchor", () => {
  const rows = [
    { _id: "u1" as Id<"cliMessages">, role: "user" as const, runId: "run-copied" },
    { _id: "a1" as Id<"cliMessages">, role: "assistant" as const, runId: "run-copied" },
    { _id: "u2" as Id<"cliMessages">, role: "user" as const, runId: "run-own" },
  ];

  test("anchors below the copied run's last row", () => {
    expect(forkDividerAnchor(rows, "run-copied")).toBe("a1");
  });

  test("has no anchor once the copied run was rewritten", () => {
    expect(forkDividerAnchor(rows, "run-gone")).toBeNull();
  });

  test("has no anchor for a fork recorded without a run id, even beside unstamped rows", () => {
    expect(forkDividerAnchor([...rows, { _id: "queued" as Id<"cliMessages">, role: "user" as const }], undefined)).toBeNull();
  });
});

describe("canBranchFromReply", () => {
  const finished = { status: "completed" as const, cliContext: { continuationId: "s" } };

  test("Claude Code needs only a finished reply with a session", () => {
    expect(canBranchFromReply({ cliType: "claude-code", ...finished })).toBe(true);
  });

  test("Codex also needs the reply's turn id (OS-2073)", () => {
    expect(canBranchFromReply({ cliType: "codex", ...finished })).toBe(false);
    expect(canBranchFromReply({ cliType: "codex", status: "completed", cliContext: { continuationId: "t", turnId: "turn-1" } })).toBe(true);
  });

  test("other runtimes stay disabled", () => {
    expect(canBranchFromReply({ cliType: "cursor", status: "completed", cliContext: { continuationId: "c", turnId: "x" } })).toBe(false);
  });
});
