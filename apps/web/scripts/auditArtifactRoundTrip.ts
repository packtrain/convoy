import { readFileSync } from "node:fs";
import { Marked, type Token, type Tokens } from "marked";
import { artifactContentCodec } from "../convex/lib/contracts/taskDescription";
import { parseTaskDescriptionMarkdown } from "../lib/tasks/task-description-markdown";

// Read-only audit of what a Markdown artifact's first live edit changes (OS-2893, docs/specs/task-artifacts.md#first-edit).

const SYNC_DOC_CAP_BYTES = 1024 * 1024;
const HTML_TAGS = "a|abbr|b|blockquote|br|center|code|details|div|em|font|h[1-6]|hr|i|img|kbd|li|mark|ol|p|picture|pre|s|small|source|span|strong|sub|summary|sup|table|tbody|td|th|thead|tr|u|ul|video";

const marked = new Marked({ gfm: true });

const childrenOf = (token: Token): Token[] | undefined =>
  token.type === "list" ? token.items : token.type === "table" ? [...token.header, ...token.rows.flat()] : "tokens" in token ? token.tokens : undefined;

/** Every token marked reads, depth first, with the token types it sits in. */
function walk(markdown: string, visit: (token: Token, ancestors: string[]) => void) {
  const go = (tokens: Token[], ancestors: string[]) => {
    for (const token of tokens) {
      visit(token, ancestors);
      const children = childrenOf(token);
      if (children) go(children, [...ancestors, token.type]);
    }
  };
  go(marked.lexer(markdown), []);
}

function tokensOf<T extends Token>(markdown: string, type: string) {
  const found: Array<{ token: T; ancestors: string[] }> = [];
  walk(markdown, (token, ancestors) => {
    if (token.type === type) found.push({ token: token as T, ancestors });
  });
  return found;
}

/** The source of every leaf token that isn't code, so a construct quoted as code doesn't count. */
function prose(markdown: string): string {
  const leaves: string[] = [];
  walk(markdown, (token) => {
    if (!childrenOf(token) && token.type !== "code" && token.type !== "codespan") leaves.push(token.raw);
  });
  return leaves.join("\n");
}

/** Each list's parent item path, kind, start, item count and checkboxes; marker spelling and indent width don't count. */
export function listShape(markdown: string): string[] {
  const lists: string[] = [];
  const visit = (tokens: Token[], path: string) => {
    for (const token of tokens) {
      if (token.type === "list") {
        const list = token as Tokens.List;
        const checks = list.items.map((item) => (item.task ? !!item.checked : null));
        lists.push(JSON.stringify([path, list.ordered ? (list.start === "" ? 1 : list.start) : "-", checks]));
        list.items.forEach((item, index) => visit(item.tokens, `${path}${index}/`));
      } else {
        const children = childrenOf(token);
        if (children) visit(children, path);
      }
    }
  };
  visit(marked.lexer(markdown), "");
  return lists;
}

/** Text as written without the escapes the serializer adds, so only a real change counts. */
const unescape = (markdown: string) =>
  markdown
    .replace(/\\([!-/:-@[-`{-~])/g, "$1")
    .replace(/&(amp|lt|gt|quot);/g, (_m, name: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"' })[name]!)
    .trim();

const codeSpans = (markdown: string) => tokensOf<Tokens.Codespan>(markdown, "codespan");

const matches = (pattern: RegExp, normalize = (match: string) => match.trim()) => ({
  find: (markdown: string) => [...prose(markdown).matchAll(pattern)].map((match) => normalize(match[0])),
  lossOnly: true,
});

/** A construct the schema may not hold: its occurrences in an artifact. A `lossOnly` one changes only when an occurrence goes, since joined soft breaks can add matches. */
type Construct = { name: string; find: (markdown: string) => string[]; lossOnly?: boolean };

export const CONSTRUCTS: Construct[] = [
  { name: "front matter", find: (markdown) => /^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/.exec(markdown)?.slice(0, 1) ?? [] },
  {
    name: "whole artifact is JSON",
    find: (markdown) => {
      try {
        return [JSON.stringify(JSON.parse(markdown))];
      } catch {
        return [];
      }
    },
  },
  { name: "footnotes", ...matches(/\[\^[^\]\s]+\](?::)?/g) },
  { name: "raw HTML", ...matches(new RegExp(`(?<!\\\\)</?(?:${HTML_TAGS})(?:\\s[^<>]*)?/?>`, "gi"), (m) => m.toLowerCase()) },
  { name: "`<placeholder>` text", ...matches(new RegExp(`(?<![\\\\\`])<(?!/?(?:${HTML_TAGS})\\b)[A-Za-z][\\w .-]*>`, "g")) },
  { name: "`:::` admonitions", ...matches(/^ {0,3}:::[\w-]*.*$/gm) },
  { name: "`\\<` escapes", ...matches(/\\</g) },
  { name: "table alignment", find: (markdown) => tokensOf<Tokens.Table>(markdown, "table").map(({ token }) => token.align.join(",")) },
  { name: "hard breaks", find: (markdown) => tokensOf(markdown, "br").map(() => "br") },
  { name: "lists (nesting, start, checkboxes)", find: listShape },
  { name: "code block text", find: (markdown) => tokensOf<Tokens.Code>(markdown, "code").map(({ token }) => token.text) },
  {
    name: "code inside bold or italic",
    find: (markdown) =>
      codeSpans(markdown)
        .map(({ token, ancestors }) => ({ text: token.text, marks: ancestors.filter((type) => type === "strong" || type === "em") }))
        .filter((span) => span.marks.length)
        .map((span) => `${span.marks.join(">")}:${unescape(span.text)}`),
  },
  // marked already strips the one space CommonMark drops when both ends have one.
  { name: "code span with a space at one end", find: (markdown) => codeSpans(markdown).map(({ token }) => token.text).filter((code) => code.startsWith(" ") !== code.endsWith(" ")) },
  { name: "inline code text", find: (markdown) => codeSpans(markdown).map(({ token }) => token.text) },
];

/** Every occurrence in `before` is still in `after`. */
function allKept(before: string[], after: string[]) {
  const left = new Map<string, number>();
  for (const item of after) left.set(item, (left.get(item) ?? 0) + 1);
  return before.every((item) => {
    const n = left.get(item) ?? 0;
    left.set(item, n - 1);
    return n > 0;
  });
}

const BLOCK_TAG = /\s*(<\/?(?:blockquote|h[1-6]|hr|li|ol|p|pre|table|tbody|td|th|thead|tr|ul)\b[^>]*>)\s*/g;

/** GFM HTML with whitespace folded outside code and around block tags. */
const rendered = (markdown: string) =>
  (marked.parse(markdown) as string)
    .split(/(<code[^>]*>[\s\S]*?<\/code>)/)
    .map((part, index) => (index % 2 ? part : part.replace(/\s+/g, " ").replace(BLOCK_TAG, "$1")))
    .join("")
    .trim();

const looseness = (markdown: string) => tokensOf<Tokens.List>(markdown, "list").map(({ token }) => token.loose);

export type ArtifactRow = { _id: string; content: string; contentType?: string };

export type ArtifactAudit = {
  id: string;
  chars: number;
  jsonBytes: number;
  changed: boolean;
  whitespaceOnly: boolean;
  sameRendering: boolean;
  fellBackToText: boolean;
  listsTightened: boolean;
  listsLoosened: boolean;
  constructs: Array<{ name: string; present: boolean; changed: boolean }>;
};

export function auditArtifact(row: ArtifactRow): ArtifactAudit {
  const codec = artifactContentCodec();
  const doc = codec.parse(row.content);
  const output = codec.serialize(doc);
  let fellBackToText = false;
  try {
    parseTaskDescriptionMarkdown(row.content);
  } catch {
    fellBackToText = true;
  }
  const [looseBefore, looseAfter] = [looseness(row.content), looseness(output)];
  const sameLists = looseBefore.length === looseAfter.length;
  return {
    id: row._id,
    chars: row.content.length,
    jsonBytes: Buffer.byteLength(JSON.stringify(doc)),
    changed: output !== row.content,
    whitespaceOnly: output !== row.content && output.trim() === row.content.trim(),
    sameRendering: rendered(row.content) === rendered(output),
    fellBackToText,
    listsTightened: sameLists && looseBefore.some((loose, i) => loose && !looseAfter[i]),
    listsLoosened: sameLists && looseBefore.some((loose, i) => !loose && looseAfter[i]),
    constructs: CONSTRUCTS.map(({ name, find, lossOnly }) => {
      const [before, after] = [find(row.content), find(output)];
      return { name, present: before.length > 0, changed: lossOnly ? !allKept(before, after) : before.join("\0") !== after.join("\0") };
    }),
  };
}

const share = (n: number, total: number) => `${n} (${((n / total) * 100).toFixed(1)}%)`;
const unexplained = (a: ArtifactAudit) =>
  a.changed && !a.sameRendering && !a.listsTightened && !a.listsLoosened && !a.fellBackToText && !a.constructs.some((c) => c.changed);

export function formatReport(audits: ArtifactAudit[]): string {
  const total = audits.length;
  if (!total) return "Markdown artifacts: 0.";
  const changed = audits.filter((a) => a.changed);
  const largest = audits.reduce((a, b) => (b.chars > a.chars ? b : a));
  const heaviest = audits.reduce((a, b) => (b.jsonBytes > a.jsonBytes ? b : a));
  const count = (pick: (a: ArtifactAudit) => boolean) => share(audits.filter(pick).length, total);
  const size = (a: ArtifactAudit) =>
    `${a.chars.toLocaleString("en-US")} | ${a.jsonBytes.toLocaleString("en-US")} B | ${((a.jsonBytes / SYNC_DOC_CAP_BYTES) * 100).toFixed(1)}%`;
  return [
    `Markdown artifacts: ${total}. An artifact can fall in several rows.`,
    "",
    "| Result | Artifacts |",
    "|---|---|",
    `| Unchanged | ${share(total - changed.length, total)} |`,
    `| Changed | ${share(changed.length, total)} |`,
    `| Changed, whitespace at the ends only | ${count((a) => a.whitespaceOnly)} |`,
    `| Changed, same GFM HTML (whitespace folded outside code) | ${count((a) => a.changed && a.sameRendering)} |`,
    `| A loose list becomes tight | ${count((a) => a.listsTightened)} |`,
    `| A tight list becomes loose | ${count((a) => a.listsLoosened)} |`,
    `| Parse failed, whole artifact kept as one text paragraph | ${count((a) => a.fellBackToText)} |`,
    `| Rendering changes that no row explains | ${count(unexplained)} |`,
    "",
    "| Construct | Artifacts with it | Artifacts where it changes |",
    "|---|---|---|",
    ...CONSTRUCTS.map(({ name }) => {
      const of = (a: ArtifactAudit) => a.constructs.find((c) => c.name === name)!;
      return `| ${name} | ${audits.filter((a) => of(a).present).length} | ${count((a) => of(a).changed)} |`;
    }),
    "",
    "| Size | Characters | ProseMirror JSON | Share of the 1 MB sync cap |",
    "|---|---|---|---|",
    `| Largest Markdown (\`${largest.id}\`) | ${size(largest)} |`,
    `| Largest JSON (\`${heaviest.id}\`) | ${size(heaviest)} |`,
  ].join("\n");
}

/** Reads a `npx convex data artifactContents --format jsonl` export and prints the report as Markdown. It holds no `contentType`, so HTML bodies are audited too. */
function main() {
  const [path, ...flags] = process.argv.slice(2);
  if (!path) throw new Error("Usage, from apps/web: pnpm exec tsx scripts/auditArtifactRoundTrip.ts <artifactContents.jsonl> [--list <construct>|fallback|unexplained]");
  const rows = readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ArtifactRow)
    .filter((row) => row.contentType !== "html");
  // The codec warns once per artifact it can't parse; the report counts those.
  console.warn = () => {};
  const audits = rows.map(auditArtifact);
  const listIndex = flags.indexOf("--list");
  if (listIndex < 0) return console.log(formatReport(audits));
  const name = flags[listIndex + 1];
  const picked = (a: ArtifactAudit) =>
    name === "fallback" ? a.fellBackToText : name === "unexplained" ? unexplained(a) : !!a.constructs.find((c) => c.name === name)?.changed;
  for (const a of audits) if (picked(a)) console.log(a.id);
}

if (require.main === module) main();
