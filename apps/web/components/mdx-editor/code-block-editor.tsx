"use client";

import {
  CodeMirrorEditor,
  editorInFocus$,
  useCellValue,
  useCodeBlockEditorContext,
  type CodeBlockEditorDescriptor,
  type CodeBlockEditorProps,
} from "@mdxeditor/editor";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { flushSync } from "react-dom";

import { codeBlockLanguageOption, codeBlockLanguageOptions, codeBlockLanguages } from "@/lib/editor/code-block-languages";
import { MermaidDiagram } from "@/components/custom/mermaid-diagram";
import { Button } from "./ui/button";
import { Select, SelectContent, SelectItem, SelectItemText, SelectTrigger } from "./ui/select";

export { codeBlockLanguages };

export function createCodeBlockEditorDescriptor(): CodeBlockEditorDescriptor {
  return {
    priority: 2,
    match(_language, meta) {
      return !meta;
    },
    Editor: CodeBlockEditor,
  };
}

function CodeBlockEditor(props: CodeBlockEditorProps) {
  const { lexicalNode, parentEditor, setLanguage } = useCodeBlockEditorContext();
  const editorInFocus = useCellValue(editorInFocus$);
  const currentLanguageLabel =
    codeBlockLanguages[props.language as keyof typeof codeBlockLanguages] ?? "Plain text";
  const isActiveCodeBlock =
    editorInFocus?.editorType === "codeblock" &&
    editorInFocus.rootNode?.getKey?.() === lexicalNode.getKey();
  const isMermaid = props.language === "mermaid";
  const [showSource, setShowSource] = useState(false);
  const [wasActive, setWasActive] = useState(isActiveCodeBlock);

  // A mermaid block folds back to the diagram once focus leaves it.
  if (wasActive !== isActiveCodeBlock) {
    setWasActive(isActiveCodeBlock);
    if (!isActiveCodeBlock) setShowSource(false);
  }

  const revealSource = () => {
    // CodeMirror can't take focus while hidden, so render the reveal first.
    flushSync(() => setShowSource(true));
    lexicalNode.select();
  };

  return (
    <div className="mdx-editor-kit__code-block-shell">
      <div
        className={`mdx-editor-kit__code-block-toolbar${isActiveCodeBlock ? " is-active" : ""}`}
      >
        {/* An alias (`typescript`) checks its language's one entry (`ts`). */}
        <Select value={codeBlockLanguageOption(props.language)?.value ?? props.language} onValueChange={setLanguage}>
          <SelectTrigger className="h-8 min-w-[8.25rem] rounded-[10px] border border-border bg-background px-3 text-[0.8rem] text-foreground">
            <span>{currentLanguageLabel}</span>
          </SelectTrigger>
          <SelectContent>
            {codeBlockLanguageOptions.map(([value, label]) => (
              <SelectItem key={value} value={value}>
                <SelectItemText>{label}</SelectItemText>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Delete code block"
          className="rounded-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={(event) => {
            event.preventDefault();
            parentEditor.update(() => {
              lexicalNode.remove();
            });
          }}
        >
          <Trash2 className="size-4" />
        </Button>
      </div>

      <div
        className="mdx-editor-kit__code-block-body"
        data-source-hidden={isMermaid && !showSource ? "" : undefined}
      >
        {isMermaid && <MermaidDiagram code={props.code} onEdit={revealSource} />}
        <CodeMirrorEditor {...props} />
      </div>
    </div>
  );
}
