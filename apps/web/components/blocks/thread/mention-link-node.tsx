"use client";

import type { ComponentType } from "react";
import { Extension, Node, mergeAttributes, type JSONContent } from "@tiptap/core";
import { Fragment, Slice, type Node as PMNode } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { mentionLinkNode, splitMentionLinks, toModelMention, toResourceMention, type MentionLinkNode } from "@/lib/threads/mention-links";

/** The atomic composer pill of one kind of mention link. `parse` guards every way in: pasted HTML, stored drafts and links. */
export function createMentionLinkNode<TMention>({
  name,
  tag,
  attributes,
  parse,
  serialize,
  Pill,
}: {
  name: MentionLinkNode["type"];
  /** Names the `data-` attribute of the copied HTML. */
  tag: string;
  attributes: readonly (keyof TMention & string)[];
  parse: (attrs: unknown) => TMention | null;
  serialize: (mention: TMention) => string;
  Pill: ComponentType<{ mention: TMention; className?: string }>;
}) {
  function View({ node }: NodeViewProps) {
    const mention = parse(node.attrs);
    return (
      <NodeViewWrapper as="span" contentEditable={false}>
        {mention ? <Pill mention={mention} className="mx-0" /> : null}
      </NodeViewWrapper>
    );
  }
  const read = (element: HTMLElement, attribute: string) => element.getAttribute(`data-${attribute}`) ?? "";

  return Node.create({
    name,
    group: "inline",
    inline: true,
    atom: true,
    selectable: false,
    addAttributes: () =>
      Object.fromEntries(attributes.map((attribute) => [attribute, { default: "", parseHTML: (element: HTMLElement) => read(element, attribute), renderHTML: () => ({}) }])),
    // A span that names nothing is no pill; its visible text stays.
    parseHTML: () => [
      { tag: `span[data-${tag}-node]`, getAttrs: (element) => (parse(Object.fromEntries(attributes.map((attribute) => [attribute, read(element, attribute)]))) ? null : false) },
    ],
    renderHTML({ HTMLAttributes, node }) {
      const data = Object.fromEntries(attributes.map((attribute) => [`data-${attribute}`, node.attrs[attribute]]));
      return ["span", mergeAttributes(HTMLAttributes, { [`data-${tag}-node`]: "", ...data }), node.attrs.label];
    },
    renderText({ node }) {
      const mention = parse(node.attrs);
      return mention ? serialize(mention) : "";
    },
    addNodeView: () => ReactNodeViewRenderer(View),
  });
}

/** Turns pasted mention links into pills, including text copied from another ProseMirror editor, which Tiptap paste rules skip. */
export const MentionLinkPaste = Extension.create({
  name: "mentionLinkPaste",
  addProseMirrorPlugins() {
    const pillify = (fragment: Fragment): Fragment => {
      const nodes: PMNode[] = [];
      fragment.forEach((node) => {
        if (!node.isText) {
          nodes.push(node.copy(pillify(node.content)));
          return;
        }
        const { schema } = node.type;
        for (const part of splitMentionLinks(node.text ?? "")) {
          nodes.push(part.type === "text" ? schema.text(part.value, node.marks) : schema.nodeFromJSON(mentionLinkNode(part)));
        }
      });
      return Fragment.from(nodes);
    };
    return [new Plugin({ props: { transformPasted: (slice) => new Slice(pillify(slice.content), slice.openStart, slice.openEnd) } })];
  },
});

const PARSE: Record<string, (attrs: unknown) => unknown> = { modelMention: toModelMention, resourceMention: toResourceMention } satisfies Record<MentionLinkNode["type"], unknown>;

/** Stored editor JSON skips the HTML parser, so a pill that no longer names anything becomes its label here rather than vanish. */
export function keepUnreadableMentionsAsText(node: JSONContent): JSONContent {
  if (!node.content) return node;
  return {
    ...node,
    content: node.content.flatMap((child) => {
      const parse = child.type ? PARSE[child.type] : undefined;
      if (!parse || parse(child.attrs)) return [keepUnreadableMentionsAsText(child)];
      const label = child.attrs?.label;
      return typeof label === "string" && label ? [{ type: "text", text: label }] : [];
    }),
  };
}
