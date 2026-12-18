"use client";

import { Node, mergeAttributes } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { FileCode, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { parseCodeCitation } from "./code-citation";
import { quoteBlockMarkdown } from "./quote-markdown";
import { QuotePreview } from "./quote-preview";

function View({ node, deleteNode, selected }: NodeViewProps) {
  const text: string = node.attrs.text;
  const citation = parseCodeCitation(text);
  const preview = citation?.code ?? text;
  return (
    <NodeViewWrapper data-quote-block="" className="my-2">
      {/* A restored draft can open with its first quote node-selected; the selected border shows only while the composer has focus. */}
      <div
        contentEditable={false}
        className={cn("group/quote flex gap-2 border-l-2 border-muted-foreground/40 py-0.5 pr-1.5 pl-2.5", selected && "in-focus:border-primary")}
      >
        <div className="min-w-0 flex-1">
          {citation ? (
            <div data-quote-source="" className="flex min-w-0 items-center gap-1 text-xs leading-6 text-foreground">
              <FileCode aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate font-mono" title={citation.path}>
                {citation.path}
              </span>{" "}
              <span className="shrink-0 text-muted-foreground">{citation.lines}</span>
            </div>
          ) : null}
          <QuotePreview text={preview} mono={citation !== null} />
        </div>
        <button
          type="button"
          aria-label="Remove quote"
          onClick={deleteNode}
          className="self-start rounded p-0.5 text-muted-foreground opacity-0 group-hover/quote:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100"
        >
          <X className="size-3.5" />
        </button>
      </div>
    </NodeViewWrapper>
  );
}

/** A whole-block quote in the composer: removed or moved as one, never edited in place. */
export const QuoteBlockNode = Node.create({
  name: "quoteBlock",
  group: "block",
  atom: true,
  selectable: true,
  addAttributes: () => ({
    text: { default: "", parseHTML: (element: HTMLElement) => element.getAttribute("data-text") ?? "", renderHTML: (attrs) => ({ "data-text": attrs.text }) },
  }),
  parseHTML: () => [{ tag: "div[data-quote-block]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-quote-block": "" })],
  renderText: ({ node }) => quoteBlockMarkdown(node.attrs.text),
  addNodeView: () => ReactNodeViewRenderer(View),
});
