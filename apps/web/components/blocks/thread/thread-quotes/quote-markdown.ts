import { CITATION_SOURCE, parseCodeCitation } from "./code-citation";

/** Markdown `>` lines for a quote's text; a code citation goes as it is. Spec: docs/specs/thread-selection-quote.md#sending. */
export function quoteBlockMarkdown(text: string): string {
  if (parseCodeCitation(text)) return text;
  return text.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n");
}

const BLOCKQUOTE_SOURCE = String.raw`^>.*(?:\n>.*)*$`;

export type QuotePart = { type: "text"; value: string } | { type: "quote"; text: string };

/**
 * Sent text cut back into quotes and the text between them, without the blank line the composer
 * writes on each side of a quote. `citations` cuts code citations too, as the composer's quote text.
 */
export function splitQuotes(text: string, { citations = false } = {}): QuotePart[] {
  const parts: QuotePart[] = [];
  let index = 0;
  const pushText = (end: number) => {
    let value = text.slice(index, end);
    if (index > 0) value = value.replace(/^\n{1,2}/, "");
    if (end < text.length) value = value.replace(/\n{1,2}$/, "");
    if (value) parts.push({ type: "text", value });
  };
  for (const match of text.matchAll(new RegExp(citations ? `${CITATION_SOURCE}|${BLOCKQUOTE_SOURCE}` : BLOCKQUOTE_SOURCE, "gm"))) {
    pushText(match.index);
    const quote = match[0];
    parts.push({ type: "quote", text: quote.startsWith(">") ? quote.split("\n").map((line) => line.replace(/^> ?/, "")).join("\n") : quote });
    index = match.index + quote.length;
  }
  pushText(text.length);
  return parts;
}
