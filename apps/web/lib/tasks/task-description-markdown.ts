import { Extension, getSchema, type JSONContent, type MarkdownToken } from "@tiptap/core";
import { Fragment, Mark, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model";
import { Code } from "@tiptap/extension-code";
import { CodeBlock } from "@tiptap/extension-code-block";
import { Heading } from "@tiptap/extension-heading";
import { Highlight } from "@tiptap/extension-highlight";
import { Image } from "@tiptap/extension-image";
import { Link, isAllowedUri } from "@tiptap/extension-link";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Table, TableKit, TableView } from "@tiptap/extension-table";
import { Plugin } from "@tiptap/pm/state";
import { columnResizing, columnResizingPluginKey, updateColumnsOnResize } from "@tiptap/pm/tables";
import { MarkdownManager } from "@tiptap/markdown";
import { StarterKit } from "@tiptap/starter-kit";
import { Marked, type marked } from "marked";

/** Escapes a line start that Markdown would read as a heading, list, rule, table, setext underline or indented code. */
function escapeLineStarts(markdown: string): string {
  return markdown
    .replace(/^[ \t]+/gm, (indent) => [...indent].map((char) => `&#${char.charCodeAt(0)};`).join(""))
    .replace(/^([#+|-])/gm, "\\$1")
    .replace(/^(=+[ \t]*)$/gm, "\\$1")
    .replace(/^(\d+)([.)])(?=[ \t]|$)/gm, "$1\\$2");
}

// A fence one backtick longer than any run inside, so code holding ``` stays one block.
export const FencedCodeBlock = CodeBlock.extend({
  renderMarkdown(node) {
    const code = (node.content ?? []).map((child) => child.text ?? "").join("");
    const longestRun = Math.max(2, ...(code.match(/`+/g) ?? []).map((run) => run.length));
    const fence = "`".repeat(longestRun + 1);
    const language = typeof node.attrs?.language === "string" ? node.attrs.language : "";
    return `${fence}${language}\n${code}\n${fence}`;
  },
});

const NBSP = "\u00a0";

const LineStartEscapedParagraph = Paragraph.extend({
  renderMarkdown(node, helpers, context) {
    // An empty item would read back as text (`- [ ]`) or end the list. The entity, since marked reads a raw NBSP as blank.
    if (!node.content?.length && (context.parentType === "listItem" || context.parentType === "taskItem")) return "&#160;";
    // A break that ends a paragraph has no Markdown form; written as `\` it would read back as text.
    const content = [...(node.content ?? [])];
    while (content.at(-1)?.type === "hardBreak") content.pop();
    const rendered = this.parent?.({ ...node, content }, helpers, context) ?? "";
    // Cells render with the table as parent and turn the break into `<br>`. Elsewhere `\`
    // keeps a break that starts a line, where `  ` would make a blank line.
    if (context.parentType === "table") return escapeLineStarts(rendered);
    return escapeLineStarts(rendered.replace(/ {2}\n/g, "\\\n"));
  },
});

// A trailing ` #` would read back as the closing sequence and be dropped.
const ClosingHashEscapedHeading = Heading.extend({
  renderMarkdown(node, helpers, context) {
    return (this.parent?.(node, helpers, context) ?? "").replace(/([ \t])(#+[ \t]*)$/, "$1\\$2");
  },
});

/** `(url "title")`. The stock renderers write the URL raw, so `)` or a space would end it early. */
function markdownDestination(attrs: Record<string, unknown> | undefined, key: "href" | "src"): string {
  const url = String(attrs?.[key] ?? "");
  const destination = /[\s()<>\\]/.test(url) ? `<${url.replace(/[<>\\]/g, "\\$&")}>` : url;
  const title = attrs?.title ? ` "${String(attrs.title).replace(/["\\]/g, "\\$&")}"` : "";
  return `(${destination}${title})`;
}

const DestinationEscapedLink = Link.extend({
  renderMarkdown(node, helpers) {
    return `[${helpers.renderChildren(node)}]${markdownDestination(node.attrs, "href")}`;
  },
});

const DestinationEscapedImage = Image.extend({
  renderMarkdown(node) {
    // marked unescapes only brackets in alt text.
    const alt = String(node.attrs?.alt ?? "").replace(/[[\]]/g, "\\$&");
    return `![${alt}]${markdownDestination(node.attrs, "src")}`;
  },
});

const TABLE_WIDTHS_LINE = /^<!--[ \t]*table-widths:([^>\n]*)-->[ \t]*(?:\n|$)/;
const tableTokenizer = Table.config.markdownTokenizer!;
type TableCellJSON = { attrs?: Record<string, unknown> };

/**
 * Tiptap's view keeps a column's old width when it turns `auto` (undo, a column added before it); prosemirror-tables' update clears it.
 * An unchanged table skips the redraw, which would wipe a drag's width preview.
 */
class ColumnWidthTableView extends TableView {
  update(node: ProseMirrorNode) {
    if (!node.sameMarkup(this.node)) return false;
    if (node === this.node) return true;
    this.node = node;
    updateColumnsOnResize(node, this.colgroup, this.table, this.cellMinWidth);
    return true;
  }
}

/** prosemirror-tables keeps a resize going when its table is deleted or the editor turns read-only; this ends it. */
const endStaleColumnResize = (cellMinWidth: number) =>
  new Plugin({
    view: () => ({
      update(view) {
        const { activeHandle, dragging } = columnResizingPluginKey.getState(view.state) ?? { activeHandle: -1, dragging: false };
        const stale = dragging ? !view.editable || activeHandle < 0 : !view.editable && activeHandle > -1;
        if (!stale) return;
        if (dragging && activeHandle > -1) {
          // Put back the widths the drag previewed.
          const $cell = view.state.doc.resolve(activeHandle);
          const dom = view.domAtPos($cell.start(-1)).node;
          const table = (dom instanceof Element ? dom : dom.parentElement)?.closest("table");
          const colgroup = table?.querySelector("colgroup");
          if (table && colgroup) updateColumnsOnResize($cell.node(-1), colgroup, table, cellMinWidth);
        }
        view.dispatch(view.state.tr.setMeta(columnResizingPluginKey, { setHandle: -1 }));
      },
    }),
  });

/** Column widths ride in a `<!-- table-widths: 240 auto -->` line above the table. See docs/specs/task-description-editor.md#column-widths. */
const ColumnWidthTable = Table.extend({
  markdownTokenizer: {
    ...tableTokenizer,
    start: (src) => {
      const comment = src.search(/^<!--[ \t]*table-widths:/m);
      const table = typeof tableTokenizer.start === "function" ? tableTokenizer.start(src) : -1;
      return comment < 0 || (table >= 0 && table < comment) ? table : comment;
    },
    tokenize(src, tokens, helper) {
      const line = TABLE_WIDTHS_LINE.exec(src);
      if (!line) return tableTokenizer.tokenize(src, tokens, helper);
      const rest = src.slice(line[0].length);
      // Tiptap's tokenizer takes only tables it rewrites; marked's own reads the rest.
      const token = TABLE_WIDTHS_LINE.test(rest)
        ? undefined
        : (tableTokenizer.tokenize(rest, tokens, helper) ?? helper.blockTokens(rest.split(/\n[ \t]*\n/)[0])[0]);
      if (token?.type !== "table") {
        // A text paragraph: as HTML, the browser's parser would drop the comment.
        const text = line[0].trim();
        return { type: "paragraph", raw: line[0], text, tokens: [{ type: "text", raw: text, text }] };
      }
      const widths = line[1].trim().split(/\s+/).map((width) => (/^[1-9]\d*$/.test(width) ? Number(width) : null));
      return { ...token, raw: line[0] + token.raw, widths };
    },
  },
  parseMarkdown(token, helpers) {
    const table = this.parent?.(token, helpers) as JSONContent;
    const widths: (number | null)[] = token.widths ?? [];
    for (const row of table.content ?? []) {
      (row.content ?? []).forEach((cell: TableCellJSON, column) => {
        const width = widths[column];
        if (width) cell.attrs = { ...cell.attrs, colwidth: [width] };
      });
    }
    return table;
  },
  renderMarkdown(node, helpers, context) {
    const markdown = this.parent?.(node, helpers, context) ?? "";
    const widths = (node.content?.[0]?.content ?? []).flatMap((cell) => {
      const { colspan, colwidth } = (cell.attrs ?? {}) as { colspan?: number; colwidth?: number[] | null };
      return Array.from({ length: colspan ?? 1 }, (_, index) => (colwidth?.[index] ? String(Math.round(colwidth[index])) : "auto"));
    });
    if (widths.every((width) => width === "auto")) return markdown;
    return markdown.replace(/^\n?/, (start) => `${start}<!-- table-widths: ${widths.join(" ")} -->\n`);
  },
  addProseMirrorPlugins() {
    const { handleWidth, cellMinWidth, lastColumnResizable } = this.options;
    // Tiptap adds resizing only to an editor that is editable when created; the plugin itself skips a read-only view.
    const resizing = this.editor.isEditable
      ? []
      : [columnResizing({ handleWidth, cellMinWidth, defaultCellMinWidth: cellMinWidth, View: null, lastColumnResizable })];
    return [...resizing, ...(this.parent?.() ?? []), endStaleColumnResize(cellMinWidth)];
  },
});

/**
 * Every extension that shapes the task description schema. The editor and the
 * server share this list, and each node and mark in it round-trips through
 * Markdown. See docs/specs/task-description-editor.md#markdown.
 */
export const TASK_DESCRIPTION_SCHEMA_EXTENSIONS = [
  StarterKit.configure({ dropcursor: false, code: false, codeBlock: false, heading: false, link: false, paragraph: false }),
  // Code keeps a link, so ``[`foo.ts`](url)`` loses neither.
  Code.extend({ excludes: "bold italic strike underline highlight" }),
  FencedCodeBlock,
  ClosingHashEscapedHeading,
  LineStartEscapedParagraph,
  DestinationEscapedLink.configure({ openOnClick: false, enableClickSelection: true }),
  TaskList,
  TaskItem.configure({ nested: true }),
  Highlight,
  DestinationEscapedImage,
  ColumnWidthTable.configure({ resizable: true, View: ColumnWidthTableView }),
  TableKit.configure({ table: false }),
];

/** Markdown artifacts' schema: the description list, until artifacts need a node of their own. */
export const ARTIFACT_SCHEMA_EXTENSIONS = TASK_DESCRIPTION_SCHEMA_EXTENSIONS;

/** Reads inline `<tag>` HTML as the marked token it stands for; with no DOM on the server it would stay literal text. */
function inlineHtmlReader(tag: "br" | "em" | "strong") {
  const pattern = tag === "br" ? /^<br\s*\/?>/i : new RegExp(`^<${tag}>([\\s\\S]*?)</${tag}>`, "i");
  const name = `${tag}Html`;
  return Extension.create({
    name,
    markdownTokenizer: {
      name,
      level: "inline",
      start: (src) => src.search(new RegExp(`<${tag}\\b`, "i")),
      tokenize(src, _tokens, lexer) {
        const match = pattern.exec(src);
        if (!match) return undefined;
        const inner = match[1] ?? "";
        return { type: tag, raw: match[0], text: inner, tokens: inner ? lexer.inlineTokens(inner) : [] };
      },
    },
  });
}

// MarkdownManager writes `<em>`/`<strong>` where marks overlap and `<br>` for a break in a table cell.
const HTML_READERS = [inlineHtmlReader("br"), inlineHtmlReader("em"), inlineHtmlReader("strong")];

// Matched after Tiptap's entity encoding: a URL may hold `&amp;`, and stops at any other entity.
const BARE_URL = /(?:https?:\/\/|www\.)(?:[^\s&]|&amp;)+/g;

function createMarkdownManager(breaks = false) {
  const manager = new MarkdownManager({
    // Own instance: MarkdownManager registers tokenizers on it, and the global `marked` is shared.
    marked: new Marked({ breaks }) as unknown as typeof marked,
    extensions: [...TASK_DESCRIPTION_SCHEMA_EXTENSIONS, ...HTML_READERS],
  });
  // A private method; tsc fails if Tiptap renames it. Leaves bare URLs and intraword `_` alone, and escapes `==`.
  const escapeInlineText = manager["escapeMarkdownSyntax"].bind(manager);
  const escape = (text: string) =>
    escapeInlineText(text)
      .replace(/=(?==)/g, "\\=")
      .replace(/(?<=[\p{L}\p{N}])\\_(?=[\p{L}\p{N}])/gu, "_");
  // Only prose leaves a URL bare: in a link's text, marked reads its `*` or `[` as markup.
  let inLinkText = false;
  const encodeText = manager["encodeTextForMarkdown"].bind(manager);
  manager["encodeTextForMarkdown"] = (text: string, node: JSONContent, parentNode?: JSONContent) => {
    inLinkText = !!node.marks?.some((mark) => (typeof mark === "string" ? mark : mark.type) === "link");
    try {
      return encodeText(text, node, parentNode);
    } finally {
      inLinkText = false;
    }
  };
  manager["escapeMarkdownSyntax"] = (text: string) => {
    if (inLinkText) return escape(text);
    const urls = text.match(BARE_URL) ?? [];
    return text
      .split(BARE_URL)
      .map((part, index) => escape(part) + (urls[index]?.replace(/&amp;/g, "&") ?? ""))
      .join("");
  };
  // A tight list item's text after a nested list or code block reaches the block parser as a `text` token, which it keeps as raw Markdown.
  const parseTokens = manager["parseTokens"].bind(manager);
  manager["parseTokens"] = (tokens: MarkdownToken[], block = false) =>
    parseTokens(block ? tokens.map((token) => (token.type === "text" && token.tokens ? { ...token, type: "paragraph" } : token)) : tokens, block);
  return manager;
}

// Built on first use, so task queries that never touch Markdown skip the work.
let tools: { schema: Schema; manager: MarkdownManager } | undefined;
const markdownTools = () =>
  (tools ??= { schema: getSchema(TASK_DESCRIPTION_SCHEMA_EXTENSIONS), manager: createMarkdownManager() });
let breakingManager: MarkdownManager | undefined;

export const getTaskDescriptionSchema = () => markdownTools().schema;

export function serializeTaskDescriptionDocAsMarkdown(doc: JSONContent): string {
  return markdownTools().manager.serialize(doc).trimEnd();
}

/** Marks are appended outermost last, so folding from the end lets the innermost one win a conflict. */
function normalizeText(node: ProseMirrorNode, inCode: boolean): ProseMirrorNode {
  if (!node.isText) return node;
  const marks = node.marks
    .filter((mark) => mark.type.name !== "link" || isAllowedUri(mark.attrs.href))
    .reduceRight<readonly Mark[]>((set, mark) => mark.addToSet(set), Mark.none);
  return node.type.schema.text(inCode ? node.text! : node.text!.replace(/\n/g, " "), marks);
}

function trimEdges(nodes: ProseMirrorNode[]): ProseMirrorNode[] {
  return nodes
    .map((child, index) => {
      if (!child.isText) return child;
      let text = child.text!;
      if (index === 0) text = text.trimStart();
      if (index === nodes.length - 1) text = text.trimEnd();
      return text ? child.type.schema.text(text, child.marks) : null;
    })
    .filter((child): child is ProseMirrorNode => child !== null);
}

/**
 * Fixes what marked produces and the schema rejects: lifts blocks (an inline image) out of text
 * blocks, resolves conflicting marks, drops unsafe links, turns soft breaks into spaces, and
 * empties a paragraph holding only the NBSP an empty list item is written as.
 */
function normalizeParsedNode(node: ProseMirrorNode): ProseMirrorNode[] {
  if (node.isLeaf) {
    if (node.type.name === "image" && node.attrs.alt === "") return [node.type.create({ ...node.attrs, alt: null })];
    return [node];
  }
  if (node.isTextblock) {
    if (node.type.name === "paragraph" && node.textContent === NBSP) return [node.type.create()];
    const inCode = !!node.type.spec.code;
    const children: ProseMirrorNode[] = [];
    node.forEach((child) => children.push(normalizeText(child, inCode)));
    if (children.every((child) => child.isInline)) return [node.copy(Fragment.from(children))];
    const pieces: ProseMirrorNode[] = [];
    let inline: ProseMirrorNode[] = [];
    const flush = () => {
      const trimmed = trimEdges(inline);
      if (trimmed.length) pieces.push(node.copy(Fragment.from(trimmed)));
      inline = [];
    };
    for (const child of children) {
      if (child.isInline) inline.push(child);
      else {
        flush();
        pieces.push(...normalizeParsedNode(child));
      }
    }
    flush();
    return pieces;
  }
  const children: ProseMirrorNode[] = [];
  node.forEach((child) => children.push(...normalizeParsedNode(child)));
  const content = Fragment.from(children);
  if (node.type.validContent(content)) return [node.copy(content)];
  const filled = node.type.createAndFill(node.attrs, content, node.marks);
  if (!filled) throw new Error(`Markdown produced content that does not fit ${node.type.name}`);
  return [filled];
}

/** Parses Markdown into a schema-valid doc; throws when the result cannot be made to fit the schema. `breaks`: each line stays one, as in a GitHub comment. */
export function parseTaskDescriptionMarkdown(markdown: string, breaks = false): JSONContent {
  const { schema, manager: joining } = markdownTools();
  const manager = breaks ? (breakingManager ??= createMarkdownManager(true)) : joining;
  const [doc] = normalizeParsedNode(schema.nodeFromJSON(manager.parse(markdown)));
  doc.check();
  return doc.toJSON() as JSONContent;
}
