import type { JSONContent } from "@tiptap/core";
import { is } from "@/lib/type-guards";
import {
  getTaskDescriptionSchema,
  parseTaskDescriptionMarkdown,
  serializeTaskDescriptionDocAsMarkdown,
} from "@/lib/tasks/task-description-markdown";

type ProseMirrorDocJson = {
  type: "doc";
  content?: JSONContent[];
};

function isProseMirrorDocJson(value: unknown): value is ProseMirrorDocJson {
  if (!is.record(value) || value.type !== "doc") {
    return false;
  }
  if (value.content === undefined) {
    return true;
  }
  return Array.isArray(value.content);
}

function parseStoredDoc(value: string): ProseMirrorDocJson | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isProseMirrorDocJson(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function createPlainTextTaskDescriptionDoc(text: string) {
  return {
    type: "doc" as const,
    content: [
      text.length > 0
        ? {
            type: "paragraph" as const,
            content: [{ type: "text" as const, text }],
          }
        : { type: "paragraph" as const },
    ],
  };
}

/** Markdown as a doc. Markdown that cannot be made to fit the schema becomes one plain-text paragraph. */
function parseTaskDescriptionMarkdownOrText(markdown: string, breaks = false): JSONContent {
  try {
    return parseTaskDescriptionMarkdown(markdown, breaks);
  } catch (error) {
    console.warn("[tasks] Failed to parse markdown task description; falling back to plain-text doc.", error);
    return createPlainTextTaskDescriptionDoc(markdown);
  }
}

function normalizeTaskDescriptionString(value: string): string {
  if (parseStoredDoc(value)) {
    return value;
  }
  return JSON.stringify(parseTaskDescriptionMarkdownOrText(value));
}

/** Turns a written description (doc JSON, or Markdown from an agent) into stored doc JSON. */
export function normalizeTaskDescription(value: string): string;
export function normalizeTaskDescription(value: string | undefined): string | undefined;
export function normalizeTaskDescription(value: string | null): string | null;
export function normalizeTaskDescription(value: string | null | undefined): string | null | undefined;
export function normalizeTaskDescription(value: string | null | undefined): string | null | undefined {
  if (value === undefined || value === null) {
    return value;
  }

  return normalizeTaskDescriptionString(value);
}

/** A piece of a description: Markdown, or someone's text that stays as it is. `isLink`: the text is an address to click. */
export type TaskDescriptionPart = { markdown: string } | { text: string; isLink?: boolean };

const isWebAddress = (text: string) => /^https?:\/\//i.test(text);

/**
 * Pieces as one stored description. A text goes in after the Markdown is parsed, in place of a word that stood for it,
 * so nothing in it can become a link, a mention, or a heading.
 */
export function joinTaskDescription(parts: readonly TaskDescriptionPart[]): string {
  // Nobody can have written it, also not as an entity.
  const word = `v${Math.random().toString(36).slice(2)}x`;
  const markdown = parts.map((part, index) => ("markdown" in part ? part.markdown : part.text && `${word}${index}z`)).join("");
  const token = new RegExp(`(${word}\\d+z)`);
  const partOf = (piece: string) => {
    const part = token.test(piece) ? parts[Number(piece.slice(word.length, -1))] : undefined;
    return part && "text" in part ? part : null;
  };
  // In an address a text is one value of it, unless it is the whole address.
  const fillAttribute = (name: string, value: unknown) =>
    typeof value === "string"
      ? value.split(token).map((piece, _index, all) => {
          const text = partOf(piece)?.text;
          return text === undefined ? piece : (name !== "href" && name !== "src") || (all.join("") === piece && isWebAddress(text)) ? text : encodeURIComponent(text);
        }).join("")
      : value;
  const fillAttributes = <T extends { attrs?: Record<string, unknown> }>(item: T): T =>
    item.attrs ? { ...item, attrs: Object.fromEntries(Object.entries(item.attrs).map(([name, value]) => [name, fillAttribute(name, value)])) } : item;
  const fill = (node: JSONContent, parent?: string): JSONContent[] => {
    const marks = node.marks?.map(fillAttributes);
    if (node.type !== "text") return [{ ...fillAttributes(node), ...(node.content ? { content: node.content.flatMap((child) => fill(child, node.type)) } : {}) }];
    return (node.text ?? "").split(token).filter(Boolean).map((piece) => {
      const part = partOf(piece);
      const links = part?.isLink && isWebAddress(part.text) && parent !== "codeBlock" && !marks?.some(({ type }) => type === "link" || type === "code");
      return { ...node, text: part?.text ?? piece, ...(marks || links ? { marks: [...(marks ?? []), ...(links ? [{ type: "link", attrs: { href: part.text } }] : [])] } : {}) };
    });
  };
  // Someone who typed two lines in a form means two.
  return JSON.stringify(fill(parseTaskDescriptionMarkdownOrText(markdown, true))[0]);
}

/** A stored description as the Markdown agents read. Legacy plain text passes through. */
export function taskDescriptionToMarkdown(value: string): string {
  const doc = parseStoredDoc(value);
  if (!doc) return value;
  try {
    return serializeTaskDescriptionDocAsMarkdown(doc);
  } catch (error) {
    console.warn("[tasks] Failed to serialize task description as markdown; returning stored JSON.", error);
    return value;
  }
}

/** The stored read copy as a schema-valid doc, for a synced doc's first version. A doc outside the schema goes through Markdown; legacy plain text becomes a paragraph. */
export function parseStoredTaskDescription(value: string | undefined): JSONContent {
  const stored = value ? parseStoredDoc(value) : null;
  if (stored) {
    try {
      const doc = getTaskDescriptionSchema().nodeFromJSON(stored);
      doc.check();
      return doc.toJSON() as JSONContent;
    } catch (error) {
      console.warn("[tasks] Stored task description does not fit the schema; syncing it through Markdown.", error);
      return parseTaskDescriptionMarkdownOrText(taskDescriptionToMarkdown(value!));
    }
  }
  return createPlainTextTaskDescriptionDoc(value?.trim() ?? "");
}

/** The description's schema and Markdown form, for the synced doc (convex/lib/collaboration/sync.ts). */
export function taskDescriptionCodec() {
  return {
    schema: getTaskDescriptionSchema(),
    serialize: serializeTaskDescriptionDocAsMarkdown,
    parse: parseTaskDescriptionMarkdownOrText,
  };
}

/** A doc as the stored read copy: null when it holds only an empty paragraph, as the editor saved it. */
export function storedTaskDescription(doc: JSONContent): string | null {
  const blocks = doc.content ?? [];
  const empty = blocks.length === 0 || (blocks.length === 1 && blocks[0].type === "paragraph" && !blocks[0].content?.length);
  return empty ? null : JSON.stringify(doc);
}

/** A Markdown artifact's codec, for the editor and the server. ARTIFACT_SCHEMA_EXTENSIONS is the description list, so it is the same. */
export const artifactContentCodec = taskDescriptionCodec;
