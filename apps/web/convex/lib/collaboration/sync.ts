import { Presence } from "@convex-dev/presence";
import { ProsemirrorSync } from "@convex-dev/prosemirror-sync";
import type { JSONContent } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import { Step, Transform } from "@tiptap/pm/transform";
import { ConvexError, v } from "convex/values";
import { components } from "../../_generated/api";
import { diffTopLevelBlocks } from "./blockDiff";
import type { DataModel, Id, TableNames } from "../../_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "../../_generated/server";
import { getUsersByIds, normalizeUserId } from "../../users/lib/usersRepo";

// Live collaborative documents. See docs/specs/collaborative-documents.md.
const prosemirrorSync = new ProsemirrorSync(components.prosemirrorSync);
const component = components.prosemirrorSync.lib;
// Who is in a doc; the room is the doc ID. See docs/specs/collaborative-documents.md#presence.
const presence = new Presence(components.presence);
// A session times out at 2.5× this; the client heartbeats at the same pace (collaborative-doc.tsx).
const HEARTBEAT_INTERVAL_MS = 30_000;

/** A doc's schema and its Markdown form, as agents read and write it. */
export type MarkdownCodec = {
  schema: Schema;
  serialize: (doc: JSONContent) => string;
  parse: (markdown: string) => JSONContent;
};

/** The caller, as both access checks return it. */
type Caller = { user: { _id: Id<"users"> } };

/** What a table whose rows own a synced doc provides. The doc ID is the row's ID. `checkWrite`'s result reaches the write callbacks. */
export type SyncedDocHandler<T extends TableNames, TAccess extends Caller> = {
  /** The table's repo helper; a string that isn't one of its IDs gives null. */
  normalizeId: (ctx: QueryCtx, id: string) => Id<T> | null;
  checkRead: (ctx: QueryCtx, id: Id<T>) => Promise<Caller>;
  checkWrite: (ctx: MutationCtx, id: Id<T>) => Promise<TAccess>;
  codec: () => MarkdownCodec;
  /** Content of a doc created on first open, from the row's read copy. */
  initialContent: (ctx: MutationCtx, id: Id<T>, access: TAccess) => Promise<JSONContent>;
  /** Throws for a step or snapshot the table refuses, given its parsed `toJSON()`; runs before anything is stored. */
  checkContent?: (json: unknown) => void;
  /** Stores the read copy. `edited` is false when the server only caught up a missed snapshot. */
  onSnapshot: (ctx: MutationCtx, id: Id<T>, doc: JSONContent, opts: { edited: boolean; access: TAccess }) => Promise<void>;
};

/** The doc at its latest version: the newest snapshot plus every step after it. Null when it does not exist. */
async function loadDoc(ctx: Pick<QueryCtx, "runQuery">, id: string, schema: Schema) {
  const snapshot = await ctx.runQuery(component.getSnapshot, { id });
  if (snapshot.content === null) return null;
  const tr = new Transform(schema.nodeFromJSON(JSON.parse(snapshot.content)));
  let version = snapshot.version;
  // getSteps returns at most 100 deltas a call.
  for (;;) {
    const page = await ctx.runQuery(component.getSteps, { id, version });
    if (page.steps.length === 0) return { doc: tr.doc, version, snapshotVersion: snapshot.version };
    for (const step of page.steps) tr.step(Step.fromJSON(schema, JSON.parse(step)));
    version = page.version;
  }
}

function parseOrThrow<T>(parse: () => T, message: string): T {
  try {
    return parse();
  } catch {
    throw new ConvexError(message);
  }
}

const clientIdValidator = v.union(v.string(), v.number());

/** A table's client sync API plus `open`, which creates a missing doc and catches up a stale snapshot. */
export function defineSyncApi<T extends TableNames, TAccess extends Caller>(handler: SyncedDocHandler<T, TAccess>) {
  const rowId = (ctx: QueryCtx, id: string) => {
    const docId = handler.normalizeId(ctx, id);
    if (!docId) throw new ConvexError("Document not found");
    return docId;
  };
  // The library's submitSnapshot runs checkWrite and then onSnapshot on the same ctx.
  const checked = new WeakMap<MutationCtx, TAccess>();
  const api = prosemirrorSync.syncApi<DataModel>({
    checkRead: async (ctx, id) => {
      await handler.checkRead(ctx, rowId(ctx, id));
    },
    checkWrite: async (ctx, id) => {
      checked.set(ctx, await handler.checkWrite(ctx, rowId(ctx, id)));
    },
    onSnapshot: async (ctx, id, snapshot, version) => {
      const docId = rowId(ctx, id);
      const doc = parseOrThrow(() => {
        const node = handler.codec().schema.nodeFromJSON(JSON.parse(snapshot));
        node.check();
        return node.toJSON() as JSONContent;
      }, "Invalid snapshot");
      // The doc as ProseMirror read it, before the stale-version return: the component stores the snapshot either way.
      handler.checkContent?.(doc);
      const latest = await ctx.runQuery(component.latestVersion, { id });
      if (latest === null || version > latest) throw new ConvexError("Snapshot is ahead of the document");
      // A snapshot can arrive after an agent edit moved the doc on; it must not roll the read copy back.
      if (version < latest) return;
      const access = checked.get(ctx) ?? (await handler.checkWrite(ctx, docId));
      await handler.onSnapshot(ctx, docId, doc, { edited: true, access });
    },
    pruneSnapshots: true,
  });

  // The library stores steps unchecked; a bad step or a version gap would break every later load.
  const submitSteps = mutation({
    args: { id: v.string(), version: v.number(), clientId: clientIdValidator, steps: v.array(v.string()) },
    returns: v.union(
      v.object({ status: v.literal("needs-rebase"), clientIds: v.array(clientIdValidator), steps: v.array(v.string()) }),
      v.object({ status: v.literal("synced") })
    ),
    handler: async (ctx, args) => {
      const { user } = await handler.checkWrite(ctx, rowId(ctx, args.id));
      // A `<userId>:<tab>` client ID names the author of its steps, for remote carets.
      if (typeof args.clientId === "string" && args.clientId.includes(":") && !args.clientId.startsWith(`${user._id}:`)) {
        throw new ConvexError("Invalid client");
      }
      const { schema } = handler.codec();
      for (const step of args.steps) {
        const parsed = parseOrThrow(() => Step.fromJSON(schema, JSON.parse(step)), "Invalid step");
        // As ProseMirror read it: raw JSON can spell a type so a check misses it but `fromJSON` doesn't.
        handler.checkContent?.(parsed.toJSON());
      }
      // The component stores a version past its latest as a gap that no load can replay.
      const latest = await ctx.runQuery(component.latestVersion, { id: args.id });
      if (latest === null || !Number.isInteger(args.version) || args.version < 1 || args.version > latest) {
        throw new ConvexError("Steps are ahead of the document");
      }
      return await ctx.runMutation(component.submitSteps, args);
    },
  });

  const open = mutation({
    args: { id: v.string() },
    returns: v.null(),
    handler: async (ctx, { id }) => {
      const docId = rowId(ctx, id);
      const access = await handler.checkWrite(ctx, docId);
      const loaded = await loadDoc(ctx, id, handler.codec().schema);
      if (!loaded) {
        await prosemirrorSync.create(ctx, id, await handler.initialContent(ctx, docId, access));
        return null;
      }
      // The last editor closed before its debounced snapshot went out; the read copy missed those steps.
      if (loaded.version === loaded.snapshotVersion) return null;
      const content = loaded.doc.toJSON() as JSONContent;
      await handler.onSnapshot(ctx, docId, content, { edited: false, access });
      await ctx.runMutation(component.submitSnapshot, { id, version: loaded.version, content: JSON.stringify(content), pruneSnapshots: true });
      return null;
    },
  });

  // Read access is enough to be listed, under the caller's own account.
  const heartbeat = mutation({
    args: { id: v.string(), sessionId: v.string() },
    returns: v.object({ sessionToken: v.string() }),
    handler: async (ctx, { id, sessionId }) => {
      const { user } = await handler.checkRead(ctx, rowId(ctx, id));
      const { sessionToken } = await presence.heartbeat(ctx, id, user._id, sessionId, HEARTBEAT_INTERVAL_MS);
      return { sessionToken };
    },
  });

  // The session token is the credential: a closing tab's beacon sends no auth.
  const disconnect = mutation({
    args: { sessionToken: v.string() },
    returns: v.null(),
    handler: async (ctx, { sessionToken }) => {
      await presence.disconnect(ctx, sessionToken);
      return null;
    },
  });

  // Checks access on every run, so losing it ends the feed (not the component's shared room token).
  const listPresence = query({
    args: { id: v.string() },
    returns: v.array(v.object({ userId: v.string(), name: v.string(), image: v.optional(v.string()) })),
    handler: async (ctx, { id }) => {
      await handler.checkRead(ctx, rowId(ctx, id));
      // The component caps a room at 104 online; we support fewer (docs/specs/collaborative-documents.md#avatars).
      const online = await presence.listRoom(ctx, id, true);
      const ids = online.map((person) => normalizeUserId(ctx, person.userId)).filter((userId) => userId !== null);
      return (await getUsersByIds(ctx, ids)).flatMap((user) => (user ? [{ userId: user._id as string, name: user.name, image: user.avatarUrl }] : []));
    },
  });

  return { ...api, submitSteps, open, heartbeat, disconnect, listPresence };
}

/** A synced doc at its latest version, or null when it does not exist. For reads that must not trail the read copy. */
export async function readSyncedDoc(ctx: QueryCtx, id: string, schema: Schema): Promise<JSONContent | null> {
  const loaded = await loadDoc(ctx, id, schema);
  return loaded ? (loaded.doc.toJSON() as JSONContent) : null;
}

/** Deletes a synced doc's snapshots, steps and presence room, for a row deleted for good. */
export async function deleteSyncedDoc(ctx: MutationCtx, id: string) {
  await ctx.runMutation(component.deleteDocument, { id });
  await deleteDocPresence(ctx, id);
}

/** Deletes a row's presence room. Viewing alone creates one, even for a row that can have no synced doc. */
export async function deleteDocPresence(ctx: MutationCtx, id: string) {
  await presence.removeRoom(ctx, id);
}

/**
 * Applies an edit to a synced doc's Markdown as one replace step per run of changed top-level
 * blocks, so concurrent typing elsewhere survives. Returns null when the doc does not exist yet.
 */
export async function editSyncedDocMarkdown(
  ctx: MutationCtx,
  id: string,
  codec: MarkdownCodec,
  edit: (markdown: string) => string
): Promise<JSONContent | null> {
  const loaded = await loadDoc(ctx, id, codec.schema);
  if (!loaded) return null;
  const { doc: current, version } = loaded;
  const markdown = codec.serialize(current.toJSON() as JSONContent);
  const edited = edit(markdown);
  // No change, or a rejected edit: skip the round trip, which can still reshape blocks (adjacent lists merge).
  if (edited === markdown) return current.toJSON() as JSONContent;
  const next = codec.schema.nodeFromJSON(codec.parse(edited));
  const tr = diffTopLevelBlocks(current, next, (block) => codec.serialize({ type: "doc", content: [block.toJSON() as JSONContent] }));
  if (!tr) return current.toJSON() as JSONContent;
  const steps = tr.steps.map((step) => JSON.stringify(step.toJSON()));
  // loadDoc read every step in this transaction, so nothing can be newer.
  const result = await ctx.runMutation(component.submitSteps, { id, version, clientId: "transform", steps });
  if (result.status !== "synced") throw new Error(`Synced doc ${id} moved during an edit`);
  const content = tr.doc.toJSON() as JSONContent;
  await ctx.runMutation(component.submitSnapshot, { id, version: version + steps.length, content: JSON.stringify(content), pruneSnapshots: true });
  return content;
}

/** A synced-doc write that kept conflicting with typing; nothing was applied. MCP returns it as a `document_busy` tool error. */
export class DocumentBusyError extends Error {
  constructor() {
    super("Document busy: people kept editing it during this write, so it was not applied. Retry in a few seconds.");
  }
}

// Backoff between attempts; each attempt already carries Convex's own quick retries.
const CONFLICT_RETRY_DELAYS_MS = [250, 500, 1000, 2000];

/**
 * Runs a synced-doc write from an action again while concurrent typing makes it fail OCC.
 * Convex reports that only at commit, so the retry lives in the caller. See docs/specs/collaborative-documents.md#busy-documents.
 */
export async function retryOnWriteConflict<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (!isWriteConflict(error)) throw error;
      if (attempt === CONFLICT_RETRY_DELAYS_MS.length) {
        throw new DocumentBusyError();
      }
      await new Promise((resolve) => setTimeout(resolve, CONFLICT_RETRY_DELAYS_MS[attempt]));
    }
  }
}

function isWriteConflict(error: unknown) {
  return error instanceof Error && /OptimisticConcurrencyControlFailure|changed while this mutation was being run/.test(error.message);
}
