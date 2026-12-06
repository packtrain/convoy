"use client";

import { Node, mergeAttributes } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { GitPullRequest } from "lucide-react";
import { attachedPullRequestName } from "@/convex/lib/contracts/github";
import { splitPullRequestMentions, toPullRequestMention } from "@/lib/threads/pull-request-mentions";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    pullRequestMention: {
      /** Turns `owner/repo#123` text of these repositories into pills, outside undo history. */
      pillifyPullRequestMentions: (repos: readonly { owner: string; name: string }[]) => ReturnType;
    };
  }
}

// Explicit parsers: Tiptap's default turns a repo named `123` or `true` into a number or boolean.
const stringAttr = (name: string) => ({ default: "", parseHTML: (element: HTMLElement) => element.getAttribute(`data-${name}`) ?? "", renderHTML: () => ({}) });

function View({ node }: NodeViewProps) {
  const mention = toPullRequestMention(node.attrs);
  if (!mention) return <NodeViewWrapper as="span" />;
  return (
    <NodeViewWrapper as="span" contentEditable={false}>
      <span data-pull-request-mention={attachedPullRequestName(mention)} title={attachedPullRequestName(mention)} className="whitespace-nowrap font-medium text-info">
        <GitPullRequest className="mr-1 inline-block size-3.5 align-[-0.125em]" />
        {mention.name}#{mention.number}
      </span>
    </NodeViewWrapper>
  );
}

/** Atomic composer pill; serializes as `owner/repo#123`. */
export const PullRequestMentionNode = Node.create({
  name: "pullRequestMention",
  group: "inline",
  inline: true,
  atom: true,
  selectable: false,
  addAttributes: () => ({
    owner: stringAttr("owner"),
    name: stringAttr("name"),
    number: { default: 0, parseHTML: (element: HTMLElement) => Number(element.getAttribute("data-number")), renderHTML: () => ({}) },
  }),
  parseHTML: () => [{ tag: "span[data-pull-request-mention-node]" }],
  renderHTML({ HTMLAttributes, node }) {
    const mention = toPullRequestMention(node.attrs);
    const { owner, name, number } = node.attrs;
    return [
      "span",
      mergeAttributes(HTMLAttributes, { "data-pull-request-mention-node": "", "data-owner": owner, "data-name": name, "data-number": number }),
      mention ? attachedPullRequestName(mention) : "",
    ];
  },
  renderText({ node }) {
    const mention = toPullRequestMention(node.attrs);
    return mention ? attachedPullRequestName(mention) : "";
  },
  addNodeView: () => ReactNodeViewRenderer(View),
  addCommands() {
    return {
      pillifyPullRequestMentions:
        (repos) =>
        ({ tr }) => {
          if (repos.length === 0) return false;
          const firstStep = tr.steps.length;
          tr.doc.descendants((node, pos) => {
            if (!node.isText) return;
            const parts = splitPullRequestMentions(node.text ?? "", repos);
            if (parts.every((part) => part.type === "text")) return;
            const nodes = parts.map((part) => (part.type === "pullRequest" ? this.type.create(part.mention) : tr.doc.type.schema.text(part.value, node.marks)));
            const mapping = tr.mapping.slice(firstStep);
            tr.replaceWith(mapping.map(pos), mapping.map(pos + node.nodeSize), nodes);
          });
          if (tr.steps.length === firstStep) return false;
          tr.setMeta("addToHistory", false);
          return true;
        },
    };
  },
});
