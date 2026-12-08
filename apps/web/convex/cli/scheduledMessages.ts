import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx } from "../_generated/server";
import { getAuthenticatedAccess, getOptionalAuthenticatedAccess } from "../lib/access/auth";
import { hasProjectAccess, requireAuthorizedProject } from "../lib/access/permissions";
import {
  cliMessageThreadSenderValidator,
  cliRunFailureValidator,
  cliScheduledMessageSenderValidator,
  type CliRunFailure,
} from "../lib/contracts/validators";
import { ensure } from "../lib/shared/ensure";
import { getPreferencesByUser } from "../users/lib/userPreferencesRepo";
import { ProjectPermission } from "../../lib/authz/permissions";
import { errors } from "./errors";
import {
  API_ERROR_CONTINUATION_DELAYS_MS,
  API_ERROR_CONTINUATION_WINDOW_MS,
  CONTINUATION_CONTENT,
  MAX_PENDING_SCHEDULED_MESSAGES,
  MAX_SCHEDULED_MESSAGE_CONTENT_LENGTH,
  MAX_SCHEDULE_HORIZON_MS,
  MAX_USAGE_LIMIT_CONTINUATIONS,
  MIN_SELF_SCHEDULE_DELAY_MS,
  USAGE_LIMIT_CONTINUATION_AFTER_RESET_MS,
  USAGE_LIMIT_CONTINUATION_FALLBACK_DELAY_MS,
  USAGE_LIMIT_CONTINUATION_WINDOW_MS,
} from "./lib/constants";
import {
  deleteScheduledMessage,
  getScheduledMessageById,
  insertScheduledMessage,
  listPendingScheduledMessages,
  listContinuationsSince,
  updateScheduledMessage,
} from "./lib/cliScheduledMessagesRepo";
import { getThreadById } from "./threads/lib/cliThreadsRepo";
import { getAccessibleThreadAccess, requireThreadOwnership, requireThreadSender } from "./lib/permissions";
import { isContainerThread } from "./lib/watchStatus";

const scheduledMessageValidator = v.object({
  _id: v.id("cliScheduledMessages"),
  content: v.string(),
  sendAt: v.number(),
  sentBy: v.optional(cliScheduledMessageSenderValidator),
  createdAt: v.number(),
});

/**
 * Queue a user message for `sendAt` (docs/specs/scheduled-thread-messages.md). Owner-only,
 * like `send`; unlike `send`, `sentBy` may name the target itself, at least 5 minutes ahead.
 */
export const schedule = mutation({
  args: {
    threadId: v.id("cliThreads"),
    content: v.string(),
    sendAt: v.number(),
    sentBy: v.optional(cliMessageThreadSenderValidator),
    apiKey: v.optional(v.string()),
  },
  returns: v.id("cliScheduledMessages"),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const thread = await requireThreadOwnership(ctx, user._id, args.threadId);
    await requireAuthorizedProject(ctx, principal, thread.projectId, ProjectPermission.CLI_THREAD);
    ensure(isContainerThread(thread)).isFalse(errors.MESSAGE_TO_CONTAINER);
    // The fire path skips `send`'s lane hold, so a lane thread would run outside its workflow.
    ensure(thread.workflowRunId === undefined).isTrue(errors.SCHEDULED_MESSAGE_TO_WORKFLOW);
    if (args.sentBy) {
      await requireThreadSender(ctx, user._id, thread, args.sentBy.threadId);
    }
    const content = args.content.trim();
    ensure(content.length).gte(1, errors.MESSAGE_CONTENT_REQUIRED);
    ensure(content.length <= MAX_SCHEDULED_MESSAGE_CONTENT_LENGTH).isTrue(errors.scheduledMessageTooLong(MAX_SCHEDULED_MESSAGE_CONTENT_LENGTH));
    const now = Date.now();
    ensure(args.sendAt > now).isTrue(errors.SCHEDULED_MESSAGE_SEND_AT_PAST);
    ensure(args.sendAt <= now + MAX_SCHEDULE_HORIZON_MS).isTrue(errors.SCHEDULED_MESSAGE_TOO_FAR);
    if (args.sentBy?.threadId === thread._id) {
      ensure(args.sendAt >= now + MIN_SELF_SCHEDULE_DELAY_MS).isTrue(errors.selfScheduleTooSoon(MIN_SELF_SCHEDULE_DELAY_MS / 60_000));
    }
    const pending = await listPendingScheduledMessages(ctx, thread._id, MAX_PENDING_SCHEDULED_MESSAGES);
    ensure(pending.length < MAX_PENDING_SCHEDULED_MESSAGES).isTrue(errors.tooManyScheduledMessages(MAX_PENDING_SCHEDULED_MESSAGES));

    return await insertAndArm(ctx, { threadId: thread._id, content, sendAt: args.sendAt, sentBy: args.sentBy }, now);
  },
});

type ContinuationPolicy = {
  preference: "continueAfterUsageLimit" | "continueAfterApiError";
  /** Continuations per `windowMs`, fired or pending. */
  max: number;
  windowMs: number;
  sendAt: (now: number, attempt: number, resetsAt: number | undefined) => number;
};

const CONTINUATION_POLICIES = {
  usageLimit: {
    preference: "continueAfterUsageLimit",
    max: MAX_USAGE_LIMIT_CONTINUATIONS,
    windowMs: USAGE_LIMIT_CONTINUATION_WINDOW_MS,
    sendAt: (now, _attempt, resetsAt) =>
      resetsAt === undefined || !Number.isFinite(resetsAt) || resetsAt > now + MAX_SCHEDULE_HORIZON_MS
        ? now + USAGE_LIMIT_CONTINUATION_FALLBACK_DELAY_MS
        : Math.max(resetsAt, now) + USAGE_LIMIT_CONTINUATION_AFTER_RESET_MS,
  },
  apiError: {
    preference: "continueAfterApiError",
    max: API_ERROR_CONTINUATION_DELAYS_MS.length,
    windowMs: API_ERROR_CONTINUATION_WINDOW_MS,
    sendAt: (now, attempt) => now + API_ERROR_CONTINUATION_DELAYS_MS[attempt]!,
  },
} satisfies Record<CliRunFailure["reason"], ContinuationPolicy>;

/**
 * From `fail` when the CLI named why the run failed: queue "Continue where you stopped." if the
 * owner opted in, none of that kind is pending, and the thread is under the kind's cap.
 */
export const scheduleContinuation = internalMutation({
  args: { threadId: v.id("cliThreads"), failure: cliRunFailureValidator },
  returns: v.null(),
  handler: async (ctx, { threadId, failure }) => {
    const policy = CONTINUATION_POLICIES[failure.reason];
    const thread = await getThreadById(ctx, threadId);
    // A lane thread would run outside its workflow, as in `schedule`.
    if (!thread || thread.isDeleted || isContainerThread(thread) || thread.workflowRunId !== undefined) return null;
    if ((await getPreferencesByUser(ctx, thread.userId))?.[policy.preference] !== true) return null;
    const pending = await listPendingScheduledMessages(ctx, thread._id, MAX_PENDING_SCHEDULED_MESSAGES);
    if (pending.length >= MAX_PENDING_SCHEDULED_MESSAGES || pending.some((row) => row.sentBy?.kind === failure.reason)) return null;
    const now = Date.now();
    const recent = await listContinuationsSince(ctx, thread._id, failure.reason, now - policy.windowMs, policy.max);
    if (recent.length >= policy.max) return null;

    const sendAt = policy.sendAt(now, recent.length, failure.resetsAt);
    await insertAndArm(ctx, { threadId: thread._id, content: CONTINUATION_CONTENT, sendAt, sentBy: { kind: failure.reason } }, now);
    return null;
  },
});

/**
 * The scheduler's entry. A thread that can no longer receive drops the row unsent, and so does
 * an automatic continuation on a thread that is no longer failed: the user already resumed it.
 */
export const fire = internalMutation({
  args: { scheduledMessageId: v.id("cliScheduledMessages") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await getScheduledMessageById(ctx, args.scheduledMessageId);
    if (!row || row.sentAt !== undefined) return null;
    if (row.sentBy !== undefined && row.sentBy.kind !== "thread" && (await getThreadById(ctx, row.threadId))?.status !== "failed") {
      await deleteScheduledMessage(ctx, row._id);
      return null;
    }
    await deliver(ctx, row);
    return null;
  },
});

/** Send it now and cancel its job. */
export const sendNow = mutation({
  args: { scheduledMessageId: v.id("cliScheduledMessages"), apiKey: v.optional(v.string()) },
  returns: v.id("cliMessages"),
  handler: async (ctx, args) => {
    const row = await requirePendingOwnedRow(ctx, args.scheduledMessageId, args.apiKey);
    await cancelJob(ctx, row);
    // Throwing rolls the cancel back, so the row stays and the job cleans it up at send time.
    return await ensure(deliver(ctx, row)).notNull(errors.SCHEDULED_MESSAGE_UNDELIVERABLE);
  },
});

/** Delete it unsent and cancel its job. */
export const remove = mutation({
  args: { scheduledMessageId: v.id("cliScheduledMessages"), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await requirePendingOwnedRow(ctx, args.scheduledMessageId, args.apiKey);
    await cancelJob(ctx, row);
    await deleteScheduledMessage(ctx, row._id);
    return null;
  },
});

/** A thread's unsent scheduled messages, soonest first. Empty for anyone but its owner. */
export const listPending = query({
  args: { threadId: v.id("cliThreads"), apiKey: v.optional(v.string()) },
  returns: v.array(scheduledMessageValidator),
  handler: async (ctx, args) => {
    const access = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    const thread = access ? await getAccessibleThreadAccess(ctx, access.user._id, args.threadId) : null;
    if (!access || !thread || !(await hasProjectAccess(ctx, access.principal, thread.projectId, ProjectPermission.CLI_THREAD))) {
      return [];
    }
    const rows = await listPendingScheduledMessages(ctx, thread._id, MAX_PENDING_SCHEDULED_MESSAGES);
    return rows.map(({ _id, content, sendAt, sentBy, createdAt }) => ({ _id, content, sendAt, sentBy, createdAt }));
  },
});

async function requirePendingOwnedRow(
  ctx: MutationCtx,
  scheduledMessageId: Id<"cliScheduledMessages">,
  apiKey: string | undefined
): Promise<Doc<"cliScheduledMessages">> {
  const { user, principal } = await getAuthenticatedAccess(ctx, apiKey);
  const row = await ensure(getScheduledMessageById(ctx, scheduledMessageId)).notNull(errors.SCHEDULED_MESSAGE_NOT_FOUND);
  ensure(row.sentAt === undefined).isTrue(errors.SCHEDULED_MESSAGE_NOT_FOUND);
  const thread = await requireThreadOwnership(ctx, user._id, row.threadId);
  await requireAuthorizedProject(ctx, principal, thread.projectId, ProjectPermission.CLI_THREAD);
  return row;
}

async function insertAndArm(
  ctx: MutationCtx,
  props: Pick<Doc<"cliScheduledMessages">, "threadId" | "content" | "sendAt" | "sentBy">,
  now: number
): Promise<Id<"cliScheduledMessages">> {
  const scheduledMessageId = await insertScheduledMessage(ctx, props, now);
  const scheduledFunctionId = await ctx.scheduler.runAt(props.sendAt, internal.cli.scheduledMessages.fire, { scheduledMessageId });
  await updateScheduledMessage(ctx, scheduledMessageId, { scheduledFunctionId });
  return scheduledMessageId;
}

async function cancelJob(ctx: MutationCtx, row: Doc<"cliScheduledMessages">): Promise<void> {
  if (row.scheduledFunctionId) {
    await ctx.scheduler.cancel(row.scheduledFunctionId);
  }
}

/** Queue it as a normal user message and stamp `sentAt`; delete it when the thread can't receive. */
async function deliver(ctx: MutationCtx, row: Doc<"cliScheduledMessages">): Promise<Id<"cliMessages"> | null> {
  const messageId: Id<"cliMessages"> | null = await ctx.runMutation(internal.cli.messages.sendForScheduledMessage, {
    threadId: row.threadId,
    content: row.content,
    sentBy: row.sentBy,
  });
  if (messageId === null) {
    await deleteScheduledMessage(ctx, row._id);
  } else {
    await updateScheduledMessage(ctx, row._id, { sentAt: Date.now(), scheduledFunctionId: undefined });
  }
  return messageId;
}
