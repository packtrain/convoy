// Bridge between doc-text offsets and ProseMirror positions (OS-2890). Doc text is the text nodes
// joined with no block separators, like the MDX editor's DOM textContent, so MDX anchors still match.

import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

import { ANCHOR_CONTEXT_LENGTH, type CommentAnchor, type LocatedRange } from "./locate-anchor";

export interface DocText {
  text: string;
  segments: Array<{ offset: number; pos: number; length: number }>;
}

export function docText(doc: ProseMirrorNode): DocText {
  const segments: DocText["segments"] = [];
  let text = "";
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    segments.push({ offset: text.length, pos, length: node.text.length });
    text += node.text;
  });
  return { text, segments };
}

/** Doc-text offset of a position: the length of the text before it. */
export function offsetAt({ text, segments }: DocText, pos: number): number {
  for (const segment of segments) {
    if (pos <= segment.pos) return segment.offset;
    if (pos <= segment.pos + segment.length) return segment.offset + pos - segment.pos;
  }
  return text.length;
}

/** Positions of a doc-text range: `from` inside the text node holding its first character, `to` inside the one holding its last. */
export function rangeAt({ segments }: DocText, { start, end }: LocatedRange): { from: number; to: number } | null {
  const from = segments.find((s) => start >= s.offset && start < s.offset + s.length);
  const to = segments.find((s) => end > s.offset && end <= s.offset + s.length);
  if (!from || !to) return null;
  return { from: from.pos + start - from.offset, to: to.pos + end - to.offset };
}

/** The anchor a comment on [from, to) stores, or null when the range holds no text. */
export function captureAnchor(doc: ProseMirrorNode, from: number, to: number): CommentAnchor | null {
  const index = docText(doc);
  const start = offsetAt(index, from);
  const end = offsetAt(index, to);
  const text = index.text.slice(start, end);
  if (!text.trim()) return null;
  return {
    text,
    prefix: index.text.slice(Math.max(0, start - ANCHOR_CONTEXT_LENGTH), start),
    suffix: index.text.slice(end, end + ANCHOR_CONTEXT_LENGTH),
    startOffset: start,
  };
}
