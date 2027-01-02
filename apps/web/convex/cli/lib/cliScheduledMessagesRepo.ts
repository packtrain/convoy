import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { CliRunFailure } from "../../lib/contracts/validators";
import { getCliProfileById } from "./cliProfilesRepo";
import { MAX_PENDING_SCHEDULED_MESSAGES } from "./constants";

type Ctx = QueryCtx | MutationCtx;

export async function getScheduledMessageById(
  ctx: Ctx,
  scheduledMessageId: Id<"cliScheduledMessages">
): Promise<Doc<"cliScheduledMessages"> | null> {
  return await ctx.db.get("cliScheduledMessages", scheduledMessageId);
}

/** A thread's unsent scheduled messages, soonest first. */
export async function listPendingScheduledMessages(
  ctx: Ctx,
  threadId: Id<"cliThreads">,
  limit: number
): Promise<Doc<"cliScheduledMessages">[]> {
  return await ctx.db
    .query("cliScheduledMessages")
    .withIndex("by_threadId_and_sentAt_and_sendAt", (q) => q.eq("threadId", threadId).eq("sentAt", undefined))
    .take(limit);
}

/** A thread's automatic continuations of one kind created since `since`, fired or pending. */
export async function listContinuationsSince(
  ctx: Ctx,
  threadId: Id<"cliThreads">,
  kind: CliRunFailure["reason"],
  since: number,
  limit: number
): Promise<Doc<"cliScheduledMessages">[]> {
  return await ctx.db
    .query("cliScheduledMessages")
    .withIndex("by_threadId_and_sentByKind_and_createdAt", (q) =>
      q.eq("threadId", threadId).eq("sentBy.kind", kind).gte("createdAt", since)
    )
    .take(limit);
}

export async function insertScheduledMessage(
  ctx: MutationCtx,
  props: Pick<Doc<"cliScheduledMessages">, "threadId" | "content" | "sendAt" | "sentBy">,
  now: number
): Promise<Id<"cliScheduledMessages">> {
  return await ctx.db.insert("cliScheduledMessages", { ...props, createdAt: now });
}

export async function updateScheduledMessage(
  ctx: MutationCtx,
  scheduledMessageId: Id<"cliScheduledMessages">,
  patch: Partial<Pick<Doc<"cliScheduledMessages">, "scheduledFunctionId" | "sentAt">>
): Promise<void> {
  await ctx.db.patch("cliScheduledMessages", scheduledMessageId, patch);
}

export async function deleteScheduledMessage(ctx: MutationCtx, scheduledMessageId: Id<"cliScheduledMessages">): Promise<void> {
  await ctx.db.delete("cliScheduledMessages", scheduledMessageId);
}

/** Cancel and delete a thread's unsent scheduled messages (the thread delete path). Bounded by the pending cap. */
export async function deletePendingScheduledMessagesForThread(ctx: MutationCtx, threadId: Id<"cliThreads">): Promise<void> {
  for (const row of await listPendingScheduledMessages(ctx, threadId, MAX_PENDING_SCHEDULED_MESSAGES)) {
    if (row.scheduledFunctionId) {
      await ctx.scheduler.cancel(row.scheduledFunctionId);
    }
    await ctx.db.delete("cliScheduledMessages", row._id);
  }
}

/** A thread's pending automatic continuations, soonest first. */
async function listPendingContinuations(ctx: Ctx, threadId: Id<"cliThreads">): Promise<Doc<"cliScheduledMessages">[]> {
  const rows = await listPendingScheduledMessages(ctx, threadId, MAX_PENDING_SCHEDULED_MESSAGES);
  return rows.filter((row) => row.sentBy?.kind === "usageLimit" || row.sentBy?.kind === "apiError");
}

/** When a failed thread continues by itself; undefined when the send would drop the row: another status, or a deleted profile (OS-3486). */
export async function getContinuesAt(ctx: Ctx, thread: Doc<"cliThreads">): Promise<number | undefined> {
  if (thread.status !== "failed") return undefined;
  const [next] = await listPendingContinuations(ctx, thread._id);
  const profile = next ? await getCliProfileById(ctx, thread.profileId) : null;
  return profile && !profile.isDeleted ? next.sendAt : undefined;
}

/** Cancel and delete a thread's pending automatic continuations; a manual send to a failed thread supersedes them (OS-2837). */
export async function deletePendingContinuationsForThread(ctx: MutationCtx, threadId: Id<"cliThreads">): Promise<void> {
  for (const row of await listPendingContinuations(ctx, threadId)) {
    if (row.scheduledFunctionId) {
      await ctx.scheduler.cancel(row.scheduledFunctionId);
    }
    await ctx.db.delete("cliScheduledMessages", row._id);
  }
}
