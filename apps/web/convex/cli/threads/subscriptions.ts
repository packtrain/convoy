import { v } from "convex/values";
import { internalMutation, mutation, type MutationCtx } from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { attributionTokenArgs } from "../../lib/access/threadContext";
import { ensure } from "../../lib/shared/ensure";
import { clampChars } from "../../lib/shared/strings";
import type { DispatchedEvent, EventHandler } from "../../lib/eventRegistry";
import { getAuthenticatedAccess } from "../../lib/access/auth";
import { requireAuthorizedProject } from "../../lib/access/permissions";
import { ProjectPermission } from "../../../lib/authz/permissions";
import { threadSubscriptionEventValidator, type ThreadSubscriber, type ThreadSubscriptionEvent } from "../../lib/contracts/validators";
import { errors } from "../errors";
import { getInteractionRequestById, isInteractionRequestReceivable, listLivePendingInteractionRequests, updateInteractionRequest } from "../lib/cliInteractionRequestsRepo";
import { requireThreadOwnership, resolveCallerThread } from "../lib/permissions";
import { toReplyFiles, type AgentQuestion } from "../lib/validators";
import { isBlockingInteraction, parseAgentQuestions } from "../lib/waitingInput";
import { getMessageById } from "../lib/cliMessagesRepo";
import { getContinuesAt } from "../lib/cliScheduledMessagesRepo";
import { AGENT_TEXT_CHARS, AGENT_TEXT_CHUNK_SCAN, composeAgentMessageText } from "../lib/messages/agentText";
import { getThreadById, MAX_SUBSCRIPTION_FAILURES, setThreadSubscribers } from "./lib/cliThreadsRepo";
import { resolveSubscriber } from "./lib/lifecycle";

type SubscribedEventType = "thread.completed" | "thread.failed" | "thread.waiting_input";
type LifecycleEvent = DispatchedEvent<SubscribedEventType>;

function toSubscriptionEvent(event: LifecycleEvent): ThreadSubscriptionEvent {
  if (event.type === "thread.completed") return "finished";
  if (event.type === "thread.waiting_input") return "question";
  return event.payload.stopped ? "stopped" : "failed";
}

/**
 * Where an event falls in the entry's span. Outside it nothing is sent: before `startsAt`, or after the frozen cutoff
 * (`recordSubscriptionOutcome`), where only the fifth failure itself carries the ending. `emittedAt` is missing on a
 * late subscription's open question and on jobs from before the field existed.
 */
function placeInSpan(entry: ThreadSubscriber, emittedAt: number | undefined): "inside" | "ending" | "outside" {
  if (entry.startsAt !== undefined && emittedAt !== undefined && emittedAt < entry.startsAt) return "outside";
  if (entry.endsAt === undefined) return "inside";
  if (emittedAt === entry.endsAt) return "ending";
  return emittedAt !== undefined && emittedAt < entry.endsAt ? "inside" : "outside";
}

/**
 * Bus handler (docs/specs/thread-subscriptions.md): one scheduled `deliver` per
 * subscriber that wants the event. A thread with no subscribers costs one read.
 */
export const threadSubscriptionsFanout: EventHandler<SubscribedEventType> = {
  name: "threadSubscriptions",
  async handle(ctx, event) {
    const interactionRequestId = event.type === "thread.waiting_input" ? event.payload.interactionRequestId : undefined;
    // A run that ended awaiting input holds no request, so there is nothing to answer.
    if (event.type === "thread.waiting_input" && !interactionRequestId) return;
    const child = await getThreadById(ctx, event.subject.id);
    if (!child || child.isDeleted || !child.subscribers) return;
    const kind = toSubscriptionEvent(event);
    const stoppedByThreadId = event.type === "thread.failed" ? event.payload.stoppedByThreadId : undefined;
    for (const subscriber of child.subscribers) {
      const position = placeInSpan(subscriber, event.emittedAt);
      // The fifth failure is sent even when failures weren't picked: it ends the subscription.
      if (position === "outside" || (position === "inside" && !subscriber.events.includes(kind))) continue;
      // The subscriber stopped it itself, so it already knows.
      if (kind === "stopped" && stoppedByThreadId === subscriber.threadId) continue;
      await ctx.scheduler.runAfter(0, internal.cli.threads.subscriptions.deliver, {
        threadId: child._id,
        subscriberThreadId: subscriber.threadId,
        event: kind,
        ...(event.emittedAt !== undefined ? { emittedAt: event.emittedAt } : {}),
        ...(event.payload.messageId ? { messageId: event.payload.messageId } : {}),
        ...(interactionRequestId ? { interactionRequestId } : {}),
        ...(stoppedByThreadId ? { stoppedByThreadId } : {}),
        ...(event.type === "thread.failed" && event.payload.stoppedByUser ? { stoppedByUser: true } : {}),
      });
    }
  },
};

/**
 * One event for one subscriber. A scheduled mutation runs once and Convex retries its
 * transient errors, so the message and the entry's removal commit together, at most once.
 */
export const deliver = internalMutation({
  args: {
    threadId: v.id("cliThreads"),
    subscriberThreadId: v.id("cliThreads"),
    event: threadSubscriptionEventValidator,
    emittedAt: v.optional(v.number()),
    messageId: v.optional(v.id("cliMessages")),
    interactionRequestId: v.optional(v.id("cliInteractionRequests")),
    stoppedByThreadId: v.optional(v.id("cliThreads")),
    stoppedByUser: v.optional(v.literal(true)),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const child = await getThreadById(ctx, args.threadId);
    const entries = child && !child.isDeleted ? (child.subscribers ?? []) : [];
    const entry = entries.find((row) => row.threadId === args.subscriberThreadId);
    // Unsubscribed, or the child is gone.
    if (!child || !entry) return null;
    const others = entries.filter((row) => row !== entry);

    const subscriber = await getThreadById(ctx, args.subscriberThreadId);
    if (!subscriber || subscriber.isDeleted) {
      await setThreadSubscribers(ctx, child._id, others);
      return null;
    }

    // Re-read: the fifth failure may have frozen the cutoff since the handler ran.
    const position = placeInSpan(entry, args.emittedAt);
    const ends = position === "ending";
    if (position === "outside" || (!ends && !entry.events.includes(args.event))) return null;
    const question = args.event === "question" ? await getDeliverableQuestion(ctx, args.interactionRequestId, subscriber._id) : null;
    if (args.event === "question" && !question) return null;
    const content = question ? describeQuestion(child, question) : await describeEvent(ctx, child, args, ends);
    const sent = await ctx.runMutation(internal.cli.messages.sendForThreadSubscription, {
      threadId: subscriber._id,
      childThreadId: child._id,
      content,
    });
    if (sent !== null && question) {
      const { request } = question;
      await updateInteractionRequest(ctx, request._id, { sentToThreadIds: [...(request.sentToThreadIds ?? []), subscriber._id] }, Date.now());
    }
    // The owner lost the project or the subscriber can't run, as for a Pull request watch.
    if (sent === null || ends) await setThreadSubscribers(ctx, child._id, others);
    return null;
  },
});

/**
 * Subscribe the caller's thread to one it started, now or again (docs/specs/thread-subscriptions.md#subscribing-later).
 * `events` replaces the entry's list. A question already open is sent right away, once per subscriber.
 */
export const subscribe = mutation({
  args: { threadId: v.id("cliThreads"), events: v.array(threadSubscriptionEventValidator), ...attributionTokenArgs, apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const thread = await requireThreadOwnership(ctx, principal, args.threadId);
    await requireAuthorizedProject(ctx, principal, thread.projectId, ProjectPermission.CLI_THREAD);
    const caller = await resolveCallerThread(ctx, principal, args.attributionToken);
    const entry = await resolveSubscriber(user._id, thread.projectId, { events: args.events, caller });
    ensure(thread.createdByThreadId === entry.threadId).isTrue(errors.SUBSCRIBE_NOT_CREATOR);
    await setThreadSubscribers(ctx, thread._id, [...(thread.subscribers ?? []).filter((row) => row.threadId !== entry.threadId), { ...entry, startsAt: Date.now() }]);
    if (!entry.events.includes("question")) return null;
    for (const request of await listLivePendingInteractionRequests(ctx, thread._id, Date.now())) {
      if (!isBlockingInteraction(request.payloadJson)) continue;
      await ctx.scheduler.runAfter(0, internal.cli.threads.subscriptions.deliver, {
        threadId: thread._id,
        subscriberThreadId: entry.threadId,
        event: "question",
        interactionRequestId: request._id,
      });
    }
    return null;
  },
});

/**
 * Stop the subscriptions on `threadId`, the subscribed-to thread: only `subscriberThreadId`'s when given
 * (the badge names its own thread), else all. True when one was removed.
 */
export const unsubscribe = mutation({
  args: { threadId: v.id("cliThreads"), subscriberThreadId: v.optional(v.id("cliThreads")), apiKey: v.optional(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const thread = await requireThreadOwnership(ctx, user._id, args.threadId);
    await requireAuthorizedProject(ctx, principal, thread.projectId, ProjectPermission.CLI_THREAD);
    const entries = thread.subscribers ?? [];
    const kept = args.subscriberThreadId ? entries.filter((row) => row.threadId !== args.subscriberThreadId) : [];
    if (kept.length === entries.length) return false;
    await setThreadSubscribers(ctx, thread._id, kept);
    return true;
  },
});

function threadName(thread: Doc<"cliThreads">): string {
  return `Thread ${JSON.stringify(thread.title)} (${thread._id})`;
}

type DeliverableQuestion = { request: Doc<"cliInteractionRequests">; questions: AgentQuestion[] };

/** The request, if it is still open, its CLI is online, an agent may answer it, and this subscriber hasn't been sent it. */
async function getDeliverableQuestion(
  ctx: MutationCtx,
  requestId: Id<"cliInteractionRequests"> | undefined,
  subscriberThreadId: Id<"cliThreads">
): Promise<DeliverableQuestion | null> {
  const request = requestId ? await getInteractionRequestById(ctx, requestId) : null;
  if (!request || request.status !== "pending" || request.expiresAt <= Date.now()) return null;
  if (request.sentToThreadIds?.includes(subscriberThreadId)) return null;
  const questions = parseAgentQuestions(request);
  return questions && (await isInteractionRequestReceivable(ctx, request)) ? { request, questions } : null;
}

/** One POSIX shell argument: a provider's request ID can hold anything. */
function shellQuote(value: string): string {
  return /^[\w.-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

function describeQuestion(child: Doc<"cliThreads">, { request, questions }: DeliverableQuestion): string {
  const text = questions
    .map((question, index) => {
      const choice = question.options.length === 0 ? "" : question.multiSelect ? " (pick one or more)" : question.allowsOther ? " (pick one, or write your own)" : " (pick one)";
      const options = question.options.map((option) => `- ${option.label}${option.description ? `: ${option.description}` : ""}`);
      return [`${questions.length > 1 ? `${index + 1}. ` : ""}${question.header ? `[${question.header}] ` : ""}${question.question}${choice}`, ...options].join("\n");
    })
    .join("\n\n");
  const shown = clampChars(text, AGENT_TEXT_CHARS);
  const answers = questions.map((_, index) => `--answer "<answer${questions.length > 1 ? ` ${index + 1}` : ""}>"`).join(" ");
  return [
    `${threadName(child)} asked a question and waits for the answer.`,
    shown,
    ...(shown.length < text.length ? [`The question was cut. \`convoy threads get ${child._id}\` prints all of it.`] : []),
    "Leave this question to the user, who can answer it in that thread. Answer it only if the user asked you to answer on their behalf:",
    `\`convoy threads answer ${child._id} --request ${shellQuote(request.requestId)} ${answers}\``,
    unsubscribeHint(child),
  ].join("\n\n");
}

function unsubscribeHint(child: Doc<"cliThreads">): string {
  return `Convoy sends this because this thread subscribed to that thread's status changes. To stop, run \`convoy threads unsubscribe ${child._id}\`.`;
}

/** The message text: facts about the run, its last reply, and how to stop these messages. */
async function describeEvent(
  ctx: MutationCtx,
  child: Doc<"cliThreads">,
  args: { event: ThreadSubscriptionEvent; messageId?: Id<"cliMessages">; stoppedByThreadId?: Id<"cliThreads">; stoppedByUser?: true },
  ends: boolean
): Promise<string> {
  const name = threadName(child);
  const message = args.messageId ? await getMessageById(ctx, args.messageId) : null;
  const run = message && message.threadId === child._id ? message : null;
  const parts: string[] = [];
  const continuesAt = args.event === "failed" ? await getContinuesAt(ctx, child) : undefined;

  if (args.event === "stopped") {
    parts.push(`${name} was stopped${await describeStopper(ctx, child, args)}.`);
  } else if (args.messageId && !run) {
    // A retry deletes the failed run before this delivery reads it.
    parts.push(`${name} ${args.event}. Its run was retried before Convoy read it, so its error and reply are gone.`);
  } else {
    const error = args.event === "failed" && run?.errorMessage ? `: ${run.errorMessage}` : "";
    parts.push(`${name} ${args.event}${error}.`);
    if (continuesAt !== undefined) parts.push(`It continues by itself at ${new Date(continuesAt).toISOString()}. Don't start a replacement.`);
    const reply = run ? await composeAgentMessageText(ctx, run, AGENT_TEXT_CHUNK_SCAN) : null;
    if (reply?.text) parts.push(`Its last reply:\n\n${reply.text}`);
    if (reply?.truncated) parts.push("Its last reply was cut. Open the thread in Convoy to read the whole run.");
    const files = run ? toReplyFiles(run) : [];
    if (files.length > 0) {
      parts.push(`Its reply has files. To show one in your own reply, add \`--reuse <reference>\` to your \`convoy threads attach\` command:\n\n${files.map((file) => `- ${file.fileName}: ${file.ref}`).join("\n")}`);
    }
  }

  parts.push(
    ends
      ? `It failed ${MAX_SUBSCRIPTION_FAILURES} times in a row, so Convoy ended this thread's subscription to it.${continuesAt === undefined ? "" : ` To hear how it ends, subscribe again with \`convoy threads subscribe ${child._id}\`.`}`
      : unsubscribeHint(child)
  );
  return parts.join("\n\n");
}

async function describeStopper(
  ctx: MutationCtx,
  child: Doc<"cliThreads">,
  args: { stoppedByThreadId?: Id<"cliThreads">; stoppedByUser?: true }
): Promise<string> {
  if (args.stoppedByThreadId === child._id) return " by its own agent";
  const stopper = args.stoppedByThreadId ? await getThreadById(ctx, args.stoppedByThreadId) : null;
  if (stopper && !stopper.isDeleted) return ` by thread ${JSON.stringify(stopper.title)} (${stopper._id})`;
  return args.stoppedByUser ? " by the user" : "";
}
