import { v } from "convex/values";
import { internalMutation, mutation, type MutationCtx } from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import type { DispatchedEvent, EventHandler } from "../../lib/eventRegistry";
import { getAuthenticatedAccess } from "../../lib/access/auth";
import { requireAuthorizedProject } from "../../lib/access/permissions";
import { ProjectPermission } from "../../../lib/authz/permissions";
import { threadSubscriptionEventValidator, type ThreadSubscriber, type ThreadSubscriptionEvent } from "../../lib/contracts/validators";
import { requireThreadOwnership } from "../lib/permissions";
import { getMessageById } from "../lib/cliMessagesRepo";
import { AGENT_TEXT_CHUNK_SCAN, composeAgentMessageText } from "../lib/messages/agentText";
import { getThreadById, MAX_SUBSCRIPTION_FAILURES, setThreadSubscribers } from "./lib/cliThreadsRepo";

type LifecycleEvent = DispatchedEvent<"thread.completed" | "thread.failed">;

function toSubscriptionEvent(event: LifecycleEvent): ThreadSubscriptionEvent {
  if (event.type === "thread.completed") return "finished";
  return event.payload.stopped ? "stopped" : "failed";
}

/**
 * Where an event falls against the entry's frozen cutoff (`recordSubscriptionOutcome`): after it nothing is sent,
 * and only the fifth failure itself carries the ending. `emittedAt` is missing only on jobs from before it existed.
 */
function cutoff(entry: ThreadSubscriber, emittedAt: number | undefined): "before" | "ending" | "after" {
  if (entry.endsAt === undefined) return "before";
  if (emittedAt === entry.endsAt) return "ending";
  return emittedAt !== undefined && emittedAt < entry.endsAt ? "before" : "after";
}

/**
 * Bus handler (docs/specs/thread-subscriptions.md): one scheduled `deliver` per
 * subscriber that wants the event. A thread with no subscribers costs one read.
 */
export const threadSubscriptionsFanout: EventHandler<"thread.completed" | "thread.failed"> = {
  name: "threadSubscriptions",
  async handle(ctx, event) {
    const child = await getThreadById(ctx, event.subject.id);
    if (!child || child.isDeleted || !child.subscribers) return;
    const kind = toSubscriptionEvent(event);
    const stoppedByThreadId = event.type === "thread.failed" ? event.payload.stoppedByThreadId : undefined;
    for (const subscriber of child.subscribers) {
      const position = cutoff(subscriber, event.emittedAt);
      // The fifth failure is sent even when failures weren't picked: it ends the subscription.
      if (position === "after" || (position === "before" && !subscriber.events.includes(kind))) continue;
      // The subscriber stopped it itself, so it already knows.
      if (kind === "stopped" && stoppedByThreadId === subscriber.threadId) continue;
      await ctx.scheduler.runAfter(0, internal.cli.threads.subscriptions.deliver, {
        threadId: child._id,
        subscriberThreadId: subscriber.threadId,
        event: kind,
        ...(event.emittedAt !== undefined ? { emittedAt: event.emittedAt } : {}),
        ...(event.payload.messageId ? { messageId: event.payload.messageId } : {}),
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
    const position = cutoff(entry, args.emittedAt);
    const ends = position === "ending";
    if (position === "after" || (!ends && !entry.events.includes(args.event))) return null;
    const content = await describeEvent(ctx, child, args, ends);
    const sent = await ctx.runMutation(internal.cli.messages.sendForThreadSubscription, {
      threadId: subscriber._id,
      childThreadId: child._id,
      content,
    });
    // The owner lost the project or the subscriber can't run, as for a Pull request watch.
    if (sent === null || ends) await setThreadSubscribers(ctx, child._id, others);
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

  if (args.event === "stopped") {
    parts.push(`${name} was stopped${await describeStopper(ctx, child, args)}.`);
  } else if (args.messageId && !run) {
    // A retry deletes the failed run before this delivery reads it.
    parts.push(`${name} ${args.event}. Its run was retried before Convoy read it, so its error and reply are gone.`);
  } else {
    const error = args.event === "failed" && run?.errorMessage ? `: ${run.errorMessage}` : "";
    parts.push(`${name} ${args.event}${error}.`);
    const reply = run ? await composeAgentMessageText(ctx, run, AGENT_TEXT_CHUNK_SCAN) : null;
    if (reply?.text) parts.push(`Its last reply:\n\n${reply.text}`);
    if (reply?.truncated) parts.push("Its last reply was cut. Open the thread in Convoy to read the whole run.");
  }

  parts.push(
    ends
      ? `It failed ${MAX_SUBSCRIPTION_FAILURES} times in a row, so Convoy ended this thread's subscription to it.`
      : `Convoy sends this because this thread subscribed to that thread's status changes. To stop, run \`convoy threads unsubscribe ${child._id}\`.`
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
