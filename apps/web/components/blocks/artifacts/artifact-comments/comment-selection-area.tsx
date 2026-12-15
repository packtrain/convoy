"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import { MessageSquarePlus } from "lucide-react";
import { ARTIFACT_COMMENT_SELECTION_SHORTCUT, formatHotkeyForPlatformLabel } from "@/lib/browser/hotkeys";
import { Button } from "@/components/ui/button";
import { TooltipExt } from "@/components/custom/tooltip-ext";
import type { Id } from "@/convex/_generated/dataModel";
import { captureDocSelection, commentAtTarget } from "./comment-decorations";
import type { CommentAnchor } from "./lib/locate-anchor";

const isCommentButton = (target: EventTarget) => target instanceof Element && !!target.closest("[data-comment-button]");

/**
 * The editor's wrapper, with a Comment button under its text selection (docs/specs/artifact-comments.md).
 * Owns the button's state, so selecting re-renders only this and not the editor or the rail.
 */
export function CommentSelectionArea({
  editor,
  disabled,
  isSourceMode,
  onComment,
  onActivateComment,
  children,
}: {
  editor: Editor | null;
  disabled: boolean;
  isSourceMode: boolean;
  onComment: (anchor: CommentAnchor) => void;
  onActivateComment: (id: Id<"artifactComments">) => void;
  children: ReactNode;
}) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [button, setButton] = useState<{ anchor: CommentAnchor; top: number; left: number } | null>(null);
  // Source mode hides the editor, so its selection isn't what the user sees.
  if (isSourceMode && button) setButton(null);

  /** Puts the Comment button under the editor's text selection; false when there is none. */
  const showCommentButton = useCallback(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper || !editor || isSourceMode) return false;
    const selected = captureDocSelection(editor.view);
    if (!selected) return false;
    const base = wrapper.getBoundingClientRect();
    setButton({
      anchor: selected.anchor,
      top: selected.rect.bottom - base.top + 6,
      left: Math.max(0, selected.rect.right - base.left - 40),
    });
    return true;
  }, [editor, isSourceMode]);
  const recheckSelection = useCallback(() => {
    if (!showCommentButton()) setButton(null);
  }, [showCommentButton]);

  // A touch selection (long press, dragged handles) fires no mouseup on the editor; a mouse drag waits for it.
  const lastPointerTypeRef = useRef<string | null>(null);
  // From a pointerdown on Comment until its click or the next press: the tap clears the selection first.
  const isPressingCommentRef = useRef(false);
  useEffect(() => {
    const onSelectionChange = () => {
      if (lastPointerTypeRef.current !== "touch" || isPressingCommentRef.current) return;
      recheckSelection();
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, [recheckSelection]);

  const comment = (anchor: CommentAnchor) => {
    setButton(null);
    onComment(anchor);
  };

  const handleMouseUp = (event: MouseEvent) => {
    // Pressing Comment itself keeps the quote it shows.
    if (isCommentButton(event.target)) return;
    if (!editor || isSourceMode || showCommentButton()) return;
    setButton(null);
    const hit = commentAtTarget(editor.view, event.target);
    if (hit) onActivateComment(hit as Id<"artifactComments">);
  };

  return (
    <div
      ref={wrapperRef}
      className="relative flex flex-1 flex-col"
      onMouseUp={handleMouseUp}
      // ARTIFACT_COMMENT_SELECTION_SHORTCUT (Mod+Alt+M) comments on the selection, the Comment button's keyboard
      // route. Matched by `code`: on a Mac, Alt+M types "µ".
      onKeyDown={(event) => {
        if (!(event.metaKey || event.ctrlKey) || !event.altKey || event.code !== "KeyM") return;
        if (disabled || !editor || isSourceMode) return;
        const selected = captureDocSelection(editor.view);
        if (!selected) return;
        event.preventDefault();
        comment(selected.anchor);
      }}
      // Shift+arrows or select-all: a keyboard selection gets the same Comment button.
      onKeyUp={(event) => {
        if (!isCommentButton(event.target)) recheckSelection();
      }}
      onPointerDown={(event) => {
        lastPointerTypeRef.current = event.pointerType;
        isPressingCommentRef.current = isCommentButton(event.target);
      }}
      onPointerCancel={() => {
        // A press that became a scroll: no click follows, so recheck the selection now.
        if (!isPressingCommentRef.current) return;
        isPressingCommentRef.current = false;
        recheckSelection();
      }}
    >
      {children}
      {button && !disabled && (
        <div
          data-comment-button
          // Below the sticky toolbar (z-10) so it scrolls under it.
          className="absolute z-[5]"
          style={{ top: button.top, left: button.left }}
        >
          <TooltipExt content={`Comment (${formatHotkeyForPlatformLabel(ARTIFACT_COMMENT_SELECTION_SHORTCUT)})`}>
            <Button
              size="sm"
              className="h-7 cursor-pointer gap-1 shadow-md"
              onClick={() => {
                isPressingCommentRef.current = false;
                comment(button.anchor);
                window.getSelection()?.removeAllRanges();
              }}
              aria-keyshortcuts="Control+Alt+M Meta+Alt+M"
            >
              <MessageSquarePlus className="size-3.5" />
              Comment
            </Button>
          </TooltipExt>
        </div>
      )}
    </div>
  );
}
