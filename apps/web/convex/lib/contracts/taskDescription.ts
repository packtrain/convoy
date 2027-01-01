import type { JSONContent } from "@tiptap/core";
import { Mark } from "@tiptap/pm/model";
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

/** A piece of a description: Markdown, or someone's text that stays as it is. `isLink`: the text is an address to click. `isMarkdown`: it is someone's Markdown, read on its own, and with `noImages` a picture in it is a link. */
export type TaskDescriptionPart = { markdown: string } | { text: string; isLink?: boolean; isMarkdown?: boolean; noImages?: boolean };

const isWebAddress = (text: string) => /^https?:\/\//i.test(text);

/** A picture loads from its address as soon as someone opens the task. A link waits for a click. */
function imagesAsLinks(node: JSONContent): JSONContent {
  if (node.type !== "image") return node.content ? { ...node, content: node.content.map(imagesAsLinks) } : node;
  const src = String(node.attrs?.src ?? "");
  const text = String(node.attrs?.alt || src);
  return { type: "paragraph", ...(text ? { content: [{ type: "text", text, ...(isWebAddress(src) ? { marks: [{ type: "link", attrs: { href: src } }] } : {}) }] } : {}) };
}

/** Someone's Markdown in a line of ours: as a part of the line when it is one paragraph, else as the blocks it has, which part the line. */
function markdownInLine({ text, noImages }: { text: string; noImages?: boolean }, marks: JSONContent["marks"]): JSONContent[] | null {
  const doc = parseTaskDescriptionMarkdownOrText(text, true);
  const blocks = (noImages ? imagesAsLinks(doc) : doc).content ?? [];
  if (blocks.length !== 1 || blocks[0].type !== "paragraph") return marks?.length ? null : [{ type: "doc", content: blocks }];
  const schema = getTaskDescriptionSchema();
  // Where two marks can't be together, the schema says which one stays.
  return (blocks[0].content ?? []).map((node) => ({ ...node, marks: (marks ?? []).reduce((set, mark) => Mark.fromJSON(schema, mark).addToSet(set), (node.marks ?? []).map((mark) => Mark.fromJSON(schema, mark)) as readonly Mark[]).map((mark) => mark.toJSON()) }));
}

const isCode = (node?: JSONContent) => !!node?.marks?.some(({ type }) => type === "code");
/** A space in code is something the writer typed. */
const isBlank = (node?: JSONContent) => node?.type === "hardBreak" || (node?.type === "text" && !node.text?.trim() && !(node.text && isCode(node)));

/** The content of a paragraph or a heading without the lines that an empty text, which is "" in it, left with nothing. The other lines stay as they are. */
function withoutEmptied(content: JSONContent[]): JSONContent[] {
  const lines: JSONContent[][] = [[]];
  for (const node of content) {
    if (node.type === "hardBreak") lines.push([node]);
    else lines[lines.length - 1].push(node);
  }
  const kept = lines.filter((line) => !line.some(({ text }) => text === "") || !line.every(isBlank));
  // A break is in front of its line, and the first one needs none.
  return kept.flat().slice(kept[0] === lines[0] ? 0 : 1).filter(({ text }) => text !== "");
}

/** A line whose content has blocks in it, as the lines and blocks it becomes. */
function partLine(line: JSONContent, content: JSONContent[]): JSONContent[] {
  const parted: JSONContent[] = [];
  let run: JSONContent[] = [];
  const end = () => {
    while (isBlank(run[0])) run.shift();
    while (isBlank(run.at(-1))) run.pop();
    if (run[0]?.text && !isCode(run[0])) run[0] = { ...run[0], text: run[0].text.trimStart() };
    const last = run.at(-1);
    if (last?.text && !isCode(last)) run[run.length - 1] = { ...last, text: last.text.trimEnd() };
    if (run.length > 0) parted.push({ ...line, content: run });
    run = [];
  };
  for (const node of content) {
    if (node.type !== "doc") run.push(node);
    else {
      end();
      parted.push(...(node.content ?? []));
    }
  }
  end();
  return parted;
}

/**
 * Pieces as one stored description. A text goes in after the Markdown is parsed, in place of a word that stood for it,
 * so nothing in it can become a link, a mention, or a heading, and someone's Markdown can't change what stands around it. Nor can an empty text,
 * which takes away only the line that has nothing else.
 */
export function joinTaskDescription(parts: readonly TaskDescriptionPart[]): string {
  // Nobody can have written it, also not as an entity.
  const word = `v${Math.random().toString(36).slice(2)}x`;
  const markdown = parts.map((part, index) => ("markdown" in part ? part.markdown : `${word}${index}z`)).join("");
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
    if (node.type !== "text") {
      if (!node.content) return [fillAttributes(node)];
      const filled = node.content.flatMap((child) => fill(child, node.type));
      const isLine = node.type === "paragraph" || node.type === "heading";
      const content = isLine ? withoutEmptied(filled) : filled.filter(({ text }) => text !== "");
      // What has nothing left goes too, such as a bullet. A table keeps its cells, and code is as it was typed.
      if (content.length === 0 && node.type !== "codeBlock") return /^table(Cell|Header)$/.test(node.type ?? "") ? [{ ...fillAttributes(node), content: [{ type: "paragraph" }] }] : [];
      if (content.some(({ type }) => type === "doc")) return partLine(fillAttributes(node), content);
      // An item of a list starts with a paragraph.
      const isItem = node.type === "listItem" || node.type === "taskItem";
      return [{ ...fillAttributes(node), content: isItem && content[0]?.type !== "paragraph" ? [{ type: "paragraph" }, ...content] : content }];
    }
    return (node.text ?? "").split(token).filter(Boolean).flatMap((piece) => {
      const part = partOf(piece);
      if (part && !part.text.trim() && parent !== "codeBlock") return [{ type: "text", text: "" }];
      const read = part?.isMarkdown && parent !== "codeBlock" && !marks?.some(({ type }) => type === "code") ? markdownInLine(part, marks) : null;
      if (read) return read.length > 0 ? read : [{ type: "text", text: "" }];
      const links = part?.isLink && isWebAddress(part.text) && parent !== "codeBlock" && !marks?.some(({ type }) => type === "link" || type === "code");
      return { ...node, text: part?.text ?? piece, ...(marks || links ? { marks: [...(marks ?? []), ...(links ? [{ type: "link", attrs: { href: part.text } }] : [])] } : {}) };
    });
  };
  // Someone who typed two lines in a form means two.
  const [doc] = fill(parseTaskDescriptionMarkdownOrText(markdown, true));
  return JSON.stringify(doc?.content?.length ? doc : createPlainTextTaskDescriptionDoc(""));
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
