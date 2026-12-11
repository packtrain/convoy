import { ProsemirrorSync } from "@convex-dev/prosemirror-sync";
import type { JSONContent } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model";
import { Step, Transform } from "@tiptap/pm/transform";
import { ConvexError, v } from "convex/values";
import { components } from "../../_generated/api";
import type { DataModel, Id, TableNames } from "../../_generated/dataModel";
import { mutation, type MutationCtx, type QueryCtx } from "../../_generated/server";

// Live collaborative documents. See docs/specs/collaborative-documents.md.
const prosemirrorSync = new ProsemirrorSync(components.prosemirrorSync);
const component = components.prosemirrorSync.lib;

/** A doc's schema and its Markdown form, as agents read and write it. */
export type MarkdownCodec = {
  schema: Schema;
  serialize: (doc: JSONContent) => string;
  parse: (markdown: string) => JSONContent;
};

/** What a table whose rows own a synced doc provides. The doc ID is the row's ID. */
export type SyncedDocHandler<T extends TableNames> = {
  /** The table's repo helper; a string that isn't one of its IDs gives null. */
  normalizeId: (ctx: QueryCtx, id: string) => Id<T> | null;
  checkRead: (ctx: QueryCtx, id: Id<T>) => Promise<void>;
  checkWrite: (ctx: MutationCtx, id: Id<T>) => Promise<void>;
  codec: () => MarkdownCodec;
  /** Content of a doc created on first open, from the row's read copy. */
  initialContent: (ctx: MutationCtx, id: Id<T>) => Promise<JSONContent>;
  /** Stores the read copy. `edited` is false when the server only caught up a missed snapshot. */
  onSnapshot: (ctx: MutationCtx, id: Id<T>, doc: JSONContent, opts: { edited: boolean }) => Promise<void>;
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
export function defineSyncApi<T extends TableNames>(handler: SyncedDocHandler<T>) {
  const rowId = (ctx: QueryCtx, id: string) => {
    const docId = handler.normalizeId(ctx, id);
    if (!docId) throw new ConvexError("Document not found");
    return docId;
  };
  const api = prosemirrorSync.syncApi<DataModel>({
    checkRead: async (ctx, id) => {
      await handler.checkRead(ctx, rowId(ctx, id));
    },
    checkWrite: async (ctx, id) => {
      await handler.checkWrite(ctx, rowId(ctx, id));
    },
    onSnapshot: async (ctx, id, snapshot, version) => {
      const docId = rowId(ctx, id);
      const doc = parseOrThrow(() => {
        const node = handler.codec().schema.nodeFromJSON(JSON.parse(snapshot));
        node.check();
        return node.toJSON() as JSONContent;
      }, "Invalid snapshot");
      const latest = await ctx.runQuery(component.latestVersion, { id });
      if (latest === null || version > latest) throw new ConvexError("Snapshot is ahead of the document");
      // A snapshot can arrive after an agent edit moved the doc on; it must not roll the read copy back.
      if (version < latest) return;
      await handler.onSnapshot(ctx, docId, doc, { edited: true });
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
      await handler.checkWrite(ctx, rowId(ctx, args.id));
      const { schema } = handler.codec();
      for (const step of args.steps) parseOrThrow(() => Step.fromJSON(schema, JSON.parse(step)), "Invalid step");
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
      await handler.checkWrite(ctx, docId);
      const loaded = await loadDoc(ctx, id, handler.codec().schema);
      if (!loaded) {
        await prosemirrorSync.create(ctx, id, await handler.initialContent(ctx, docId));
        return null;
      }
      // The last editor closed before its debounced snapshot went out; the read copy missed those steps.
      if (loaded.version === loaded.snapshotVersion) return null;
      const content = loaded.doc.toJSON() as JSONContent;
      await handler.onSnapshot(ctx, docId, content, { edited: false });
      await ctx.runMutation(component.submitSnapshot, { id, version: loaded.version, content: JSON.stringify(content), pruneSnapshots: true });
      return null;
    },
  });

  return { ...api, submitSteps, open };
}

/** A synced doc at its latest version, or null when it does not exist. For reads that must not trail the read copy. */
export async function readSyncedDoc(ctx: QueryCtx, id: string, schema: Schema): Promise<JSONContent | null> {
  const loaded = await loadDoc(ctx, id, schema);
  return loaded ? (loaded.doc.toJSON() as JSONContent) : null;
}

/** Deletes a synced doc's snapshots and steps, for a row deleted for good. */
export async function deleteSyncedDoc(ctx: MutationCtx, id: string) {
  await ctx.runMutation(component.deleteDocument, { id });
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

// 2M cells of Uint32 is 8 MB, well inside a Convex function's memory.
const MAX_LCS_CELLS = 2_000_000;

/** Index pairs of a common subsequence of two key lists: the longest one, unless the changed middle is too large. */
function matchKeys(a: string[], b: string[]): Array<[number, number]> {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < start; i++) pairs.push([i, i]);
  const middleA = a.slice(start, endA);
  const middleB = b.slice(start, endB);
  const middle = (middleA.length + 1) * (middleB.length + 1) <= MAX_LCS_CELLS ? longestCommon(middleA, middleB) : inOrderCommon(middleA, middleB);
  for (const [i, j] of middle) pairs.push([start + i, start + j]);
  for (let k = 0; k < a.length - endA; k++) pairs.push([endA + k, endB + k]);
  return pairs;
}

function longestCommon(a: string[], b: string[]): Array<[number, number]> {
  const cols = b.length + 1;
  const lengths = new Uint32Array((a.length + 1) * cols);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i * cols + j] = a[i] === b[j] ? lengths[(i + 1) * cols + j + 1] + 1 : Math.max(lengths[(i + 1) * cols + j], lengths[i * cols + j + 1]);
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (lengths[(i + 1) * cols + j] >= lengths[i * cols + j + 1]) i++;
    else j++;
  }
  return pairs;
}

// ponytail: greedy, each new key takes the next unused old block with that key; can match less than the LCS.
function inOrderCommon(a: string[], b: string[]): Array<[number, number]> {
  const positions = new Map<string, number[]>();
  a.forEach((key, i) => positions.set(key, [...(positions.get(key) ?? []), i]));
  const cursors = new Map<string, number>();
  const pairs: Array<[number, number]> = [];
  let last = -1;
  b.forEach((key, j) => {
    const list = positions.get(key);
    if (!list) return;
    let cursor = cursors.get(key) ?? 0;
    while (cursor < list.length && list[cursor] <= last) cursor++;
    cursors.set(key, cursor + 1);
    if (cursor < list.length) pairs.push([(last = list[cursor]), j]);
  });
  return pairs;
}

/**
 * The steps that turn `current` into `next`, touching only the top-level blocks whose key
 * changed. A block whose key (its Markdown) is unchanged keeps its current node.
 */
export function diffTopLevelBlocks(
  current: ProseMirrorNode,
  next: ProseMirrorNode,
  key: (block: ProseMirrorNode) => string
): Transform | null {
  const oldBlocks: ProseMirrorNode[] = [];
  const newBlocks: ProseMirrorNode[] = [];
  current.forEach((block) => oldBlocks.push(block));
  next.forEach((block) => newBlocks.push(block));
  const oldKeys = oldBlocks.map(key);
  const newKeys = newBlocks.map(key);
  const matches = matchKeys(oldKeys, newKeys);
  // An empty paragraph has no Markdown, so the edited doc never has it; keep it unless the edit clears the doc.
  const keepsEmpty = newKeys.some((k) => k !== "");

  const offsets = [0];
  for (const block of oldBlocks) offsets.push(offsets[offsets.length - 1] + block.nodeSize);

  // Runs of changed blocks between matches: [oldFrom, oldTo, newFrom, newTo].
  const runs: Array<[number, number, number, number]> = [];
  let prevA = 0;
  let prevB = 0;
  for (const [a, b] of [...matches, [oldBlocks.length, newBlocks.length] as [number, number]]) {
    if (a > prevA || b > prevB) runs.push([prevA, a, prevB, b]);
    prevA = a + 1;
    prevB = b + 1;
  }

  const tr = new Transform(current);
  // Last run first, so earlier positions stay valid.
  for (const run of runs.reverse()) {
    let [oldFrom, oldTo] = run;
    const [, , newFrom, newTo] = run;
    while (keepsEmpty && oldTo > oldFrom && oldKeys[oldTo - 1] === "") oldTo--;
    while (keepsEmpty && oldFrom < oldTo && oldKeys[oldFrom] === "") oldFrom++;
    const oldFragment = Fragment.from(oldBlocks.slice(oldFrom, oldTo));
    const newFragment = Fragment.from(newBlocks.slice(newFrom, newTo));
    const start = oldFragment.findDiffStart(newFragment);
    const end = oldFragment.findDiffEnd(newFragment);
    if (start === null || !end) continue;
    let { a: endA, b: endB } = end;
    const overlap = start - Math.min(endA, endB);
    if (overlap > 0) {
      endA += overlap;
      endB += overlap;
    }
    const base = offsets[oldFrom];
    const slice = current.type.create(null, newFragment).slice(start, endB);
    tr.replace(base + start, base + endA, slice);
  }
  return tr.steps.length > 0 ? tr : null;
}
