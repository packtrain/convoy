"use client";

import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import type { Editor } from "@tiptap/react";
import { toast } from "@/lib/toast";
import { mapCaret, startSourceSync, toMarkdown } from "./source-sync";

/** The artifact as Markdown in a plain-text editor, for the panel's source mode. `flushRef` applies a pending edit now. */
export function ArtifactSourceEditor(props: { editor: Editor; readOnly: boolean; flushRef: MutableRefObject<(() => boolean) | null> }) {
  const { editor, readOnly, flushRef } = props;
  const [text, setText] = useState(() => toMarkdown(editor.state.doc));
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const caretRef = useRef<[number, number] | null>(null);
  const sessionRef = useRef<ReturnType<typeof startSourceSync> | null>(null);

  useEffect(() => {
    const session = startSourceSync({
      editor,
      onText: (markdown) => {
        const element = textareaRef.current;
        caretRef.current = element
          ? [mapCaret(element.selectionStart, element.value, markdown), mapCaret(element.selectionEnd, element.value, markdown)]
          : null;
        setText(markdown);
      },
      onRefused: () =>
        toast.error("Images can't be data: URLs", {
          description: "Remove the data: URL here, then switch to rich text and add the image with Insert image.",
        }),
    });
    sessionRef.current = session;
    flushRef.current = session.flush;
    return () => {
      sessionRef.current = null;
      flushRef.current = null;
      session.stop();
    };
  }, [editor, flushRef]);

  // A re-serialize replaces the value; put the caret back.
  useLayoutEffect(() => {
    const caret = caretRef.current;
    caretRef.current = null;
    const element = textareaRef.current;
    if (caret && element && document.activeElement === element) element.setSelectionRange(...caret);
  }, [text]);

  return (
    <textarea
      ref={textareaRef}
      aria-label="Markdown source"
      value={text}
      readOnly={readOnly}
      spellCheck={false}
      onChange={(event) => {
        setText(event.target.value);
        sessionRef.current?.edit(event.target.value);
      }}
      className="min-h-0 w-full flex-1 resize-none bg-transparent px-4 py-6 font-mono text-sm leading-relaxed text-foreground outline-none md:py-10 md:pl-19 md:pr-10"
    />
  );
}
