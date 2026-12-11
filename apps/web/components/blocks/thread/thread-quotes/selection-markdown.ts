import { DOMParser as ProseMirrorDOMParser } from "@tiptap/pm/model";
import type { JSONContent } from "@tiptap/core";
import { getTaskDescriptionSchema, serializeTaskDescriptionDocAsMarkdown } from "@/lib/tasks/task-description-markdown";

const CODE_BLOCK = '[data-streamdown="code-block"]';
const CHROME = '[data-streamdown="code-block-header"], [data-streamdown$="-block-actions"]';
const LIST_OR_TABLE_PART = "ul, ol, table, thead, tbody, tr";
const INLINE_MARK = 'strong, b, em, i, s, del, code, a, [data-streamdown="strong"], [data-streamdown="link"]';

/** Streamdown draws each code line as a block span with no "\n" between; ProseMirror needs a plain `pre`. */
function plainCodeBlock(lines: Node, language: string | null): HTMLElement {
  const spans = [...lines.childNodes].filter((node): node is HTMLElement => node instanceof HTMLElement && node.tagName === "SPAN");
  const text = spans.length > 0 ? spans.map((span) => span.textContent?.replace(/\n$/, "") ?? "").join("\n") : (lines.textContent ?? "");
  const pre = document.createElement("pre");
  const code = pre.appendChild(document.createElement("code"));
  if (language) code.className = `language-${language}`;
  code.textContent = text;
  return pre;
}

/** Copies the selected DOM plus the marks, list, table or code block it sits in, so the parser sees whole structures. */
function selectedContainer(range: Range, root: HTMLElement): HTMLElement {
  const container = document.createElement("div");
  const ancestor = range.commonAncestorContainer;
  const start = ancestor instanceof HTMLElement ? ancestor : ancestor.parentElement;
  const codeBlock = start?.closest<HTMLElement>(CODE_BLOCK);
  const pre = start?.closest("pre");
  if (codeBlock && root.contains(codeBlock)) {
    const code = start?.closest("code");
    const fragment = range.cloneContents();
    container.append(plainCodeBlock(code && code !== start ? wrapIn(fragment, [start!]) : fragment, codeBlock.dataset.language ?? null));
    return container;
  }
  if (pre && root.contains(pre)) {
    const shell = document.createElement("pre");
    shell.textContent = range.toString();
    container.append(shell);
    return container;
  }
  const shells: Element[] = [];
  let element = start;
  // Through plain spans too: a task link wraps its label in spans inside the anchor.
  for (; element?.matches(`span, ${INLINE_MARK}`) && root.contains(element); element = element.parentElement) {
    if (element.matches(INLINE_MARK)) shells.push(element);
  }
  for (; element?.matches(LIST_OR_TABLE_PART) && root.contains(element); element = element.parentElement) {
    shells.push(element);
    if (element.matches("ul, ol, table")) break;
  }
  container.append(wrapIn(cloneKeepingLayoutBreaks(range), shells));
  // Before the passes below, so a restored header's links and bold are converted too.
  // Rows picked from a table body get the source table's header back, or the first row stands in for it.
  const sources = [...root.querySelectorAll("table")].filter((table) => range.intersectsNode(table));
  container.querySelectorAll("table").forEach((table, index) => {
    if (table.querySelector("th")) return;
    const head = sources[index]?.querySelector("thead");
    if (head) table.prepend(head.cloneNode(true));
    else for (const cell of table.querySelector("tr")?.querySelectorAll("td") ?? []) cell.replaceWith(retag(cell, "th"));
  });
  for (const block of container.querySelectorAll<HTMLElement>(CODE_BLOCK)) {
    const code = block.querySelector("code");
    block.replaceWith(plainCodeBlock(code ?? block, block.dataset.language ?? null));
  }
  container.querySelectorAll(CHROME).forEach((element) => element.remove());
  // Icon buttons are chrome; a button with text (a Check row, a link) is content.
  container.querySelectorAll("button").forEach((button) => !button.textContent?.trim() && button.remove());
  for (const bold of container.querySelectorAll('[data-streamdown="strong"]')) bold.replaceWith(retag(bold, "strong"));
  // Streamdown renders external links as buttons, with the destination on data-href.
  for (const button of container.querySelectorAll<HTMLElement>('[data-streamdown="link"]')) {
    const link = retag(button, "a");
    if (button.dataset.href) link.setAttribute("href", button.dataset.href);
    button.replaceWith(link);
  }
  return container;
}

const PRE_WRAP = "data-quote-pre-wrap";
const FLEX = "data-quote-flex";

function unmark(element: Element) {
  element.removeAttribute(PRE_WRAP);
  element.removeAttribute(FLEX);
}

/**
 * Clones the range keeping what layout shows and the parser can't see: a pre-wrapped line break
 * (user messages) becomes a `<br>`, and flex or grid items (a Check row's label and value) get a space between them.
 */
function cloneKeepingLayoutBreaks(range: Range): DocumentFragment {
  const marked = new Set<Element>();
  const mark = (element: Element, attribute: string) => {
    marked.add(element);
    element.setAttribute(attribute, "");
  };
  const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue;
    if (node instanceof Element) {
      if (node.childElementCount > 1 && /flex|grid/.test(getComputedStyle(node).display)) mark(node, FLEX);
      continue;
    }
    const parent = node.parentElement;
    if (parent && !parent.hasAttribute(PRE_WRAP) && (node as Text).data.includes("\n") && !parent.closest("pre") && getComputedStyle(parent).whiteSpace.startsWith("pre")) {
      mark(parent, PRE_WRAP);
    }
  }
  const ancestor = range.commonAncestorContainer;
  // Inside one flex row (label through value) the row itself is not cloned, so its items are the fragment's.
  const insideFlex = ancestor instanceof Element && /flex|grid/.test(getComputedStyle(ancestor).display);
  try {
    const fragment = range.cloneContents();
    if (insideFlex) [...fragment.children].slice(1).forEach((child) => child.before(" "));
    for (const element of fragment.querySelectorAll(`[${PRE_WRAP}]`)) {
      for (const text of [...element.childNodes].filter((node): node is Text => node instanceof Text)) {
        text.replaceWith(...text.data.split("\n").flatMap((line, index) => (index === 0 ? [line] : [document.createElement("br"), line])));
      }
    }
    // The parser folds the doubled spaces this can leave.
    for (const element of fragment.querySelectorAll(`[${FLEX}]`)) [...element.children].slice(1).forEach((child) => child.before(" "));
    fragment.querySelectorAll(`[${PRE_WRAP}], [${FLEX}]`).forEach(unmark);
    return fragment;
  } finally {
    marked.forEach(unmark);
  }
}

function retag(element: Element, tag: string): HTMLElement {
  const copy = document.createElement(tag);
  copy.append(...element.childNodes);
  return copy;
}

/** `shells` innermost first; each is cloned without children. */
function wrapIn(fragment: DocumentFragment, shells: Element[]): Node {
  return shells.reduce<Node>((inner, shell) => {
    const copy = shell.cloneNode(false);
    copy.appendChild(inner);
    return copy;
  }, fragment);
}

/** The selection as Markdown (tables, code, lists kept), or its plain text when that comes out empty. */
export function selectionToMarkdown(range: Range, root: HTMLElement): string {
  const plain = range.toString().trim();
  const ancestor = range.commonAncestorContainer;
  const start = ancestor instanceof Element ? ancestor : ancestor.parentElement;
  // Pre-wrapped text outside code (a user message) is plain text whose line breaks show.
  if (start && !start.closest("pre") && getComputedStyle(start).whiteSpace.startsWith("pre")) return plain;
  try {
    const doc = ProseMirrorDOMParser.fromSchema(getTaskDescriptionSchema()).parse(selectedContainer(range, root)).toJSON() as JSONContent;
    // Block by block: the serializer pads a table with extra blank lines.
    const blocks = (doc.content ?? []).map((block) => serializeTaskDescriptionDocAsMarkdown({ type: "doc", content: [block] }).trim());
    return blocks.filter(Boolean).join("\n\n") || plain;
  } catch {
    return plain;
  }
}
