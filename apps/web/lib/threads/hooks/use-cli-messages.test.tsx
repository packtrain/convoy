/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { HISTORY_STALL_MS, liveEndStart, useCliMessages } from "./use-cli-messages";
import { clearThreadBootstrapCache, preloadThreadBootstrap } from "../thread-bootstrap-cache";

const useQueryMock = vi.fn();
const useMutationMock = vi.fn();

const sendMutationMock = vi.fn();
const retryMutationMock = vi.fn();
const steerMutationMock = vi.fn();
const removeQueuedMutationMock = vi.fn();
const editLastResendMutationMock = vi.fn();
const cancelMutationMock = vi.fn();
const backfillMutationMock = vi.fn();

/** The fixture router, called outside React by the mocks below. */
const routeQuery = (ref: unknown, args: unknown) => useQueryMock.getMockImplementation()?.(ref, args);
type QueryRef = Parameters<typeof getFunctionName>[0];
const nameOf = (ref: unknown) => getFunctionName(ref as QueryRef);
/** Same JSON, same object: a real subscription keeps its result's identity between renders. */
const stableResults = new Map<string, { json: string; value: unknown }>();
function stable(key: string, value: unknown) {
  const json = JSON.stringify(value);
  const last = stableResults.get(key);
  if (last?.json === json) return last.value;
  stableResults.set(key, { json, value });
  return value;
}
/** The live end reads the envelope fixture from its anchor on. */
function liveEnvelopes(args: { threadId: string; from: number }) {
  const page = routeQuery(api.cli.messages.listEnvelopesByThread, { threadId: args.threadId }) as
    | { envelopes: Array<{ createdAt: number }> }
    | undefined;
  return page && stable(`live:${args.from}`, { envelopes: page.envelopes.filter((envelope) => envelope.createdAt >= args.from), capped: false });
}
/** One-time reads (`useConvex().query`), answered by the same fixtures; undefined stays pending. */
const oneTimeQueryMock = vi.fn((ref: unknown, args: Record<string, unknown>) => {
  const direct = routeQuery(ref, args);
  if (direct !== undefined) {
    return Promise.resolve(direct);
  }
  if (nameOf(ref) === nameOf(api.cli.messageChunks.getThreadBootstrap)) {
    const window = routeQuery(api.cli.messageChunks.listWindowByThread, args) as
      | { page: unknown[]; nextOlderCursor: unknown; hasMore: boolean }
      | undefined;
    const envelopes = routeQuery(api.cli.messages.listEnvelopesByThread, { threadId: args.threadId }) as
      | { envelopes: unknown[]; hasOlderEnvelopes: boolean }
      | undefined;
    if (window === undefined || envelopes === undefined) {
      return new Promise(() => {});
    }
    return Promise.resolve({
      ...window,
      ...envelopes,
    });
  }
  return new Promise(() => {});
});
/** How many one-time reads were dropped before an answer, by query name. */
const droppedReads: string[] = [];
/** A one-time read as the client runs it: leaving before the answer drops it from the query set. */
const watchQuery = (ref: unknown, args: Record<string, unknown>) => {
  let answer: { value?: unknown; error?: unknown } | undefined;
  return {
    localQueryResult: () => {
      if (answer && "error" in answer) throw answer.error;
      return answer?.value;
    },
    onUpdate: (notify: () => void) => {
      let left = false;
      const settle = (next: NonNullable<typeof answer>) => {
        if (left) return;
        answer = next;
        notify();
      };
      oneTimeQueryMock(ref, args).then((value) => settle({ value }), (error: unknown) => settle({ error }));
      return () => {
        left = true;
        if (!answer) droppedReads.push(nameOf(ref));
      };
    },
  };
};
const convexClient = { query: oneTimeQueryMock, watchQuery };
/** Args of every subscription the hook opened, as opposed to one-time reads. */
const subscribedArgs: unknown[] = [];

vi.mock("convex/react", () => ({
  useQuery: (ref: unknown, args: unknown) => {
    subscribedArgs.push(args);
    const routed = useQueryMock(ref, args);
    return routed === undefined && args !== "skip" && nameOf(ref) === nameOf(api.cli.messages.listLiveEnvelopesByThread)
      ? liveEnvelopes(args as { threadId: string; from: number })
      : routed;
  },
  useMutation: (...args: unknown[]) => useMutationMock(...args),
  useConvex: () => convexClient,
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
      const upTo = (args as { upTo?: number }).upTo;
      if (upTo !== undefined && Array.isArray(options.envelopes)) {
        // An older page reads every fixture envelope at or below the cutoff.
        return { envelopes: (options.envelopes as Array<{ createdAt: number }>).filter((envelope) => envelope.createdAt <= upTo), hasOlderEnvelopes: false };
      }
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
    clearThreadBootstrapCache();
    useQueryMock.mockReset();
    oneTimeQueryMock.mockClear();
    stableResults.clear();
    subscribedArgs.length = 0;
    useMutationMock.mockReset();
    sendMutationMock.mockReset();
    retryMutationMock.mockReset();
    steerMutationMock.mockReset();
    removeQueuedMutationMock.mockReset();
    editLastResendMutationMock.mockReset();
    cancelMutationMock.mockReset();
    backfillMutationMock.mockReset();
    // A Convex mutation always returns a promise; the hook chains on it.
    backfillMutationMock.mockResolvedValue({ migratedMessageCount: 0, migratedChunkCount: 0 });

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
    expect(oneTimeQueryMock).toHaveBeenCalledWith(api.cli.messageChunks.getThreadBootstrap, {
      threadId: "thread_1",
      limit: 50,
    });
    expect(subscribedArgs).not.toContainEqual({
      threadId: "thread_1",
      limit: 50,
    });
  });

  test("reuses a preloaded bootstrap promise from ThreadRoutePreloader without issuing a duplicate query (OS-3193)", async () => {
    mockCliQueryRouter({
      envelopes: [],
      window: { page: [], nextOlderCursor: null, hasMore: false },
      live: { page: [], nextCursor: null, resetRequired: false },
    });

    preloadThreadBootstrap(convexClient as never, "thread_1", 50);
    expect(oneTimeQueryMock).toHaveBeenCalledTimes(1);

    const { result } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(oneTimeQueryMock).toHaveBeenCalledTimes(1);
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
      expect(oneTimeQueryMock).toHaveBeenCalledWith(api.cli.messageChunks.listWindowByThread, {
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

    const idleLive = { page: [], nextCursor: null, resetRequired: false };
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
          // A new message ends the click's request.
          return {
            page: [{ messageId: "message_older", threadId: "thread_1", createdAt: 8, chunkOrder: 0, timestamp: 8 }],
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
        return idleLive;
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
      expect(oneTimeQueryMock).toHaveBeenCalledWith(api.cli.messageChunks.listWindowByThread, {
        threadId: "thread_1",
        before: secondCursor,
        limit: 50,
      });
    });
  });

  test("keeps the live tail stable after the first chunk and fills multi-page gaps in order", async () => {
    // A thread launched from a task without typed text starts with zero
    // chunk rows: bootstrap finishes empty and `listLiveByThread` subscribes
    // with `after: null` to deliver the first streamed chunk (OS-3193).
    mockCliQueryRouter({
      envelopes: [],
      window: { page: [], nextOlderCursor: null, hasMore: false },
      live: { page: [], nextCursor: null, resetRequired: false },
    });

    const { result, rerender } = renderHook(() =>
      useCliMessages("thread_1" as Id<"cliThreads">)
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(useQueryMock).toHaveBeenCalledWith(api.cli.messageChunks.listLiveByThread, {
      threadId: "thread_1",
      after: null,
      limit: 6,
    });

    // The agent starts streaming: `listLiveByThread({ after: null })`
    // reactively delivers the first chunk.
    mockCliQueryRouter({
      envelopes: [],
      window: { page: [], nextOlderCursor: null, hasMore: false },
      live: {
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
        nextCursor: {
          createdAt: 5,
          messageId: "assistant_1" as Id<"cliMessages">,
          chunkOrder: 0,
        },
        resetRequired: false,
      },
    });
    rerender();

    await waitFor(() => {
      expect(result.current.loadedChunkCount).toBe(1);
      expect(result.current.visibleMessageIds).toContain("assistant_1");
    });

    const subscriptions = () => useQueryMock.mock.calls
      .filter(([ref, args]) => nameOf(ref) === nameOf(api.cli.messageChunks.listLiveByThread) && args !== "skip")
      .map(([, args]) => args);
    expect(subscriptions().every(({ after }) => after === null)).toBe(true);

    const cursor = (chunkOrder: number) => ({ createdAt: 5, messageId: "assistant_1", chunkOrder });
    const batch = (first: number, last: number) => ({
      page: Array.from({ length: last - first + 1 }, (_, i) => ({
        ...cursor(first + i), threadId: "thread_1", timestamp: 5,
        event: { kind: "text", text: String(first + i) },
      })),
      nextCursor: cursor(last),
      resetRequired: false,
    });
    // One-row flushes should only resend the previous row, once the batch size is known.
    expect(subscriptions().at(-1)).toEqual({ threadId: "thread_1", after: null, limit: 2 });
    const initialReads = subscriptions().length;
    for (let order = 1; order <= 5; order++) {
      mockCliQueryRouter({ envelopes: [], live: batch(order - 1, order) });
      rerender();
    }
    await waitFor(() => expect(result.current.loadedChunkCount).toBe(6));
    expect(subscriptions().slice(initialReads).every(({ after, limit }) => after === null && limit === 2)).toBe(true);
    expect(oneTimeQueryMock).toHaveBeenCalledTimes(1);

    // The next notification skips ahead. Wait for the missing rows before composing the tail.
    const tail = batch(211, 212);
    const pages = new Map<number, ReturnType<typeof batch>>();
    useQueryMock.mockImplementation((ref, args) => {
      if (args === "skip" || nameOf(ref) !== nameOf(api.cli.messageChunks.listLiveByThread)) return undefined;
      return args.after ? pages.get(args.after.chunkOrder) : tail;
    });
    rerender();
    expect(result.current.loadedChunkCount).toBe(6);
    pages.set(5, batch(6, 205));
    pages.set(205, batch(206, 212));
    rerender();
    await waitFor(() => expect(result.current.loadedChunkCount).toBe(213));
    expect(subscriptions()).toContainEqual({ threadId: "thread_1", after: cursor(5), limit: 200 });
    expect(subscriptions()).toContainEqual({ threadId: "thread_1", after: cursor(205), limit: 200 });
    expect(subscriptions().at(-1)).toEqual(subscriptions()[0]);
  });

  // Unlike the incremental first-chunk test, the first notification already filled the tail.
  test("refreshes the bootstrap when a chunkless thread's first batch may be truncated", async () => {
    const page = Array.from({ length: 8 }, (_, chunkOrder) => ({
      messageId: "assistant", threadId: "thread_1", createdAt: 5, timestamp: 5, chunkOrder,
      event: { kind: "text", text: String(chunkOrder) },
    }));
    mockCliQueryRouter({
      envelopes: [],
      window: { page: [], nextOlderCursor: null, hasMore: false },
    });
    const { result, rerender } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    mockCliQueryRouter({
      envelopes: [],
      window: { page, nextOlderCursor: null, hasMore: false },
      live: { page: page.slice(-6), nextCursor: { messageId: "assistant", createdAt: 5, chunkOrder: 7 }, resetRequired: false },
    });
    rerender();
    await waitFor(() => expect(result.current.loadedChunkCount).toBe(8));
    expect(oneTimeQueryMock).toHaveBeenCalledTimes(2);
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
    expect(cutState?.hasEarlierChunks).toBe(true);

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
    expect(result.current.renderStateByMessageId.get(messageId)?.hasEarlierChunks).toBeFalsy();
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
      expect(result.current.visibleMessageIds).toContain("message_assistant_files");
    });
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

    // So is a decision on a change, for its short line.
    const sentBy = { kind: "connectorApproval" as const, change: { decision: "approved" as const, operation: "NOTION_CREATE_PAGE", tool: "create page", service: "Notion" } };
    mockCliQueryRouter({ ...options, envelopes: envelopesAt("completed", []).map((item) => (item._id === "message_steer" ? { ...item, sentBy } : item)) });
    rerender();
    await waitFor(() => expect(result.current.getSteeredUserMessage("message_steer")?.sentBy).toEqual(sentBy));
  });

  test("lists a reply that failed before any output while messages wait in the strip behind it (OS-3288)", async () => {
    const base = {
      threadId: "thread_1" as Id<"cliThreads">,
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "claude-code",
      hasLegacyContent: false,
      attachments: [],
    };
    const row = (messageId: string, createdAt: number) => ({
      messageId: messageId as Id<"cliMessages">, threadId: base.threadId, createdAt, chunkOrder: 0, timestamp: createdAt,
      event: { kind: "text" as const, text: messageId },
    });
    mockCliQueryRouter({
      envelopes: [
        { ...base, _id: "queued" as Id<"cliMessages">, role: "user" as const, status: "pending" as const, chunkCount: 1, createdAt: 3, updatedAt: 3 },
        { ...base, _id: "failed" as Id<"cliMessages">, role: "assistant" as const, status: "failed" as const, chunkCount: 0, createdAt: 2, updatedAt: 2 },
        { ...base, _id: "sent" as Id<"cliMessages">, role: "user" as const, status: "completed" as const, processedAt: 1, chunkCount: 1, createdAt: 1, updatedAt: 1 },
      ],
      window: { page: [row("queued", 3), row("sent", 1)], nextOlderCursor: null, hasMore: false },
      live: { page: [], nextCursor: null, resetRequired: false },
    });
    const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">, { queueInStrip: true }));
    await waitFor(() => expect(result.current.visibleMessageIds).toContain("failed"));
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
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.visibleMessageIds).toContain("message_assistant_text");
    expect(result.current.visibleMessageIds.filter((id) => id === "message_assistant_files")).toHaveLength(1);
  });

  // OS-3474. New: no test here sends an edit. Without the flag the server refuses one of an automation's message.
  test("an edit says that it holds the prompt only", async () => {
    mockCliQueryRouter({ envelopes: [], window: { page: [], nextOlderCursor: null, hasMore: false }, live: { page: [], nextCursor: null, resetRequired: false } });
    const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
    await result.current.editLastMessage("message_1" as Id<"cliMessages">, "Again", { cliMode: "plan" });
    expect(editLastResendMutationMock).toHaveBeenCalledWith({ messageId: "message_1", content: "Again", isPromptOnly: true, cliMode: "plan" });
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
    // rewritten, so the live cursor no longer resolves. The one-time
    // re-bootstrap is still in flight — the thread must keep rendering what it
    // already has instead of dropping to the skeleton.
    loadingStates.length = 0;
    let resolveRebootstrap!: (value: unknown) => void;
    oneTimeQueryMock.mockImplementationOnce(
      () => new Promise((resolve) => { resolveRebootstrap = resolve; })
    );
    mockCliQueryRouter({
      envelopes: [userEnvelope],
      window: undefined,
      live: { page: [], nextCursor: null, resetRequired: true },
    });
    rerender();

    await waitFor(() => {
      expect(oneTimeQueryMock).toHaveBeenCalledTimes(2);
    });
    expect(loadingStates).not.toContain(true);
    // The deleted reply leaves with its envelope; the rest stays rendered.
    expect(result.current.visibleMessageIds).toEqual(["message_user"]);

    // Fresh window lands: it replaces the stale rows rather than merging.
    mockCliQueryRouter({
      envelopes: [userEnvelope],
      window: undefined,
      live: { page: [], nextCursor: null, resetRequired: false },
    });
    act(() => {
      resolveRebootstrap({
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
        envelopes: [userEnvelope],
        hasOlderEnvelopes: false,
      });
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
    "keeps retained history at the client cache after %i more completions at the live end (OS-3188)",
    async (completions) => {
      // Each append at the live end slides the window, which lets history past the
      // 50-message cache go; nothing is refetched.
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
      await waitFor(() => expect(result.current.isLoading).toBe(false));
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
        act(() => result.current.releaseHistory());
      }

      expect(result.current.loadedChunkCount).toBe(50);
      expect(result.current.renderStateByMessageId.size).toBe(50);
      expect(result.current.envelopes).toHaveLength(50);
      expect(result.current.visibleMessageIds.at(-1)).toBe(`message_${49 + completions}`);
      expect(result.current.hasOlderChunks).toBe(true);
      expect(oneTimeQueryMock.mock.calls.some(([ref]) => nameOf(ref) === nameOf(api.cli.messageChunks.listWindowByThread))).toBe(false);
      // Releasing reads nothing: no history page and no by-id read ever start.
      const reads = useQueryMock.mock.calls.filter(([, args]) => args !== "skip");
      const readOf = (ref: Parameters<typeof getFunctionName>[0]) =>
        reads.filter(([fn]) => getFunctionName(fn as Parameters<typeof getFunctionName>[0]) === getFunctionName(ref));
      expect(readOf(api.cli.messageChunks.listNormalizedByMessages)).toHaveLength(0);
      expect(readOf(api.cli.messageChunks.listWindowByThread).every(([, args]) => !("before" in (args as object)))).toBe(true);
    }
  );

  test.each([
    { straddles: false, label: "releases the oldest whole messages and pages back to them from the first kept row" },
    { straddles: true, label: "keeps a message whose rows straddle the cut, so paging back still reaches every row" },
  ])("releaseHistory $label (OS-3188)", async ({ straddles }) => {
    const envelope = (index: number) => ({
      _id: `message_${index}` as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      role: "assistant" as const,
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "codex",
      attachments: [],
      status: "completed" as const,
      chunkCount: 1,
      hasLegacyContent: false,
      createdAt: index * 10,
      updatedAt: index * 10,
    });
    const row = (index: number, chunkOrder = 0, createdAt = index * 10) => ({
      messageId: `message_${index}` as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      createdAt,
      chunkOrder,
      timestamp: createdAt,
      event: { kind: "text" as const, text: `text ${index}.${chunkOrder}` },
    });
    const indexes = Array.from({ length: 52 }, (_, index) => index);
    mockCliQueryRouter({
      envelopes: [...indexes].reverse().map(envelope),
      window: {
        // Message 0's second row lands after message 5's.
        page: [...indexes.map((index) => row(index)), ...(straddles ? [row(0, 1, 55)] : [])],
        nextOlderCursor: null,
        hasMore: false,
      },
      live: { page: [], nextCursor: null, resetRequired: false },
    });
    const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => result.current.releaseHistory());

    if (straddles) {
      expect(result.current.loadedChunkCount).toBe(53);
      expect(result.current.hasOlderChunks).toBe(false);
      return;
    }
    expect(result.current.loadedChunkCount).toBe(50);
    expect(result.current.envelopes[0]._id).toBe("message_2");
    expect(result.current.hasOlderChunks).toBe(true);
    act(() => result.current.loadOlderChunks());
    expect(oneTimeQueryMock).toHaveBeenCalledWith(api.cli.messageChunks.listWindowByThread, {
      threadId: "thread_1",
      before: { createdAt: 20, messageId: "message_2", chunkOrder: 0 },
      limit: 50,
    });
  });

  test("a removed queued message drops only its own data (OS-3176)", async () => {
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
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    // Queue message 50.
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
    // Remove the queued message.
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
  ])("removing queued messages keeps every other message: $label (OS-3176)", async ({ queued, tie }) => {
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
    await waitFor(() => expect(result.current.isLoading).toBe(false));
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

  test("pages past the first envelope page through one-time reads, never a subscription (OS-3188)", async () => {
    const envelope = (id: string, createdAt: number) => ({
      _id: id as Id<"cliMessages">,
      threadId: "thread_1" as Id<"cliThreads">,
      role: "user" as const,
      profileId: "profile_1" as Id<"cliProfiles">,
      cliType: "codex",
      attachments: [],
      status: "completed" as const,
      processedAt: createdAt,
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
      envelopes: [envelope("message_1", 1_000), envelope("message_older", 900)],
      hasOlderEnvelopes: true,
      window: {
        page: [row("message_1", 1_000)],
        nextOlderCursor: { createdAt: 1_000, messageId: "message_1" as Id<"cliMessages">, chunkOrder: 0 },
        hasMore: true,
      },
      olderWindow: { page: [row("message_older", 900)], nextOlderCursor: null, hasMore: false },
      live: { page: [], nextCursor: null, resetRequired: false },
    });

    const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.hasOlderChunks).toBe(true);

    act(() => result.current.loadOlderChunks());

    await waitFor(() => expect(result.current.visibleMessageIds).toEqual(["message_older", "message_1"]));
    expect(oneTimeQueryMock).toHaveBeenCalledWith(api.cli.messageChunks.listWindowByThread, {
      threadId: "thread_1",
      before: { createdAt: 1_000, messageId: "message_1", chunkOrder: 0 },
      limit: 50,
    });
    expect(subscribedArgs.some((args) => args !== null && typeof args === "object" && "before" in args)).toBe(false);
    // The thread's first message is loaded: nothing is left to fetch.
    expect(result.current.hasOlderChunks).toBe(false);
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
      ], hasOlderEnvelopes: false };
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

    /** Lets each one-time page resolve and the next request start. */
    const settle = () => act(async () => {
      for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
    });

    test("continues same-message pages with uninterrupted loading, then stops at a page adding a message", async () => {
      const { responses, requested } = setup();
      responses.set(20, page(19));
      responses.set(19, page(18, "user"));
      const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
      await settle();
      expect(requested.size).toBe(0);
      act(() => result.current.loadOlderChunks());
      expect(requested.has(20)).toBe(true);
      expect(result.current.isLoadingOlderChunks).toBe(true);
      await settle();
      expect([...requested]).toEqual([20, 19]);
      expect(result.current.isLoadingOlderChunks).toBe(false);
      expect(result.current.visibleMessageIds).toContain("user");
    });

    test("pauses after five pages and allows a fresh click to continue", async () => {
      const { responses, requested } = setup();
      for (let order = 20; order > 14; order--) responses.set(order, page(order - 1));
      const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
      await settle();
      act(() => result.current.loadOlderChunks());
      await settle();
      expect([...requested]).toEqual([20, 19, 18, 17, 16]);
      expect(result.current.isLoadingOlderChunks).toBe(false);
      expect(result.current.olderHistoryPaused).toBe(true);
      act(() => result.current.loadOlderChunks());
      expect(requested.has(15)).toBe(true);
      expect(result.current.olderHistoryPaused).toBe(false);
      expect(result.current.isLoadingOlderChunks).toBe(true);
    });

    test.each(["exhausted", "stalled"] as const)("stops continuation at %s", async (reason) => {
      const { responses, requested } = setup();
      responses.set(20, page(19));
      responses.set(19, reason === "exhausted" ? page(18, "assistant", false) : page(19));
      const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
      await settle();
      act(() => result.current.loadOlderChunks());
      await settle();
      expect([...requested]).toEqual([20, 19]);
      expect(result.current.isLoadingOlderChunks).toBe(false);
      // A stalled cursor ends chunk paging; envelopes older than it may still be read.
      if (reason === "exhausted") expect(result.current.hasOlderChunks).toBe(false);
    });

    // New: the tests above answer every page or never wait; these need one that hangs past the stall delay.
    describe("a page that hangs (OS-3187)", () => {
      beforeEach(() => {
        vi.useFakeTimers();
        droppedReads.length = 0;
      });
      afterEach(() => {
        vi.useRealTimers();
      });
      const windowReads = () =>
        oneTimeQueryMock.mock.calls.filter(([ref]) => nameOf(ref) === nameOf(api.cli.messageChunks.listWindowByThread)).length;

      test("stalls after a wait, and a retry drops the hung read and asks for the same page again", async () => {
        const { responses } = setup();
        const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
        await settle();
        const before = windowReads();
        act(() => result.current.loadOlderChunks());
        act(() => void vi.advanceTimersByTime(HISTORY_STALL_MS - 1));
        expect(result.current.olderHistoryStalled).toBe(false);
        // Another click while it loads is not a retry.
        act(() => result.current.loadOlderChunks());
        expect(windowReads() - before).toBe(1);

        act(() => void vi.advanceTimersByTime(1));
        expect(result.current.olderHistoryStalled).toBe(true);
        expect(result.current.isLoadingOlderChunks).toBe(true);
        expect(droppedReads).toEqual([]);

        // The client joins identical reads in flight, so the hung one must go first.
        responses.set(20, page(19, "user"));
        act(() => result.current.loadOlderChunks());
        expect(droppedReads).toEqual([nameOf(api.cli.messageChunks.listWindowByThread)]);
        expect(windowReads() - before).toBe(2);
        expect(result.current.olderHistoryStalled).toBe(false);
        expect(result.current.isLoadingOlderChunks).toBe(true);
        await settle();
        expect(result.current.isLoadingOlderChunks).toBe(false);
        expect(result.current.visibleMessageIds).toContain("user");
      });

      test("a stalled page that arrives on its own ends the stall", async () => {
        const { requested } = setup();
        const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
        await settle();
        let answer: (value: unknown) => void = () => {};
        oneTimeQueryMock.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
        act(() => result.current.loadOlderChunks());
        act(() => void vi.advanceTimersByTime(HISTORY_STALL_MS));
        expect(result.current.olderHistoryStalled).toBe(true);

        answer(page(19, "user"));
        await settle();
        expect(result.current.olderHistoryStalled).toBe(false);
        expect(result.current.visibleMessageIds).toContain("user");
        expect(requested.size).toBe(0);
      });
    });

    test("abandons continuation when switching threads", async () => {
      const { responses, requested } = setup();
      responses.set(20, page(19));
      const { result, rerender } = renderHook(({ id }) => useCliMessages(id as Id<"cliThreads">), {
        initialProps: { id: "thread_1" },
      });
      await settle();
      act(() => result.current.loadOlderChunks());
      await settle();
      expect(result.current.isLoadingOlderChunks).toBe(true);
      rerender({ id: "thread_2" });
      await settle();
      expect(result.current.isLoadingOlderChunks).toBe(false);
      expect(result.current.olderHistoryPaused).toBe(false);
      expect(requested.has(18)).toBe(false);
      // The new thread never reads with the old thread's cursor.
      expect(oneTimeQueryMock.mock.calls.some(([ref, args]) => nameOf(ref) === nameOf(api.cli.messageChunks.listWindowByThread) && args.threadId === "thread_2")).toBe(false);
    });
  });


  // New: no test above moves the live query's anchor; these drive it through several results.
  describe("live end (OS-3188)", () => {
    type Envelope = Parameters<typeof liveEndStart>[0][number];
    const envelope = (index: number, overrides: Partial<Envelope> = {}) =>
      ({
        _id: `message_${index}`,
        threadId: "thread_1",
        role: index % 2 === 0 ? "user" : "assistant",
        profileId: "profile_1",
        cliType: "codex",
        attachments: [],
        status: "completed",
        processedAt: index,
        chunkCount: 1,
        hasLegacyContent: false,
        createdAt: index,
        updatedAt: index,
        ...overrides,
      }) as Envelope;
    const newestFirst = (envelopes: Envelope[]) => [...envelopes].reverse();
    const liveFroms = () =>
      subscribedArgs.flatMap((args) => (args !== null && typeof args === "object" && "from" in args ? [(args as { from: number }).from] : []));

    test("keeps the last processed prompt in the live end behind a held one, since removing the held one makes it editable", () => {
      expect(liveEndStart(newestFirst([envelope(0), envelope(1), envelope(2, { processedAt: undefined })]))).toBe(0);
    });

    test("a failed reply older than the newest message is finished: retry is offered only on the newest", () => {
      expect(liveEndStart(newestFirst([envelope(0, { role: "assistant", status: "failed" }), envelope(1, { role: "user" }), envelope(2, { role: "assistant" })]))).toBe(1);
    });

    test("starts at the latest user message, an unfinished one, or the rest of their run", () => {
      expect(liveEndStart([])).toBeNull();
      const finished = [0, 1, 2, 3].map((index) => envelope(index));
      expect(liveEndStart(newestFirst(finished))).toBe(2);
      // A held message queued before the last turn can still be sent or removed.
      expect(liveEndStart(newestFirst([envelope(0, { processedAt: undefined }), ...finished.slice(1)]))).toBe(0);
      // A failed reply can be retried, which deletes it.
      expect(liveEndStart(newestFirst([...finished, envelope(4, { role: "assistant", status: "failed" })]))).toBe(2);
      // Grouped prompts claimed by the latest run come back with edit-last.
      const run = [envelope(0, { runId: "run_1" }), envelope(1, { role: "user", runId: "run_1" }), envelope(2, { runId: "run_1" }), envelope(3, { runId: "run_1" })];
      expect(liveEndStart(newestFirst(run))).toBe(0);
      // Only replies since the last user message: that message.
      expect(liveEndStart(newestFirst([envelope(0), envelope(1), envelope(3), envelope(5)]))).toBe(0);
    });

    test("moves past finished messages without a gap, a duplicate, or a read", async () => {
      let all = [0, 1].map((index) => envelope(index));
      const rows = (count: number) => Array.from({ length: count }, (_, index) => ({
        messageId: `message_${index}`, threadId: "thread_1", createdAt: index, chunkOrder: 0, timestamp: index,
        event: { kind: "text" as const, text: `text ${index}` },
      }));
      const route = (live: unknown) =>
        mockCliQueryRouter({ envelopes: newestFirst(all), window: { page: rows(2), nextOlderCursor: null, hasMore: false }, live });
      route({ page: [], nextCursor: null, resetRequired: false });
      const { result, rerender } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(liveFroms().at(-1)).toBe(0);
      const readsAfterOpen = oneTimeQueryMock.mock.calls.length;

      for (let index = 2; index < 14; index += 1) {
        all = [...all, envelope(index)];
        route({ page: [rows(index + 1)[index]], nextCursor: { createdAt: index, messageId: `message_${index}`, chunkOrder: 0 }, resetRequired: false });
        act(() => rerender());
      }

      // Ten finished messages passed once message 10 arrived.
      await waitFor(() => expect(liveFroms().at(-1)).toBe(10));
      expect(result.current.envelopes.map((message) => message._id)).toEqual(all.map((message) => message._id));
      expect(oneTimeQueryMock.mock.calls.length).toBe(readsAfterOpen);
    });

    test("a capped live result moves the anchor to its oldest row and keeps the rows it dropped", async () => {
      const all = [0, 1, 2, 3].map((index) => envelope(index, { role: "user", processedAt: undefined }));
      let live: { envelopes: Envelope[]; capped: boolean } = { envelopes: newestFirst(all), capped: false };
      const emptyWindow = { page: [], nextOlderCursor: null, hasMore: false };
      useQueryMock.mockImplementation((ref: unknown, args: unknown) => {
        if (args === "skip") return undefined;
        const name = nameOf(ref);
        if (name === nameOf(api.cli.messages.listEnvelopesByThread)) return { envelopes: newestFirst(all), hasOlderEnvelopes: false };
        if (name === nameOf(api.cli.messages.listLiveEnvelopesByThread)) return live;
        if (name === nameOf(api.cli.messageChunks.listWindowByThread)) return emptyWindow;
        return undefined;
      });
      const { result, rerender } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      live = { envelopes: newestFirst([...all.slice(2), envelope(4, { role: "user", processedAt: undefined })]), capped: true };
      act(() => rerender());

      await waitFor(() => expect(liveFroms().at(-1)).toBe(2));
      expect(result.current.envelopes.map((message) => message._id)).toEqual(["message_0", "message_1", "message_2", "message_3", "message_4"]);
    });
  });

  // New: every test above routes fixed fixtures; these need cursors and page boundaries that behave like the server's.
  describe("history coverage against a backend fake (OS-3188 review)", () => {
    type FakeMessage = { index: number; role: "user" | "assistant"; chunkless?: boolean; processedAt?: number; status?: "completed" | "streaming" };
    type Cursor = { createdAt: number; messageId: string; chunkOrder: number };
    const PAGE = 50;
    function fakeBackend(initial: FakeMessage[]) {
      const backend = { messages: [...initial] };
      const toEnvelope = (message: FakeMessage) => ({
        _id: `message_${message.index}`,
        threadId: "thread_1",
        role: message.role,
        profileId: "profile_1",
        cliType: "codex",
        attachments: [],
        status: message.status ?? "completed",
        processedAt: message.role === "user" ? ("processedAt" in message ? message.processedAt : message.index * 10) : undefined,
        chunkCount: message.chunkless ? 0 : 1,
        hasLegacyContent: false,
        createdAt: message.index * 10,
        updatedAt: message.index * 10,
      });
      const rows = () =>
        backend.messages
          .filter((message) => !message.chunkless)
          .map((message) => ({
            messageId: `message_${message.index}`,
            threadId: "thread_1",
            createdAt: message.index * 10,
            chunkOrder: 0,
            timestamp: message.index * 10,
            event: { kind: "text" as const, text: `text ${message.index}` },
          }));
      const newestFirst = (list: FakeMessage[]) => [...list].sort((a, b) => b.index - a.index);
      const results = new Map<string, unknown>();
      const keep = (key: string, value: unknown) => stable(`fake:${key}`, value) ?? results.get(key);
      const idle = { page: [], nextCursor: null, resetRequired: false };
      const route = (ref: unknown, args: unknown) => {
        if (args === "skip") return undefined;
        const name = nameOf(ref);
        const a = args as { before?: number | Cursor; upTo?: number; from?: number; limit?: number };
        if (name === nameOf(api.cli.messages.listEnvelopesByThread)) {
          const matching = newestFirst(backend.messages).filter((message) =>
            typeof a.before === "number" ? message.index * 10 < a.before : a.upTo !== undefined ? message.index * 10 <= a.upTo : true
          );
          return { envelopes: matching.slice(0, PAGE).map(toEnvelope), hasOlderEnvelopes: matching.length > PAGE };
        }
        if (name === nameOf(api.cli.messages.listLiveEnvelopesByThread)) {
          const matching = newestFirst(backend.messages).filter((message) => message.index * 10 >= (a.from ?? 0));
          return keep(`live:${a.from}:${matching.length}`, { envelopes: matching.slice(0, PAGE).map(toEnvelope), capped: matching.length > PAGE });
        }
        if (name === nameOf(api.cli.messageChunks.listWindowByThread)) {
          const before = a.before as Cursor | undefined;
          const older = rows().filter((row) => !before || row.createdAt < before.createdAt).reverse();
          const page = older.slice(0, PAGE);
          const hasMore = older.length > PAGE;
          const tail = page.at(-1);
          const window = { page, hasMore, nextOlderCursor: hasMore && tail ? { createdAt: tail.createdAt, messageId: tail.messageId, chunkOrder: 0 } : null };
          return before ? window : keep("bootstrap", window);
        }
        if (name === nameOf(api.cli.messageChunks.listLiveByThread)) return idle;
        return undefined;
      };
      useQueryMock.mockImplementation(route);
      return backend;
    }
    const thread = (count: number, chunkless: number[] = []) =>
      Array.from({ length: count }, (_, offset): FakeMessage => {
        const index = offset + 1;
        return { index, role: index % 2 === 1 ? "user" : "assistant", chunkless: chunkless.includes(index) };
      });
    const ids = (messages: FakeMessage[]) => messages.map((message) => `message_${message.index}`);
    async function drain(result: { current: ReturnType<typeof useCliMessages> }) {
      for (let click = 0; click < 30 && result.current.hasOlderChunks; click += 1) {
        await act(async () => {
          result.current.loadOlderChunks();
          for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
        });
      }
    }

    test("pages back to message 1 with every envelope, though the first envelope page and chunk window end apart", async () => {
      const messages = thread(100, [90, 96]);
      fakeBackend(messages);
      const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await drain(result);

      expect(result.current.hasOlderChunks).toBe(false);
      expect(result.current.envelopes.map((envelope) => envelope._id)).toEqual(ids(messages));
      expect(result.current.visibleMessageIds).toContain("message_50");
    });

    test("a capped live result fills the messages it skipped", async () => {
      const backend = fakeBackend(thread(2));
      const { result, rerender } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      // A tab that was away: 56 messages land between two results.
      backend.messages.push(...thread(58).slice(2));
      act(() => rerender());

      await waitFor(() => expect(result.current.envelopes.map((envelope) => envelope._id)).toEqual(ids(thread(58))));
    });

    test("a thread switch never shows or reads the previous thread's transcript", async () => {
      fakeBackend(thread(4));
      const commits: Array<{ threadId: string; ids: string[]; calls: number }> = [];
      const { result, rerender } = renderHook(({ id }) => {
        const before = useQueryMock.mock.calls.length;
        const value = useCliMessages(id as Id<"cliThreads">);
        commits.push({ threadId: id, ids: value.envelopes.map((envelope) => envelope._id), calls: useQueryMock.mock.calls.length - before });
        return value;
      }, { initialProps: { id: "thread_1" } });
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      const switchedAt = useQueryMock.mock.calls.length;

      rerender({ id: "thread_2" });

      expect(commits.filter((commit) => commit.threadId === "thread_2").every((commit) => commit.ids.length === 0)).toBe(true);
      // The first render under the new id, before its reset: no chunk or envelope stream from the old state.
      const firstRender = commits.find((commit) => commit.threadId === "thread_2")!;
      const firstCalls = useQueryMock.mock.calls.slice(switchedAt, switchedAt + firstRender.calls);
      expect(firstCalls.filter(([ref]) => [api.cli.messageChunks.listLiveByThread, api.cli.messages.listLiveEnvelopesByThread].some((live) => nameOf(live) === nameOf(ref))).every(([, args]) => args === "skip")).toBe(true);
      expect(backfillMutationMock).not.toHaveBeenCalled();
    });

    test("releasing history counts chunkless messages and never drops the oldest shown row", async () => {
      // 120 messages, only the newest ten with chunks.
      const messages = thread(120).map((message) => ({ ...message, chunkless: message.index <= 110 }));
      fakeBackend(messages);
      const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      await drain(result);
      expect(result.current.envelopes).toHaveLength(120);

      act(() => result.current.releaseHistory("message_41"));

      expect(result.current.envelopes[0]._id).toBe("message_41");
      expect(result.current.hasOlderChunks).toBe(true);
      act(() => result.current.releaseHistory());
      expect(result.current.envelopes).toHaveLength(50);
    });

    test("a legacy backfill that migrated chunks reopens paging", async () => {
      fakeBackend(thread(3));
      backfillMutationMock.mockResolvedValue({ migratedMessageCount: 1, migratedChunkCount: 2 });
      const route = useQueryMock.getMockImplementation()!;
      useQueryMock.mockImplementation((ref: unknown, args: unknown) => {
        const value = route(ref, args) as { envelopes?: Array<{ _id: string; hasLegacyContent: boolean }> } | undefined;
        if (!value?.envelopes) return value;
        return stable(`legacy:${nameOf(ref)}:${JSON.stringify(args)}`, {
          ...value,
          envelopes: value.envelopes.map((envelope) => ({ ...envelope, hasLegacyContent: envelope._id === "message_1" })),
        });
      });
      const { result } = renderHook(() => useCliMessages("thread_1" as Id<"cliThreads">));
      await waitFor(() => expect(backfillMutationMock).toHaveBeenCalledTimes(1));

      await waitFor(() => expect(result.current.hasOlderChunks).toBe(true));
    });
  });
});
