import type { MutationCtx } from "../../_generated/server";
import type { Id } from "../../_generated/dataModel";
import type { AppEvent } from "../../lib/contracts/appEvents";

/** Inserts each event, skipping one whose key a stored event (this batch's included) already holds. Null marks a skipped one. */
export async function insertEvents(ctx: MutationCtx, events: AppEvent[]): Promise<(Id<"events"> | null)[]> {
  const eventIds: (Id<"events"> | null)[] = [];
  for (const event of events) {
    const held = event.key !== undefined && (await ctx.db.query("events").withIndex("by_key", (q) => q.eq("key", event.key)).first()) !== null;
    eventIds.push(held ? null : await ctx.db.insert("events", event));
  }
  return eventIds;
}

/** Janitor: delete if present (rows may already be gone after manual cleanup). */
export async function deleteEventIfExists(ctx: MutationCtx, eventId: Id<"events">): Promise<void> {
  const event = await ctx.db.get("events", eventId);
  if (event) {
    await ctx.db.delete("events", eventId);
  }
}
