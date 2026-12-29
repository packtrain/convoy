"use client";

import { Node, mergeAttributes } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { splitSlashCommandLinks, type SlashCommandNodeAttrs } from "@/lib/slash-commands/composer";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    slashCommand: {
      insertSlashCommand: (attrs: SlashCommandNodeAttrs) => ReturnType;
      /** Turns command and Skill links in the text into pills, for a catalog that loads after the text. */
      pillifySlashCommandLinks: (refs: readonly SlashCommandNodeAttrs[]) => ReturnType;
    };
  }
}

/** Replaces each text node `split` finds pills in, outside undo history. False when nothing changed. */
export function pillifyTextNodes(tr: Transaction, split: (node: ProseMirrorNode) => ProseMirrorNode[] | null): boolean {
  const firstStep = tr.steps.length;
  tr.doc.descendants((node, pos) => {
    const nodes = node.isText ? split(node) : null;
    if (!nodes) return;
    const mapping = tr.mapping.slice(firstStep);
    tr.replaceWith(mapping.map(pos), mapping.map(pos + node.nodeSize), nodes);
  });
  if (tr.steps.length === firstStep) return false;
  tr.setMeta("addToHistory", false);
  return true;
}

export const PromptInputSlashCommand = Node.create({
  name: "slashCommand",
  group: "inline",
  inline: true,
  atom: true,
  selectable: false,

  addAttributes() {
    return {
      type: {
        default: "slash-command",
      },
      id: {
        default: "",
      },
      scope: {
        default: "organization",
      },
      key: {
        default: "",
      },
      canonicalKey: {
        default: "",
      },
      displayLabel: {
        default: "",
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: "span[data-slash-command]",
      },
    ];
  },

  renderHTML({ HTMLAttributes, node }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-slash-command": node.attrs.canonicalKey,
        "data-slash-command-id": node.attrs.id,
        // Skill pills take their own accent (docs/specs/skills.md#trigger-and-appearance).
        "data-slash-command-kind": node.attrs.type === "skill" ? "skill" : "command",
      }),
      ["span", { "data-slash-command-label": "true" }, node.attrs.displayLabel],
    ];
  },

  renderText({ node }) {
    return node.attrs.displayLabel;
  },

  addCommands() {
    return {
      insertSlashCommand:
        (attrs) =>
        ({ commands }) =>
          commands.insertContent({
            type: this.name,
            attrs,
          }),
      pillifySlashCommandLinks:
        (refs) =>
        ({ tr }) =>
          pillifyTextNodes(tr, (node) => {
            const parts = splitSlashCommandLinks(node.text ?? "", refs);
            if (parts.every((part) => part.type === "text")) return null;
            return parts.map((part) => (part.type === "command" ? this.type.create(part.ref) : tr.doc.type.schema.text(part.value, node.marks)));
          }),
    };
  },
});
