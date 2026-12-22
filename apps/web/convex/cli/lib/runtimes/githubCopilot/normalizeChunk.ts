import type { CliNormalizedEvent } from "@/convex/lib/contracts/validators";
import { getFiniteNumber, isRecord } from "@/lib/type-guards";
import type { RawCliChunk } from "../contracts";
import { acpContentText, acpExitError, acpHostedTerminal, defaultAcpTool, getString, normalizeAcpChunk, type AcpToolAdapter, type AcpToolView } from "../acp/normalizeChunk";

/** Copilot's ACP quirks over the generic mapping. Spec: docs/specs/cli-acp-runtime.md#event-normalization. */

/** `<shellId: 0 completed with exit code 1>`, or `<detached command with shellId: 0 …>` from a read of a background command. */
const SHELL_COMPLETION = /<(?:detached command with )?shellId: [^<>]+ completed with exit code (-?\d+)>\s*$/;
/** The runner keeps a string's first 8,000 characters, then this line (apps/cli/src/agent/runtimes/acp/streaming.ts). */
const CLIP_LENGTH = 8_000;
const CLIPPED_TAIL = /\n\[\d+ characters omitted\]$/;
/** Copilot's summary of an edit: "Modified 7 file(s): /a, /b". */
const EDIT_SUMMARY = /(\d+) file\(s\): ([^\n]+)/g;

/** Output and exit: a Convoy terminal's own status, else Copilot's `shell_exit` entry, else its completion line, which is then stripped. */
function shellResult(update: Record<string, unknown>, raw: Record<string, unknown>, text: string): { output: string; exitCode?: number; signal?: string } {
  // The hosted command's own output could end in a fake completion line, with or without an exit yet.
  const hosted = acpHostedTerminal(update);
  if (hosted) return { output: text, ...hosted.exit };
  const exit = Array.isArray(raw.contents) ? raw.contents.find((entry) => isRecord(entry) && entry.type === "shell_exit") : undefined;
  const match = SHELL_COMPLETION.exec(text);
  const output = match ? text.slice(0, match.index) : text;
  const exitCode = (isRecord(exit) ? getFiniteNumber(exit.exitCode) : undefined) ?? (match ? Number(match[1]) : undefined);
  return { output, ...(exitCode !== undefined ? { exitCode } : {}) };
}

function bashTool(base: AcpToolView, update: Record<string, unknown>, input: Record<string, unknown>, raw: Record<string, unknown>, command: string): AcpToolView {
  const { output, exitCode, signal } = shellResult(update, raw, acpContentText(update) || getString(raw.content) || "");
  const shown = output.trimEnd();
  const exitText = acpExitError({ exitCode, signal }, output);
  const message = getString(raw.message);
  const errorText =
    update.status === "failed"
      ? message ? `${message}${shown ? `\n\n${shown}` : ""}` : exitText ?? `Command did not finish.${shown ? `\n\n${shown}` : ""}`
      : exitText;
  const description = getString(input.description);
  return {
    ...base,
    toolName: "Bash",
    input: { command, ...(description ? { description } : {}) },
    output: { stdout: output },
    ...(errorText !== undefined ? { errorText } : {}),
  };
}

/** `view_range: [start, end]`, with `end` -1 for the end of the file. */
function readRange(input: Record<string, unknown>): { offset?: number; limit?: number } {
  const range = Array.isArray(input.view_range) ? input.view_range : [];
  const start = getFiniteNumber(range[0]);
  const end = getFiniteNumber(range[1]);
  if (start === undefined) return {};
  return { offset: start, ...(end !== undefined && end >= start ? { limit: end - start + 1 } : {}) };
}

/** The lines of a patch's hunks, without their `+`, `-` or space. */
function hunkText(patch: string): string {
  const start = patch.indexOf("\n@@");
  if (start < 0) return "";
  return patch.slice(patch.indexOf("\n", start + 1) + 1).replace(/\n+$/, "").split("\n").filter(Boolean).map((line) => line.slice(1)).join("\n");
}

/** Whether every hunk holds the lines its `@@ -a,b +c,d @@` header counts, and nothing follows: a cut patch doesn't. */
function isWholeDiff(diff: string): boolean {
  let old = 0;
  let added = 0;
  let hunks = 0;
  for (const line of diff.split("\n")) {
    const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (header) {
      if (old > 0 || added > 0) return false;
      old = Number(header[1] ?? 1);
      added = Number(header[2] ?? 1);
      hunks += 1;
    } else if (line.startsWith("\\")) {
      // "\ No newline at end of file"
    } else if (old === 0 && added === 0) {
      if (line !== "") return false;
    } else if (line.startsWith("-")) old -= 1;
    else if (line.startsWith("+")) added -= 1;
    else if (line.startsWith(" ") || line === "") {
      old -= 1;
      added -= 1;
    } else return false;
    if (old < 0 || added < 0) return false;
  }
  return hunks > 0 && old === 0 && added === 0;
}

/**
 * A view's text in the Read row's structured form, which the viewer shows verbatim. A view Copilot
 * refused ("File too large…") sends its notice as `detailedContent` instead of a diff.
 */
function readTool(base: AcpToolView, update: Record<string, unknown>, raw: Record<string, unknown>, path: string, input: Record<string, unknown>): AcpToolView {
  let text = acpContentText(update) || getString(raw.content) || "";
  const detail = getString(raw.detailedContent);
  const isPatch = detail?.trimStart().startsWith("diff --git ") === true;
  const refused = update.status === "completed" && detail !== undefined && !isPatch;
  // An empty file or blank lines come back as Copilot's synthetic patch, in both fields.
  if (isPatch && text === detail) text = hunkText(text);
  const range = readRange(input);
  const marker = CLIPPED_TAIL.exec(text);
  // Only the runner's cut is exactly that long; a file may end in a line like the marker.
  const clipped = marker?.index === CLIP_LENGTH;
  if (clipped) {
    // Whole lines only, so the gutter and title count file lines; a single long line keeps its start.
    const kept = text.slice(0, CLIP_LENGTH);
    text = kept.includes("\n") ? kept.replace(/\n?[^\n]*$/, "") : kept;
  } else if (range.limit === undefined || text.split("\n").length < range.limit) {
    // The file's last newline ends its last line, to the end of the file or a range that stops short of its end.
    // A filled closed range keeps a blank last line.
    text = text.replace(/\n$/, "");
  }
  // A clipped view always gets a start line, so its title shows the range it holds.
  const startLine = range.offset ?? (clipped ? 1 : undefined);
  return {
    ...base,
    toolName: "Read",
    input: { file_path: path, ...range },
    // An empty file has no structured form: the viewer drops empty content.
    output: text ? { file: { filePath: path, content: text, ...(startLine !== undefined ? { startLine } : {}) } } : "",
    ...(refused ? { errorText: text || detail } : {}),
  };
}

/** A move uses the nested `kind` form the Apply changes parser reads. */
type FileChange = { path: string; kind?: { type: "update"; move_path: string }; diff: string };

/**
 * One hunk-only diff per file, cut from Copilot's `detailedContent` git patch. A file whose section
 * is missing or cut short, or that only Copilot's summary names, is listed with an empty diff.
 */
function fileChanges(update: Record<string, unknown>, raw: Record<string, unknown>): FileChange[] {
  const sections = (getString(raw.detailedContent) ?? "").split(/\n(?=diff --git )/);
  const blocks = Array.isArray(update.content) ? update.content : [];
  const changes = blocks.flatMap((block): FileChange[] => {
    const path = isRecord(block) && block.type === "diff" ? getString(block.path) : undefined;
    if (!path) return [];
    const lead = path.startsWith("/") ? "/" : "";
    const rel = path.slice(lead.length);
    for (const section of sections) {
      const header = section.split("\n", 1)[0] ?? "";
      // `a/<source> b/<path>`, the source differing on a move, or `a/<path> b/dev/null` for a delete.
      const source = header === `diff --git a/${rel} b/dev/null` ? rel : header.endsWith(` b/${rel}`) ? header.slice("diff --git a/".length, -` b/${rel}`.length) : undefined;
      if (source === undefined || !header.startsWith("diff --git a/")) continue;
      const hunk = section.indexOf("\n@@");
      const diff = hunk >= 0 ? section.slice(hunk + 1).replace(/\n+$/, "") : "";
      const moved = source !== rel && source !== "dev/null";
      return [{ path: moved ? lead + source : path, ...(moved ? { kind: { type: "update", move_path: path } } : {}), diff: isWholeDiff(diff) ? diff : "" }];
    }
    return [{ path, diff: "" }];
  });
  // A truncated edit can send fewer blocks than files: add the paths only Copilot's summary names.
  const summaries = [...(getString(raw.content) ?? "").matchAll(EDIT_SUMMARY)];
  if (summaries.reduce((sum, [, count]) => sum + Number(count), 0) <= changes.length) return changes;
  const listed = new Set(changes.flatMap((change) => [change.path, change.kind?.move_path]));
  for (const [, count, list] of summaries) {
    // A path may hold ", ": a list that doesn't split into its count adds nothing.
    const names = Number(count) === 1 ? [list ?? ""] : (list ?? "").split(", ");
    if (names.length !== Number(count)) continue;
    for (const name of names) if (name && !listed.has(name)) changes.push({ path: name, diff: "" });
  }
  return changes;
}

/**
 * Commands, file views and edits use the thread's rich rows when Copilot's own data has what
 * they need: a command, a path, a diff. Anything else is a titled row showing the tool's text.
 */
export const copilotTool: AcpToolAdapter = (update) => {
  const base = defaultAcpTool(update);
  const raw = isRecord(update.rawOutput) ? update.rawOutput : {};
  const input = isRecord(update.rawInput) ? update.rawInput : {};
  // An empty read is still a read: its `content` string wins over the object fallback.
  const text = acpContentText(update) || getString(raw.content);
  const failed = update.status === "failed" ? { errorText: getString(raw.message) || (acpHostedTerminal(update) && base.errorText) || text || "Tool failed." } : {};
  const command = getString(input.command);
  const path = getString(input.path);

  if (update.kind === "execute" && command) return bashTool(base, update, input, raw, command);
  // A glob is a `read` too, with a pattern.
  if (update.kind === "read" && path && input.pattern === undefined) return { ...readTool(base, update, raw, path, input), ...failed };
  if (update.kind === "edit") return { ...base, toolName: "Apply changes", input: { changes: [] }, output: { changes: fileChanges(update, raw) }, ...failed };
  return { ...base, output: text ?? base.output, ...failed };
};

export function normalizeCopilotChunk(chunk: RawCliChunk): CliNormalizedEvent {
  return normalizeAcpChunk(chunk, copilotTool, { plans: true });
}
