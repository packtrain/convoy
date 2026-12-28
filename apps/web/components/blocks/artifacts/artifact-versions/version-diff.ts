import { Extension } from "@tiptap/core";
import { skipTrailingNodeMeta } from "@tiptap/extensions";
import { DOMSerializer, type Fragment, type Mark, type Node } from "@tiptap/pm/model";
import { Plugin, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { isMermaidLanguage } from "@/lib/editor/code-block-languages";
import { cn } from "@/lib/utils";

// Two Markdown versions compared as ProseMirror docs (docs/specs/project-artifacts.md#comparing-versions).

/**
 * A changed range: `A` in the older doc, `B` in the newer. A block region covers whole sibling blocks in one parent.
 * In code, `blanksA` / `blanksB` hold where each changed blank line starts.
 */
export type DiffRegion = { fromA: number; toA: number; fromB: number; toB: number; inline: boolean; blanksA?: number[]; blanksB?: number[] };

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
 * shows; in code, one per line, with its newline. `offsets[k]` is token k's position in the block's content. Null for
 * nested inline content.
 */
function inlineTokens(block: Node, markId: (marks: readonly Mark[]) => number): { tokens: string[]; offsets: number[] } | null {
  const tokens: string[] = [];
  const offsets: number[] = [];
  if (block.type.spec.code) {
    let offset = 0;
    for (const line of block.textContent.split("\n")) {
      tokens.push(line);
      offsets.push(offset);
      offset += line.length + 1;
    }
    offsets.push(block.content.size);
    return { tokens, offsets };
  }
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
  // One unchanged code line keeps two runs of changed lines apart.
  const code = !!a.type.spec.code;
  const minUnchanged = code ? 1 : MIN_UNCHANGED;
  const changes: DiffRegion[] = [];
  let i = 0;
  let j = 0;
  for (const [matchA, matchB] of [...pairs, [tokensA.length, tokensB.length]]) {
    if (matchA > i || matchB > j) {
      const last = changes.at(-1);
      if (last && i - last.toA < minUnchanged) Object.assign(last, { toA: matchA, toB: matchB });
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
    // Code lines changed up to the end take the newline before them: the last line has none of its own.
    const lineStart = (offsets: number[], from: number, to: number, count: number) => offsets[from] - (code && from > 0 && from < to && to === count ? 1 : 0);
    const blanks = (lines: string[], offsets: number[], from: number, to: number, start: number) =>
      lines.slice(from, to).flatMap((line, k) => (line ? [] : [start + offsets[from + k]]));
    return [
      {
        fromA: startA + lineStart(offsetsA, fromA, toA, tokensA.length),
        toA: startA + offsetsA[toA],
        fromB: startB + lineStart(offsetsB, fromB, toB, tokensB.length),
        toB: startB + offsetsB[toB],
        inline: true,
        ...(code && { blanksA: blanks(sideA.tokens, offsetsA, fromA, toA, startA), blanksB: blanks(sideB.tokens, offsetsB, fromB, toB, startB) }),
      },
    ];
  });
}

const nodeKey = (node: Node) => JSON.stringify(node.toJSON());
const shapeKey = (node: Node) => node.type.name + JSON.stringify(node.attrs);
const childrenOf = (node: Node) => Array.from({ length: node.childCount }, (_, index) => node.child(index));
// The code block view shows a Mermaid diagram, not its source, so a source-level highlight would be invisible.
const comparesInside = (node: Node) => !node.isLeaf && !(node.type.name === "codeBlock" && isMermaidLanguage(node.attrs.language));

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
 * anchors, paired children are compared inside, and the rest are deleted or inserted whole. Nested with no child
 * anchored or paired, returns null: the caller shows the old and new parent instead.
 */
function diffChildren(a: Node, startA: number, b: Node, startB: number, topLevel: boolean, budget: Budget): DiffRegion[] | null {
  const role = a.type.spec.tableRole;
  // Cells map by column, so each value stays under its header; with another column count, no mapping is reliable.
  if (role === "table" && a.firstChild?.childCount !== b.firstChild?.childCount) return null;
  if (role === "row") return diffCells(a, startA, b, startB, budget);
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
  let kept = anchors.length > 0;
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
        kept = true;
        const fromA = posA[i + pairA];
        const fromB = posB[j + pairB];
        const x = gapA[pairA];
        const y = gapB[pairB];
        // In place past the budget, an equal pair can still come up: it is never a change.
        const inner = diffPair(x, fromA, y, fromB, keysA[i + pairA] === keysB[j + pairB], budget);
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
  return topLevel || kept ? regions : null;
}

/** Changes inside a pair of blocks at `fromA` / `fromB`; null when it shows whole. */
function diffPair(x: Node, fromA: number, y: Node, fromB: number, equal: boolean, budget: Budget): DiffRegion[] | null {
  if (equal) return [];
  if (!comparesInside(x)) return null;
  return x.isTextblock ? diffInline(x, fromA + 1, y, fromB + 1, budget) : diffChildren(x, fromA + 1, y, fromB + 1, false, budget);
}

/** A row's cells, column by column; null when a cell can't be compared in place, so the row shows whole. */
function diffCells(a: Node, startA: number, b: Node, startB: number, budget: Budget): DiffRegion[] | null {
  if (a.childCount !== b.childCount) return null;
  const regions: DiffRegion[] = [];
  let posA = startA;
  let posB = startB;
  for (let k = 0; k < a.childCount; k++) {
    const x = a.child(k);
    const y = b.child(k);
    const inner = shapeKey(x) === shapeKey(y) ? diffPair(x, posA, y, posB, x.eq(y), budget) : null;
    if (!inner) return null;
    regions.push(...inner);
    posA += x.nodeSize;
    posB += y.nodeSize;
  }
  return regions;
}

/**
 * What changed from `a` to `b`, in order. A change inside one paragraph, heading, or table cell stays exact to the
 * letter, and in code to the line; an added or removed block, list item, or table row shows whole.
 * ponytail: synchronous, bounded by MAX_DOC_CELLS; move to a worker if huge artifacts need finer diffs.
 */
export const diffDocs = (a: Node, b: Node, maxCells = MAX_DOC_CELLS): DiffRegion[] => diffChildren(a, 0, b, 0, true, { cells: maxCells })!;

const DELETED_CLASS = "bg-destructive/30 no-underline box-decoration-clone";
const INSERTED_CLASS = "bg-success/30 no-underline box-decoration-clone";
// A text block gets the fill only; an opaque one (an image, a diagram) covers it, so it gets an outline outside it.
// Important: the image node's own stylesheet sets a transparent outline. Rows tint every cell, since header cells
// have their own fill. The fill and square corners are important: a code block, image, or diagram has its own.
// The fill bleeds past the text in box-shadows, which leave layout alone; `--diff-ring` keeps it under the active ring.
// --diff-fill is the /30 fill made opaque, so the ring under it can't show through.
const DELETED_FILL = "bg-destructive/30! [--diff-fill:color-mix(in_srgb,var(--color-destructive)_30%,var(--background))]";
const INSERTED_FILL = "bg-success/30! [--diff-fill:color-mix(in_srgb,var(--color-success)_30%,var(--background))]";
const BLEED = "shadow-(--diff-bleed) [--diff-bleed:-0.5rem_0_var(--diff-fill),0.5rem_0_var(--diff-fill)] [--diff-ring:var(--diff-bleed),-0.5rem_0_0_2px_var(--ring),0.5rem_0_0_2px_var(--ring)]";
// A list item's marker sits in its list's 1.5em padding: the fill reaches past it.
const ITEM_BLEED =
  "shadow-(--diff-bleed) [--diff-bleed:calc(-1.5em_-_0.5rem)_0_var(--diff-fill),0.5rem_0_var(--diff-fill)] [--diff-ring:var(--diff-bleed),calc(-1.5em_-_0.5rem)_0_0_2px_var(--ring),0.5rem_0_0_2px_var(--ring)]";
const OPAQUE = "outline-2 outline-offset-[0.5rem] shadow-[0_0_0_0.5rem_var(--diff-fill)] [--diff-ring:0_0_0_0.5rem_var(--diff-fill),0_0_0_calc(0.5rem_+_4px)_var(--ring)]";
const BLOCK_CLASS = {
  deleted: { fill: DELETED_FILL, opaque: `outline-destructive/60! ${OPAQUE}`, row: "*:bg-destructive/30!", cell: "bg-destructive/30!" },
  inserted: { fill: INSERTED_FILL, opaque: `outline-success/60! ${OPAQUE}`, row: "*:bg-success/30!", cell: "bg-success/30!" },
};
const blockClass = (node: Node, side: keyof typeof BLOCK_CLASS) => {
  const role = node.type.spec.tableRole;
  const { fill, opaque, row, cell } = BLOCK_CLASS[side];
  if (role === "row") return row;
  if (role === "cell" || role === "header_cell") return cell;
  if (!comparesInside(node)) return cn("rounded-none!", fill, opaque);
  // A code block's own padded box is its fill, as wide as an unchanged one's.
  if (node.type.name === "codeBlock") return cn("rounded-none!", fill);
  return cn("rounded-none!", fill, node.type.name === "listItem" ? ITEM_BLEED : BLEED);
};
const TEXT_HOSTS = "p, h1, h2, h3, h4, h5, h6, pre";

const srLabel = (text: string) => {
  const label = document.createElement("span");
  label.className = "sr-only";
  // The editor's `position: relative` on blocks would otherwise put it back in flow.
  label.style.position = "absolute";
  label.textContent = text;
  return label;
};

/** A changed link's hover text: its target, and its own title when it has one. */
const linkTooltip = (href: string, title: string | null | undefined) => (title ? `${href} (${title})` : href);

/** Shows each deleted link's target on hover. */
const titleLinks = (dom: HTMLElement) =>
  dom.querySelectorAll("a[href]").forEach((link) => link.setAttribute("title", linkTooltip(link.getAttribute("href")!, link.getAttribute("title"))));

// Serialized without the editor's node views: a task's checkbox would be live.
const disableInputs = (dom: HTMLElement) => dom.querySelectorAll("input").forEach((input) => (input.disabled = true));

/** A blank code line has nothing to tint: a visible mark stands in. */
const blankMark = (className = "") => {
  const dom = document.createElement("span");
  dom.className = className;
  const glyph = document.createElement("span");
  glyph.ariaHidden = "true";
  glyph.textContent = "↵";
  dom.append(srLabel("blank line"), glyph);
  return dom;
};

/**
 * Deleted text. In code, on lines of its own (`before` / `after`: the newlines it needs), with a mark at each blank
 * line (`blanks`, offsets in `text`).
 */
const deletedInline = (serializer: DOMSerializer, content: Fragment, code: { before: string; after: string; blanks: number[] } | null) => {
  const dom = document.createElement("del");
  dom.className = DELETED_CLASS;
  dom.dataset.diff = "deleted";
  dom.append(srLabel("Deleted: "));
  if (code) {
    // ProseMirror's own stylesheet sets widgets to `white-space: normal`, which would join the lines.
    dom.style.whiteSpace = "inherit";
    // Code has no marks: its text is all there is.
    const text = content.textBetween(0, content.size);
    let last = 0;
    dom.append(code.before);
    for (const blank of code.blanks) {
      dom.append(text.slice(last, blank), blankMark());
      last = blank;
    }
    dom.append(text.slice(last), code.after);
    return dom;
  }
  dom.append(serializer.serializeFragment(content));
  titleLinks(dom);
  return dom;
};

/** A deleted block as itself, so it fits its list or table; one with no text (an image) gets a box for its label. */
const deletedBlock = (serializer: DOMSerializer, node: Node, labeled: boolean, ordinal: number | null) => {
  let dom = serializer.serializeNode(node) as HTMLElement;
  let host = dom.matches(TEXT_HOSTS) ? dom : dom.querySelector(TEXT_HOSTS);
  if (!host) {
    host = document.createElement("div");
    host.append(dom);
    dom = host as HTMLElement;
  }
  dom.className = cn(dom.className, blockClass(node, "deleted"));
  dom.dataset.diff = "deleted";
  if (ordinal !== null) dom.setAttribute("value", String(ordinal));
  // ProseMirror's own stylesheet sets widgets to `white-space: normal`, which would join a code block's lines.
  dom.style.whiteSpace = "inherit";
  if (labeled) host.prepend(srLabel("Deleted: "));
  titleLinks(dom);
  disableInputs(dom);
  return dom;
};

/** Each inserted link's target, shown on hover: in `parent`'s content from `from` to `to`, at doc position `start`. */
const linkTitles = (parent: Node, start: number, from: number, to: number, decorations: Decoration[]) =>
  parent.nodesBetween(from, to, (node, offset) => {
    const link = node.isInline ? node.marks.find((mark) => mark.type.name === "link") : undefined;
    if (link) decorations.push(Decoration.inline(start + Math.max(offset, from), start + Math.min(offset + node.nodeSize, to), { title: linkTooltip(link.attrs.href, link.attrs.title) }));
  });

/** Where an inserted block's label goes: its first text, or before it when it has none or hides it (a diagram). */
const labelPos = (node: Node, pos: number) => {
  if (node.isTextblock) return comparesInside(node) ? pos + 1 : pos;
  let at = pos;
  let found = false;
  node.descendants((child, offset) => {
    if (!found && child.isTextblock) {
      found = true;
      if (comparesInside(child)) at = pos + offset + 2;
    }
    return !found;
  });
  return at;
};

// No marks: a widget otherwise takes its new neighbor's, a link or bold.
const widget = (pos: number, toDom: () => HTMLElement, side: number) => Decoration.widget(pos, toDom, { side, marks: [], ignoreSelection: true });

/** Each piece of a change carries this attribute, set to the change's index, for change navigation. */
export const CHANGE_ATTR = "data-diff-change";

/** Decorations that draw the comparison on the newer doc: each deletion in red right before its insertion in green. */
export function diffDecorations(a: Node, b: Node, regions: DiffRegion[], serializer: DOMSerializer): DecorationSet {
  const decorations: Decoration[] = [];
  for (const [change, region] of regions.entries()) {
    const { fromA, toA, fromB, toB, inline } = region;
    const tag = { [CHANGE_ATTR]: String(change) };
    const tagged = (dom: HTMLElement) => {
      dom.setAttribute(CHANGE_ATTR, tag[CHANGE_ATTR]);
      return dom;
    };
    const $fromB = b.resolve(fromB);
    const parentB = $fromB.parent;
    const startB = $fromB.start();
    const code = inline && !!parentB.type.spec.code;
    if (toA > fromA) {
      // The changed range's siblings: inline nodes or whole blocks, in one parent.
      const $fromA = a.resolve(fromA);
      const startA = $fromA.start();
      const content = $fromA.parent.content.cut(fromA - startA, toA - startA);
      if (inline) {
        // In code, deleted lines sit on lines of their own: they get the newlines the shown text lacks around them.
        const text = content.textBetween(0, content.size);
        const charAt = (offset: number) => (offset >= 0 && offset < parentB.content.size ? parentB.textBetween(offset, offset + 1) : "");
        const blanks = (region.blanksA ?? []).map((blank) => blank - fromA);
        // A mark at the very end takes the line its newline opened.
        const endsOnLine = !text.endsWith("\n") || blanks.at(-1) === text.length;
        const lines = code && {
          before: !text.startsWith("\n") && !["", "\n"].includes(charAt(fromB - startB - 1)) ? "\n" : "",
          // A new blank line at the same place is content too: its mark shows before its newline.
          after: endsOnLine && (region.blanksB?.[0] === fromB || !["", "\n"].includes(charAt(fromB - startB))) ? "\n" : "",
          blanks,
        };
        decorations.push(widget(fromB, () => tagged(deletedInline(serializer, content, lines || null)), -2));
      } else {
        // In an ordered list, a deleted item keeps its old number, and the next item its new one.
        const ordered = $fromA.parent.type.name === "orderedList";
        const first = ordered ? ($fromA.parent.attrs.start as number) + $fromA.index() : null;
        content.forEach((node, _offset, index) =>
          decorations.push(widget(fromB, () => tagged(deletedBlock(serializer, node, index === 0, first === null ? null : first + index)), -2))
        );
        if (ordered && $fromB.index() < parentB.childCount) {
          const next = parentB.child($fromB.index());
          decorations.push(Decoration.node(fromB, fromB + next.nodeSize, { value: String((parentB.attrs.start as number) + $fromB.index()) }));
        }
      }
    }
    if (toB <= fromB) continue;
    if (inline) {
      decorations.push(widget(fromB, () => srLabel("Inserted: "), -1));
      decorations.push(Decoration.inline(fromB, toB, { nodeName: "ins", class: INSERTED_CLASS, "data-diff": "inserted", ...tag }));
      for (const blank of region.blanksB ?? []) decorations.push(widget(blank, () => tagged(blankMark(INSERTED_CLASS)), -1));
      linkTitles(parentB, startB, fromB - startB, toB - startB, decorations);
      continue;
    }
    // Only the range's own siblings: scanning the whole parent per insertion would be quadratic in a long list.
    for (let index = $fromB.index(), pos = fromB; pos < toB; index++) {
      const node = parentB.child(index);
      if (pos === fromB) decorations.push(widget(labelPos(node, pos), () => srLabel("Inserted: "), -1));
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: blockClass(node, "inserted"), "data-diff": "inserted", ...tag }));
      linkTitles(node, pos + 1, 0, node.content.size, decorations);
      pos += node.nodeSize;
    }
  }
  return DecorationSet.create(b, decorations);
}

/**
 * Draws the comparison with `older` (doc JSON) on the shown doc, and redraws whenever that doc changes.
 * `onChanges` gets the change count once the view shows it, and again when a redraw changes it.
 */
export function versionDiffPlugin(older: unknown, onChanges?: (count: number) => void) {
  let olderDoc: Node | null = null;
  let count = 0;
  let reported: number | null = null;
  const draw = (state: EditorState) => {
    olderDoc ??= state.schema.nodeFromJSON(older);
    const regions = diffDocs(olderDoc, state.doc);
    count = regions.length;
    return diffDecorations(olderDoc, state.doc, regions, DOMSerializer.fromSchema(state.schema));
  };
  const report = () => {
    if (count !== reported) onChanges?.((reported = count));
  };
  return new Plugin<DecorationSet>({
    state: { init: (_config, state) => draw(state), apply: (tr, set, _old, state) => (tr.docChanged ? draw(state) : set) },
    view: () => {
      report();
      return { update: report };
    },
    props: {
      decorations(state) {
        return this.getState(state);
      },
    },
  });
}

/** The comparison as an editor extension, for a read-only editor showing the newer version. */
export const versionDiffExtension = (older: unknown, onChanges?: (count: number) => void) =>
  Extension.create({
    name: "artifactVersionDiff",
    addProseMirrorPlugins: () => [versionDiffPlugin(older, onChanges)],
    // The shown doc must stay the newer version: the editor would append a trailing paragraph after a code block.
    dispatchTransaction({ transaction, next }) {
      transaction.setMeta(skipTrailingNodeMeta, true);
      next(transaction);
    },
  });
