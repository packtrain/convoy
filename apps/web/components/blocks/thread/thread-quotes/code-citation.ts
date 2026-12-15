import type { SelectedLineRange } from "@pierre/diffs";
import { parsePatchRows } from "@/lib/threads/run-review-comments";

/** Quoted code lines: `lines` reads "line 4", "lines 4-9" or "removed lines 4-9". Spec: docs/specs/thread-selection-quote.md#code-lines. */
export type CodeCitation = { path: string; lines: string; lang: string; code: string };

type Side = "additions" | "deletions";

/** `@path (lines 4-9):` and a fenced block, the review-comment header (cli-thread-run-diffs.md#inline-review-comments-os-1155). */
export const CITATION_SOURCE = String.raw`^@(\S(?:.*?\S)?) \(((?:removed )?lines? \d+(?:-\d+)?)\):\n(\`{3,})([\w+-]*)\n([\s\S]*?)\n\3$`;

export function codeCitationMarkdown({ path, lines, lang, code }: CodeCitation): string {
  // A fence longer than any run of backticks in the code, so the code can't close it.
  const fence = "`".repeat(Math.max(3, ...(code.match(/`{3,}/g) ?? []).map((run) => run.length + 1)));
  return `@${path} (${lines}):\n${fence}${lang}\n${code}\n${fence}`;
}

export type CitationPart = { type: "text"; value: string } | { type: "citation"; citation: CodeCitation };

/** Message text cut into plain text and code citations. */
export function splitCodeCitations(text: string): CitationPart[] {
  const parts: CitationPart[] = [];
  let index = 0;
  for (const match of text.matchAll(new RegExp(CITATION_SOURCE, "gm"))) {
    if (match.index > index) parts.push({ type: "text", value: text.slice(index, match.index) });
    parts.push({ type: "citation", citation: { path: match[1], lines: match[2], lang: match[4], code: match[5] } });
    index = match.index + match[0].length;
  }
  if (index < text.length) parts.push({ type: "text", value: text.slice(index) });
  return parts;
}

/** The text as one code citation, or null. */
export function parseCodeCitation(text: string): CodeCitation | null {
  const parts = splitCodeCitations(text);
  return parts.length === 1 && parts[0].type === "citation" ? parts[0].citation : null;
}

const lineLabel = (numbers: number[]) => {
  const low = Math.min(...numbers);
  const high = Math.max(...numbers);
  return low === high ? `line ${low}` : `lines ${low}-${high}`;
};

/**
 * The diff rows a line selection covers, as a citation, and the lowest selected row (where the
 * Add to chat row goes). Null when the selection isn't in the patch.
 */
export function diffLinesQuote(
  path: string,
  filePatch: string,
  range: SelectedLineRange
): { citation: CodeCitation; last: { lineNumber: number; side: Side } } | null {
  const rows = parsePatchRows(filePatch);
  // Deletions use old-file numbers, everything else new-file ones, as the renderer reports them.
  const find = (lineNumber: number, side?: Side) => rows.findIndex((row) => (side === "deletions" ? row.oldLine : row.newLine) === lineNumber);
  const startSide = range.side ?? "additions";
  const endSide = range.endSide ?? startSide;
  const start = find(range.start, startSide);
  const end = find(range.end, endSide);
  if (start === -1 || end === -1) return null;
  const picked = rows.slice(Math.min(start, end), Math.max(start, end) + 1);
  const added = picked.flatMap((row) => row.newLine ?? []);
  const lines = added.length ? lineLabel(added) : `removed ${lineLabel(picked.flatMap((row) => row.oldLine ?? []))}`;
  const lastRow = rows[Math.max(start, end)];
  return {
    citation: { path, lines, lang: "diff", code: picked.map((row) => row.text).join("\n") },
    last: lastRow.newLine !== undefined ? { lineNumber: lastRow.newLine, side: "additions" } : { lineNumber: lastRow.oldLine!, side: "deletions" },
  };
}
