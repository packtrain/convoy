import type { Editor, JSONContent } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Mapping, type Transform } from "@tiptap/pm/transform";
import { artifactContentCodec } from "@/convex/lib/contracts/taskDescription";
import { dataImageSources } from "@/convex/lib/contracts/artifactImages";
import { diffFragmentRange, matchKeys } from "@/convex/lib/collaboration/blockDiff";

// Source text merges into the doc once typing pauses this long.
const SOURCE_SYNC_DELAY_MS = 800;

const codec = artifactContentCodec();
export const toMarkdown = (doc: ProseMirrorNode) => codec.serialize(doc.toJSON() as JSONContent);
// An empty paragraph serializes to nothing on its own; one key lets the text's blank paragraphs match the doc's.
const EMPTY_KEY = "\u0000";
const blockKey = (block: ProseMirrorNode) => codec.serialize({ type: "doc", content: [block.toJSON() as JSONContent] }) || EMPTY_KEY;
const blocksOf = (doc: ProseMirrorNode) => {
  const blocks: ProseMirrorNode[] = [];
  doc.forEach((block) => blocks.push(block));
  return blocks;
};

/** Turns `old`, the block at `pos`, into `next`: its markup in place, then only the changed content. */
function replaceBlock(tr: Transform, pos: number, old: ProseMirrorNode, next: ProseMirrorNode) {
  if (!old.sameMarkup(next)) {
    if (!next.type.validContent(old.content)) return void tr.replaceWith(pos, pos + old.nodeSize, next);
    tr.setNodeMarkup(pos, next.type, next.attrs, next.marks);
  }
  const range = diffFragmentRange(old.content, next.content);
  if (!range) return;
  const { start, endA, endB } = range;
  tr.replace(pos + 1 + start, pos + 1 + endA, next.slice(start, endB));
}

/**
 * Adds to `tr` (on the current doc) the text's block changes from `base`, one block at a time (#source-mode).
 * Blocks others added or split off since keep their place: no step spans a block boundary.
 */
export function applySourceEdit(tr: Transform, base: ProseMirrorNode, sinceBase: Mapping, edited: ProseMirrorNode) {
  const current = tr.doc;
  const baseBlocks = blocksOf(base);
  const mineBlocks = blocksOf(edited);
  const baseKeys = baseBlocks.map(blockKey);

  // What the text does to each base block: a new version, or null for deleted; plus blocks it adds after one (-1: first).
  const replaced = new Map<number, ProseMirrorNode | null>();
  const added = new Map<number, ProseMirrorNode[]>();
  let prevA = 0;
  let prevB = 0;
  for (const [a, b] of [...matchKeys(baseKeys, mineBlocks.map(blockKey)), [baseBlocks.length, mineBlocks.length]]) {
    // The text never holds a trailing empty paragraph, so an unmatched one stays.
    const old: number[] = [];
    for (let i = prevA; i < a; i++) if (baseKeys[i] !== EMPTY_KEY) old.push(i);
    const paired = Math.min(old.length, b - prevB);
    old.forEach((i, k) => replaced.set(i, k < paired ? mineBlocks[prevB + k] : null));
    if (b - prevB > paired) added.set(paired > 0 ? old[paired - 1] : prevA - 1, mineBlocks.slice(prevB + paired, b));
    prevA = a + 1;
    prevB = b + 1;
  }

  // The current block each base block became: in its mapped range, the one with its Markdown, else the one holding its start.
  const currentBlocks = blocksOf(current);
  const currentStarts: number[] = [];
  current.forEach((_, offset) => currentStarts.push(offset));
  const owner: Array<number | undefined> = [];
  const identity = sinceBase.maps.length === 0;
  let cursor = 0;
  let baseStart = 0;
  baseBlocks.forEach((block, i) => {
    const start = baseStart;
    baseStart += block.nodeSize;
    if (identity) return void (owner[i] = i);
    const from = sinceBase.map(start, 1);
    const to = sinceBase.map(start + block.nodeSize, -1);
    while (cursor < currentBlocks.length && currentStarts[cursor] < from) cursor++;
    let end = cursor;
    while (end < currentBlocks.length && currentStarts[end] + currentBlocks[end].nodeSize <= to) end++;
    if (end === cursor) return;
    const inside = start + 1 < start + block.nodeSize ? sinceBase.map(start + 1, 1) : from;
    let match: number | undefined;
    for (let c = cursor; c < end && match === undefined; c++) if (blockKey(currentBlocks[c]) === baseKeys[i]) match = c;
    for (let c = cursor; c < end && match === undefined; c++) {
      if (currentStarts[c] < inside && inside < currentStarts[c] + currentBlocks[c].nodeSize) match = c;
    }
    owner[i] = match ?? cursor;
    cursor = end;
  });

  // Edits as [position, base index, apply]; applied last first, so earlier positions stay valid.
  const edits: Array<[number, number, () => void]> = [];
  let insertAt = 0;
  for (let i = -1; i < baseBlocks.length; i++) {
    const c = i >= 0 ? owner[i] : undefined;
    if (c !== undefined) {
      const pos = currentStarts[c];
      const block = currentBlocks[c];
      insertAt = pos + block.nodeSize;
      const mine = replaced.get(i);
      if (mine === null) edits.push([pos, i, () => tr.delete(pos, pos + block.nodeSize)]);
      else if (mine) edits.push([pos, i, () => replaceBlock(tr, pos, block, mine)]);
    }
    const nodes = added.get(i);
    // After the block it follows, or, if someone deleted that one, after the last block still there.
    const at = insertAt;
    if (nodes) edits.push([at, i, () => tr.insert(at, Fragment.from(nodes))]);
  }
  edits.sort((x, y) => y[0] - x[0] || y[1] - x[1]).forEach(([, , apply]) => apply());
}

/**
 * Keeps source text and the live doc in step (docs/specs/task-artifacts.md#source-mode).
 * After a pause, the text's block changes merge into the doc as local steps; an idle text follows the doc.
 */
export function startSourceSync(opts: { editor: Editor; onText: (markdown: string) => void; onRefused?: () => void }) {
  const { editor, onText } = opts;
  // The doc the text was last synced with, and every change to the doc since.
  let base = editor.state.doc;
  let sinceBase = new Mapping();
  // The Markdown that text stands for: a doc serializing to it has nothing new.
  let synced = toMarkdown(base);
  // The text as shown then: typing back to it is no edit.
  let shown = synced;
  let pending: string | null = null;
  let applying = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const resync = () => {
    if (pending !== null) return;
    base = editor.state.doc;
    sinceBase = new Mapping();
    const next = toMarkdown(base);
    if (next === synced) return;
    synced = shown = next;
    onText(next);
  };

  /** Applies a pending edit; false when it was refused and stays pending. */
  const flush = (): boolean => {
    clearTimeout(timer);
    const markdown = pending;
    if (markdown === null) return true;
    pending = null;
    if (markdown !== shown) {
      const parsed = codec.parse(markdown);
      // The server refuses a new data: image (#images); the text stays pending, so the doc doesn't replace it.
      const known = new Set(dataImageSources(base.toJSON()));
      if (dataImageSources(parsed).some((src) => !known.has(src))) {
        pending = markdown;
        opts.onRefused?.();
        return false;
      }
      const edited = editor.schema.nodeFromJSON(parsed);
      const tr = editor.state.tr;
      applySourceEdit(tr, base, sinceBase, edited);
      if (tr.docChanged) {
        applying = true;
        editor.view.dispatch(tr);
        applying = false;
      }
      synced = toMarkdown(edited);
      shown = markdown;
    }
    resync();
    return true;
  };

  const onTransaction = ({ transaction }: { transaction: { docChanged: boolean; mapping: Mapping } }) => {
    if (applying || !transaction.docChanged) return;
    sinceBase.appendMapping(transaction.mapping);
    resync();
  };
  // A reload doesn't unmount: apply the edit so the sync extension holds it, and ask to stay.
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (pending === null) return;
    flush();
    event.preventDefault();
  };
  editor.on("transaction", onTransaction);
  window.addEventListener("beforeunload", onBeforeUnload);

  return {
    text: synced,
    edit(markdown: string) {
      pending = markdown;
      clearTimeout(timer);
      timer = setTimeout(flush, SOURCE_SYNC_DELAY_MS);
    },
    /** Applies a pending edit now. */
    flush,
    /** Applies a pending edit now and stops following the doc. */
    stop() {
      flush();
      editor.off("transaction", onTransaction);
      window.removeEventListener("beforeunload", onBeforeUnload);
    },
  };
}

/** Where `needle` occurs in `text` nearest to `near`, or -1. */
function nearestIndex(text: string, needle: string, near: number) {
  let best = -1;
  for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + 1)) {
    if (best === -1 || Math.abs(i - near) < Math.abs(best - near)) best = i;
  }
  return best;
}

/** The caret offset after the text changed from `before` to `after`: it stays beside the same text. */
export function mapCaret(offset: number, before: string, after: string) {
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  if (offset <= prefix) return offset;
  let suffix = 0;
  const room = Math.min(before.length, after.length) - prefix;
  while (suffix < room && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  const delta = after.length - before.length;
  if (offset >= before.length - suffix) return offset + delta;
  // Inside the change: after the text before it, else before the text after it, trying shorter context.
  for (const length of [32, 16, 8, 4]) {
    const lead = before.slice(Math.max(0, offset - length), offset);
    const leadAt = lead ? nearestIndex(after, lead, offset + delta - lead.length) : -1;
    if (leadAt !== -1) return leadAt + lead.length;
    const trail = before.slice(offset, offset + length);
    const trailAt = trail ? nearestIndex(after, trail, offset + delta) : -1;
    if (trailAt !== -1) return trailAt;
  }
  return Math.min(offset, after.length);
}
