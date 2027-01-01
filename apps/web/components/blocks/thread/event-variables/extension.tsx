"use client";

import { Node } from "@tiptap/core";
import type { NodeType } from "@tiptap/pm/model";
import { Plugin, type Transaction } from "@tiptap/pm/state";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { splitVariables, unknownVariables, variableNames, variableText } from "@/convex/lib/contracts/eventVariables";
import { useEventVariables } from "./context";
import { VariableLabel } from "./variable-label";

function View({ node }: NodeViewProps) {
  const event = useEventVariables();
  const name: string = node.attrs.name;
  return (
    <NodeViewWrapper as="span" contentEditable={false}>
      <VariableLabel name={name} variables={event?.variables} isUnknown={event !== null && unknownVariables([name], event.variables, event.source).length > 0} />
    </NodeViewWrapper>
  );
}

/** Every name becomes a pill, and a pill behind a `$` is text again: `${{ … }}` is GitHub's. By paragraph, not by text node: the editor's autolink splits `{{event.link}}`, because `.link` is a domain. */
function pillify(tr: Transaction, type: NodeType): boolean {
  const found: { from: number; to: number; name: string }[] = [];
  const escaped: number[] = [];
  tr.doc.descendants((node, pos) => {
    if (node.type === type && tr.doc.textBetween(pos - 1, pos) === "$") escaped.push(pos);
    if (!node.isTextblock) return;
    let at = pos + 1;
    // No name has a line break, so none reaches over a pill.
    for (const part of splitVariables(node.textBetween(0, node.content.size, undefined, "\n"))) {
      const to = at + (typeof part === "string" ? part : variableText(part.name)).length;
      if (typeof part !== "string") found.push({ from: at, to, name: part.name });
      at = to;
    }
  });
  const changes = [
    ...found.map(({ from, to, name }) => ({ from, to, node: type.create({ name }) })),
    ...escaped.map((from) => ({ from, to: from + 1, node: type.schema.text(variableText(tr.doc.nodeAt(from)!.attrs.name)) })),
  ].sort((a, b) => b.from - a.from);
  for (const { from, to, node } of changes) tr.replaceWith(from, to, node);
  return changes.length > 0;
}

/** Atomic composer pill; serializes as `{{event.title}}`. Typed, pasted and stored text becomes one as soon as it is complete. */
export const EventVariableNode = Node.create({
  name: "eventVariable",
  group: "inline",
  inline: true,
  atom: true,
  selectable: false,
  addAttributes: () => ({ name: { default: "", renderHTML: () => ({}) } }),
  // A page can put any name on a copied element; only one that reads back as itself is a variable.
  parseHTML: () => [
    {
      tag: "span[data-event-variable-node]",
      getAttrs: (element) => {
        const name = element.getAttribute("data-event-variable-node") ?? "";
        return variableNames([variableText(name)])[0] === name ? { name } : false;
      },
    },
  ],
  renderHTML: ({ node }) => ["span", { "data-event-variable-node": node.attrs.name }, variableText(node.attrs.name)],
  renderText: ({ node }) => variableText(node.attrs.name),
  addNodeView: () => ReactNodeViewRenderer(View),
  onCreate() {
    const { tr } = this.editor.state;
    // The text stays the same, so nobody has to hear about it.
    if (pillify(tr, this.type)) this.editor.view.dispatch(tr.setMeta("preventUpdate", true).setMeta("addToHistory", false));
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction: (transactions, _before, { tr }) =>
          transactions.some((transaction) => transaction.docChanged) && pillify(tr, this.type) ? tr : null,
      }),
    ];
  },
});
