import type { JSONContent } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { is } from "@/lib/type-guards";
import {
  getTaskDescriptionSchema,
  parseTaskDescriptionMarkdown,
  serializeTaskDescriptionDocAsMarkdown,
} from "@/lib/tasks/task-description-markdown";

type ProseMirrorDocJson = {
  type: "doc";
  content?: JSONContent[];
};

function isProseMirrorDocJson(value: unknown): value is ProseMirrorDocJson {
  if (!is.record(value) || value.type !== "doc") {
    return false;
  }
  if (value.content === undefined) {
    return true;
  }
  return Array.isArray(value.content);
}

function parseStoredDoc(value: string): ProseMirrorDocJson | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isProseMirrorDocJson(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function createPlainTextTaskDescriptionDoc(text: string) {
  return {
    type: "doc" as const,
    content: [
      text.length > 0
        ? {
            type: "paragraph" as const,
            content: [{ type: "text" as const, text }],
          }
        : { type: "paragraph" as const },
    ],
  };
}

/** Markdown as a doc. Markdown that cannot be made to fit the schema becomes one plain-text paragraph. */
function parseTaskDescriptionMarkdownOrText(markdown: string): JSONContent {
  try {
    return parseTaskDescriptionMarkdown(markdown);
  } catch (error) {
    console.warn("[tasks] Failed to parse markdown task description; falling back to plain-text doc.", error);
    return createPlainTextTaskDescriptionDoc(markdown);
  }
}

function normalizeTaskDescriptionString(value: string): string {
  if (parseStoredDoc(value)) {
    return value;
  }
  return JSON.stringify(parseTaskDescriptionMarkdownOrText(value));
}

/** Turns a written description (doc JSON, or Markdown from an agent) into stored doc JSON. */
export function normalizeTaskDescription(value: string): string;
export function normalizeTaskDescription(value: string | undefined): string | undefined;
export function normalizeTaskDescription(value: string | null): string | null;
export function normalizeTaskDescription(value: string | null | undefined): string | null | undefined;
export function normalizeTaskDescription(value: string | null | undefined): string | null | undefined {
  if (value === undefined || value === null) {
    return value;
  }

  return normalizeTaskDescriptionString(value);
}

/** A stored description as the Markdown agents read. Legacy plain text passes through. */
export function taskDescriptionToMarkdown(value: string): string {
  const doc = parseStoredDoc(value);
  if (!doc) return value;
  try {
    return serializeTaskDescriptionDocAsMarkdown(doc);
  } catch (error) {
    console.warn("[tasks] Failed to serialize task description as markdown; returning stored JSON.", error);
    return value;
  }
}

/** The stored read copy as a schema-valid doc, for a synced doc's first version. A doc outside the schema goes through Markdown; legacy plain text becomes a paragraph. */
export function parseStoredTaskDescription(value: string | undefined): JSONContent {
  const stored = value ? parseStoredDoc(value) : null;
  if (stored) {
    try {
      const doc = getTaskDescriptionSchema().nodeFromJSON(stored);
      doc.check();
      return doc.toJSON() as JSONContent;
    } catch (error) {
      console.warn("[tasks] Stored task description does not fit the schema; syncing it through Markdown.", error);
      return parseTaskDescriptionMarkdownOrText(taskDescriptionToMarkdown(value!));
    }
  }
  return createPlainTextTaskDescriptionDoc(value?.trim() ?? "");
}

/** The description's schema and Markdown form, for the synced doc (convex/lib/collaboration/sync.ts). */
export function taskDescriptionCodec() {
  return {
    schema: getTaskDescriptionSchema(),
    serialize: serializeTaskDescriptionDocAsMarkdown,
    parse: parseTaskDescriptionMarkdownOrText,
  };
}

/** A doc as the stored read copy: null when it holds only an empty paragraph, as the editor saved it. */
export function storedTaskDescription(doc: JSONContent): string | null {
  const blocks = doc.content ?? [];
  const empty = blocks.length === 0 || (blocks.length === 1 && blocks[0].type === "paragraph" && !blocks[0].content?.length);
  return empty ? null : JSON.stringify(doc);
}

/** A `src` that isn't a string, or that a browser reads as `data:`: URL parsing drops tabs and newlines, and leading controls and spaces. */
export const isForbiddenImageSrc = (src: unknown) => src != null && (typeof src !== "string" || /^data:/i.test(src.replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+/, "")));
const srcText = (src: unknown) => (typeof src === "string" ? src : JSON.stringify(src));

/**
 * Every refused image source in a doc's or a step's JSON: a `data:` or non-string `src` on an image
 * node, or a step setting one. Artifacts refuse them (docs/specs/task-artifacts.md#images).
 */
export function dataImageSources(json: unknown, found: string[] = []): string[] {
  if (Array.isArray(json)) json.forEach((item) => dataImageSources(item, found));
  else if (is.record(json)) {
    const attrs = is.record(json.attrs) ? json.attrs : undefined;
    if (json.type === "image" && isForbiddenImageSrc(attrs?.src)) found.push(srcText(attrs!.src));
    if (json.stepType === "attr" && json.attr === "src" && isForbiddenImageSrc(json.value)) found.push(srcText(json.value));
    Object.values(json).forEach((value) => typeof value === "object" && dataImageSources(value, found));
  }
  return found;
}

/** A Markdown artifact's codec, for the editor and the server. ARTIFACT_SCHEMA_EXTENSIONS is the description list, so it is the same. */
export const artifactContentCodec = taskDescriptionCodec;

// 2M cells of Uint32 is 8 MB, well inside a Convex function's memory.
const MAX_LCS_CELLS = 2_000_000;

/** Index pairs of a common subsequence of two key lists: the longest one, unless the changed middle is too large. */
export function matchKeys(a: string[], b: string[]): Array<[number, number]> {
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
