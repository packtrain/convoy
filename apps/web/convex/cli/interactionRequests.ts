import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { getAuthenticatedAccess,
  getAuthenticatedUser,
  getOptionalAuthenticatedAccess,
  getOptionalAuthenticatedUser, BRIDGE } from "../lib/access/auth";
import { hasProjectAccess, requireAuthorizedProject } from "../lib/access/permissions";
import { ProjectPermission } from "../../lib/authz/permissions";
import { ensure } from "../lib/shared/ensure";
import { errors } from "./errors";
import {
  cliInteractionKindValidator,
  cliInteractionStatusValidator,
} from "../lib/contracts/validators";
import { getAccessibleThread, getAccessibleThreadAccess, requireRunOwner, requireThreadOwnership, resolveCallerThread } from "./lib/permissions";
import { attributionTokenArgs, isThreadContextEnabled } from "../lib/access/threadContext";
import { openQuestionValidator } from "./lib/validators";
import { agentQuestionKey, isBlockingInteraction, isOptionSelection, parseAgentQuestions } from "./lib/waitingInput";
import { assertThreadClaimedBySession } from "./lib/claims";
import { getSessionById } from "./lib/cliSessionsRepo";
import { getThreadById, getThreadClaimLeaseExpiresAt, setThreadHasPendingInteraction } from "./threads/lib/cliThreadsRepo";
import { emitEvent } from "../lib/events";
import {
  getInteractionRequestByRequestId,
  insertInteractionRequest,
  isInteractionRequestReceivable,
  listInteractionRequestsBySessionAndStatus,
  listInteractionRequestsByThreadAndStatus,
  listLivePendingInteractionRequests,
  updateInteractionRequest,
} from "./lib/cliInteractionRequestsRepo";

const interactionRequestItemValidator = v.object({
  _id: v.id("cliInteractionRequests"),
  threadId: v.id("cliThreads"),
  messageId: v.id("cliMessages"),
  sessionId: v.id("cliSessions"),
  requestId: v.string(),
  kind: cliInteractionKindValidator,
  payloadJson: v.string(),
  status: cliInteractionStatusValidator,
  responseJson: v.optional(v.string()),
  answeredAt: v.optional(v.number()),
  cancelledReason: v.optional(v.string()),
  expiresAt: v.number(),
  createdAt: v.number(),
});

function toInteractionRequestItem(doc: Doc<"cliInteractionRequests">) {
  return {
    _id: doc._id,
    threadId: doc.threadId,
    messageId: doc.messageId,
    sessionId: doc.sessionId,
    requestId: doc.requestId,
    kind: doc.kind,
    payloadJson: doc.payloadJson,
    status: doc.status,
    responseJson: doc.responseJson,
    answeredAt: doc.answeredAt,
    cancelledReason: doc.cancelledReason,
    expiresAt: doc.expiresAt,
    createdAt: doc.createdAt,
  };
}

/** Cancel stale cards and return the blocking count for run wind-down. */
export async function cancelPendingInteractionRequestsForThread(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  reason: string,
  now: number
): Promise<number> {
  const pending = await listInteractionRequestsByThreadAndStatus(
    ctx,
    threadId,
    "pending"
  );
  await Promise.all(
    pending.map((request) =>
      updateInteractionRequest(
        ctx,
        request._id,
        { status: "cancelled", cancelledReason: reason },
        now
      )
    )
  );
  await setThreadHasPendingInteraction(ctx, threadId, false);
  return pending.filter(request => isBlockingInteraction(request.payloadJson)).length;
}

/** Clear the thread's pending-interaction flag once no pending requests remain. */
async function syncThreadPendingInteractionFlag(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">
): Promise<void> {
  const pending = await listInteractionRequestsByThreadAndStatus(
    ctx,
    threadId,
    "pending"
  );
  if (!pending.some(request => isBlockingInteraction(request.payloadJson))) {
    await setThreadHasPendingInteraction(ctx, threadId, false);
  }
}

/** Extend pending request expiry alongside a claim-lease renewal. */
export async function extendPendingInteractionRequestExpiry(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  expiresAt: number,
  now: number
): Promise<void> {
  const pending = await listInteractionRequestsByThreadAndStatus(
    ctx,
    threadId,
    "pending"
  );
  await Promise.all(
    pending.map((request) =>
      updateInteractionRequest(ctx, request._id, { expiresAt }, now)
    )
  );
}

/**
 * CLI: create (or refresh) a pending interaction request. Idempotent by
 * (threadId, requestId) — repeated calls update the payload/lease expiry.
 */
export const create = mutation({
  args: {
    threadId: v.id("cliThreads"),
    messageId: v.id("cliMessages"),
    sessionId: v.id("cliSessions"),
    requestId: v.string(),
    kind: cliInteractionKindValidator,
    payloadJson: v.string(),
    expiresAt: v.number(),
    apiKey: v.optional(v.string()),
  },
  returns: v.id("cliInteractionRequests"),
  handler: async (ctx, args) => {
    const { principal } = await getAuthenticatedAccess(ctx, args.apiKey, BRIDGE);

    const chat = await ensure(getThreadById(ctx, args.threadId)).notDeleted(
      errors.THREAD_NOT_FOUND
    );
    await requireRunOwner(ctx, principal, chat, args.sessionId);
    await assertThreadClaimedBySession(ctx, chat, args.sessionId);

    const now = Date.now();
    // Expiry is tied to the claim lease: never trust the CLI clock beyond it.
    const expiresAt = Math.min(
      args.expiresAt,
      (await getThreadClaimLeaseExpiresAt(ctx, chat)) ?? args.expiresAt
    );
    const existing = await getInteractionRequestByRequestId(
      ctx,
      args.threadId,
      args.requestId
    );

    if (existing) {
      // Refresh only while still pending; answered/cancelled rows are final.
      if (existing.status === "pending") {
        await updateInteractionRequest(ctx, existing._id, { expiresAt }, now);
        if (isBlockingInteraction(existing.payloadJson)) {
          await setThreadHasPendingInteraction(ctx, args.threadId, true);
        }
      }
      return existing._id;
    }

    const interactionRequestId = await insertInteractionRequest(ctx, {
      threadId: args.threadId,
      messageId: args.messageId,
      sessionId: args.sessionId,
      profileId: chat.profileId,
      requestId: args.requestId,
      kind: args.kind,
      payloadJson: args.payloadJson,
      status: "pending",
      expiresAt,
      createdAt: now,
      updatedAt: now,
    });
    if (isBlockingInteraction(args.payloadJson)) {
      await setThreadHasPendingInteraction(ctx, args.threadId, true);
      // Only blocking prompts put the run in the waiting-input bucket.
      await emitEvent(ctx, {
        type: "thread.waiting_input",
        projectId: chat.projectId,
        subject: { kind: "thread", id: args.threadId },
        payload: { messageId: args.messageId, interactionRequestId },
      });
    }
    return interactionRequestId;
  },
});

/** The one write that answers a request, for a person's card and another thread's agent alike. */
async function recordAnswer(
  ctx: MutationCtx,
  request: Doc<"cliInteractionRequests">,
  answer: { responseJson: string; answeredByThreadId?: Id<"cliThreads"> },
  now: number
): Promise<void> {
  await updateInteractionRequest(ctx, request._id, { status: "answered", answeredAt: now, ...answer }, now);
  await syncThreadPendingInteractionFlag(ctx, request.threadId);
}

/**
 * Web: answer a pending request. Only the thread owner may respond; only a
 * `pending` request transitions to `answered` (idempotent for repeat clicks).
 */
export const respond = mutation({
  args: {
    threadId: v.id("cliThreads"),
    requestId: v.string(),
    responseJson: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const chat = await ensure(getThreadById(ctx, args.threadId)).notDeleted(
      errors.THREAD_NOT_FOUND
    );
    ensure(chat.userId).eq(user._id, errors.NOT_AUTHORIZED);
    await requireAuthorizedProject(
      ctx,
      user._id,
      chat.projectId,
      ProjectPermission.CLI_THREAD
    );

    const request = await ensure(
      getInteractionRequestByRequestId(ctx, args.threadId, args.requestId)
    ).notNull(errors.INTERACTION_REQUEST_NOT_FOUND);

    const now = Date.now();
    if (request.status === "answered") {
      // Idempotent: a second click on an already-answered card is a no-op.
      return null;
    }
    ensure(request.status).eq("pending", errors.INTERACTION_REQUEST_NOT_PENDING);
    ensure(request.expiresAt > now).isTrue(errors.INTERACTION_REQUEST_EXPIRED);

    await recordAnswer(ctx, request, { responseJson: args.responseJson }, now);
    return null;
  },
});

/**
 * Another thread's agent answers one open question (docs/specs/thread-subscriptions.md#answering). The answering
 * thread comes from the signed context, never an argument. `answers` holds one text per question, in order.
 */
export const answer = mutation({
  args: {
    threadId: v.id("cliThreads"),
    requestId: v.string(),
    answers: v.array(v.string()),
    ...attributionTokenArgs,
    apiKey: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const thread = await requireThreadOwnership(ctx, principal, args.threadId);
    await requireAuthorizedProject(ctx, principal, thread.projectId, ProjectPermission.CLI_THREAD);
    ensure(isThreadContextEnabled()).isTrue(errors.ANSWER_CONTEXT_DISABLED);
    const caller = await ensure(resolveCallerThread(ctx, principal, args.attributionToken)).notDeleted(errors.ANSWER_NEEDS_THREAD_CONTEXT);
    ensure(caller.userId).eq(thread.userId, errors.ANSWER_NEEDS_THREAD_CONTEXT);
    ensure(caller._id).notEq(thread._id, errors.ANSWER_OWN_QUESTION);

    const request = await ensure(getInteractionRequestByRequestId(ctx, thread._id, args.requestId)).notNull(errors.INTERACTION_REQUEST_NOT_FOUND);
    const questions = await ensure(parseAgentQuestions(request)).notNull(errors.ANSWER_NEEDS_PERSON);
    const now = Date.now();
    ensure(request.status === "pending" && request.expiresAt > now).isTrue(errors.QUESTION_CLOSED);
    ensure(await isInteractionRequestReceivable(ctx, request)).isTrue(errors.QUESTION_OFFLINE);

    ensure(args.answers.length).eq(questions.length, errors.ANSWER_COUNT_MISMATCH);
    questions.forEach((question, index) => {
      ensure(args.answers[index].trim() !== "").isTrue(errors.ANSWER_BLANK);
      const takesAnyText = question.allowsOther || question.options.length === 0;
      ensure(takesAnyText || isOptionSelection(question, args.answers[index])).isTrue(errors.ANSWER_NOT_AN_OPTION);
    });
    // The question card's response shape. Never trimmed: runtimes match labels exactly, spaces included.
    const responseJson = JSON.stringify({ answers: Object.fromEntries(questions.map((question, index) => [agentQuestionKey(question), args.answers[index]])) });
    await recordAnswer(ctx, request, { responseJson, answeredByThreadId: caller._id }, now);
    return null;
  },
});

/**
 * CLI: cancel a pending request (run ended, provider cancelled it, abort).
 * Idempotent; answered rows stay answered.
 */
export const cancel = mutation({
  args: {
    threadId: v.id("cliThreads"),
    sessionId: v.id("cliSessions"),
    requestId: v.string(),
    reason: v.optional(v.string()),
    apiKey: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { principal } = await getAuthenticatedAccess(ctx, args.apiKey, BRIDGE);

    const chat = await ensure(getThreadById(ctx, args.threadId)).notNull(errors.THREAD_NOT_FOUND);
    await requireRunOwner(ctx, principal, chat, args.sessionId);
    const request = await getInteractionRequestByRequestId(
      ctx,
      args.threadId,
      args.requestId
    );
    if (!request || request.status !== "pending") {
      return null;
    }
    ensure(request.sessionId).eq(args.sessionId, errors.NOT_AUTHORIZED);

    await updateInteractionRequest(
      ctx,
      request._id,
      { status: "cancelled", cancelledReason: args.reason ?? "cancelled" },
      Date.now()
    );
    await syncThreadPendingInteractionFlag(ctx, args.threadId);

    return null;
  },
});

/** The thread's pending requests an answer would still reach; lease-expired rows are dead even if no lifecycle hook ran yet. */
async function listAnswerableRequests(ctx: QueryCtx, threadId: Id<"cliThreads">): Promise<Doc<"cliInteractionRequests">[]> {
  const pending = await listLivePendingInteractionRequests(ctx, threadId, Date.now());
  // One read per session, usually exactly one.
  const onePerSession = [...new Map(pending.map((request) => [request.sessionId, request])).values()];
  const receivable = await Promise.all(onePerSession.map((request) => isInteractionRequestReceivable(ctx, request)));
  const liveSessionIds = new Set(onePerSession.filter((_, index) => receivable[index]).map((request) => request.sessionId));
  return pending.filter((request) => liveSessionIds.has(request.sessionId));
}

/** The open questions another thread's agent can answer, for `convoy threads get` and MCP `get_thread`. The owner's threads only. */
export const listOpenQuestions = query({
  args: { threadId: v.id("cliThreads"), apiKey: v.optional(v.string()) },
  returns: v.array(openQuestionValidator),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    const thread = auth && (await getAccessibleThread(ctx, auth.principal, args.threadId));
    if (!thread || !(await hasProjectAccess(ctx, auth.principal, thread.projectId, ProjectPermission.CLI_THREAD))) return [];
    return (await listAnswerableRequests(ctx, thread._id)).flatMap((request) => {
      // The run doesn't wait on a nonblocking one, so it is not listed.
      const questions = isBlockingInteraction(request.payloadJson) ? parseAgentQuestions(request) : null;
      return questions ? [{ requestId: request.requestId, askedAt: request.createdAt, questions }] : [];
    });
  },
});

/** Web: pending interaction requests for a thread (reactive card source). */
export const listPendingByThread = query({
  args: {
    threadId: v.id("cliThreads"),
  },
  returns: v.array(interactionRequestItemValidator),
  handler: async (ctx, args) => {
    const user = await getOptionalAuthenticatedUser(ctx);
    if (!user) {
      return [];
    }

    const chat = await getAccessibleThreadAccess(ctx, user._id, args.threadId);
    if (!chat) {
      return [];
    }
    const hasAccess = await hasProjectAccess(
      ctx,
      user._id,
      chat.projectId,
      ProjectPermission.CLI_THREAD
    );
    if (!hasAccess) {
      return [];
    }

    return (await listAnswerableRequests(ctx, args.threadId)).map(toInteractionRequestItem);
  },
});

/**
 * CLI: answered requests for this session. The CLI holds one standing
 * subscription and resolves parked provider callbacks by `requestId`
 * (deduping re-fires client-side).
 */
export const listAnsweredBySession = query({
  args: {
    sessionId: v.id("cliSessions"),
    apiKey: v.optional(v.string()),
  },
  returns: v.array(interactionRequestItemValidator),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey, BRIDGE);
    if (!auth) {
      return [];
    }

    // A stale subscription from a replaced/disconnected CLI process may
    // outlive its session row — that is ownership semantics, not an error.
    const session = await getSessionById(ctx, args.sessionId);
    const teamWorker = auth.principal.teamWorker;
    if (!session || (session.userId && session.userId !== auth.user._id) || (teamWorker && session.apiKeyId !== teamWorker.apiKeyId)) {
      return [];
    }

    const answered = await listInteractionRequestsBySessionAndStatus(
      ctx,
      session._id,
      "answered"
    );
    return answered.map(toInteractionRequestItem);
  },
});
