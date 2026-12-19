import { Extension } from "@tiptap/core";
import { skipTrailingNodeMeta } from "@tiptap/extensions";
import { DOMSerializer, type Fragment, type Mark, type Node } from "@tiptap/pm/model";
import { Plugin, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { cn } from "@/lib/utils";

// Two Markdown versions compared as ProseMirror docs (docs/specs/project-artifacts.md#comparing-versions).

/** A changed range: `A` in the older doc, `B` in the newer. A block region covers whole top-level blocks. */
export type DiffRegion = { fromA: number; toA: number; fromB: number; toB: number; inline: boolean };

/** Per block pair, to bound the table's memory. */
const MAX_PAIR_CELLS = 4_000_000;
/** For the whole comparison, about 0.2 s on the main thread; past it, changed blocks show whole. */
const MAX_DOC_CELLS = 10_000_000;
/** Edits closer than this many unchanged characters show as one replacement, so a rewrite doesn't read as letter soup. */
const MIN_UNCHANGED = 5;
/** Blocks this alike (bigram Dice) pair up when blocks were also added or removed around them. */
const MIN_SIMILARITY = 0.5;
/** Such a pair sits at most this far off its place, beyond the count of blocks added or removed. */
const PAIR_BAND = 8;
/** An unalike block in place still pairs, but any alike pair outweighs it. */
const IN_PLACE_WEIGHT = 1e-6;
/** Per gap of unequal blocks: its two pairing tables take 16 bytes a cell. */
const MAX_GAP_CELLS = 1_000_000;

type Budget = { cells: number };

/** The equal prefix (`< start`) and suffix (from `endA` / `endB`) of two sequences. */
function commonEnds<T>(a: readonly T[], b: readonly T[], eq: (x: T, y: T) => boolean) {
  let start = 0;
  while (start < a.length && start < b.length && eq(a[start], b[start])) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && eq(a[endA - 1], b[endB - 1])) {
    endA--;
    endB--;
  }
  return { start, endA, endB };
}

/** The index pairs of the equal prefix and suffix, with `middle` between them. */
function withEnds(lengthA: number, { start, endA, endB }: ReturnType<typeof commonEnds>, middle: [number, number][] = []): [number, number][] {
  const pairs: [number, number][] = [];
  for (let k = 0; k < start; k++) pairs.push([k, k]);
  pairs.push(...middle);
  for (let k = 0; k < lengthA - endA; k++) pairs.push([endA + k, endB + k]);
  return pairs;
}

/** Index pairs of a longest common subsequence, in order; null when it would spend more than the budget. Ties delete first. */
function lcs<T>(a: readonly T[], b: readonly T[], eq: (x: T, y: T) => boolean, budget: Budget): [number, number][] | null {
  const ends = commonEnds(a, b, eq);
  const { start, endA, endB } = ends;
  const n = endA - start;
  const m = endB - start;
  if (n * m > Math.min(MAX_PAIR_CELLS, budget.cells)) return null;
  budget.cells -= n * m;
  // length[i][j]: the LCS of a[start + i..endA] and b[start + j..endB].
  const width = m + 1;
  const length = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      length[i * width + j] = eq(a[start + i], b[start + j])
        ? length[(i + 1) * width + j + 1] + 1
        : Math.max(length[(i + 1) * width + j], length[i * width + j + 1]);
    }
  }
  const middle: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (eq(a[start + i], b[start + j]) && length[i * width + j] === length[(i + 1) * width + j + 1] + 1) middle.push([start + i++, start + j++]);
    else if (length[(i + 1) * width + j] >= length[i * width + j + 1]) i++;
    else j++;
  }
  return withEnds(a.length, ends, middle);
}

/**
 * Past the budget, blocks still anchor where they're surely equal: the equal ends, and between them the blocks found
 * once on each side, in order (patience diff: the longest increasing run of their positions).
 */
function uniqueAnchors(a: readonly string[], b: readonly string[]): [number, number][] {
  const ends = commonEnds(a, b, (x, y) => x === y);
  const counts = (keys: readonly string[], from: number, to: number) => {
    const count = new Map<string, number>();
    for (let k = from; k < to; k++) count.set(keys[k], (count.get(keys[k]) ?? 0) + 1);
    return count;
  };
  const inA = counts(a, ends.start, ends.endA);
  const inB = counts(b, ends.start, ends.endB);
  const positionInB = new Map<string, number>();
  for (let j = ends.start; j < ends.endB; j++) if (inB.get(b[j]) === 1) positionInB.set(b[j], j);
  const candidates: [number, number][] = [];
  for (let i = ends.start; i < ends.endA; i++) {
    const j = positionInB.get(a[i]);
    if (j !== undefined && inA.get(a[i]) === 1) candidates.push([i, j]);
  }
  // tails[k]: the candidate ending the best run of length k + 1; previous: each candidate's predecessor in its run.
  const tails: number[] = [];
  const previous: number[] = [];
  candidates.forEach(([, j], index) => {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (candidates[tails[mid]][1] < j) low = mid + 1;
      else high = mid;
    }
    previous[index] = low > 0 ? tails[low - 1] : -1;
    tails[low] = index;
  });
  const run: [number, number][] = [];
  for (let index = tails.at(-1) ?? -1; index >= 0; index = previous[index]) run.unshift(candidates[index]);
  return withEnds(a.length, ends, run);
}

const markKey = (marks: readonly Mark[]) => marks.map((mark) => mark.type.name + JSON.stringify(mark.attrs)).join("|");
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * One token per character as people see it (an emoji, a letter with its accent), marks included so a bold-only edit
 * shows. `offsets[k]` is token k's position in the block's content. Null for nested inline content.
 */
function inlineTokens(block: Node, markId: (marks: readonly Mark[]) => number): { tokens: string[]; offsets: number[] } | null {
  const tokens: string[] = [];
  const offsets: number[] = [];
  let nested = false;
  block.forEach((child, offset) => {
    if (child.isText) {
      // A short id: a link's whole href in every character's key would cost quadratic work.
      const marks = markId(child.marks);
      for (const { segment, index } of graphemes.segment(child.text!)) {
        tokens.push(`${segment}\u0000${marks}`);
        offsets.push(offset + index);
      }
    } else if (child.isLeaf) {
      tokens.push(`<${child.type.name}${JSON.stringify(child.attrs)}>\u0000${markId(child.marks)}`);
      offsets.push(offset);
    } else nested = true;
  });
  offsets.push(block.content.size);
  return nested ? null : { tokens, offsets };
}

/**
 * Changes between two textblocks, at `startA` / `startB` (their content starts); null for nested inline content.
 * Past the budget, what lies between their equal ends shows as one replacement.
 */
function diffInline(a: Node, startA: number, b: Node, startB: number, budget: Budget): DiffRegion[] | null {
  const markIds = new Map<string, number>();
  const markId = (marks: readonly Mark[]) => {
    const key = markKey(marks);
    return markIds.get(key) ?? markIds.set(key, markIds.size).size - 1;
  };
  const sideA = inlineTokens(a, markId);
  const sideB = inlineTokens(b, markId);
  if (!sideA || !sideB) return null;
  // As numbers, the matcher compares far faster than strings.
  const ids = new Map<string, number>();
  const intern = (token: string) => ids.get(token) ?? ids.set(token, ids.size).size - 1;
  const tokensA = sideA.tokens.map(intern);
  const tokensB = sideB.tokens.map(intern);
  const { offsets: offsetsA } = sideA;
  const { offsets: offsetsB } = sideB;
  const same = (x: number, y: number) => x === y;
  const pairs = lcs(tokensA, tokensB, same, budget) ?? withEnds(tokensA.length, commonEnds(tokensA, tokensB, same));
  const changes: DiffRegion[] = [];
  let i = 0;
  let j = 0;
  for (const [matchA, matchB] of [...pairs, [tokensA.length, tokensB.length]]) {
    if (matchA > i || matchB > j) {
      const last = changes.at(-1);
      if (last && i - last.toA < MIN_UNCHANGED) Object.assign(last, { toA: matchA, toB: matchB });
      else changes.push({ fromA: i, toA: matchA, fromB: j, toB: matchB, inline: true });
    }
    i = matchA + 1;
    j = matchB + 1;
  }
  return changes.flatMap((change) => {
    let { fromA, toA, fromB, toB } = change;
    // A tie in the matcher can leave equal letters at a merged replacement's ends.
    while (fromA < toA && fromB < toB && tokensA[fromA] === tokensB[fromB]) {
      fromA++;
      fromB++;
    }
    while (toA > fromA && toB > fromB && tokensA[toA - 1] === tokensB[toB - 1]) {
      toA--;
      toB--;
    }
    if (fromA === toA && fromB === toB) return [];
    return [{ fromA: startA + offsetsA[fromA], toA: startA + offsetsA[toA], fromB: startB + offsetsB[fromB], toB: startB + offsetsB[toB], inline: true }];
  });
}

const nodeKey = (node: Node) => JSON.stringify(node.toJSON());
const shapeKey = (node: Node) => node.type.name + JSON.stringify(node.attrs);
const childrenOf = (node: Node) => Array.from({ length: node.childCount }, (_, index) => node.child(index));
// The code block view shows a Mermaid diagram, not its source, so a source-level highlight would be invisible.
const comparesInside = (node: Node) => !node.isLeaf && !(node.type.name === "codeBlock" && node.attrs.language === "mermaid");

const bigrams = (text: string) => {
  const set = new Set<string>();
  for (let k = 0; k < text.length - 1; k++) set.add(text.slice(k, k + 2));
  return set;
};
const similarity = (x: Set<string>, y: Set<string>) => {
  if (x.size + y.size === 0) return 1;
  let shared = 0;
  for (const gram of x) if (y.has(gram)) shared++;
  return (2 * shared) / (x.size + y.size);
};

/**
 * Pairs the unequal children between two anchors, by the most total likeness: a pair must be alike, so an edited
 * block is compared with its own old version, not with a new neighbor. With the same count on each side, a block in
 * place of the same shape may pair too (a table cell, a rewrite), unless a closer match exists. Too costly for the
 * budget, the same count pairs in place and otherwise nothing pairs.
 */
function pairGap(gapA: Node[], gapB: Node[], budget: Budget): [number, number][] {
  const shapesA = gapA.map(shapeKey);
  const shapesB = gapB.map(shapeKey);
  const n = gapA.length;
  const m = gapB.length;
  const inPlace = () => gapA.flatMap((_, k) => (shapesA[k] === shapesB[k] ? [[k, k] as [number, number]] : []));
  if (n * m > MAX_GAP_CELLS) return n === m ? inPlace() : [];
  const gramsA = gapA.map((node) => bigrams(node.textContent));
  const gramsB = gapB.map((node) => bigrams(node.textContent));
  // Only |n - m| blocks were added or removed, so a pair lies near its place. Each likeness scans an older block's bigrams.
  const band = Math.abs(n - m) + PAIR_BAND;
  const cost = n * m + gramsA.reduce((sum, grams) => sum + Math.max(1, grams.size), 0) * Math.min(m, 2 * band + 1);
  if (cost > budget.cells) return n === m ? inPlace() : [];
  budget.cells -= cost;
  // weight[x][y]: how much pairing x with y is worth; 0 means it can't pair.
  const weight = new Float64Array(n * m);
  for (let x = 0; x < n; x++) {
    for (let y = Math.max(0, x - band); y < Math.min(m, x + band + 1); y++) {
      if (shapesA[x] !== shapesB[y]) continue;
      const likeness = similarity(gramsA[x], gramsB[y]);
      weight[x * m + y] = likeness >= MIN_SIMILARITY ? likeness : n === m && x === y ? IN_PLACE_WEIGHT : 0;
    }
  }
  // best[x][y]: the most total weight pairing gapA[x..] with gapB[y..] in order.
  const width = m + 1;
  const best = new Float64Array((n + 1) * width);
  for (let x = n - 1; x >= 0; x--) {
    for (let y = m - 1; y >= 0; y--) {
      const skip = Math.max(best[(x + 1) * width + y], best[x * width + y + 1]);
      const w = weight[x * m + y];
      best[x * width + y] = w > 0 ? Math.max(skip, w + best[(x + 1) * width + y + 1]) : skip;
    }
  }
  const pairs: [number, number][] = [];
  for (let x = 0, y = 0; x < n && y < m; ) {
    const w = weight[x * m + y];
    if (w > 0 && best[x * width + y] === w + best[(x + 1) * width + y + 1]) pairs.push([x++, y++]);
    else if (best[(x + 1) * width + y] >= best[x * width + y + 1]) x++;
    else y++;
  }
  return pairs;
}

/**
 * Changes between the children of `a` and `b` (content at `startA` / `startB`). Equal children anchor; between
 * anchors, paired children are compared inside, and the rest are deleted or inserted whole. Nested, that last case
 * returns null: the caller shows the whole top-level block instead.
 */
function diffChildren(a: Node, startA: number, b: Node, startB: number, topLevel: boolean, budget: Budget): DiffRegion[] | null {
  const childrenA = childrenOf(a);
  const childrenB = childrenOf(b);
  const keysA = childrenA.map(nodeKey);
  const keysB = childrenB.map(nodeKey);
  const anchors = lcs(keysA, keysB, (x, y) => x === y, budget) ?? uniqueAnchors(keysA, keysB);
  const posA = [startA];
  const posB = [startB];
  childrenA.forEach((child, index) => posA.push(posA[index] + child.nodeSize));
  childrenB.forEach((child, index) => posB.push(posB[index] + child.nodeSize));

  const regions: DiffRegion[] = [];
  let pending: DiffRegion | null = null;
  const remove = (fromA: number, toA: number, fromB: number, toB: number) => {
    if (pending) Object.assign(pending, { toA, toB });
    else pending = { fromA, toA, fromB, toB, inline: false };
  };
  const flush = () => {
    if (pending) regions.push(pending);
    pending = null;
  };

  let i = 0;
  let j = 0;
  for (const [anchorA, anchorB] of [...anchors, [childrenA.length, childrenB.length]]) {
    const gapA = childrenA.slice(i, anchorA);
    const gapB = childrenB.slice(j, anchorB);
    let gi = 0;
    let gj = 0;
    for (const [pairA, pairB] of [...pairGap(gapA, gapB, budget), [gapA.length, gapB.length]]) {
      // Unpaired children before this pair: deleted and inserted whole.
      if (pairA > gi || pairB > gj) remove(posA[i + gi], posA[i + pairA], posB[j + gj], posB[j + pairB]);
      if (pairA < gapA.length) {
        const fromA = posA[i + pairA];
        const fromB = posB[j + pairB];
        const x = gapA[pairA];
        const y = gapB[pairB];
        // In place past the budget, an equal pair can still come up: it is never a change.
        const inner = keysA[i + pairA] === keysB[j + pairB]
          ? []
          : !comparesInside(x)
          ? null
          : x.isTextblock
            ? diffInline(x, fromA + 1, y, fromB + 1, budget)
            : diffChildren(x, fromA + 1, y, fromB + 1, false, budget);
        if (inner) {
          flush();
          regions.push(...inner);
        } else remove(fromA, fromA + x.nodeSize, fromB, fromB + y.nodeSize);
      }
      gi = pairA + 1;
      gj = pairB + 1;
    }
    flush();
    i = anchorA + 1;
    j = anchorB + 1;
  }
  return !topLevel && regions.some((region) => !region.inline) ? null : regions;
}

/**
 * What changed from `a` to `b`, in order. A change inside one paragraph, heading, or table cell stays exact to the
 * letter; added, removed, or restructured blocks show as the old and new top-level blocks.
 * ponytail: synchronous, bounded by MAX_DOC_CELLS; move to a worker if huge artifacts need finer diffs.
 */
export const diffDocs = (a: Node, b: Node, maxCells = MAX_DOC_CELLS): DiffRegion[] => diffChildren(a, 0, b, 0, true, { cells: maxCells })!;

const DELETED_CLASS = "bg-destructive/30 no-underline box-decoration-clone";
const INSERTED_CLASS = "bg-success/30 no-underline box-decoration-clone";
// An opaque block (an image, a diagram) covers its fill; the outline stays outside it. Important: the image
// node's own stylesheet sets a transparent outline.
const DELETED_BLOCK_CLASS = cn("rounded-sm outline-2 outline-offset-2 outline-destructive/60!", DELETED_CLASS);
const INSERTED_BLOCK_CLASS = cn("rounded-sm outline-2 outline-offset-2 outline-success/60!", INSERTED_CLASS);

const srLabel = (text: string) => {
  const label = document.createElement("span");
  label.className = "sr-only";
  // Between blocks, the editor's `position: relative` on its children would put it back in flow.
  label.style.position = "absolute";
  label.textContent = text;
  return label;
};

// Serialized without the editor's node views: a task's checkbox would be live.
const deletedDom = (serializer: DOMSerializer, content: Fragment, block: boolean) => {
  const dom = document.createElement(block ? "div" : "del");
  dom.className = block ? DELETED_BLOCK_CLASS : DELETED_CLASS;
  dom.dataset.diff = "deleted";
  if (!block) dom.append(srLabel("Deleted: "));
  dom.append(serializer.serializeFragment(content));
  dom.querySelectorAll("input").forEach((input) => (input.disabled = true));
  return dom;
};

// No marks: a widget otherwise takes its new neighbor's, a link or bold.
const widget = (pos: number, toDom: () => HTMLElement, side: number) => Decoration.widget(pos, toDom, { side, marks: [], ignoreSelection: true });

/** Decorations that draw the comparison on the newer doc: each deletion in red right before its insertion in green. */
export function diffDecorations(a: Node, b: Node, regions: DiffRegion[], serializer: DOMSerializer): DecorationSet {
  const decorations: Decoration[] = [];
  for (const region of regions) {
    const { fromA, toA, fromB, toB, inline } = region;
    if (toA > fromA) {
      const $from = a.resolve(fromA);
      const content = inline ? $from.parent.content.cut($from.parentOffset, a.resolve(toA).parentOffset) : a.slice(fromA, toA).content;
      // A deleted block's label sits outside it, so its first paragraph keeps the first child's margin.
      if (!inline) decorations.push(widget(fromB, () => srLabel("Deleted: "), -3));
      decorations.push(widget(fromB, () => deletedDom(serializer, content, !inline), -2));
    }
    if (toB <= fromB) continue;
    decorations.push(widget(fromB, () => srLabel("Inserted: "), -1));
    if (inline) {
      decorations.push(Decoration.inline(fromB, toB, { nodeName: "ins", class: INSERTED_CLASS, "data-diff": "inserted" }));
      continue;
    }
    b.nodesBetween(fromB, toB, (node, pos) => {
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: INSERTED_BLOCK_CLASS, "data-diff": "inserted" }));
      return false;
    });
  }
  return DecorationSet.create(b, decorations);
}

/** Draws the comparison with `older` (doc JSON) on the shown doc, and redraws whenever that doc changes. */
export function versionDiffPlugin(older: unknown) {
  let olderDoc: Node | null = null;
  const draw = (state: EditorState) => {
    olderDoc ??= state.schema.nodeFromJSON(older);
    return diffDecorations(olderDoc, state.doc, diffDocs(olderDoc, state.doc), DOMSerializer.fromSchema(state.schema));
  };
  return new Plugin<DecorationSet>({
    state: { init: (_config, state) => draw(state), apply: (tr, set, _old, state) => (tr.docChanged ? draw(state) : set) },
    props: {
      decorations(state) {
        return this.getState(state);
      },
    },
  });
}

/** The comparison as an editor extension, for a read-only editor showing the newer version. */
export const versionDiffExtension = (older: unknown) =>
  Extension.create({
    name: "artifactVersionDiff",
    addProseMirrorPlugins: () => [versionDiffPlugin(older)],
    // The shown doc must stay the newer version: the editor would append a trailing paragraph after a code block.
    dispatchTransaction({ transaction, next }) {
      transaction.setMeta(skipTrailingNodeMeta, true);
      next(transaction);
    },
  });
