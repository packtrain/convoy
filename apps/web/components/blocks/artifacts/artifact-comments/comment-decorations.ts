"use client";

import { useEffect, useRef } from "react";
import type { Editor } from "@tiptap/react";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

import { cn } from "@/lib/utils";

import { captureAnchor, docText, offsetAt, rangeAt, type DocText } from "./lib/doc-anchor";
import { locateAnchor, type CommentAnchor, type DetachedChange, type AnchoredComment } from "./lib/locate-anchor";

// Comment highlights in the Tiptap editor, as ProseMirror decorations (docs/specs/artifact-comments.md#anchoring).

type PosRange = { from: number; to: number };
type Placed = AnchoredComment & { range: PosRange | null };
type PluginState = { placed: Placed[]; activeId: string | null; decorations: DecorationSet };
type Meta = { comments: AnchoredComment[]; activeId: string | null } | { relocate: true };

const commentDecorationsKey = new PluginKey<PluginState>("artifactCommentDecorations");

/** Detached comments are searched again this long after the last doc change, so retyped text re-attaches. Offsets are reported then too. */
export const RELOCATE_DEBOUNCE_MS = 300;

const highlightClass = (comment: Placed, activeId: string | null) =>
  cn(
    "rounded-[0.2em] transition-colors",
    comment.resolved ? "bg-highlight/10" : comment.id === activeId ? "bg-highlight/60 ring-1 ring-highlight" : "bg-highlight/35"
  );

function decorationsFor(state: EditorState, placed: Placed[], activeId: string | null): DecorationSet {
  return DecorationSet.create(
    state.doc,
    placed.flatMap((comment) =>
      comment.range && !comment.hidden
        // nodeName gives each comment its own span, so overlapping highlights stack.
        ? [Decoration.inline(comment.range.from, comment.range.to, { nodeName: "span", class: highlightClass(comment, activeId), "data-comment-id": comment.id })]
        : []
    )
  );
}

/** Detached ids, then located ids in doc order. */
function signature(placed: Placed[]): string {
  const located = placed.filter((comment) => comment.range).sort((a, b) => a.range!.from - b.range!.from);
  return [...placed.filter((comment) => !comment.range), ...located].map((comment) => `${comment.range ? "+" : "-"}${comment.id}`).join(",");
}

function commentDecorationsPlugin(onDetachedChange: { current: DetachedChange }) {
  return new Plugin<PluginState>({
    key: commentDecorationsKey,
    state: {
      init: () => ({ placed: [], activeId: null, decorations: DecorationSet.empty }),
      apply(tr, prev, _oldState, state) {
        const meta = tr.getMeta(commentDecorationsKey) as Meta | undefined;
        if (!meta && (!tr.docChanged || prev.placed.length === 0)) return prev;
        let index: DocText | null = null;
        const locate = (anchor: CommentAnchor): PosRange | null => {
          index ??= docText(state.doc);
          const located = locateAnchor(index.text, anchor);
          return located && rangeAt(index, located);
        };

        let placed = prev.placed;
        if (tr.docChanged) {
          placed = placed.map((comment) => {
            if (!comment.range) return comment;
            const from = tr.mapping.map(comment.range.from, 1);
            const to = tr.mapping.map(comment.range.to, -1);
            // A range must still hold the quote, as on a reload; else search at once (a newer read copy often keeps it).
            const holdsQuote = from < to && state.doc.textBetween(from, to, undefined, () => "") === comment.anchor.text;
            return { ...comment, range: holdsQuote ? { from, to } : locate(comment.anchor) };
          });
        }
        let activeId = prev.activeId;
        if (meta && "comments" in meta) {
          const current = new Map(placed.map((comment) => [comment.id, comment.range]));
          placed = meta.comments.map((comment) => ({ ...comment, range: current.get(comment.id) ?? locate(comment.anchor) }));
          activeId = meta.activeId;
        }
        if (meta && "relocate" in meta) {
          placed = placed.map((comment) => (comment.range ? comment : { ...comment, range: locate(comment.anchor) }));
        }
        return { placed, activeId, decorations: decorationsFor(state, placed, activeId) };
      },
    },
    props: {
      decorations: (state) => commentDecorationsKey.getState(state)?.decorations,
    },
    view(view) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      let reported = "";
      const report = (state: EditorState) => {
        const placed = commentDecorationsKey.getState(state)?.placed ?? [];
        const positions = new Map<string, number>();
        // Built only for a placed comment: on mount none has a range yet.
        let index: DocText | undefined;
        for (const comment of placed) if (comment.range) positions.set(comment.id, offsetAt((index ??= docText(state.doc)), comment.range.from));
        reported = signature(placed);
        onDetachedChange.current(placed.filter((comment) => !comment.range).map((comment) => comment.id), positions);
      };
      report(view.state);
      return {
        update(view, prevState) {
          const state = commentDecorationsKey.getState(view.state);
          if (!state || state === commentDecorationsKey.getState(prevState)) return;
          // Typing shifts offsets on every keystroke; report at once only when the rail's groups or order change.
          if (signature(state.placed) !== reported) report(view.state);
          if (view.state.doc === prevState.doc) return;
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            timer = null;
            if (view.isDestroyed) return;
            report(view.state);
            const detached = commentDecorationsKey.getState(view.state)?.placed.some((comment) => !comment.range);
            if (detached) view.dispatch(view.state.tr.setMeta(commentDecorationsKey, { relocate: true }).setMeta("addToHistory", false));
          }, RELOCATE_DEBOUNCE_MS);
        },
        destroy() {
          if (timer) clearTimeout(timer);
        },
      };
    },
  });
}

/** Highlights `comments` in `editor` and reports which have no home in the doc, plus each located one's doc-text offset. */
export function useCommentDecorations(
  editor: Editor | null,
  { comments, activeId, onDetachedChange }: { comments: AnchoredComment[]; activeId: string | null; onDetachedChange: DetachedChange }
) {
  const onDetachedChangeRef = useRef(onDetachedChange);
  useEffect(() => {
    onDetachedChangeRef.current = onDetachedChange;
  }, [onDetachedChange]);

  useEffect(() => {
    if (!editor) return;
    editor.registerPlugin(commentDecorationsPlugin(onDetachedChangeRef));
    return () => void editor.unregisterPlugin(commentDecorationsKey);
  }, [editor]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(commentDecorationsKey, { comments, activeId }).setMeta("addToHistory", false));
  }, [editor, comments, activeId]);
}

/** The anchor for the selected text, and the rect to place the Comment button by. */
export function captureDocSelection(view: EditorView): { anchor: CommentAnchor; rect: DOMRect } | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!view.dom.contains(range.commonAncestorContainer)) return null;
  let from: number, to: number;
  try {
    // The DOM selection, not the editor's: ProseMirror reads a drag selection on `selectionchange`, after mouseup.
    from = view.posAtDOM(range.startContainer, range.startOffset);
    to = view.posAtDOM(range.endContainer, range.endOffset);
  } catch {
    return null; // A point inside a node view ProseMirror doesn't manage.
  }
  const anchor = from < to ? captureAnchor(view.state.doc, from, to) : null;
  const rects = range.getClientRects();
  const rect = rects.length > 0 ? rects[rects.length - 1] : null;
  return anchor && rect ? { anchor, rect } : null;
}

/** The comment whose highlight was clicked. */
export function commentAtTarget(view: EditorView, target: EventTarget | null): string | null {
  const highlight = target instanceof Element ? target.closest<HTMLElement>("[data-comment-id]") : null;
  return highlight && view.dom.contains(highlight) ? (highlight.dataset.commentId ?? null) : null;
}

/** Each comment's place in this editor now: true placed, false detached. A comment it hasn't received is absent. */
export function readCommentPlacement(editor: Editor): ReadonlyMap<string, boolean> {
  return new Map((commentDecorationsKey.getState(editor.state)?.placed ?? []).map((comment) => [comment.id, comment.range !== null]));
}

export function scrollToComment(view: EditorView, id: string) {
  view.dom.querySelector(`[data-comment-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
}
