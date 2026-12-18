import { v } from "convex/values";
import { internalMutation } from "../_generated/server";
import { internal } from "../_generated/api";
import { appEventValidator } from "../lib/contracts/appEvents";
import { EVENT_TTL_MS } from "./lib/constants";
import { insertEvents, deleteEventIfExists } from "./lib/eventsRepo";
import { dispatchToHandlers, handlersFor } from "../lib/eventRegistry";

/** Events one ingest dispatches: each handler reads and schedules per event, inside its one transaction. */
const INGEST_BATCH = 100;

/**
 * Ingest a batch of bus events: persist them, schedule one batched TTL
 * janitor, and dispatch each event to its registered handlers in order.
 * An event whose key is still held is dropped. Past 100 events it takes the
 * first 100 and schedules the rest, so the producer schedules one ingest.
 * Producers never call this directly — they go through `emitEvents`.
 */
export const ingest = internalMutation({
  args: { events: v.array(appEventValidator) },
  returns: v.null(),
  handler: async (ctx, { events: all }) => {
    const rest = all.slice(INGEST_BATCH);
    if (rest.length > 0) await ctx.scheduler.runAfter(0, internal.events.core.ingest, { events: rest });
    const args = { events: all.slice(0, INGEST_BATCH) };
    const eventIds = await insertEvents(ctx, args.events);
    const stored = eventIds.filter((eventId) => eventId !== null);
    if (stored.length > 0) await ctx.scheduler.runAfter(EVENT_TTL_MS, internal.events.core.cleanup, { eventIds: stored });
    for (let i = 0; i < args.events.length; i++) {
      const event = args.events[i];
      const eventId = eventIds[i];
      // A held key: no row, and no handler sees it.
      if (eventId !== null) await dispatchToHandlers(ctx, { ...event, eventId }, handlersFor(event.type));
    }
    return null;
  },
});

/** Janitor: batched per-ingest TTL delete (same pattern as internal.oauth.core.cleanup). */
export const cleanup = internalMutation({
  args: { eventIds: v.array(v.id("events")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    for (const eventId of args.eventIds) {
      await deleteEventIfExists(ctx, eventId);
    }
    return null;
  },
});
