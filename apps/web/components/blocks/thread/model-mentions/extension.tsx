"use client";

import { Node, mergeAttributes } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { serializeModelMention, toModelMention } from "@/lib/threads/model-mentions";
import { ModelMentionPill } from "./pill";

function View({ node }: NodeViewProps) {
  const mention = toModelMention(node.attrs);
  return (
    <NodeViewWrapper as="span" contentEditable={false}>
      {mention ? <ModelMentionPill mention={mention} className="mx-0" /> : null}
    </NodeViewWrapper>
  );
}

const attr = (name: string) => ({ default: "", parseHTML: (element: HTMLElement) => element.getAttribute(`data-${name}`) ?? "", renderHTML: () => ({}) });

/** Atomic composer pill; serializes as `@[label](model:runtime/model)`. */
export const ModelMentionNode = Node.create({
  name: "modelMention",
  group: "inline",
  inline: true,
  atom: true,
  selectable: false,
  addAttributes: () => ({ runtime: attr("runtime"), model: attr("model"), label: attr("label") }),
  parseHTML: () => [{ tag: "span[data-model-mention-node]" }],
  renderHTML({ HTMLAttributes, node }) {
    const { runtime, model, label } = node.attrs;
    return [
      "span",
      mergeAttributes(HTMLAttributes, { "data-model-mention-node": "", "data-runtime": runtime, "data-model": model, "data-label": label }),
      label,
    ];
  },
  renderText({ node }) {
    const mention = toModelMention(node.attrs);
    return mention ? serializeModelMention(mention) : "";
  },
  addNodeView: () => ReactNodeViewRenderer(View),
});
