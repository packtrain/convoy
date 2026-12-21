/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useCliMessages } from "./use-cli-messages";

const useQueryMock = vi.fn();
const useMutationMock = vi.fn();

const sendMutationMock = vi.fn();
const retryMutationMock = vi.fn();
const steerMutationMock = vi.fn();
const removeQueuedMutationMock = vi.fn();
const editLastResendMutationMock = vi.fn();
const cancelMutationMock = vi.fn();
const backfillMutationMock = vi.fn();

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useMutation: (...args: unknown[]) => useMutationMock(...args),
}));

vi.mock("@/lib/cli-stream-ui", () => ({
  applyDeltaPage: (
    eventStore: {
      rows: Array<{ messageId: string; createdAt: number; chunkOrder: number }>;
      dedupKeys: Set<string>;
      cursor: unknown;
    },
    deltaPage: {
      page: Array<{ messageId: string; createdAt: number; chunkOrder: number }>;
      nextCursor: unknown;
    }
  ) => {
    const rows = [...eventStore.rows, ...deltaPage.page].sort((a, b) => {
      if (a.createdAt !== b.createdAt) {
        return a.createdAt - b.createdAt;
      }
      if (a.messageId !== b.messageId) {
        return a.messageId < b.messageId ? -1 : 1;
      }
      return a.chunkOrder - b.chunkOrder;
    });

    const last = rows[rows.length - 1];

    return {
      state: {
        ...eventStore,
        rows,
        cursor:
          deltaPage.nextCursor ??
          (last
            ? {
                createdAt: last.createdAt,
                messageId: last.messageId,
                chunkOrder: last.chunkOrder,
              }
            : eventStore.cursor),
      },
      appliedRows: deltaPage.page,
      appliedCount: deltaPage.page.length,
    };
  },
  applyRowsToComposer: (composer: { messages: Map<string, { parts: Array<{ type: string; text: string }> }> }, rows: Array<{ messageId: string; event?: { kind: string; text?: string } }>) => {
    const messages = new Map(composer.messages);
    rows.forEach((row) => {
      const existing = messages.get(row.messageId) ?? { parts: [] };
      if (row.event?.kind === "text" && row.event.text) {
        messages.set(row.messageId, {
          parts: [...existing.parts, { type: "text", text: row.event.text }],
        });
        return;
      }
      if (row.event?.kind === "runtime-notice") {
        messages.set(row.messageId, {
          parts: [...existing.parts, { type: "task-notice-group", text: "" }],
        });
        return;
      }
      messages.set(row.messageId, existing);
    });
    return { messages };
  },
  initComposerFromStore: (store: {
    rows: Array<{ messageId: string; event?: { kind: string; text?: string } }>;
  }) => {
    const messages = new Map<string, { parts: Array<{ type: string; text: string }> }>();
    store.rows.forEach((row) => {
      const current = messages.get(row.messageId) ?? { parts: [] };
      if (row.event?.kind === "runtime-notice") {
        messages.set(row.messageId, {
          parts: [...current.parts, { type: "task-notice-group", text: "" }],
        });
        return;
      }
      if (row.event?.kind !== "text" || !row.event.text) {
        return;
      }
      messages.set(row.messageId, {
        parts: [...current.parts, { type: "text", text: row.event.text }],
      });
    });
    return { messages };
  },
  // Stand-in: drops every task group (real rule in composer.test.ts).
  withoutUnanchoredTaskGroups: (message: { parts: Array<{ type: string; text: string }> }) => ({
    parts: message.parts.filter((part) => part.type !== "task-notice-group"),
  }),
  releaseMessages: (
    eventStore: { rows: Array<{ messageId: string }>; dedupKeys: Set<string>; cursor: unknown },
    messageIds: Set<string>
  ) => ({ ...eventStore, rows: eventStore.rows.filter((row) => !messageIds.has(row.messageId)) }),
  deriveLatestContextWindow: () => null,
  deriveLatestUsageLimits: () => [],
  mergeUsageLimits: (
    previous: unknown[],
    updates: unknown[]
  ) => (updates.length > 0 ? updates : previous),
}));

type QueryRouterOptions = {
  /** Envelope rows, newest-first — wrapped into the query's window shape. */
  envelopes?: unknown;
  /** Older history exists above the capped envelope window (OS-1600). */
  hasOlderEnvelopes?: boolean;
  window?: unknown;
  olderWindow?: unknown;
  live?: unknown;
  /** `listNormalizedByMessages` result, for queued messages outside the window. */
  byMessages?: unknown;
};

function mockCliQueryRouter(options: QueryRouterOptions): void {
  useQueryMock.mockImplementation((ref: unknown, args: unknown) => {
    if (args === "skip") {
      return undefined;
    }

    const functionName = getFunctionName(ref as Parameters<typeof getFunctionName>[0]);

    if (functionName === getFunctionName(api.cli.messages.listEnvelopesByThread)) {
      return options.envelopes === undefined
        ? undefined
        : {
            envelopes: options.envelopes,
            hasOlderEnvelopes: options.hasOlderEnvelopes ?? false,
          };
    }

    if (functionName === getFunctionName(api.cli.messageChunks.listWindowByThread)) {
      if (!args || typeof args !== "object") {
        return undefined;
      }
      return "before" in args ? options.olderWindow : options.window;
    }

    if (functionName === getFunctionName(api.cli.messageChunks.listLiveByThread)) {
      return options.live;
    }

    if (functionName === getFunctionName(api.cli.messageChunks.listNormalizedByMessages)) {
      return options.byMessages;
    }

    return undefined;
  });
}

describe("useCliMessages", () => {
  beforeEach(() => {
    useQueryMock.mockReset();
    useMutationMock.mockReset();
    sendMutationMock.mockReset();
    retryMutationMock.mockReset();
    steerMutationMock.mockReset();
    removeQueuedMutationMock.mockReset();
    editLastResendMutationMock.mockReset();
    cancelMutationMock.mockReset();
    backfillMutationMock.mockReset();

    // By function, not call order: a render can run the hook twice before committing (OS-3191).
    const mutationsByName = new Map([
      [api.cli.messages.send, sendMutationMock],
      [api.cli.messages.retry, retryMutationMock],
      [api.cli.messages.requestSteer, steerMutationMock],
      [api.cli.messages.removeQueued, removeQueuedMutationMock],
      [api.cli.messages.editLastResend, editLastResendMutationMock],
      [api.cli.threads.runControl.cancelProcessing, cancelMutationMock],
      [api.cli.messages.backfillLegacyContentForThread, backfillMutationMock],
    ].map(([ref, mock]) => [getFunctionName(ref as Parameters<typeof getFunctionName>[0]), mock]));
    useMutationMock.mockImplementation((ref: unknown) =>
      mutationsByName.get(getFunctionName(ref as Parameters<typeof getFunctionName>[0]))
    );
  });

  afterEach(() => {
    cleanup();
  });

  test("does not request older chunk windows on mount", async () => {
    const envelopesResult: [] = [];
    const windowResult = {
      page: [],
      nextOlderCursor: {
        createdAt: 10,
        messageId: "message_1" as Id<"cliMessages">,
        chunkOrder: 0,
      },
      hasMore: true,
    };
    const liveResult = {
      page: [],
      nextCursor: null,
      resetRequired: false,
    };

    mockCliQueryRouter({
      envelopes: envelopesResult,
      window: windowResult,
      live: liveResult,
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.hasOlderChunks).toBe(true);
    expect(useQueryMock).toHaveBeenCalledWith(expect.anything(), {
      threadId: "thread_1",
      limit: 50,
    });
  });

  test("loads older chunk windows only when requested", async () => {
    const envelopesResult: [] = [];
    const windowResult = {
      page: [],
      nextOlderCursor: {
        createdAt: 10,
        messageId: "message_1" as Id<"cliMessages">,
        chunkOrder: 0,
      },
      hasMore: true,
    };
    const liveResult = {
      page: [],
      nextCursor: null,
      resetRequired: false,
    };

    mockCliQueryRouter({
      envelopes: envelopesResult,
      window: windowResult,
      live: liveResult,
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.hasOlderChunks).toBe(true);
    });

    await act(async () => {
      result.current.loadOlderChunks();
    });

    await waitFor(() => {
      expect(useQueryMock).toHaveBeenCalledWith(expect.anything(), {
        threadId: "thread_1",
        before: {
          createdAt: 10,
          messageId: "message_1",
          chunkOrder: 0,
        },
        limit: 50,
      });
    });
  });

  test("requests the next older cursor on consecutive older-page loads", async () => {
    const envelopesResult: [] = [];
    const firstCursor = {
      createdAt: 10,
      messageId: "message_1" as Id<"cliMessages">,
      chunkOrder: 0,
    };
    const secondCursor = {
      createdAt: 5,
      messageId: "message_0" as Id<"cliMessages">,
      chunkOrder: 0,
    };

    useQueryMock.mockImplementation((ref: unknown, args: unknown) => {
      if (args === "skip") {
        return undefined;
      }

      const functionName = getFunctionName(
        ref as Parameters<typeof getFunctionName>[0]
      );

      if (functionName === getFunctionName(api.cli.messages.listEnvelopesByThread)) {
        return { envelopes: envelopesResult, hasOlderEnvelopes: false };
      }

      if (functionName === getFunctionName(api.cli.messageChunks.listWindowByThread)) {
        if (!args || typeof args !== "object" || !("before" in args)) {
          return {
            page: [],
            nextOlderCursor: firstCursor,
            hasMore: true,
          };
        }

        const before = args.before as typeof firstCursor;
        if (before.createdAt === firstCursor.createdAt) {
          return {
            page: [],
            nextOlderCursor: secondCursor,
            hasMore: true,
          };
        }

        if (before.createdAt === secondCursor.createdAt) {
          return {
            page: [],
            nextOlderCursor: null,
            hasMore: false,
          };
        }

        return undefined;
      }

      if (functionName === getFunctionName(api.cli.messageChunks.listLiveByThread)) {
        return {
          page: [],
          nextCursor: null,
          resetRequired: false,
        };
      }

      return undefined;
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.hasOlderChunks).toBe(true);
    });

    await act(async () => {
      result.current.loadOlderChunks();
    });

    await waitFor(() => {
      expect(result.current.isLoadingOlderChunks).toBe(false);
      expect(result.current.hasOlderChunks).toBe(true);
    });

    await act(async () => {
      result.current.loadOlderChunks();
    });

    await waitFor(() => {
      expect(useQueryMock).toHaveBeenCalledWith(expect.anything(), {
        threadId: "thread_1",
        before: secondCursor,
        limit: 50,
      });
    });
  });

  test("keeps the bootstrap window subscribed after a chunkless bootstrap so the first streamed chunk still arrives", async () => {
    // A thread launched from a task without typed text starts with zero
    // chunk rows: the bootstrap page is empty and hasMore is false. The
    // window query must stay subscribed (not flip to "skip"), otherwise no
    // subscription ever delivers the first streamed chunk and the thread
    // renders "Streaming..." forever.
    mockCliQueryRouter({
      envelopes: [],
      window: { page: [], nextOlderCursor: null, hasMore: false },
      live: undefined,
    });

    const { result, rerender } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // The agent starts streaming: the still-subscribed bootstrap window
    // reactively delivers the first chunk.
    mockCliQueryRouter({
      envelopes: [],
      window: {
        page: [
          {
            messageId: "assistant_1" as Id<"cliMessages">,
            threadId: "thread_1" as Id<"cliThreads">,
            createdAt: 5,
            chunkOrder: 0,
            timestamp: 5,
            event: { kind: "text" as const, text: "Working on it." },
          },
        ],
        nextOlderCursor: null,
        hasMore: false,
      },
      live: undefined,
    });
    rerender();

    await waitFor(() => {
      expect(result.current.loadedChunkCount).toBe(1);
      expect(result.current.visibleMessageIds).toContain("assistant_1");
    });
  });

  test("keeps the earliest visible envelope renderable when only older chunks remain", async () => {
    const onlyEnvelope = {
      _id: "message_1" as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      role: "user" as const,
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "codex",
      attachments: [
        {
          fileName: "spec.md",
          storageId: "storage_1" as Id<"_storage">,
          fileSize: 42,
          contentType: "text/markdown",
        },
      ],
      status: "completed" as const,
      chunkCount: 1,
      hasLegacyContent: false,
      createdAt: 1,
      updatedAt: 1,
    };
    const envelopesResult = [onlyEnvelope];
    const windowResult = {
      page: [
        {
          messageId: "message_1" as Id<"cliMessages">,
          threadId: "thread_1" as Id<"cliThreads">,
          createdAt: 1,
          chunkOrder: 0,
          timestamp: 1,
          event: { kind: "text" as const, text: "Plan this task." },
        },
      ],
      nextOlderCursor: {
        createdAt: 1,
        messageId: "message_1" as Id<"cliMessages">,
        chunkOrder: 0,
      },
      hasMore: true,
    };
    const liveResult = {
      page: [],
      nextCursor: null,
      resetRequired: false,
    };

    mockCliQueryRouter({
      envelopes: envelopesResult,
      window: windowResult,
      live: liveResult,
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.hasOlderChunks).toBe(true);
  });

  test("keeps isLoading false while an older chunk request is in flight", async () => {
    const envelopesResult: [] = [];
    const latestWindowResult = {
      page: [],
      nextOlderCursor: {
        createdAt: 10,
        messageId: "message_1" as Id<"cliMessages">,
        chunkOrder: 0,
      },
      hasMore: true,
    };
    const liveResult = {
      page: [],
      nextCursor: null,
      resetRequired: false,
    };

    mockCliQueryRouter({
      envelopes: envelopesResult,
      window: latestWindowResult,
      olderWindow: undefined,
      live: liveResult,
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.hasOlderChunks).toBe(true);
    });

    await act(async () => {
      result.current.loadOlderChunks();
    });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.isLoadingOlderChunks).toBe(true);
  });

  test("rebuilds assistant render order when older chunks for the same message are loaded", async () => {
    const envelopesResult = [
      {
        _id: "message_assistant" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "assistant" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "claude-code",
        attachments: [],
        status: "completed" as const,
        chunkCount: 4,
        hasLegacyContent: false,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const latestWindowResult = {
      page: [
        {
          messageId: "message_assistant" as Id<"cliMessages">,
          threadId: "thread_1" as Id<"cliThreads">,
          createdAt: 3,
          chunkOrder: 2,
          timestamp: 3,
          event: { kind: "text" as const, text: "Attempt 3" },
        },
        {
          messageId: "message_assistant" as Id<"cliMessages">,
          threadId: "thread_1" as Id<"cliThreads">,
          createdAt: 4,
          chunkOrder: 3,
          timestamp: 4,
          event: { kind: "text" as const, text: "Attempt 4" },
        },
      ],
      nextOlderCursor: {
        createdAt: 3,
        messageId: "message_assistant" as Id<"cliMessages">,
        chunkOrder: 2,
      },
      hasMore: true,
    };
    const olderWindowResult = {
      page: [
        {
          messageId: "message_assistant" as Id<"cliMessages">,
          threadId: "thread_1" as Id<"cliThreads">,
          createdAt: 1,
          chunkOrder: 0,
          timestamp: 1,
          event: { kind: "text" as const, text: "Attempt 1" },
        },
        {
          messageId: "message_assistant" as Id<"cliMessages">,
          threadId: "thread_1" as Id<"cliThreads">,
          createdAt: 2,
          chunkOrder: 1,
          timestamp: 2,
          event: { kind: "text" as const, text: "Attempt 2" },
        },
      ],
      nextOlderCursor: null,
      hasMore: false,
    };
    const liveResult = {
      page: [],
      nextCursor: null,
      resetRequired: false,
    };

    mockCliQueryRouter({
      envelopes: envelopesResult,
      window: latestWindowResult,
      olderWindow: olderWindowResult,
      live: liveResult,
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(
        result.current.renderStateByMessageId
          .get("message_assistant")
          ?.parts.map((part) => ("text" in part ? part.text : ""))
      ).toEqual(["Attempt 3", "Attempt 4"]);
    });

    await act(async () => {
      result.current.loadOlderChunks();
    });

    await waitFor(() => {
      expect(
        result.current.renderStateByMessageId
          .get("message_assistant")
          ?.parts.map((part) => ("text" in part ? part.text : ""))
      ).toEqual(["Attempt 1", "Attempt 2", "Attempt 3", "Attempt 4"]);
    });
  });

  test("hides task groups of a message whose head is above the loaded window (OS-2285)", async () => {
    const messageId = "message_assistant" as Id<"cliMessages">;
    const otherId = "message_other" as Id<"cliMessages">;
    const threadId = "thread_1" as Id<"cliThreads">;
    type RowEvent = { kind: "text"; text: string } | { kind: "runtime-notice"; code: string; title: string; message: string };
    const row = (chunkOrder: number, event: RowEvent, id: Id<"cliMessages"> = messageId, createdAt = chunkOrder + 1) => ({
      messageId: id, threadId, createdAt, chunkOrder, timestamp: createdAt, event,
    });
    const notice = { kind: "runtime-notice" as const, code: "claude-system-task_progress", title: "n", message: "n" };
    const envelope = (id: Id<"cliMessages">, status: "completed" | "streaming", createdAt: number) => ({
      _id: id, threadId, role: "assistant" as const, profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "claude-code", attachments: [], status, chunkCount: 4,
      hasLegacyContent: false, createdAt, updatedAt: createdAt,
    });
    const options = {
      envelopes: [envelope(otherId, "streaming", 10), envelope(messageId, "completed", 1)],
      window: {
        page: [row(2, { kind: "text", text: "Summary" }), row(3, notice), row(0, { kind: "text", text: "Working" }, otherId, 10)],
        nextOlderCursor: { createdAt: 3, messageId, chunkOrder: 2 },
        hasMore: true,
      },
      olderWindow: {
        page: [row(0, { kind: "text", text: "Start" }), row(1, notice)],
        nextOlderCursor: null,
        hasMore: false,
      },
      live: { page: [], nextCursor: null, resetRequired: false },
    };
    mockCliQueryRouter(options);

    const { result, rerender } = renderHook(() => useCliMessages(threadId));
    const partTypes = () => result.current.renderStateByMessageId.get(messageId)?.parts.map((part) => part.type);

    await waitFor(() => expect(partTypes()).toEqual(["text"]));
    const cutState = result.current.renderStateByMessageId.get(messageId);

    // A chunk for another reply must not hand the cut reply a new state, or it re-renders per chunk (OS-3175).
    mockCliQueryRouter({
      ...options,
      live: { page: [row(1, { kind: "text", text: "More" }, otherId, 11)], nextCursor: null, resetRequired: false },
    });
    rerender();
    await waitFor(() =>
      expect(result.current.renderStateByMessageId.get(otherId)?.parts.map((part) => ("text" in part ? part.text : ""))).toEqual(["Working", "More"])
    );
    expect(result.current.renderStateByMessageId.get(messageId)).toBe(cutState);

    await act(async () => {
      result.current.loadOlderChunks();
    });

    await waitFor(() =>
      expect(partTypes()).toEqual(["text", "task-notice-group", "text", "task-notice-group"])
    );
  });

  test("renders chunkless user envelopes inside the loaded suffix (task launch without typed text)", async () => {
    const envelopesResult = [
      {
        _id: "message_user_chunkless" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "user" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "completed" as const,
        chunkCount: 0,
        hasLegacyContent: false,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        _id: "message_assistant" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "assistant" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "streaming" as const,
        chunkCount: 1,
        hasLegacyContent: false,
        createdAt: 2,
        updatedAt: 2,
      },
    ];
    const windowResult = {
      page: [
        {
          messageId: "message_assistant" as Id<"cliMessages">,
          threadId: "thread_1" as Id<"cliThreads">,
          createdAt: 2,
          chunkOrder: 0,
          timestamp: 2,
          event: { kind: "text" as const, text: "Working on it." },
        },
      ],
      nextOlderCursor: null,
      hasMore: false,
    };

    mockCliQueryRouter({
      envelopes: envelopesResult,
      window: windowResult,
      live: { page: [], nextCursor: null, resetRequired: false },
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.visibleMessageIds).toContain(
        "message_user_chunkless"
      );
      expect(result.current.visibleMessageIds).toContain("message_assistant");
    });
  });

  test("renders a completed attachment-only assistant reply inside the loaded suffix (OS-2091)", async () => {
    const base = {
      threadId: "thread_1" as Id<"cliThreads">,
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "claude-code",
      status: "completed" as const,
      hasLegacyContent: false,
    };
    const envelopesResult = [
      {
        ...base,
        _id: "message_assistant_files" as Id<"cliMessages">,
        role: "assistant" as const,
        attachments: [
          { storageId: "storage_1" as Id<"_storage">, fileName: "shot.png", fileSize: 4, contentType: "image/png", uploadedAt: 1 },
        ],
        chunkCount: 0,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        ...base,
        _id: "message_assistant_text" as Id<"cliMessages">,
        role: "assistant" as const,
        attachments: [],
        chunkCount: 1,
        createdAt: 2,
        updatedAt: 2,
      },
    ];
    mockCliQueryRouter({
      envelopes: envelopesResult,
      window: {
        page: [
          {
            messageId: "message_assistant_text" as Id<"cliMessages">,
            threadId: "thread_1" as Id<"cliThreads">,
            createdAt: 2,
            chunkOrder: 0,
            timestamp: 2,
            event: { kind: "text" as const, text: "Done." },
          },
        ],
        nextOlderCursor: null,
        hasMore: false,
      },
      live: { page: [], nextCursor: null, resetRequired: false },
    });

    const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));

    await waitFor(() => {
      expect(result.current.visibleMessageIds).toContain("message_assistant_text");
    });
    expect(result.current.visibleMessageIds).toContain("message_assistant_files");
  });

  // New test: the OS-2091 one above asserts visibility from one result; this needs a second result.
  test("keeps unchanged envelopes and the steered lookup when another reply changes (OS-3191)", async () => {
    const base = {
      threadId: "thread_1" as Id<"cliThreads">,
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "claude-code",
      hasLegacyContent: false,
      chunkCount: 1,
    };
    const file: { storageId: Id<"_storage">; fileName: string; fileSize: number; contentType: string; uploadedAt: number; caption?: string } = { storageId: "storage_1" as Id<"_storage">, fileName: "shot.png", fileSize: 4, contentType: "image/png", uploadedAt: 1 };
    const envelopesAt = (replyStatus: "streaming" | "completed", steeredFiles = [file], steeredArtifacts?: Array<{ artifactId: Id<"artifacts">; name: string }>) => [
      { ...base, _id: "message_reply" as Id<"cliMessages">, role: "assistant" as const, status: replyStatus, attachments: [], createdAt: 3, updatedAt: replyStatus === "completed" ? 9 : 3 },
      { ...base, _id: "message_steer" as Id<"cliMessages">, role: "user" as const, status: "completed" as const, attachments: steeredFiles.map((f) => ({ ...f })), ...(steeredArtifacts ? { artifacts: steeredArtifacts } : {}), createdAt: 2, updatedAt: 2 },
      { ...base, _id: "message_done" as Id<"cliMessages">, role: "assistant" as const, status: "completed" as const, attachments: [{ ...file }], createdAt: 1, updatedAt: 1 },
    ];
    const options = {
      envelopes: envelopesAt("streaming"),
      window: { page: [], nextOlderCursor: null, hasMore: false },
      live: { page: [], nextCursor: null, resetRequired: false },
    };
    mockCliQueryRouter(options);
    const { result, rerender } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
    await waitFor(() => expect(result.current.envelopes).toHaveLength(3));
    const done = result.current.envelopesById.get("message_done");
    const getSteered = result.current.getSteeredUserMessage;
    expect(getSteered("message_steer")?.attachments).toEqual([file]);

    // Reply completion: a fresh result where only message_reply changed.
    mockCliQueryRouter({ ...options, envelopes: envelopesAt("completed") });
    rerender();
    await waitFor(() => expect(result.current.envelopesById.get("message_reply")?.status).toBe("completed"));
    expect(result.current.envelopesById.get("message_done")).toBe(done);
    expect(result.current.getSteeredUserMessage).toBe(getSteered);

    // A steered message's files really changing still reaches the lookup.
    mockCliQueryRouter({ ...options, envelopes: envelopesAt("completed", [{ ...file, caption: "Edited" }]) });
    rerender();
    await waitFor(() => expect(result.current.getSteeredUserMessage("message_steer")?.attachments[0]?.caption).toBe("Edited"));
    // A new identity, or the memoized reply would keep the old bubble.
    expect(result.current.getSteeredUserMessage).not.toBe(getSteered);

    // A steer with artifacts and no attachments is looked up too.
    const artifact = { artifactId: "artifact_1" as Id<"artifacts">, name: "Plan" };
    mockCliQueryRouter({ ...options, envelopes: envelopesAt("completed", [], [artifact]) });
    rerender();
    await waitFor(() => expect(result.current.getSteeredUserMessage("message_steer")?.artifacts).toEqual([artifact]));
  });

  test("lists a latest failed attachment-only reply once, not as both status row and chunkless row (OS-2091)", async () => {
    const base = {
      threadId: "thread_1" as Id<"cliThreads">,
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "claude-code",
      status: "failed" as const,
      hasLegacyContent: false,
    };
    const envelopesResult = [
      {
        ...base,
        _id: "message_assistant_files" as Id<"cliMessages">,
        role: "assistant" as const,
        attachments: [
          { storageId: "storage_1" as Id<"_storage">, fileName: "shot.png", fileSize: 4, contentType: "image/png", uploadedAt: 1 },
        ],
        chunkCount: 0,
        createdAt: 3,
        updatedAt: 3,
      },
      {
        ...base,
        _id: "message_assistant_text" as Id<"cliMessages">,
        role: "assistant" as const,
        attachments: [],
        chunkCount: 1,
        createdAt: 2,
        updatedAt: 2,
      },
    ];
    mockCliQueryRouter({
      envelopes: envelopesResult,
      window: {
        page: [
          {
            messageId: "message_assistant_text" as Id<"cliMessages">,
            threadId: "thread_1" as Id<"cliThreads">,
            createdAt: 2,
            chunkOrder: 0,
            timestamp: 2,
            event: { kind: "text" as const, text: "Done." },
          },
        ],
        nextOlderCursor: null,
        hasMore: false,
      },
      live: { page: [], nextCursor: null, resetRequired: false },
    });

    const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));

    await waitFor(() => {
      expect(result.current.visibleMessageIds).toContain("message_assistant_text");
    });
    expect(result.current.visibleMessageIds.filter((id) => id === "message_assistant_files")).toHaveLength(1);
  });

  test("hides chunkless user envelopes older than the loaded suffix", async () => {
    const envelopesResult = [
      {
        _id: "message_user_chunkless_old" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "user" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "completed" as const,
        chunkCount: 0,
        hasLegacyContent: false,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        _id: "message_assistant_new" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "assistant" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "completed" as const,
        chunkCount: 1,
        hasLegacyContent: false,
        createdAt: 5,
        updatedAt: 5,
      },
    ];
    // Older history (between the chunkless user row and the loaded suffix)
    // is not loaded yet: the chunkless row must stay hidden to avoid an
    // envelope-only hole.
    const windowResult = {
      page: [
        {
          messageId: "message_assistant_new" as Id<"cliMessages">,
          threadId: "thread_1" as Id<"cliThreads">,
          createdAt: 5,
          chunkOrder: 0,
          timestamp: 5,
          event: { kind: "text" as const, text: "Done." },
        },
      ],
      nextOlderCursor: {
        createdAt: 5,
        messageId: "message_assistant_new" as Id<"cliMessages">,
        chunkOrder: 0,
      },
      hasMore: true,
    };

    mockCliQueryRouter({
      envelopes: envelopesResult,
      window: windowResult,
      live: { page: [], nextCursor: null, resetRequired: false },
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.visibleMessageIds).toContain(
        "message_assistant_new"
      );
    });
    expect(result.current.visibleMessageIds).not.toContain(
      "message_user_chunkless_old"
    );
  });

  test("builds visible message ids from loaded chunks plus the latest pending assistant row", async () => {
    const envelopesResult = [
      {
        _id: "message_assistant_pending" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "assistant" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "pending" as const,
        chunkCount: 0,
        hasLegacyContent: false,
        createdAt: 2,
        updatedAt: 2,
      },
      {
        _id: "message_user" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "user" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "completed" as const,
        chunkCount: 1,
        hasLegacyContent: false,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const windowResult = {
      page: [
        {
          messageId: "message_user" as Id<"cliMessages">,
          threadId: "thread_1" as Id<"cliThreads">,
          createdAt: 1,
          chunkOrder: 0,
          timestamp: 1,
          event: { kind: "text" as const, text: "Hello" },
        },
      ],
      nextOlderCursor: null,
      hasMore: false,
    };
    const liveResult = {
      page: [],
      nextCursor: null,
      resetRequired: false,
    };

    mockCliQueryRouter({
      envelopes: envelopesResult,
      window: windowResult,
      live: liveResult,
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.visibleMessageIds).toEqual([
        "message_user",
        "message_assistant_pending",
      ]);
    });

    expect(result.current.userTextById.get("message_user")).toBe("Hello");
  });

  test("reads a queued message's text outside the chunk window (OS-2422)", async () => {
    const envelope = (id: string, role: "user" | "assistant", createdAt: number, processedAt?: number) => ({
      _id: id as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      role,
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "claude-code",
      attachments: [],
      status: role === "assistant" ? ("streaming" as const) : ("completed" as const),
      chunkCount: 1,
      hasLegacyContent: false,
      createdAt,
      updatedAt: createdAt,
      ...(processedAt !== undefined ? { processedAt } : {}),
    });
    const textRow = (messageId: string, createdAt: number, text: string) => ({
      messageId: messageId as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      createdAt,
      chunkOrder: 0,
      timestamp: createdAt,
      event: { kind: "text" as const, text },
    });

    // A long run pushed the queued message's only chunk below the newest window.
    mockCliQueryRouter({
      envelopes: [envelope("message_queued", "user", 3), envelope("message_assistant", "assistant", 2), envelope("message_prompt", "user", 1, 2)],
      window: {
        page: [textRow("message_assistant", 9, "Reviewing")],
        nextOlderCursor: { createdAt: 9, messageId: "message_assistant" as Id<"cliMessages">, chunkOrder: 0 },
        hasMore: true,
      },
      live: { page: [], nextCursor: null, resetRequired: false },
      byMessages: { page: [textRow("message_queued", 3, "/compact")], nextCursor: null, resetRequired: false },
    });

    const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));

    await waitFor(() => {
      expect(result.current.userTextById.get("message_queued")).toBe("/compact");
    });
    expect(useQueryMock).toHaveBeenCalledWith(expect.anything(), {
      threadId: "thread_1",
      messageIds: ["message_queued"],
    });
  });

  test("builds visible message ids from loaded chunks plus the latest streaming assistant row before first chunk", async () => {
    const envelopesResult = [
      {
        _id: "message_assistant_streaming" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "assistant" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "streaming" as const,
        chunkCount: 0,
        hasLegacyContent: false,
        createdAt: 2,
        updatedAt: 2,
      },
      {
        _id: "message_user" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "user" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "completed" as const,
        chunkCount: 1,
        hasLegacyContent: false,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const windowResult = {
      page: [
        {
          messageId: "message_user" as Id<"cliMessages">,
          threadId: "thread_1" as Id<"cliThreads">,
          createdAt: 1,
          chunkOrder: 0,
          timestamp: 1,
          event: { kind: "text" as const, text: "Hello" },
        },
      ],
      nextOlderCursor: null,
      hasMore: false,
    };
    const liveResult = {
      page: [],
      nextCursor: null,
      resetRequired: false,
    };

    mockCliQueryRouter({
      envelopes: envelopesResult,
      window: windowResult,
      live: liveResult,
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.visibleMessageIds).toEqual([
        "message_user",
        "message_assistant_streaming",
      ]);
    });
  });

  test("does not render a user envelope with attachments until its chunks are loaded", async () => {
    const envelopesResult = [
      {
        _id: "message_latest" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "user" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "completed" as const,
        chunkCount: 1,
        hasLegacyContent: false,
        createdAt: 2,
        updatedAt: 2,
      },
      {
        _id: "message_attachment_only" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "user" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [
          {
            fileName: "spec.md",
            storageId: "storage_1" as Id<"_storage">,
            fileSize: 42,
            contentType: "text/markdown",
          },
        ],
        status: "completed" as const,
        chunkCount: 1,
        hasLegacyContent: false,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const windowResult = {
      page: [
        {
          messageId: "message_latest" as Id<"cliMessages">,
          threadId: "thread_1" as Id<"cliThreads">,
          createdAt: 2,
          chunkOrder: 0,
          timestamp: 2,
          event: { kind: "text" as const, text: "Latest" },
        },
      ],
      nextOlderCursor: {
        createdAt: 2,
        messageId: "message_latest" as Id<"cliMessages">,
        chunkOrder: 0,
      },
      hasMore: true,
    };
    const liveResult = {
      page: [],
      nextCursor: null,
      resetRequired: false,
    };

    mockCliQueryRouter({
      envelopes: envelopesResult,
      window: windowResult,
      live: liveResult,
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.visibleMessageIds).toEqual(["message_latest"]);
    });
  });

  test("does not create envelope-only holes before loaded chunk-backed messages", async () => {
    const envelopesResult = [
      {
        _id: "message_4" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "assistant" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "completed" as const,
        chunkCount: 1,
        hasLegacyContent: false,
        createdAt: 4,
        updatedAt: 4,
      },
      {
        _id: "message_3" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "user" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "completed" as const,
        chunkCount: 1,
        hasLegacyContent: false,
        createdAt: 3,
        updatedAt: 3,
      },
      {
        _id: "message_2" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "assistant" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "failed" as const,
        chunkCount: 1,
        hasLegacyContent: false,
        createdAt: 2,
        updatedAt: 2,
      },
      {
        _id: "message_1" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "user" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [
          {
            fileName: "spec.md",
            storageId: "storage_1" as Id<"_storage">,
            fileSize: 42,
            contentType: "text/markdown",
          },
        ],
        status: "completed" as const,
        chunkCount: 1,
        hasLegacyContent: false,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const windowResult = {
      page: [
        {
          messageId: "message_3" as Id<"cliMessages">,
          threadId: "thread_1" as Id<"cliThreads">,
          createdAt: 3,
          chunkOrder: 0,
          timestamp: 3,
          event: { kind: "text" as const, text: "Third" },
        },
        {
          messageId: "message_4" as Id<"cliMessages">,
          threadId: "thread_1" as Id<"cliThreads">,
          createdAt: 4,
          chunkOrder: 0,
          timestamp: 4,
          event: { kind: "text" as const, text: "Fourth" },
        },
      ],
      nextOlderCursor: {
        createdAt: 3,
        messageId: "message_3" as Id<"cliMessages">,
        chunkOrder: 0,
      },
      hasMore: true,
    };
    const liveResult = {
      page: [],
      nextCursor: null,
      resetRequired: false,
    };

    mockCliQueryRouter({
      envelopes: envelopesResult,
      window: windowResult,
      live: liveResult,
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.visibleMessageIds).toEqual([
        "message_3",
        "message_4",
      ]);
    });
  });

  test("skips completed empty envelopes without hiding older loaded messages", async () => {
    const oldestEnvelope = {
      _id: "message_oldest" as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      role: "user" as const,
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "codex",
      attachments: [],
      status: "completed" as const,
      chunkCount: 1,
      hasLegacyContent: false,
      createdAt: 1,
      updatedAt: 1,
    };
    const gapEnvelope = {
      _id: "message_gap" as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      role: "user" as const,
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "codex",
      attachments: [],
      status: "completed" as const,
      chunkCount: 1,
      hasLegacyContent: false,
      createdAt: 2,
      updatedAt: 2,
    };
    const latestEnvelope = {
      _id: "message_latest" as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      role: "user" as const,
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "codex",
      attachments: [],
      status: "completed" as const,
      chunkCount: 1,
      hasLegacyContent: false,
      createdAt: 3,
      updatedAt: 3,
    };
    const envelopesResult = [latestEnvelope, gapEnvelope, oldestEnvelope];
    const windowResult = {
      page: [
        {
          messageId: "message_oldest" as Id<"cliMessages">,
          threadId: "thread_1" as Id<"cliThreads">,
          createdAt: 1,
          chunkOrder: 0,
          timestamp: 1,
          event: { kind: "text" as const, text: "Oldest" },
        },
        {
          messageId: "message_latest" as Id<"cliMessages">,
          threadId: "thread_1" as Id<"cliThreads">,
          createdAt: 3,
          chunkOrder: 0,
          timestamp: 3,
          event: { kind: "text" as const, text: "Latest" },
        },
      ],
      nextOlderCursor: null,
      hasMore: false,
    };
    const liveResult = {
      page: [],
      nextCursor: null,
      resetRequired: false,
    };

    mockCliQueryRouter({
      envelopes: envelopesResult,
      window: windowResult,
      live: liveResult,
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.visibleMessageIds).toEqual([
        "message_oldest",
        "message_latest",
      ]);
    });
  });

  test("skips completed zero-output assistant envelopes without hiding older real messages", async () => {
    const oldestEnvelope = {
      _id: "message_oldest" as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      role: "user" as const,
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "codex",
      attachments: [],
      status: "completed" as const,
      chunkCount: 1,
      hasLegacyContent: false,
      createdAt: 1,
      updatedAt: 1,
    };
    const noOutputAssistant = {
      _id: "message_no_output" as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      role: "assistant" as const,
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "codex",
      attachments: [],
      status: "completed" as const,
      chunkCount: 0,
      hasLegacyContent: false,
      createdAt: 2,
      updatedAt: 2,
    };
    const latestEnvelope = {
      _id: "message_latest" as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      role: "user" as const,
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "codex",
      attachments: [],
      status: "completed" as const,
      chunkCount: 1,
      hasLegacyContent: false,
      createdAt: 3,
      updatedAt: 3,
    };
    const envelopesResult = [latestEnvelope, noOutputAssistant, oldestEnvelope];
    const windowResult = {
      page: [
        {
          messageId: "message_oldest" as Id<"cliMessages">,
          threadId: "thread_1" as Id<"cliThreads">,
          createdAt: 1,
          chunkOrder: 0,
          timestamp: 1,
          event: { kind: "text" as const, text: "Oldest" },
        },
        {
          messageId: "message_latest" as Id<"cliMessages">,
          threadId: "thread_1" as Id<"cliThreads">,
          createdAt: 3,
          chunkOrder: 0,
          timestamp: 3,
          event: { kind: "text" as const, text: "Latest" },
        },
      ],
      nextOlderCursor: null,
      hasMore: false,
    };
    const liveResult = {
      page: [],
      nextCursor: null,
      resetRequired: false,
    };

    mockCliQueryRouter({
      envelopes: envelopesResult,
      window: windowResult,
      live: liveResult,
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.visibleMessageIds).toEqual([
        "message_oldest",
        "message_latest",
      ]);
    });
  });

  test("keeps the thread rendered while re-bootstrapping after the cursor's chunks are deleted", async () => {
    // Edit-and-resend (OS-1374) deletes the discarded turn's chunk rows, so
    // the live query reports resetRequired. Dropping to the empty state made
    // the whole page fall back to the loading skeleton (OS-1434).
    const userEnvelope = {
      _id: "message_user" as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      role: "user" as const,
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "claude-code",
      attachments: [],
      status: "completed" as const,
      chunkCount: 1,
      hasLegacyContent: false,
      createdAt: 1,
      updatedAt: 1,
    };
    const assistantEnvelope = {
      ...userEnvelope,
      _id: "message_assistant" as Id<"cliMessages">,
      role: "assistant" as const,
      createdAt: 2,
      updatedAt: 2,
    };

    mockCliQueryRouter({
      envelopes: [assistantEnvelope, userEnvelope],
      window: {
        page: [
          {
            messageId: "message_user" as Id<"cliMessages">,
            threadId: "thread_1" as Id<"cliThreads">,
            createdAt: 1,
            chunkOrder: 0,
            timestamp: 1,
            event: { kind: "text" as const, text: "Original" },
          },
          {
            messageId: "message_assistant" as Id<"cliMessages">,
            threadId: "thread_1" as Id<"cliThreads">,
            createdAt: 2,
            chunkOrder: 0,
            timestamp: 2,
            event: { kind: "text" as const, text: "Answer" },
          },
        ],
        nextOlderCursor: null,
        hasMore: false,
      },
      live: { page: [], nextCursor: null, resetRequired: false },
    });

    const loadingStates: boolean[] = [];
    const { result, rerender } = renderHook(() => {
      const value = useCliMessages("thread_1" as Id<"cliThreads">);
      loadingStates.push(value.isLoading);
      return value;
    });

    await waitFor(() => {
      expect(result.current.visibleMessageIds).toEqual([
        "message_user",
        "message_assistant",
      ]);
    });

    // The rewind lands: the assistant turn is gone and the user chunk is
    // rewritten, so the live cursor no longer resolves. The re-subscribed
    // bootstrap window is still in flight (undefined) — the thread must keep
    // rendering what it already has instead of dropping to the skeleton.
    loadingStates.length = 0;
    mockCliQueryRouter({
      envelopes: [userEnvelope],
      window: undefined,
      live: { page: [], nextCursor: null, resetRequired: true },
    });
    rerender();

    await waitFor(() => {
      expect(useQueryMock).toHaveBeenCalledWith(expect.anything(), {
        threadId: "thread_1",
        limit: 50,
      });
    });
    expect(loadingStates).not.toContain(true);
    expect(result.current.visibleMessageIds).toEqual([
      "message_user",
      "message_assistant",
    ]);

    // Fresh window lands: it replaces the stale rows rather than merging.
    mockCliQueryRouter({
      envelopes: [userEnvelope],
      window: {
        page: [
          {
            messageId: "message_user" as Id<"cliMessages">,
            threadId: "thread_1" as Id<"cliThreads">,
            createdAt: 1,
            chunkOrder: 0,
            timestamp: 1,
            event: { kind: "text" as const, text: "Edited" },
          },
        ],
        nextOlderCursor: null,
        hasMore: false,
      },
      live: { page: [], nextCursor: null, resetRequired: true },
    });
    rerender();

    await waitFor(() => {
      expect(result.current.userTextById.get("message_user")).toBe("Edited");
    });
    expect(result.current.loadedChunkCount).toBe(1);
    expect(result.current.visibleMessageIds).toEqual(["message_user"]);
    expect(loadingStates).not.toContain(true);
  });

  test("backfills legacy threads once when envelopes report legacy content", async () => {
    const envelopesResult = [
      {
        _id: "message_legacy" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "user" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "completed" as const,
        chunkCount: 0,
        hasLegacyContent: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const windowResult = {
      page: [],
      nextOlderCursor: null,
      hasMore: false,
    };
    const liveResult = {
      page: [],
      nextCursor: null,
      resetRequired: false,
    };

    mockCliQueryRouter({
      envelopes: envelopesResult,
      window: windowResult,
      live: liveResult,
    });

    renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));

    await waitFor(() => {
      expect(backfillMutationMock).toHaveBeenCalledWith({
        threadId: "thread_1",
      });
    });
  });

  // Backfill is owner-only; a viewer of a shared thread must not attempt it.
  test("does not backfill legacy threads when the caller cannot write", async () => {
    const envelopesResult = [
      {
        _id: "message_legacy" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "user" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "completed" as const,
        chunkCount: 0,
        hasLegacyContent: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ];

    mockCliQueryRouter({
      envelopes: envelopesResult,
      window: { page: [], nextOlderCursor: null, hasMore: false },
      live: { page: [], nextCursor: null, resetRequired: false },
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">, { canWrite: false })
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(backfillMutationMock).not.toHaveBeenCalled();
  });
  test("exposes hasOlderEnvelopes for a thread longer than the capped envelope window", async () => {
    // The window is newest-anchored, so the chunk window sits inside it and
    // every derivation still sees the newest end (OS-1600).
    const envelopesResult = Array.from({ length: 200 }, (_, index) => ({
      _id: `message_${index}` as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      role: (index % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "codex",
      attachments: [],
      status: "completed" as const,
      chunkCount: 1,
      hasLegacyContent: false,
      createdAt: 1_000 - index,
      updatedAt: 1_000 - index,
    }));

    mockCliQueryRouter({
      envelopes: envelopesResult,
      hasOlderEnvelopes: true,
      window: {
        page: [
          {
            messageId: "message_0" as Id<"cliMessages">,
            threadId: "thread_1" as Id<"cliThreads">,
            createdAt: 1_000,
            chunkOrder: 0,
            timestamp: 1_000,
            event: { kind: "text" as const, text: "newest" },
          },
        ],
        nextOlderCursor: null,
        hasMore: false,
      },
      live: { page: [], nextCursor: null, resetRequired: false },
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.hasOlderEnvelopes).toBe(true);
    // The window is reversed to oldest-first for rendering; the newest message
    // must still be the last entry so the pending-assistant and no-holes
    // derivations keep working.
    expect(result.current.envelopes).toHaveLength(200);
    expect(result.current.envelopes.at(-1)?._id).toBe("message_0");
  });

  test.each([100, 300, 500])(
    "keeps retained history at the envelope window plus 10 after %i more completions (OS-3176)",
    (completions) => {
      // A message that leaves the newest-50 envelope window can't render, so
      // past a 10-message buffer its chunks and composed state go; nothing is refetched.
      const envelope = (index: number) => ({
        _id: `message_${index}` as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: (index % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "completed" as const,
        processedAt: index,
        chunkCount: 1,
        hasLegacyContent: false,
        createdAt: index,
        updatedAt: index,
      });
      const row = (index: number) => ({
        messageId: `message_${index}` as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        createdAt: index,
        chunkOrder: 0,
        timestamp: index,
        event: { kind: "text" as const, text: `text ${index}` },
      });
      const newestFirst = (newest: number) =>
        Array.from({ length: 50 }, (_, offset) => envelope(newest - offset));
      mockCliQueryRouter({
        envelopes: newestFirst(49),
        hasOlderEnvelopes: false,
        window: {
          page: Array.from({ length: 50 }, (_, index) => row(index)),
          nextOlderCursor: null,
          hasMore: false,
        },
        live: { page: [], nextCursor: null, resetRequired: false },
      });
      const { result, rerender } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
      expect(result.current.loadedChunkCount).toBe(50);

      for (let index = 50; index < 50 + completions; index += 1) {
        mockCliQueryRouter({
          envelopes: newestFirst(index),
          hasOlderEnvelopes: true,
          window: undefined,
          live: {
            page: [row(index)],
            nextCursor: { createdAt: index, messageId: `message_${index}`, chunkOrder: 0 },
            resetRequired: false,
          },
        });
        act(() => rerender());
      }

      // 50 in the envelope window plus the 10-message rollback buffer below it.
      expect(result.current.loadedChunkCount).toBe(60);
      expect(result.current.renderStateByMessageId.size).toBe(60);
      expect(result.current.visibleMessageIds.at(-1)).toBe(`message_${49 + completions}`);
      // Releasing reads nothing: no history page and no by-id read ever start.
      const reads = useQueryMock.mock.calls.filter(([, args]) => args !== "skip");
      const readOf = (ref: Parameters<typeof getFunctionName>[0]) =>
        reads.filter(([fn]) => getFunctionName(fn as Parameters<typeof getFunctionName>[0]) === getFunctionName(ref));
      expect(readOf(api.cli.messageChunks.listNormalizedByMessages)).toHaveLength(0);
      expect(readOf(api.cli.messageChunks.listWindowByThread).every(([, args]) => !("before" in (args as object)))).toBe(true);
    }
  );

  test("release keeps a message with an envelope and one whose envelope has not arrived (OS-3176)", () => {
    const envelope = (id: string, createdAt: number) => ({
      _id: id as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      role: "assistant" as const,
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "codex",
      attachments: [],
      status: "completed" as const,
      chunkCount: 1,
      hasLegacyContent: false,
      createdAt,
      updatedAt: createdAt,
    });
    const row = (id: string, createdAt: number) => ({
      messageId: id as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      createdAt,
      chunkOrder: 0,
      timestamp: createdAt,
      event: { kind: "text" as const, text: id },
    });
    mockCliQueryRouter({
      // Newest first; message_kept's rows predate the window edge but it has an envelope.
      envelopes: [envelope("message_b", 150), envelope("message_kept", 100)],
      hasOlderEnvelopes: true,
      window: {
        page: [row("message_kept", 5), row("message_b", 150), row("message_ahead", 200)],
        nextOlderCursor: null,
        hasMore: false,
      },
      live: { page: [], nextCursor: null, resetRequired: false },
    });
    const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));

    expect(result.current.loadedChunkCount).toBe(3);
    expect([...result.current.renderStateByMessageId.keys()].sort()).toEqual(["message_ahead", "message_b", "message_kept"]);
  });

  test("a removed queued message brings back the message it pushed out, and its own data goes (OS-3176)", () => {
    const envelope = (index: number, role: "user" | "assistant" = index % 2 === 0 ? "user" : "assistant") => ({
      _id: `message_${index}` as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      role,
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "codex",
      attachments: [],
      status: "completed" as const,
      processedAt: role === "user" && index === 50 ? undefined : index,
      chunkCount: 1,
      hasLegacyContent: false,
      createdAt: index,
      updatedAt: index,
    });
    const row = (index: number, chunkOrder = 0, createdAt = index) => ({
      messageId: `message_${index}` as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      createdAt,
      chunkOrder,
      timestamp: createdAt,
      event: { kind: "text" as const, text: `text ${index}.${chunkOrder}` },
    });
    const window = (newest: number, extra: number[] = []) =>
      [...extra.map((index) => envelope(index, "user")), ...Array.from({ length: 50 }, (_, offset) => envelope(newest - offset))].slice(0, 50);
    mockCliQueryRouter({
      envelopes: window(49),
      hasOlderEnvelopes: true,
      window: { page: Array.from({ length: 50 }, (_, index) => row(index)), nextOlderCursor: null, hasMore: false },
      live: { page: [], nextCursor: null, resetRequired: false },
    });
    const { result, rerender } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));

    // Queue message 50: it pushes message 0 out of the envelope window.
    mockCliQueryRouter({
      envelopes: window(49, [50]),
      hasOlderEnvelopes: true,
      window: undefined,
      live: { page: [row(50)], nextCursor: { createdAt: 50, messageId: "message_50", chunkOrder: 0 }, resetRequired: false },
    });
    act(() => rerender());
    // The reply keeps streaming, so the live cursor moves past the queued message.
    mockCliQueryRouter({
      envelopes: window(49, [50]),
      hasOlderEnvelopes: true,
      window: undefined,
      live: { page: [row(49, 1, 51)], nextCursor: { createdAt: 51, messageId: "message_49", chunkOrder: 1 }, resetRequired: false },
    });
    act(() => rerender());
    // Remove the queued message: message 0 is back in the window.
    mockCliQueryRouter({
      envelopes: window(49),
      hasOlderEnvelopes: true,
      window: undefined,
      live: { page: [row(49, 1, 51)], nextCursor: { createdAt: 51, messageId: "message_49", chunkOrder: 1 }, resetRequired: false },
    });
    act(() => rerender());

    expect(result.current.visibleMessageIds[0]).toBe("message_0");
    expect(result.current.renderStateByMessageId.has("message_50")).toBe(false);
  });

  test.each([
    { queued: 1, tie: true, label: "a tie at the window edge" },
    { queued: 11, tie: false, label: "eleven queued messages removed one by one" },
  ])("removing queued messages restores what they pushed out: $label (OS-3176)", ({ queued, tie }) => {
    const createdAtOf = (index: number) => (tie && index === 0 ? 1 : index);
    const queuedIds = Array.from({ length: queued }, (_, offset) => 50 + offset);
    const envelope = (index: number) => {
      const role: "user" | "assistant" = queuedIds.includes(index) || index % 2 === 0 ? "user" : "assistant";
      return {
        _id: `message_${index}` as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "completed" as const,
        processedAt: queuedIds.includes(index) ? undefined : index,
        chunkCount: 1,
        hasLegacyContent: false,
        createdAt: createdAtOf(index),
        updatedAt: createdAtOf(index),
      };
    };
    const row = (index: number, chunkOrder = 0, createdAt = createdAtOf(index)) => ({
      messageId: `message_${index}` as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      createdAt,
      chunkOrder,
      timestamp: createdAt,
      event: { kind: "text" as const, text: `text ${index}.${chunkOrder}` },
    });
    // Newest 50 by createdAt, as the envelope query returns them.
    const window = (present: number[]) =>
      present.sort((a, b) => createdAtOf(b) - createdAtOf(a) || b - a).slice(0, 50).map(envelope);
    const base = Array.from({ length: 50 }, (_, index) => index);
    const later = 100;
    mockCliQueryRouter({
      envelopes: window([...base]),
      hasOlderEnvelopes: true,
      window: { page: base.map((index) => row(index)), nextOlderCursor: null, hasMore: false },
      live: { page: [], nextCursor: null, resetRequired: false },
    });
    const { result, rerender } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
    const step = (present: number[], page: ReturnType<typeof row>[], cursorAt: number) => {
      mockCliQueryRouter({
        envelopes: window([...present]),
        hasOlderEnvelopes: true,
        window: undefined,
        live: { page, nextCursor: { createdAt: cursorAt, messageId: "message_49", chunkOrder: 1 }, resetRequired: false },
      });
      act(() => rerender());
    };
    let present = [...base];
    for (const id of queuedIds) {
      present = [...present, id];
      step(present, [row(id)], id);
    }
    // The reply keeps streaming, so the live cursor moves past the queued messages.
    step(present, [row(49, 1, later)], later);
    for (const id of queuedIds) {
      present = present.filter((index) => index !== id);
      step(present, [row(49, 1, later)], later);
    }

    expect(result.current.visibleMessageIds[0]).toBe("message_0");
    expect(result.current.userTextById.get("message_0")).toBe("text 0.0");
    expect(queuedIds.some((id) => result.current.renderStateByMessageId.has(`message_${id}`))).toBe(false);
  });

  test("reports no older envelopes for a thread inside the window", async () => {
    mockCliQueryRouter({
      envelopes: [],
      window: { page: [], nextOlderCursor: null, hasMore: false },
      live: { page: [], nextCursor: null, resetRequired: false },
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.hasOlderEnvelopes).toBe(false);
  });

  test("clamps chunk pagination once the cursor passes the envelope window", async () => {
    // The chunk table still has older rows (`hasMore: true`), but the next
    // cursor points older than every envelope the window carries. Those pages
    // resolve to message ids with no envelope, so they would be dropped
    // unrendered — the hook must stop offering them rather than let the user
    // click a dead "Show more" forever (OS-1600).
    const envelopesResult = [
      {
        _id: "message_1" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "user" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "completed" as const,
        chunkCount: 1,
        hasLegacyContent: false,
        createdAt: 1_000,
        updatedAt: 1_000,
      },
    ];

    mockCliQueryRouter({
      envelopes: envelopesResult,
      hasOlderEnvelopes: true,
      window: {
        page: [
          {
            messageId: "message_1" as Id<"cliMessages">,
            threadId: "thread_1" as Id<"cliThreads">,
            createdAt: 1_000,
            chunkOrder: 0,
            timestamp: 1_000,
            event: { kind: "text" as const, text: "newest" },
          },
        ],
        nextOlderCursor: {
          createdAt: 900,
          messageId: "message_older" as Id<"cliMessages">,
          chunkOrder: 0,
        },
        hasMore: true,
      },
      live: { page: [], nextCursor: null, resetRequired: false },
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // Clamped: the cursor (createdAt 900) is older than the oldest envelope
    // (1_000), so nothing it can reach would render.
    expect(result.current.hasOlderChunks).toBe(false);

    const callCountBefore = useQueryMock.mock.calls.length;
    act(() => {
      result.current.loadOlderChunks();
    });

    // No older-window query was issued.
    expect(
      useQueryMock.mock.calls
        .slice(callCountBefore)
        .some((call) => {
          const args = call[1];
          return Boolean(args && typeof args === "object" && "before" in args);
        })
    ).toBe(false);
  });

  test("keeps chunk pagination available while the cursor is inside the window", async () => {
    // Same shape, but the cursor still points at a message the window carries:
    // pagination must stay live so it can reach it.
    const envelopesResult = [
      {
        _id: "message_2" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "assistant" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "completed" as const,
        chunkCount: 1,
        hasLegacyContent: false,
        createdAt: 1_000,
        updatedAt: 1_000,
      },
      {
        _id: "message_1" as Id<"cliMessages">,
        threadId: "thread_1" as Id<"cliThreads">,
        role: "user" as const,
        profileId: "profile_1" as Id<"cliProfiles">,
        cliType: "codex",
        attachments: [],
        status: "completed" as const,
        chunkCount: 1,
        hasLegacyContent: false,
        createdAt: 900,
        updatedAt: 900,
      },
    ];

    mockCliQueryRouter({
      envelopes: envelopesResult,
      hasOlderEnvelopes: false,
      window: {
        page: [
          {
            messageId: "message_2" as Id<"cliMessages">,
            threadId: "thread_1" as Id<"cliThreads">,
            createdAt: 1_000,
            chunkOrder: 0,
            timestamp: 1_000,
            event: { kind: "text" as const, text: "newest" },
          },
        ],
        nextOlderCursor: {
          createdAt: 900,
          messageId: "message_1" as Id<"cliMessages">,
          chunkOrder: 0,
        },
        hasMore: true,
      },
      live: { page: [], nextCursor: null, resetRequired: false },
    });

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.hasOlderChunks).toBe(true);
  });
  describe("older-history continuation (OS-2007)", () => {
    const cursor = (order: number, messageId = "assistant") => ({
      createdAt: order + 100,
      messageId: messageId as Id<"cliMessages">,
      chunkOrder: order,
    });
    const page = (order: number, messageId = "assistant", hasMore = true) => ({
      page: [{ ...cursor(order, messageId), threadId: "thread_1", timestamp: order + 100,
        event: { kind: "text", text: `part ${order}` } }],
      nextOlderCursor: hasMore ? cursor(order, messageId) : null,
      hasMore,
    });
    function setup() {
      const responses = new Map<number, ReturnType<typeof page>>();
      const requested = new Set<number>();
      const initial = page(20);
      const envelopes = { envelopes: [
        { _id: "assistant", role: "assistant", createdAt: 100, status: "completed", attachments: [] },
        { _id: "user", role: "user", createdAt: 50, chunkCount: 1, attachments: [] },
      ], hasOlderEnvelopes: true };
      useQueryMock.mockImplementation((ref, args) => {
        if (args === "skip") return undefined;
        const name = getFunctionName(ref);
        if (name === getFunctionName(api.cli.messages.listEnvelopesByThread)) return envelopes;
        if (name !== getFunctionName(api.cli.messageChunks.listWindowByThread)) return undefined;
        if (!args.before) return initial;
        requested.add(args.before.chunkOrder);
        return responses.get(args.before.chunkOrder);
      });
      return { responses, requested };
    }

    test("continues same-message pages with uninterrupted loading, then stops at a new in-window message", () => {
      const { responses, requested } = setup();
      const { result, rerender } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
      expect(requested.size).toBe(0);
      responses.set(20, page(19));
      act(() => result.current.loadOlderChunks());
      expect(requested.has(19)).toBe(true);
      expect(result.current.isLoadingOlderChunks).toBe(true);
      responses.set(19, page(18, "outside-window"));
      rerender();
      expect(requested.has(18)).toBe(true);
      responses.set(18, page(17, "user"));
      rerender();
      expect(result.current.isLoadingOlderChunks).toBe(false);
      expect(result.current.visibleMessageIds).toContain("user");
      expect(requested.has(17)).toBe(false);
    });

    test("pauses after five pages and allows a fresh click to continue", () => {
      const { responses, requested } = setup();
      for (let order = 20; order > 14; order--) responses.set(order, page(order - 1));
      const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
      act(() => result.current.loadOlderChunks());
      expect([...requested]).toEqual([20, 19, 18, 17, 16]);
      expect(result.current.isLoadingOlderChunks).toBe(false);
      expect(result.current.olderHistoryPaused).toBe(true);
      act(() => result.current.loadOlderChunks());
      expect(requested.has(15)).toBe(true);
      expect(result.current.olderHistoryPaused).toBe(false);
      expect(result.current.isLoadingOlderChunks).toBe(true);
    });

    test.each(["exhausted", "window-edge", "stalled"] as const)("stops continuation at %s", (reason) => {
      const { responses, requested } = setup();
      responses.set(20, page(19));
      responses.set(19, reason === "exhausted" ? page(18, "assistant", false)
        : reason === "window-edge" ? page(-51, "outside-window") : page(19));
      const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
      act(() => result.current.loadOlderChunks());
      expect([...requested]).toEqual([20, 19]);
      expect(result.current.isLoadingOlderChunks).toBe(false);
      expect(result.current.hasOlderChunks).toBe(false);
    });

    test("abandons continuation when switching threads", () => {
      const { responses, requested } = setup();
      responses.set(20, page(19));
      const { result, rerender } = renderHook(({ id }) => useCliMessages(id as Id<"cliThreads">), {
        initialProps: { id: "thread_1" },
      });
      act(() => result.current.loadOlderChunks());
      expect(result.current.isLoadingOlderChunks).toBe(true);
      rerender({ id: "thread_2" });
      expect(result.current.isLoadingOlderChunks).toBe(false);
      expect(result.current.olderHistoryPaused).toBe(false);
      expect(requested.has(18)).toBe(false);
    });
  });

});
