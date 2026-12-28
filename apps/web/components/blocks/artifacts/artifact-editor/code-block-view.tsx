"use client";

import { useEffect, useRef, useState } from "react";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, useEditorState, type NodeViewProps } from "@tiptap/react";
import type { AnyExtension } from "@tiptap/core";
import { codeBlockLanguageOption, codeBlockLanguageOptions, isMermaidLanguage } from "@/lib/editor/code-block-languages";
import { MermaidDiagram } from "@/components/custom/mermaid-diagram";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { ARTIFACT_SCHEMA_EXTENSIONS, FencedCodeBlock } from "@/lib/tasks/task-description-markdown";
import { codeHighlightPlugin } from "./code-highlight";
import { ArtifactTaskItem } from "./task-item-view";

/** A code block with a language picker; a Mermaid fence shows its diagram and folds its source away (docs/specs/task-artifacts.md#code-blocks). */
function CodeBlockView({ node, editor, getPos, updateAttributes }: NodeViewProps) {
  const language = typeof node.attrs.language === "string" ? node.attrs.language : "";
  const option = codeBlockLanguageOption(language);
  const isMermaid = isMermaidLanguage(language);
  const controlsRef = useRef<HTMLDivElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  // Focus is in the editor or this block's picker; a blur onto the picker keeps it.
  const [focused, setFocused] = useState(() => editor.isFocused);
  useEffect(() => {
    const onFocus = () => setFocused(true);
    const onBlur = ({ event }: { event: FocusEvent }) => setFocused(!!controlsRef.current?.contains(event.relatedTarget as Node | null));
    editor.on("focus", onFocus);
    editor.on("blur", onBlur);
    return () => void editor.off("focus", onFocus).off("blur", onBlur);
  }, [editor]);
  const caret = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      if (!current.isEditable) return "readonly";
      const pos = getPos();
      if (pos === undefined) return "outside";
      const { from, to } = current.state.selection;
      return from > pos && to < pos + (current.state.doc.nodeAt(pos)?.nodeSize ?? 0) ? "inside" : "outside";
    },
  });
  const editable = caret !== "readonly";
  const caretInBlock = caret === "inside";
  // Edit access went away: the menu closes and stays closed when access returns.
  if (!editable && pickerOpen) setPickerOpen(false);
  // The picker shows, and a diagram's source unfolds, while focus and the caret are in this block, or its menu is open.
  const active = editable && ((caretInBlock && focused) || pickerOpen);
  const editSource = () => {
    const pos = getPos();
    if (pos !== undefined) editor.chain().focus().setTextSelection(pos + node.nodeSize - 1).run();
  };

  return (
    <NodeViewWrapper>
      {isMermaid && (
        <div contentEditable={false}>
          <MermaidDiagram code={node.textContent} onEdit={editSource} />
        </div>
      )}
      <div className="relative" hidden={isMermaid && !active}>
        {active && (
          <div
            ref={controlsRef}
            contentEditable={false}
            className="absolute top-1.5 right-1.5 z-10"
            onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setFocused(false)}
          >
            {/* "" keeps it controlled for an unlabeled fence, so a choice undone can be picked again. */}
            <Select value={option?.value ?? ""} open={pickerOpen} onOpenChange={setPickerOpen} onValueChange={(next) => editor.isEditable && updateAttributes({ language: next })}>
              <SelectTrigger size="sm" aria-label="Code block language" data-code-block-language="" className="bg-background text-xs">
                {option?.label ?? (language || "Plain text")}
              </SelectTrigger>
              <SelectContent
                position="popper"
                align="end"
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  // Deferred by Radix: the editor may be gone by then.
                  if (!editor.isDestroyed) editor.commands.focus();
                }}
              >
                {codeBlockLanguageOptions.map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <pre>
          <NodeViewContent<"code"> as="code" spellCheck={false} />
        </pre>
      </div>
    </NodeViewWrapper>
  );
}

// Same node and Markdown as the server's; only the view and highlighting are editor-side.
const ArtifactCodeBlock = FencedCodeBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockView);
  },
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      // The browser's Tab from the editor would land on the first control inside it, often a diagram's.
      Tab: ({ editor }) => {
        const { $from } = editor.state.selection;
        if ($from.parent.type.name !== this.name) return false;
        const block = editor.view.nodeDOM($from.before()) as HTMLElement | null;
        const trigger = block?.querySelector<HTMLElement>("[data-code-block-language]");
        trigger?.focus();
        return !!trigger;
      },
    };
  },
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), codeHighlightPlugin()];
  },
});

/** ARTIFACT_SCHEMA_EXTENSIONS with artifact node views: the same schema. */
export const ARTIFACT_EDITOR_EXTENSIONS: AnyExtension[] = ARTIFACT_SCHEMA_EXTENSIONS.map((extension) => {
  if (extension.name === ArtifactTaskItem.name) return ArtifactTaskItem;
  return extension === FencedCodeBlock ? ArtifactCodeBlock : extension;
});
