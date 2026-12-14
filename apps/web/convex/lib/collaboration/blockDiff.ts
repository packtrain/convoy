import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";

// Top-level block diffing for synced docs (docs/specs/collaborative-documents.md).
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
  a.forEach((key, i) => {
    const list = positions.get(key);
    if (list) list.push(i);
    else positions.set(key, [i]);
  });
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

/** Where two fragments differ: `start` in both, `endA` in `a`, `endB` in `b`. Null when they are equal. */
export function diffFragmentRange(a: Fragment, b: Fragment): { start: number; endA: number; endB: number } | null {
  const start = a.findDiffStart(b);
  const end = a.findDiffEnd(b);
  if (start === null || !end) return null;
  let { a: endA, b: endB } = end;
  // Repeated content can put the end before the start; widen both ends by the overlap.
  const overlap = start - Math.min(endA, endB);
  if (overlap > 0) {
    endA += overlap;
    endB += overlap;
  }
  return { start, endA, endB };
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
    const range = diffFragmentRange(oldFragment, newFragment);
    if (!range) continue;
    const { start, endA, endB } = range;
    const base = offsets[oldFrom];
    const slice = current.type.create(null, newFragment).slice(start, endB);
    tr.replace(base + start, base + endA, slice);
  }
  return tr.steps.length > 0 ? tr : null;
}
