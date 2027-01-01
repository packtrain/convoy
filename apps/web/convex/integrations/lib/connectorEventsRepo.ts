import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";

type Source = Doc<"connectorEventSources">;

/** More than a project has on at once: each is another event, or the same one with other settings. */
const sourceLimit = 1000;
/** What is left to turn off is tried again a part at a time, first what waited longest. */
const endingLimit = 100;

export function getEventSource(ctx: QueryCtx, id: Id<"connectorEventSources">) {
  return ctx.db.get("connectorEventSources", id);
}

export function findEventSource(ctx: QueryCtx, connectionId: Id<"connectorConnections">, operation: string) {
  return ctx.db
    .query("connectorEventSources")
    .withIndex("by_connectionId_and_operation", (range) => range.eq("connectionId", connectionId).eq("operation", operation))
    .unique();
}

/** Null too if Composio ever gave two events the same ID: nobody knows then which one it is. */
export async function findTriggerSource(ctx: QueryCtx, triggerId: string) {
  const [source, twin] = await ctx.db
    .query("connectorEventSources")
    .withIndex("by_triggerId", (range) => range.eq("triggerId", triggerId))
    .take(2);
  return source && !twin ? source : null;
}

/** The project's events that should be on, and those that Convoy still has to turn off. Many of these can't keep the others out. */
export async function listEventSources(ctx: QueryCtx, projectId: Id<"projects">) {
  const read = (wanted: boolean, limit: number) => ctx.db
    .query("connectorEventSources")
    .withIndex("by_projectId_and_wanted_and_idle_and_triedAt", (range) => range.eq("projectId", projectId).eq("wanted", wanted).eq("idle", false))
    .take(limit);
  return [...(await read(true, sourceLimit)), ...(await read(false, endingLimit))];
}

/** The projects where something is on through the gateway account, or still has to be turned off. */
export async function listEventProjects(ctx: QueryCtx, gatewayAccountId: Id<"gatewayAccounts">) {
  const projectIds: Id<"projects">[] = [];
  const next = () => ctx.db
    .query("connectorEventSources")
    .withIndex("by_route_gatewayAccountId_and_idle_and_projectId", (range) => {
      const open = range.eq("route.gatewayAccountId", gatewayAccountId).eq("idle", false);
      return projectIds.length > 0 ? open.gt("projectId", projectIds.at(-1)!) : open;
    })
    .first();
  for (let row = await next(); row; row = await next()) projectIds.push(row.projectId);
  return projectIds;
}

/** The connection's first event, or the next one `after` an operation. Null when there is none. */
export function firstEventSource(ctx: QueryCtx, connectionId: Id<"connectorConnections">, after = "") {
  return ctx.db
    .query("connectorEventSources")
    .withIndex("by_connectionId_and_operation", (range) => range.eq("connectionId", connectionId).gt("operation", after))
    .first();
}

export function insertEventSource(ctx: MutationCtx, fields: Omit<Source, "_id" | "_creationTime" | "idle">) {
  return ctx.db.insert("connectorEventSources", { ...fields, idle: false });
}

/** Returns the row as it is after that. */
export async function updateEventSource(ctx: MutationCtx, row: Source, fields: Partial<Omit<Source, "_id" | "_creationTime" | "idle">>): Promise<Source> {
  const next = { ...row, ...fields };
  const idle = !next.wanted && !next.triggerId && !next.asked;
  await ctx.db.patch("connectorEventSources", row._id, { ...fields, idle });
  return { ...next, idle };
}

export function deleteEventSource(ctx: MutationCtx, id: Id<"connectorEventSources">) {
  return ctx.db.delete("connectorEventSources", id);
}

export function getConnectorEvent(ctx: QueryCtx, id: Id<"connectorEvents">) {
  return ctx.db.get("connectorEvents", id);
}

/** Stores a delivery. Null for one that is stored already. `isRepeat`: another one was about the same item. */
export async function insertConnectorEvent(ctx: MutationCtx, fields: Omit<Doc<"connectorEvents">, "_id" | "_creationTime">) {
  const { sourceId, messageId, itemId } = fields;
  if (await ctx.db.query("connectorEvents").withIndex("by_sourceId_and_messageId", (range) => range.eq("sourceId", sourceId).eq("messageId", messageId)).first()) return null;
  const earlier = itemId === undefined ? null : await ctx.db.query("connectorEvents").withIndex("by_sourceId_and_itemId", (range) => range.eq("sourceId", sourceId).eq("itemId", itemId)).first();
  return { id: await ctx.db.insert("connectorEvents", fields), isRepeat: earlier !== null };
}

// At most 0.75 MB each (`maxBody` in `httpHandlers.ts`), so a batch stays inside one transaction.
const eventBatch = 16;

/** Deletes a batch of the deliveries from before `until`. True when there may be more. */
export async function purgeEventsBatch(ctx: MutationCtx, until: number) {
  const rows = await ctx.db.query("connectorEvents").withIndex("by_creation_time", (range) => range.lt("_creationTime", until)).take(eventBatch);
  for (const { _id } of rows) await ctx.db.delete("connectorEvents", _id);
  return rows.length === eventBatch;
}

/** The same for what is left of a source that is gone: its deliveries and its counts. */
export async function purgeSourceBatch(ctx: MutationCtx, sourceId: Id<"connectorEventSources">) {
  const events = await ctx.db.query("connectorEvents").withIndex("by_sourceId_and_messageId", (range) => range.eq("sourceId", sourceId)).take(eventBatch);
  for (const { _id } of events) await ctx.db.delete("connectorEvents", _id);
  const counts = await ctx.db.query("connectorEventCounts").withIndex("by_sourceId_and_month_and_shard", (range) => range.eq("sourceId", sourceId)).take(eventBatch);
  for (const { _id } of counts) await ctx.db.delete("connectorEventCounts", _id);
  return events.length === eventBatch || counts.length === eventBatch;
}

const shards = 4;

export async function countEvent(ctx: MutationCtx, { _id: sourceId, connectionId }: Source, month: string) {
  const shard = Math.floor(Math.random() * shards);
  const row = await ctx.db
    .query("connectorEventCounts")
    .withIndex("by_sourceId_and_month_and_shard", (range) => range.eq("sourceId", sourceId).eq("month", month).eq("shard", shard))
    .unique();
  if (row) await ctx.db.patch("connectorEventCounts", row._id, { count: row.count + 1 });
  else await ctx.db.insert("connectorEventCounts", { connectionId, sourceId, month, shard, count: 1 });
}

export async function countOf(ctx: QueryCtx, sourceId: Id<"connectorEventSources">, month: string) {
  const rows = await ctx.db
    .query("connectorEventCounts")
    .withIndex("by_sourceId_and_month_and_shard", (range) => range.eq("sourceId", sourceId).eq("month", month))
    .take(shards);
  return rows.reduce((sum, { count }) => sum + count, 0);
}

/** The same for all of a connection's events. Only those that delivered in that month have a row. */
export async function countOfConnection(ctx: QueryCtx, connectionId: Id<"connectorConnections">, month: string) {
  const rows = await ctx.db
    .query("connectorEventCounts")
    .withIndex("by_connectionId_and_month", (range) => range.eq("connectionId", connectionId).eq("month", month))
    .take(shards * sourceLimit);
  return rows.reduce((sum, { count }) => sum + count, 0);
}

export function getEventChoices(ctx: QueryCtx, connectionId: Id<"connectorConnections">, setting: string) {
  return ctx.db
    .query("connectorEventChoices")
    .withIndex("by_connectionId_and_setting", (range) => range.eq("connectionId", connectionId).eq("setting", setting))
    .unique();
}

export async function saveEventChoices(ctx: MutationCtx, fields: Omit<Doc<"connectorEventChoices">, "_id" | "_creationTime">) {
  const row = await getEventChoices(ctx, fields.connectionId, fields.setting);
  if (row) await ctx.db.replace("connectorEventChoices", row._id, fields);
  else await ctx.db.insert("connectorEventChoices", fields);
}

// At most 250 names with their IDs each, and a row for each board that someone looked at.
const choicesBatch = 32;

/** Deletes a batch of them. True when there may be more. */
export async function purgeChoicesBatch(ctx: MutationCtx, connectionId: Id<"connectorConnections">) {
  const rows = await ctx.db.query("connectorEventChoices").withIndex("by_connectionId_and_setting", (range) => range.eq("connectionId", connectionId)).take(choicesBatch);
  for (const { _id } of rows) await ctx.db.delete("connectorEventChoices", _id);
  return rows.length === choicesBatch;
}
