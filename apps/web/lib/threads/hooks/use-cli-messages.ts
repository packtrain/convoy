"use client";

import type { FunctionArgs } from "convex/server";

import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { useConvex, useMutation, useQuery, type ConvexReactClient } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { CliProposedPlanSource, ImageDimensions } from "@/convex/lib/contracts/validators";
import type { Id } from "@/convex/_generated/dataModel";
import type {
  ContextWindowSnapshot,
  ComposerMessageState,
  UsageLimitUsage,
} from "@/lib/cli-stream-ui";
import { compareChunkOrder } from "@/convex/cli/lib/chunks/chunkOrder";
import { findLatestRowMessage, rendersFromEnvelope } from "@/lib/threads/message-rows";
import { consumeThreadBootstrap } from "@/lib/threads/thread-bootstrap-cache";
import type { CliModel } from "@/lib/threads/types";
import type { ThreadComposerDocument } from "@/lib/slash-commands/composer";
import {
  applyDeltaPage,
  applyRowsToComposer,
  withoutUnanchoredTaskGroups,
  initComposerFromStore,
  deriveLatestContextWindow,
  deriveLatestUsageLimits,
  mergeUsageLimits,
  releaseMessages,
} from "@/lib/cli-stream-ui";
import type {
  ComposerState,
  EventStoreState,
  NormalizedChunkRow,
} from "@/lib/cli-stream-ui";

const WINDOW_LIMIT = 50;
// Five new rows plus one overlap with the consumed stream (OS-3196).
const LIVE_TAIL_LIMIT = 6;
const CATCH_UP_LIMIT = 200;
const MAX_OLDER_PAGES_PER_REQUEST = 5;
/** Finished messages the live end may hold before it moves past them. */
const REANCHOR_AFTER = 10;
/** Messages kept loaded when the window slides back to the live end. */
const HISTORY_CACHE_MESSAGES = 50;
/** Envelope pages one history request may read to cover its rows. */
const MAX_ENVELOPE_PAGES_PER_REQUEST = 4;
/** Envelope pages a gap fill may read: a tab away for over a thousand messages keeps the rest as a gap. */
const MAX_GAP_PAGES = 20;
/** How long a history page may stay unanswered before the cut offers Retry (OS-3187). */
export const HISTORY_STALL_MS = 10_000;

/**
 * One-time reads that leave the client's query set when `signal` aborts. A plain
 * `query()` can't be cancelled, and repeating one still in flight joins it, so a
 * retry would send nothing.
 */
export function cancellableReads(
  convex: Pick<ConvexReactClient, "watchQuery">,
  signal: AbortSignal
): Pick<ConvexReactClient, "query"> {
  return {
    query: (query, ...args) =>
      new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const watch = convex.watchQuery(query, ...args);
        const existing = watch.localQueryResult();
        if (existing !== undefined) {
          resolve(existing);
          return;
        }
        const handleAbort = () => {
          leave();
          reject(signal.reason);
        };
        const leave = watch.onUpdate(() => {
          signal.removeEventListener("abort", handleAbort);
          leave();
          try {
            resolve(watch.localQueryResult()!);
          } catch (error) {
            reject(error);
          }
        });
        signal.addEventListener("abort", handleAbort, { once: true });
      }),
  };
}

export interface CliMessageAttachmentInput {
  storageId: Id<"_storage">;
  fileName: string;
  fileSize: number;
  contentType: string;
  dimensions?: ImageDimensions;
}

export type EditCliMessageOptions = Omit<FunctionArgs<typeof api.cli.messages.editLastResend>, "messageId" | "content" | "isPromptOnly">;

export interface SendCliMessageArgs {
  sourceProposedPlan?: CliProposedPlanSource;
  content: string;
  composerDocument?: ThreadComposerDocument;
  cliMode?: string;
  cliModel?: CliModel;
  cliEffort?: string;
  attachments?: CliMessageAttachmentInput[];
  taskId?: Id<"tasks">;
  /** A github.com PR URL; the thread keeps the first one. */
  pullRequestUrl?: string;
  /** A github.com issue URL; the thread keeps the first one. */
  issueUrl?: string;
  /** Artifacts the message references (OS-3036). */
  artifactIds?: Id<"artifacts">[];
  /** Whole message is a runtime slash command — forwarded raw to the agent. */
  runtimeCommand?: boolean;
  /** Deliver the runtime command before every queued message (OS-2339). */
  queueFirst?: boolean;
}

type MessageEnvelope = FunctionReturnType<
  typeof api.cli.messages.listLiveEnvelopesByThread
>["envelopes"][number];

type SteeredUserFiles = Pick<MessageEnvelope, "attachments" | "artifacts" | "sentBy">;

type ChunkCursor = NonNullable<
  FunctionReturnType<typeof api.cli.messageChunks.listLiveByThread>["nextCursor"]
>;

type WindowQueryResult = FunctionReturnType<
  typeof api.cli.messageChunks.listWindowByThread
>;

/** An older-history read: a chunk page before `before`, or, once chunks run out, the envelopes left. */
type HistoryRequest = { before?: ChunkCursor };

type EnvelopePage = FunctionReturnType<typeof api.cli.messages.listEnvelopesByThread>;

/** Messages a capped live result skipped: read once, newest first, down to `from`. */
type EnvelopeGap = { from: number; upTo: number };

type LiveQueryResult = FunctionReturnType<
  typeof api.cli.messageChunks.listLiveByThread
>;

export interface UseCliMessagesResult {
  envelopes: MessageEnvelope[];
  envelopesById: Map<string, MessageEnvelope>;
  /** A steered user message's files; keeps its identity until one of them changes (OS-3191). */
  getSteeredUserMessage: (messageId: string) => SteeredUserFiles | undefined;
  visibleMessageIds: Array<Id<"cliMessages">>;
  renderStateByMessageId: ComposerState["messages"];
  userTextById: Map<string, string>;
  loadedChunkCount: number;
  isLoading: boolean;
  /** More history is fetchable, back to the thread's first message. */
  hasOlderChunks: boolean;
  /** Some envelopes above the loaded ones are not read yet. */
  hasOlderEnvelopes: boolean;
  isLoadingOlderChunks: boolean;
  /** A bounded history request stopped before reaching another message. */
  olderHistoryPaused?: boolean;
  /** The page being loaded has not answered for a while; `loadOlderChunks` asks for it again. */
  olderHistoryStalled?: boolean;
  loadOlderChunks: () => void;
  /** Let loaded history beyond the client cache go; call when the view is back at the live end. */
  releaseHistory: (oldestShownId?: string) => void;
  assistantRenderById: ComposerState["messages"];
  sendMessage: (
    targetThreadId: Id<"cliThreads">,
    args: SendCliMessageArgs
  ) => Promise<Id<"cliMessages">>;
  retryMessage: (messageId: Id<"cliMessages">) => Promise<void>;
  steerMessage: (messageId: Id<"cliMessages">) => Promise<void>;
  removeQueuedMessage: (
    messageId: Id<"cliMessages">,
    options?: { preserveAttachments?: boolean }
  ) => Promise<FunctionReturnType<typeof api.cli.messages.removeQueued>>;
  /** Edit the latest user message and resend it while the thread is idle. */
  editLastMessage: (
    messageId: Id<"cliMessages">,
    content: string,
    options?: EditCliMessageOptions
  ) => Promise<void>;
  /** `superseded`: the user is taking the turn over, not stopping it (OS-1461). */
  cancelProcessing: (
    targetThreadId: Id<"cliThreads">,
    options?: { superseded?: boolean }
  ) => Promise<void>;
  /** Newest stream snapshot; may lack a max until one is carried forward (OS-1900). */
  latestContextWindow: ContextWindowSnapshot | null;
  latestUsageLimits: UsageLimitUsage[];
}

type StreamState = {
  /** The thread this state belongs to; another thread's anchor or cursor must not be read. */
  threadId: string | undefined;
  eventStore: EventStoreState;
  composer: ComposerState;
  orderedLoadedMessageIds: Array<Id<"cliMessages">>;
  latestContextWindow: ContextWindowSnapshot | null;
  latestUsageLimits: UsageLimitUsage[];
  largestLiveBatch: number;
  bootstrapLoaded: boolean;
  /** Incremented on `resetRequired` to trigger a fresh one-time bootstrap read. */
  bootstrapGeneration: number;
  nextOlderCursor: ChunkCursor | null;
  hasOlderChunks: boolean;
  historyRequest: HistoryRequest | null;
  isLoadingOlderChunks: boolean;
  /** Server dropped the chunks under our cursor: the next bootstrap window
   * replaces the store instead of merging into it. */
  pendingRebootstrap: boolean;
  olderPagesLoaded: number;
  olderHistoryPaused: boolean;
  /** Where the live envelope query starts; null until the first page lands. */
  anchor: number | null;
  /** The last live result at or after `anchor`, newest first; null before the first. */
  liveEnvelopes: MessageEnvelope[] | null;
  /** Envelopes older than `anchor`, read once, newest first. */
  history: MessageEnvelope[];
  hasOlderEnvelopes: boolean;
  gap: EnvelopeGap | null;
};

type StreamAction =
  | { type: "reset"; threadId: string | undefined }
  | {
      type: "bootstrap";
      rows: NormalizedChunkRow[];
      nextOlderCursor: ChunkCursor | null;
      hasMore: boolean;
      envelopes: MessageEnvelope[];
      hasOlderEnvelopes: boolean;
    }
  /** `stalled`: the request the reader is retrying. */
  | { type: "requestOlder"; stalled: HistoryRequest | null }
  | {
      type: "window";
      older: boolean;
      rows: NormalizedChunkRow[];
      nextOlderCursor: ChunkCursor | null;
      hasMore: boolean;
      /** An older page's envelopes, newest first. */
      envelopes?: MessageEnvelope[];
      hasOlderEnvelopes?: boolean;
    }
  | {
      type: "live";
      page: NormalizedChunkRow[];
      nextCursor: ChunkCursor | null;
      resetRequired: boolean;
    }
  | { type: "liveEnvelopes"; from: number; envelopes: MessageEnvelope[]; capped: boolean }
  | { type: "gapFilled"; gap: EnvelopeGap; envelopes: MessageEnvelope[] }
  | { type: "releaseHistory"; oldestShownId?: string }
  | { type: "reopenHistory" };

const INITIAL_STREAM_STATE: StreamState = {
  threadId: undefined,
  eventStore: { rows: [], dedupKeys: new Set(), cursor: null },
  composer: { messages: new Map() },
  orderedLoadedMessageIds: [],
  latestContextWindow: null,
  latestUsageLimits: [],
  largestLiveBatch: 0,
  bootstrapLoaded: false,
  bootstrapGeneration: 0,
  nextOlderCursor: null,
  hasOlderChunks: false,
  historyRequest: null,
  isLoadingOlderChunks: false,
  pendingRebootstrap: false,
  olderPagesLoaded: 0,
  olderHistoryPaused: false,
  anchor: null,
  liveEnvelopes: null,
  history: [],
  hasOlderEnvelopes: false,
  gap: null,
};

function deriveOrderedMessageIds(
  rows: NormalizedChunkRow[]
): Array<Id<"cliMessages">> {
  const orderedMessageIds: Array<Id<"cliMessages">> = [];
  const seenMessageIds = new Set<string>();

  rows.forEach((row) => {
    if (seenMessageIds.has(row.messageId)) {
      return;
    }

    seenMessageIds.add(row.messageId);
    orderedMessageIds.push(row.messageId);
  });

  return orderedMessageIds;
}

/**
 * Can still change: a queued or held user message, a reply still running, or
 * a failed reply that is the newest message (the only one retry is offered on).
 */
function isUnfinished(envelope: MessageEnvelope, newest: MessageEnvelope | undefined): boolean {
  if (envelope.role === "user") return envelope.processedAt === undefined;
  return envelope.status === "failed" ? envelope === newest : envelope.status !== "completed";
}

/**
 * Where the live end starts: the oldest message that can still change, which
 * is any unfinished one or the latest processed user message (edit-last, also
 * once the queued ones behind it are removed), together with the rest of their
 * runs. The newest message when none can.
 */
export function liveEndStart(newestFirst: MessageEnvelope[]): number | null {
  const latestUser = newestFirst.find((envelope) => envelope.role === "user" && envelope.processedAt !== undefined);
  const changing = newestFirst.filter((envelope) => envelope === latestUser || isUnfinished(envelope, newestFirst[0]));
  const runIds = new Set(changing.flatMap((envelope) => (envelope.runId ? [envelope.runId] : [])));
  const starts = newestFirst
    .filter((envelope) => changing.includes(envelope) || (envelope.runId !== undefined && runIds.has(envelope.runId)))
    .map((envelope) => envelope.createdAt);
  return starts.length > 0 ? Math.min(...starts) : (newestFirst[0]?.createdAt ?? null);
}

/** History holds only what is older than the anchor, newest first; a later read of a message wins. */
function mergeHistory(history: MessageEnvelope[], added: MessageEnvelope[], anchor: number): MessageEnvelope[] {
  if (added.length === 0) {
    return history;
  }
  const byId = new Map(history.map((envelope) => [envelope._id, envelope]));
  added.forEach((envelope) => byId.set(envelope._id, envelope));
  return [...byId.values()]
    .filter((envelope) => envelope.createdAt < anchor)
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** Drops whole messages' rows and composed state. */
function withoutMessages(state: StreamState, released: ReadonlySet<string>): StreamState {
  const messages = new Map(state.composer.messages);
  released.forEach((messageId) => messages.delete(messageId));
  return {
    ...state,
    eventStore: releaseMessages(state.eventStore, released),
    composer: { ...state.composer, messages },
    orderedLoadedMessageIds: state.orderedLoadedMessageIds.filter((messageId) => !released.has(messageId)),
  };
}

function streamReducer(state: StreamState, action: StreamAction): StreamState {
  switch (action.type) {
    case "reset":
      return { ...INITIAL_STREAM_STATE, threadId: action.threadId };

    case "bootstrap": {
      const baseStore = state.pendingRebootstrap
        ? { rows: [], dedupKeys: new Set<string>(), cursor: null }
        : state.eventStore;
      const { state: eventStore } = applyDeltaPage(baseStore, {
        page: action.rows,
        nextCursor: null,
        resetRequired: false,
      });
      const composer = initComposerFromStore(eventStore);
      const orderedLoadedMessageIds = deriveOrderedMessageIds(eventStore.rows);
      const hasOlderChunks = action.hasMore && action.nextOlderCursor !== null;

      // Seed both the live end and history on the first bootstrap so first paint
      // does not wait for `listLiveEnvelopesByThread` to make a second round trip.
      const isInitialAnchor = state.anchor === null;
      const anchor = isInitialAnchor ? (liveEndStart(action.envelopes) ?? 0) : state.anchor;
      const liveEnvelopes = isInitialAnchor
        ? action.envelopes.filter((envelope) => envelope.createdAt >= anchor!)
        : state.liveEnvelopes;
      const history = isInitialAnchor
        ? mergeHistory([], action.envelopes, anchor!)
        : state.history;

      return {
        ...state,
        eventStore,
        composer,
        orderedLoadedMessageIds,
        latestContextWindow:
          deriveLatestContextWindow(eventStore.rows, state.latestContextWindow?.maxTokens) ??
          state.latestContextWindow,
        latestUsageLimits: mergeUsageLimits(
          state.latestUsageLimits,
          deriveLatestUsageLimits(eventStore.rows)
        ),
        bootstrapLoaded: true,
        nextOlderCursor: action.nextOlderCursor,
        hasOlderChunks,
        historyRequest: null,
        isLoadingOlderChunks: false,
        olderPagesLoaded: 0,
        olderHistoryPaused: false,
        pendingRebootstrap: false,
        largestLiveBatch: 0,
        anchor,
        liveEnvelopes,
        history,
        hasOlderEnvelopes: isInitialAnchor ? action.hasOlderEnvelopes : state.hasOlderEnvelopes,
      };
    }

    case "requestOlder": {
      if (state.isLoadingOlderChunks) {
        // A new object re-runs the read; the page budget carries on.
        return action.stalled && action.stalled === state.historyRequest
          ? { ...state, historyRequest: { ...action.stalled } }
          : state;
      }
      const historyRequest: HistoryRequest | null =
        state.hasOlderChunks && state.nextOlderCursor
          ? { before: state.nextOlderCursor }
          : state.hasOlderEnvelopes
            ? {}
            : null;
      if (!historyRequest) {
        return state;
      }
      return {
        ...state,
        historyRequest,
        isLoadingOlderChunks: true,
        olderPagesLoaded: 0,
        olderHistoryPaused: false,
      };
    }

    case "window": {
      if (action.older && !state.isLoadingOlderChunks) {
        // A live reset discarded the request this page answers.
        return state;
      }
      const baseStore = state.pendingRebootstrap
        ? { rows: [], dedupKeys: new Set<string>(), cursor: null }
        : state.eventStore;
      const { state: eventStore, appliedRows } = applyDeltaPage(baseStore, {
        page: action.rows,
        nextCursor: null,
        resetRequired: false,
      });
      const isOlderWindow = action.older;
      const shouldRebuildComposer =
        !state.bootstrapLoaded || (isOlderWindow && appliedRows.length > 0);
      const composer = shouldRebuildComposer
        ? initComposerFromStore(eventStore)
        : state.composer;
      const orderedLoadedMessageIds =
        !state.bootstrapLoaded || isOlderWindow
          ? deriveOrderedMessageIds(eventStore.rows)
          : state.orderedLoadedMessageIds;

      const loadedIds = new Set(state.orderedLoadedMessageIds);
      const addedMessage = appliedRows.some((row) => !loadedIds.has(row.messageId));
      const requestCursor = state.historyRequest?.before ?? null;
      const cursorAdvanced =
        !requestCursor ||
        (action.nextOlderCursor !== null &&
          compareChunkOrder(action.nextOlderCursor, requestCursor) < 0);
      const hasOlderChunks =
        action.hasMore && action.nextOlderCursor !== null && cursorAdvanced;
      const olderPagesLoaded = isOlderWindow ? state.olderPagesLoaded + 1 : 0;
      // Same-message chunks can disappear inside a collapsed tool group (OS-2007).
      const needsAnotherPage = isOlderWindow && !addedMessage && hasOlderChunks;
      const olderHistoryPaused =
        needsAnotherPage && olderPagesLoaded >= MAX_OLDER_PAGES_PER_REQUEST;
      const continueHistory = needsAnotherPage && !olderHistoryPaused;

      return {
        ...state,
        eventStore,
        composer,
        orderedLoadedMessageIds,
        latestContextWindow:
          deriveLatestContextWindow(eventStore.rows, state.latestContextWindow?.maxTokens) ??
          state.latestContextWindow,
        latestUsageLimits: mergeUsageLimits(
          state.latestUsageLimits,
          deriveLatestUsageLimits(eventStore.rows)
        ),
        // A chunkless bootstrap (empty page, no history) must not complete: that unsubscribes
        // the window query while the live query is still gated on a null cursor, leaving nothing
        // to deliver the first chunk. Threads launched from a task without typed text start
        // chunkless, so their first chunks arrive only once the agent streams.
        bootstrapLoaded:
          state.bootstrapLoaded ||
          eventStore.rows.length > 0 ||
          action.hasMore,
        // An envelope-only page leaves the chunk cursor where it ran out.
        nextOlderCursor: isOlderWindow && !requestCursor ? state.nextOlderCursor : action.nextOlderCursor,
        hasOlderChunks: isOlderWindow && !requestCursor ? state.hasOlderChunks : hasOlderChunks,
        historyRequest: continueHistory && action.nextOlderCursor ? { before: action.nextOlderCursor } : null,
        isLoadingOlderChunks: continueHistory,
        olderPagesLoaded,
        olderHistoryPaused,
        pendingRebootstrap: false,
        history:
          action.envelopes && state.anchor !== null
            ? mergeHistory(state.history, action.envelopes, state.anchor)
            : state.history,
        hasOlderEnvelopes: action.hasOlderEnvelopes ?? state.hasOlderEnvelopes,
      };
    }

    case "liveEnvelopes": {
      if (action.from !== state.anchor) {
        return state;
      }
      const ids = new Set(action.envelopes.map((envelope) => envelope._id));
      // A capped result says nothing about messages at or below its oldest row.
      const floor = action.capped ? (action.envelopes.at(-1)?.createdAt ?? action.from) : action.from;
      const dropped = (state.liveEnvelopes ?? []).filter((envelope) => !ids.has(envelope._id));
      const deleted = new Set<string>(
        dropped.filter((envelope) => (action.capped ? envelope.createdAt > floor : envelope.createdAt >= floor)).map((envelope) => envelope._id)
      );
      const start = liveEndStart(action.envelopes) ?? action.from;
      const passed = action.envelopes.filter((envelope) => envelope.createdAt < start).length;
      const anchor = Math.max(action.from, action.capped ? floor : action.from, passed >= REANCHOR_AFTER ? start : action.from);
      // Moving the anchor forward hands the passed messages to history as last seen.
      const moved = [...dropped.filter((envelope) => !deleted.has(envelope._id)), ...action.envelopes];
      const next: StreamState = {
        ...state,
        anchor,
        liveEnvelopes: anchor === action.from ? action.envelopes : action.envelopes.filter((envelope) => envelope.createdAt >= anchor),
        history: anchor === action.from ? state.history : mergeHistory(state.history, moved, anchor),
        // The client may never have seen what a capped result skipped (a tab away): read it once.
        gap: action.capped && floor > action.from ? { from: Math.min(state.gap?.from ?? action.from, action.from), upTo: floor } : state.gap,
      };
      // A message leaves the live end only by deletion (retry, edit-last, a removed queued message).
      return deleted.size > 0 && !state.pendingRebootstrap ? withoutMessages(next, deleted) : next;
    }

    case "gapFilled": {
      if (state.gap !== action.gap || state.anchor === null) {
        return state;
      }
      return { ...state, gap: null, history: mergeHistory(state.history, action.envelopes, state.anchor) };
    }

    case "reopenHistory": {
      // A backfill wrote rows older than the loaded ones: page back to them again.
      const oldest = state.eventStore.rows[0];
      if (state.hasOlderChunks || !oldest) {
        return state;
      }
      return {
        ...state,
        hasOlderChunks: true,
        nextOlderCursor: { createdAt: oldest.createdAt, messageId: oldest.messageId, chunkOrder: oldest.chunkOrder },
      };
    }

    case "releaseHistory": {
      if (state.pendingRebootstrap || state.isLoadingOlderChunks || state.gap) {
        return state;
      }
      // Keep the newest cached messages and every shown row; count every envelope, chunkless or not.
      const envelopes = [...(state.liveEnvelopes ?? []), ...state.history];
      const shownIndex = action.oldestShownId ? envelopes.findIndex((envelope) => envelope._id === action.oldestShownId) : -1;
      const cutIndex = Math.max(HISTORY_CACHE_MESSAGES - 1, shownIndex);
      if (cutIndex >= envelopes.length - 1) {
        return state;
      }
      const cut = envelopes[cutIndex].createdAt;
      const keptIds = new Set(envelopes.filter((envelope) => envelope.createdAt >= cut).map((envelope) => envelope._id));
      const rows = state.eventStore.rows;
      const firstKeptRow = rows.findIndex((row) => keptIds.has(row.messageId));
      // Only a prefix of rows whose messages end inside it can go: paging back from the
      // first kept row must reach every released row again.
      const lastRowById = new Map(rows.map((row, index) => [row.messageId, index]));
      let prefix = 0;
      let reach = -1;
      // The newest row always stays: it is where paging back starts.
      for (let index = 0; index < (firstKeptRow < 0 ? rows.length - 1 : firstKeptRow); index += 1) {
        reach = Math.max(reach, lastRowById.get(rows[index].messageId) ?? index);
        if (reach === index) prefix = index + 1;
      }
      const released = new Set<string>(rows.slice(0, prefix).map((row) => row.messageId));
      // A message whose rows stay keeps its envelope, so no loaded row loses its envelope.
      const remaining = new Set(rows.slice(prefix).map((row) => row.messageId));
      const envelopeCut = Math.min(cut, ...envelopes.filter((envelope) => remaining.has(envelope._id)).map((envelope) => envelope.createdAt));
      const history = state.history.filter((envelope) => envelope.createdAt >= envelopeCut);
      if (prefix === 0 && history.length === state.history.length) {
        return state;
      }
      const kept = rows[prefix];
      const next = prefix > 0 ? withoutMessages(state, released) : state;
      return {
        ...next,
        nextOlderCursor: prefix > 0 ? { createdAt: kept.createdAt, messageId: kept.messageId, chunkOrder: kept.chunkOrder } : state.nextOlderCursor,
        hasOlderChunks: prefix > 0 || state.hasOlderChunks,
        olderHistoryPaused: false,
        history,
        hasOlderEnvelopes: history.length < state.history.length || state.hasOlderEnvelopes,
      };
    }

    case "live": {
      if (action.resetRequired) {
        // The chunks our cursor pointed at were deleted server-side (an edit-and-resend rewinds
        // the last turn). Re-bootstrap, but keep the current rows rendered until the fresh window
        // lands — dropping to the empty state blanks the thread and reads as a page reload
        // (OS-1434). Clearing the cursor unsubscribes the live query so it can't re-fire the
        // reset mid-bootstrap.
        return {
          ...state,
          eventStore: { ...state.eventStore, cursor: null },
          bootstrapLoaded: false,
          bootstrapGeneration: state.bootstrapGeneration + 1,
          pendingRebootstrap: true,
          olderPagesLoaded: 0,
          olderHistoryPaused: false,
          historyRequest: null,
          isLoadingOlderChunks: false,
        };
      }

      const { state: eventStore, appliedRows } = applyDeltaPage(state.eventStore, {
        page: action.page,
        nextCursor: action.nextCursor,
        resetRequired: false,
      });
      const orderedLoadedMessageIds = [...state.orderedLoadedMessageIds];
      const seenMessageIds = new Set(orderedLoadedMessageIds);
      appliedRows.forEach((row) => {
        if (seenMessageIds.has(row.messageId)) {
          return;
        }
        seenMessageIds.add(row.messageId);
        orderedLoadedMessageIds.push(row.messageId);
      });

      return {
        ...state,
        eventStore,
        composer: applyRowsToComposer(state.composer, appliedRows),
        largestLiveBatch: Math.max(state.largestLiveBatch, appliedRows.length),
        orderedLoadedMessageIds,
        latestContextWindow:
          deriveLatestContextWindow(appliedRows, state.latestContextWindow?.maxTokens) ??
          state.latestContextWindow,
        latestUsageLimits: mergeUsageLimits(
          state.latestUsageLimits,
          deriveLatestUsageLimits(appliedRows)
        ),
        bootstrapLoaded: true,
      };
    }
  }
}

function toChunkRows(
  page: WindowQueryResult["page"] | LiveQueryResult["page"]
): NormalizedChunkRow[] {
  return page as NormalizedChunkRow[];
}

function toChunkCursor(
  cursor: WindowQueryResult["nextOlderCursor"] | LiveQueryResult["nextCursor"]
): ChunkCursor | null {
  return cursor as ChunkCursor | null;
}

export function extractUserText(renderState: ComposerMessageState | undefined): string {
  if (!renderState) {
    return "";
  }

  return renderState.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("");
}

interface UseCliMessagesOptions {
  /**
   * Whether the caller owns the thread. A viewer of a shared thread reads the
   * same transcript but must not fire the legacy-content backfill, which is an
   * owner-only mutation (`docs/specs/cli-thread-sharing.md`). Defaults to true
   * so the owner path is unchanged while `isOwner` is still loading.
   */
  canWrite?: boolean;
  /** `isQueueInStrip(thread)`: queued messages then never count as the latest row. */
  queueInStrip?: boolean;
}

type SharedEnvelopes = {
  source: MessageEnvelope[] | undefined;
  envelopes: MessageEnvelope[] | undefined;
  jsonById: Map<string, string>;
};

/** Keeps an unchanged envelope's object across results, so its reply row skips re-rendering (OS-3191). */
function useSharedEnvelopes(source: MessageEnvelope[] | undefined): MessageEnvelope[] | undefined {
  const [shared, setShared] = useState<SharedEnvelopes>({ source: undefined, envelopes: undefined, jsonById: new Map() });
  if (shared.source === source) {
    return shared.envelopes;
  }
  const previousById = new Map(shared.envelopes?.map((envelope) => [envelope._id, envelope]));
  const jsonById = new Map<string, string>();
  const envelopes = source?.map((envelope) => {
    const json = JSON.stringify(envelope);
    jsonById.set(envelope._id, json);
    const previous = previousById.get(envelope._id);
    return previous && shared.jsonById.get(envelope._id) === json ? previous : envelope;
  });
  // Derived state from the previous result; React re-runs this render before committing it.
  setShared({ source, envelopes, jsonById });
  return envelopes;
}

export function useCliMessages(
  threadId: Id<"cliThreads"> | undefined,
  options?: UseCliMessagesOptions
): UseCliMessagesResult {
  const canWrite = options?.canWrite ?? true;
  const queueInStrip = options?.queueInStrip ?? false;
  const [ownedStream, dispatch] = useReducer(streamReducer, INITIAL_STREAM_STATE);
  // Until the reset below runs, another thread's state must not render or drive a read.
  const stream = ownedStream.threadId === threadId ? ownedStream : INITIAL_STREAM_STATE;
  const streamRef = useRef(stream);
  useEffect(() => {
    streamRef.current = stream;
  });

  // Weak, so a retired page's rows can be collected once the store releases them (OS-3176).
  const lastLiveRef = useRef<WeakRef<LiveQueryResult> | undefined>(undefined);
  const migratedThreadRef = useRef<Id<"cliThreads"> | undefined>(undefined);
  const convex = useConvex();
  // A one-time read that failed surfaces through the query error boundary.
  const [readError, setReadError] = useState<unknown>(undefined);
  if (readError !== undefined) {
    throw readError;
  }

  useEffect(() => {
    lastLiveRef.current = undefined;
    migratedThreadRef.current = undefined;
    dispatch({ type: "reset", threadId });
  }, [threadId]);

  // Single-query bootstrap (OS-3193): reads the newest chunk window and bounded envelopes
  // once (reusing any in-flight promise from `ThreadRoutePreloader` on initial load).
  const bootstrapGeneration = stream.bootstrapGeneration;
  useEffect(() => {
    if (!threadId) {
      return;
    }
    let cancelled = false;
    const promise =
      bootstrapGeneration === 0
        ? consumeThreadBootstrap(convex, threadId, WINDOW_LIMIT)
        : convex.query(api.cli.messageChunks.getThreadBootstrap, {
            threadId,
            limit: WINDOW_LIMIT,
          });
    promise.then(
      (result) => {
        if (!cancelled) {
          dispatch({
            type: "bootstrap",
            rows: toChunkRows(result.page),
            nextOlderCursor: toChunkCursor(result.nextOlderCursor),
            hasMore: result.hasMore,
            envelopes: result.envelopes,
            hasOlderEnvelopes: result.hasOlderEnvelopes,
          });
        }
      },
      (error: unknown) => {
        if (!cancelled) setReadError(error);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [bootstrapGeneration, convex, threadId]);

  const liveFrom = stream.anchor;
  const liveEnvelopeResult = useQuery(
    api.cli.messages.listLiveEnvelopesByThread,
    threadId && liveFrom !== null ? { threadId, from: liveFrom } : "skip"
  );
  useEffect(() => {
    if (liveEnvelopeResult && liveFrom !== null) {
      dispatch({ type: "liveEnvelopes", from: liveFrom, envelopes: liveEnvelopeResult.envelopes, capped: liveEnvelopeResult.capped });
    }
    // The result alone: a moved anchor keeps the old result until the new one lands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveEnvelopeResult]);

  // Older history is read once per page, never subscribed: a chunk page, then the
  // envelopes down from the oldest loaded one until every loaded row has its own.
  const historyRequest = stream.historyRequest;
  // Compared with the current request, so a page, a retry or a reset ends the stall by replacing it.
  const [stalledRequest, setStalledRequest] = useState<HistoryRequest | null>(null);
  useEffect(() => {
    if (!threadId || !historyRequest) {
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const client = cancellableReads(convex, signal);
    const stall = setTimeout(() => setStalledRequest(historyRequest), HISTORY_STALL_MS);
    const read = async () => {
      const window = historyRequest.before
        ? await client.query(api.cli.messageChunks.listWindowByThread, { threadId, before: historyRequest.before, limit: WINDOW_LIMIT })
        : { page: [], nextOlderCursor: null, hasMore: false };
      const state = streamRef.current;
      const known = new Set<string>([...(state.liveEnvelopes ?? []), ...state.history].map((envelope) => envelope._id));
      const missing = new Set<string>(
        [...state.eventStore.rows, ...window.page].map((row) => row.messageId).filter((messageId) => !known.has(messageId))
      );
      const added: MessageEnvelope[] = [];
      let upTo = (state.history.at(-1) ?? state.liveEnvelopes?.at(-1))?.createdAt;
      let hasOlderEnvelopes = state.hasOlderEnvelopes;
      // Once chunks run out, read the rest too, so a transcript with no cut never hides a chunkless message.
      for (let reads = 0; hasOlderEnvelopes && reads < MAX_ENVELOPE_PAGES_PER_REQUEST && (missing.size > 0 || !window.hasMore); reads += 1) {
        const page = await client.query(api.cli.messages.listEnvelopesByThread, { threadId, upTo });
        const fresh = page.envelopes.filter((envelope) => !known.has(envelope._id));
        fresh.forEach((envelope) => {
          known.add(envelope._id);
          missing.delete(envelope._id);
          added.push(envelope);
        });
        hasOlderEnvelopes = page.hasOlderEnvelopes;
        upTo = page.envelopes.at(-1)?.createdAt;
        // A page of one millisecond's siblings, all known: the next would repeat it.
        if (fresh.length === 0) break;
      }
      return { window, added, hasOlderEnvelopes };
    };
    read().then(
      ({ window, added, hasOlderEnvelopes }) => {
        if (signal.aborted) return;
        dispatch({
          type: "window",
          older: true,
          rows: toChunkRows(window.page),
          nextOlderCursor: toChunkCursor(window.nextOlderCursor),
          hasMore: window.hasMore,
          envelopes: added,
          hasOlderEnvelopes,
        });
      },
      (error: unknown) => {
        if (!signal.aborted) setReadError(error);
      }
    );
    return () => {
      clearTimeout(stall);
      controller.abort();
    };
  }, [convex, historyRequest, threadId]);

  // Fill what a capped live result skipped, newest first, down to the old anchor.
  const gap = stream.gap;
  useEffect(() => {
    if (!threadId || !gap) {
      return;
    }
    let cancelled = false;
    const read = async () => {
      const envelopes: MessageEnvelope[] = [];
      let upTo: number | undefined = gap.upTo;
      for (let reads = 0; upTo !== undefined && upTo >= gap.from && reads < MAX_GAP_PAGES; reads += 1) {
        const page: EnvelopePage = await convex.query(api.cli.messages.listEnvelopesByThread, { threadId, upTo });
        envelopes.push(...page.envelopes.filter((envelope) => envelope.createdAt >= gap.from));
        const oldest = page.envelopes.at(-1)?.createdAt;
        upTo = page.hasOlderEnvelopes && oldest !== undefined && oldest < upTo ? oldest : undefined;
      }
      return envelopes;
    };
    read().then(
      (envelopes) => {
        if (!cancelled) dispatch({ type: "gapFilled", gap, envelopes });
      },
      (error: unknown) => {
        if (!cancelled) setReadError(error);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [convex, gap, threadId]);

  const sendMutation = useMutation(api.cli.messages.send);
  const retryMutation = useMutation(api.cli.messages.retry);
  const steerMutation = useMutation(api.cli.messages.requestSteer);
  const removeQueuedMutation = useMutation(api.cli.messages.removeQueued);
  const editLastResendMutation = useMutation(api.cli.messages.editLastResend);
  const cancelProcessingMutation = useMutation(
    api.cli.threads.runControl.cancelProcessing
  );
  const backfillThreadMutation = useMutation(
    api.cli.messages.backfillLegacyContentForThread
  );

  const mergedEnvelopes = useMemo(
    () => (stream.liveEnvelopes ? [...stream.liveEnvelopes, ...stream.history] : undefined),
    [stream.history, stream.liveEnvelopes]
  );
  const newestFirstEnvelopes = useSharedEnvelopes(mergedEnvelopes);

  useEffect(() => {
    if (!threadId || !newestFirstEnvelopes || !canWrite) {
      return;
    }

    if (!newestFirstEnvelopes.some((message) => message.hasLegacyContent)) {
      return;
    }

    if (migratedThreadRef.current === threadId) {
      return;
    }

    migratedThreadRef.current = threadId;
    void backfillThreadMutation({ threadId }).then((result) => {
      // Migrated rows sit below the loaded ones: let paging reach them.
      if (result.migratedChunkCount > 0 && streamRef.current.threadId === threadId) dispatch({ type: "reopenHistory" });
    });
  }, [backfillThreadMutation, canWrite, newestFirstEnvelopes, threadId]);

  const liveCursor = stream.eventStore.cursor as ChunkCursor | null;
  // Size once from the first batch, then only grow so mixed flush sizes cannot cause churn.
  const tailLimit = stream.largestLiveBatch
    ? Math.min(stream.largestLiveBatch + 1, LIVE_TAIL_LIMIT)
    : LIVE_TAIL_LIMIT;
  const tail = useQuery(
    api.cli.messageChunks.listLiveByThread,
    threadId && stream.bootstrapLoaded
      ? { threadId, after: null, limit: tailLimit }
      : "skip"
  );

  // Only an exact overlap proves that no intervening message or chunk was skipped.
  const overlap = liveCursor && tail
    ? tail.page.findIndex((row) => compareChunkOrder(row, liveCursor) === 0)
    : -1;
  const chunkGap = tail && liveCursor && overlap < 0;
  const catchUp = useQuery(
    api.cli.messageChunks.listLiveByThread,
    threadId && chunkGap
      ? { threadId, after: liveCursor, limit: CATCH_UP_LIMIT }
      : "skip"
  );
  const liveResult = chunkGap ? catchUp : tail;
  const start = chunkGap ? 0 : overlap + 1;
  // An initially empty thread can receive more than a full tail before the first notification.
  const overflow = !liveCursor && tail?.page.length === tailLimit;
  useEffect(() => {
    if (!liveResult || liveResult === lastLiveRef.current?.deref()) {
      return;
    }
    lastLiveRef.current = new WeakRef(liveResult);
    const resetRequired = overflow || liveResult.resetRequired;
    if (!resetRequired && start === liveResult.page.length) return;

    dispatch({
      type: "live",
      page: toChunkRows(liveResult.page.slice(start)),
      nextCursor: toChunkCursor(liveResult.nextCursor),
      resetRequired,
    });
  }, [liveResult, overflow, start]);

  const envelopes = useMemo(
    () => (newestFirstEnvelopes ? [...newestFirstEnvelopes].reverse() : []),
    [newestFirstEnvelopes]
  );

  const envelopesById = useMemo(
    () => new Map(envelopes.map((message) => [message._id, message])),
    [envelopes]
  );

  // Keyed by the user envelopes that carry files or a decision, so a reply starting or completing keeps it (OS-3191).
  const steeredFilesKey = useMemo(
    () =>
      JSON.stringify(
        envelopes.flatMap(({ _id, role, attachments, artifacts, sentBy }) =>
          role === "user" && (attachments.length > 0 || (artifacts?.length ?? 0) > 0 || sentBy?.kind === "connectorApproval")
            ? [[_id, { attachments, artifacts, sentBy }]]
            : []
        )
      ),
    [envelopes]
  );
  const getSteeredUserMessage = useMemo(() => {
    const filesById = new Map<string, SteeredUserFiles>(JSON.parse(steeredFilesKey) as Array<[string, SteeredUserFiles]>);
    return (messageId: string) => filesById.get(messageId);
  }, [steeredFilesKey]);

  const loadedMessageIds = useMemo(
    () => new Set(stream.orderedLoadedMessageIds),
    [stream.orderedLoadedMessageIds]
  );

  const visibleMessageIds = useMemo(() => {
    const orderedChunkMessageIds = [...stream.orderedLoadedMessageIds];
    // A trailing steer has no row of its own, so it must not stand in for the
    // thread's latest message here either (OS-1463).
    const latestEnvelope = findLatestRowMessage(envelopes, queueInStrip);
    const latestStatusOnlyAssistantId =
      latestEnvelope &&
      latestEnvelope.role === "assistant" &&
      !loadedMessageIds.has(latestEnvelope._id) &&
      (latestEnvelope.status === "pending" ||
        latestEnvelope.status === "streaming" ||
        latestEnvelope.status === "failed")
        ? latestEnvelope._id
        : null;

    if (
      latestStatusOnlyAssistantId &&
      !loadedMessageIds.has(latestStatusOnlyAssistantId)
    ) {
      orderedChunkMessageIds.push(latestStatusOnlyAssistantId);
    }

    // Chunkless user envelopes render from envelope data alone (task pill, attachments): threads
    // launched from a task without typed text never store user chunk rows, so chunk-gated
    // visibility would hide them forever. Same for an attachment-only assistant reply (OS-2091).
    // Included only inside the fully-loaded suffix of history, so they can't form envelope-only
    // holes above unloaded messages.
    const oldestLoadedEnvelope = envelopes.find((envelope) =>
      loadedMessageIds.has(envelope._id)
    );
    envelopes.forEach((envelope) => {
      if (
        !rendersFromEnvelope(envelope) ||
        envelope.hasLegacyContent ||
        loadedMessageIds.has(envelope._id) ||
        envelope._id === latestStatusOnlyAssistantId
      ) {
        return;
      }
      // Once no older chunks remain, every loaded envelope sits inside the loaded suffix.
      const insideLoadedSuffix =
        !stream.hasOlderChunks ||
        (oldestLoadedEnvelope !== undefined &&
          envelope.createdAt >= oldestLoadedEnvelope.createdAt);
      if (insideLoadedSuffix) {
        orderedChunkMessageIds.push(envelope._id);
      }
    });

    return orderedChunkMessageIds;
  }, [
    envelopes,
    queueInStrip,
    stream.hasOlderChunks,
    loadedMessageIds,
    stream.orderedLoadedMessageIds,
  ]);

  // Only the oldest loaded message can be cut, and only while its order-0 row is unloaded (OS-2285).
  const oldestRow = stream.eventStore.rows[0];
  const headlessMessageId =
    stream.hasOlderChunks && oldestRow && oldestRow.chunkOrder !== 0 ? oldestRow.messageId : null;
  const headlessSource = headlessMessageId ? stream.composer.messages.get(headlessMessageId) : undefined;
  // Filtered once per source state, so another reply's chunk keeps the cut reply's identity (OS-3175).
  const anchoredHeadless = useMemo(
    () => headlessSource && { ...withoutUnanchoredTaskGroups(headlessSource), hasEarlierChunks: true },
    [headlessSource]
  );
  const renderStateByMessageId = useMemo(
    () =>
      headlessMessageId && anchoredHeadless
        ? new Map(stream.composer.messages).set(headlessMessageId, anchoredHeadless)
        : stream.composer.messages,
    [anchoredHeadless, headlessMessageId, stream.composer.messages]
  );
  const loadedChunkCount = stream.eventStore.rows.length;

  // The queued strip lists every unprocessed message, but a long run can push one's chunks
  // below the history window, so those are read by id instead (OS-2422).
  const unloadedQueuedIds = useMemo(
    () =>
      envelopes
        .filter((message) => message.role === "user" && message.processedAt === undefined && !loadedMessageIds.has(message._id))
        .map((message) => message._id),
    [envelopes, loadedMessageIds]
  );
  const unloadedQueuedRows = useQuery(
    api.cli.messageChunks.listNormalizedByMessages,
    threadId && unloadedQueuedIds.length > 0 ? { threadId, messageIds: unloadedQueuedIds } : "skip"
  )?.page;
  const unloadedQueuedParts = useMemo(
    () =>
      unloadedQueuedRows
        ? initComposerFromStore({ rows: unloadedQueuedRows as NormalizedChunkRow[], dedupKeys: new Set(), cursor: null }).messages
        : undefined,
    [unloadedQueuedRows]
  );

  const userTextById = useMemo(() => {
    const textMap = new Map<string, string>();

    envelopes.forEach((message) => {
      if (message.role !== "user") {
        return;
      }

      textMap.set(
        message._id,
        extractUserText(renderStateByMessageId.get(message._id) ?? unloadedQueuedParts?.get(message._id))
      );
    });

    return textMap;
  }, [envelopes, renderStateByMessageId, unloadedQueuedParts]);

  const sendMessage = useCallback(
    async (
      targetThreadId: Id<"cliThreads">,
      args: SendCliMessageArgs
    ) => {
      return await sendMutation({
        threadId: targetThreadId,
        content: args.content,
        sourceProposedPlan: args.sourceProposedPlan,
        composerDocument: args.composerDocument,
        cliMode: args.cliMode,
        cliModel: args.cliModel,
        cliEffort: args.cliEffort,
        attachments: args.attachments,
        taskId: args.taskId,
        pullRequestUrl: args.pullRequestUrl,
        issueUrl: args.issueUrl,
        artifactIds: args.artifactIds,
        runtimeCommand: args.runtimeCommand,
        queueFirst: args.queueFirst,
      });
    },
    [sendMutation]
  );

  const retryMessage = useCallback(
    async (messageId: Id<"cliMessages">) => {
      await retryMutation({ messageId });
    },
    [retryMutation]
  );

  const steerMessage = useCallback(
    async (messageId: Id<"cliMessages">) => {
      await steerMutation({ messageId });
    },
    [steerMutation]
  );

  const removeQueuedMessage = useCallback(
    async (messageId: Id<"cliMessages">, options?: { preserveAttachments?: boolean }) => {
      return await removeQueuedMutation({
        messageId,
        preserveAttachments: options?.preserveAttachments,
      });
    },
    [removeQueuedMutation]
  );

  const editLastMessage = useCallback(
    async (messageId: Id<"cliMessages">, content: string, options?: EditCliMessageOptions) => {
      await editLastResendMutation({ messageId, content, isPromptOnly: true, ...options });
    },
    [editLastResendMutation]
  );

  const cancelProcessing = useCallback(
    async (targetThreadId: Id<"cliThreads">, options?: { superseded?: boolean }) => {
      await cancelProcessingMutation({
        threadId: targetThreadId,
        superseded: options?.superseded,
      });
    },
    [cancelProcessingMutation]
  );

  // The reducer picks the read: a chunk page, or the envelopes left once chunks run out.
  const loadOlderChunks = useCallback(() => dispatch({ type: "requestOlder", stalled: stalledRequest }), [stalledRequest]);
  const releaseHistory = useCallback((oldestShownId?: string) => dispatch({ type: "releaseHistory", oldestShownId }), []);

  return {
    envelopes,
    envelopesById,
    getSteeredUserMessage,
    visibleMessageIds,
    renderStateByMessageId,
    userTextById,
    loadedChunkCount,
    // Only the first load counts: a re-bootstrap keeps its rows on screen, and
    // flipping back to loading would swap the whole thread for a skeleton.
    isLoading:
      newestFirstEnvelopes === undefined ||
      (!stream.bootstrapLoaded && stream.eventStore.rows.length === 0),
    hasOlderChunks: stream.hasOlderChunks || stream.hasOlderEnvelopes,
    hasOlderEnvelopes: stream.hasOlderEnvelopes,
    isLoadingOlderChunks: stream.isLoadingOlderChunks,
    olderHistoryPaused: stream.olderHistoryPaused,
    olderHistoryStalled: historyRequest !== null && historyRequest === stalledRequest,
    loadOlderChunks,
    releaseHistory,
    assistantRenderById: renderStateByMessageId,
    sendMessage,
    retryMessage,
    steerMessage,
    removeQueuedMessage,
    editLastMessage,
    cancelProcessing,
    latestContextWindow: stream.latestContextWindow,
    latestUsageLimits: stream.latestUsageLimits,
  };
}
