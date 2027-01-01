import type { UIMessage } from "ai";
import { isDynamicToolUIPart } from "@/lib/ai-tools/ai-parts";
import { getString } from "@/lib/ai-tools/parse-utils";
import { getFilenameFromPath } from "@/lib/path-display";
import type { FileChangeLineCounts } from "@/lib/ai-tools/file-change-tool";
import { isRecord } from "@/lib/type-guards";

const APPLY_CHANGES_TOOL_NAME = "apply changes";

export type ApplyChangesFileChange = {
  path: string;
  /** "update" | "add" | "delete" — free-form from Codex */
  kind?: string;
  movePath?: string;
  diff: string;
};

export type ApplyChangesToolPayload = {
  toolName: string;
  toolCallId: string;
  state: "input-available" | "output-available" | "output-error";
  changes: ApplyChangesFileChange[];
  errorText?: string;
};

function parseChangeKind(raw: unknown): { kind?: string; movePath?: string } {
  // Codex exec emits kind as an object ({type, move_path}); app-server emits a plain string.
  if (typeof raw === "string") return { kind: raw };
  if (isRecord(raw)) {
    return {
      kind: getString(raw, "type"),
      movePath: getString(raw, "move_path") ?? getString(raw, "movePath"),
    };
  }
  return {};
}

/** Codex's app-server ends a renamed file's diff with the new path, which `movePath` already holds. */
function parseChangeDiff(item: Record<string, unknown>, movePath: string | undefined): string | undefined {
  const diff = getString(item, "diff");
  const suffix = `\n\nMoved to: ${movePath}`;
  return movePath && diff?.endsWith(suffix) ? diff.slice(0, -suffix.length) : diff;
}

function parseChanges(raw: unknown): ApplyChangesFileChange[] {
  if (!Array.isArray(raw)) return [];
  const changes: ApplyChangesFileChange[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const kind = parseChangeKind(item.kind);
    const path = getString(item, "path");
    const diff = parseChangeDiff(item, kind.movePath);
    if (path === undefined || diff === undefined) continue;
    changes.push({ path, diff, ...kind });
  }
  return changes;
}

/** A file an approval card asks about; `partial` when the request doesn't hold its whole change. */
export type RequestedChange = ApplyChangesFileChange & { partial?: boolean };

/** Every file of an approval request, including those the tool row's parser would drop. */
export function parseRequestedChanges(raw: unknown[]): RequestedChange[] {
  return raw.map((value) => {
    const item = isRecord(value) ? value : {};
    const kind = parseChangeKind(item.kind);
    const path = getString(item, "path");
    const diff = parseChangeDiff(item, kind.movePath);
    const change = { path: path ?? "Unknown file", diff: diff ?? "", ...kind };
    const whole = isWholeFile(change) || (diff === "" ? kind.movePath !== undefined : isWholeDiff(change.diff));
    return { ...change, partial: path === undefined || diff === undefined || !whole };
  });
}

function extractChanges(record: unknown): ApplyChangesFileChange[] {
  return isRecord(record) ? parseChanges(record.changes) : [];
}

export function parseApplyChangesToolPart(
  part: UIMessage["parts"][number]
): ApplyChangesToolPayload | null {
  if (!isDynamicToolUIPart(part)) return null;
  if (part.toolName.toLowerCase() !== APPLY_CHANGES_TOOL_NAME) return null;

  const inputChanges = extractChanges("input" in part ? part.input : undefined);

  if (part.state === "output-error") {
    const errorText =
      "errorText" in part && typeof part.errorText === "string"
        ? part.errorText
        : undefined;
    return {
      toolName: part.toolName,
      toolCallId: part.toolCallId,
      state: "output-error",
      changes: inputChanges,
      ...(errorText ? { errorText } : {}),
    };
  }

  if (part.state === "output-available") {
    const outputChanges = extractChanges("output" in part ? part.output : undefined);
    return {
      toolName: part.toolName,
      toolCallId: part.toolCallId,
      state: "output-available",
      changes: outputChanges.length > 0 ? outputChanges : inputChanges,
    };
  }

  return {
    toolName: part.toolName,
    toolCallId: part.toolCallId,
    state: "input-available",
    changes: inputChanges,
  };
}

/** An added or deleted file's `diff` is its raw content, even when that reads like a patch. */
export const isWholeFile = (change: ApplyChangesFileChange) => change.kind === "add" || change.kind === "delete";

/**
 * Codex `update` diffs are hunk-only unified diffs (no `---`/`+++` headers),
 * but `add`/`delete` diffs are the raw file content with no hunk markers at
 * all. Normalize both to hunk form so PatchDiff can render them.
 */
function toHunkDiff(change: ApplyChangesFileChange): string {
  if (change.diff.startsWith("@@") && !isWholeFile(change)) return change.diff;

  const sign = change.kind === "delete" ? "-" : "+";
  const content = change.diff.endsWith("\n")
    ? change.diff.slice(0, -1)
    : change.diff;
  const lines = content.split("\n").map((line) => `${sign}${line}`);
  const header =
    sign === "-"
      ? `@@ -1,${lines.length} +0,0 @@`
      : `@@ -0,0 +1,${lines.length} @@`;
  return [header, ...lines].join("\n");
}

/** Whether every hunk holds the lines its `@@ -a,b +c,d @@` header counts, and nothing follows: a cut patch doesn't. */
export function isWholeDiff(diff: string): boolean {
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
    } else if (line === "\\ No newline at end of file") {
      continue;
    } else if (old === 0 && added === 0) {
      if (line !== "") return false;
    } else if (line.startsWith("-")) old -= 1;
    else if (line.startsWith("+")) added -= 1;
    else if (line.startsWith(" ")) {
      old -= 1;
      added -= 1;
    } else return false;
    if (old < 0 || added < 0) return false;
  }
  return hunks > 0 && old === 0 && added === 0;
}

const NO_FILE = ["/dev/null", "a/dev/null", "b/dev/null"];

/**
 * An approval card's git patch as a change to `path`. Null when it holds anything the diff view would leave
 * out (another file, a move, a mode, a cut hunk), so the card shows the patch itself.
 */
export function parseSingleFilePatch(path: string, patch: string): { change: ApplyChangesFileChange; operation?: "create" | "delete" } | null {
  const start = patch.search(/^@@ /m);
  if (start < 0) return null;
  const header = patch.slice(0, start).split("\n").filter(Boolean);
  const diff = patch.slice(start).replace(/\n+$/, "");
  const name = path.replace(/^\//, "");
  const [before, after] = [`a/${name}`, `b/${name}`];
  const from = header.find((line) => line.startsWith("--- "))?.slice(4) ?? "";
  const to = header.find((line) => line.startsWith("+++ "))?.slice(4) ?? "";
  const created = NO_FILE.includes(from);
  const deleted = NO_FILE.includes(to);
  if ((!created && from !== before) || (!deleted && to !== after) || (created && deleted)) return null;
  const known = new Set([`--- ${from}`, `+++ ${to}`, "copilot:whole-file-v1", ...(created ? ["create file mode 100644"] : []), ...[before, from].flatMap((a) => [after, to].map((b) => `diff --git ${a} ${b}`))]);
  // Every header line is one the card accounts for, and only one file has them.
  if (!header.every((line) => known.has(line) || /^index [a-f0-9]+\.\.[a-f0-9]+(?: 100644)?$/.test(line))) return null;
  const keys = header.map((line) => line.split(" ", 1)[0]);
  if (new Set(keys).size !== keys.length) return null;
  if (!isWholeDiff(diff)) return null;
  return { change: { path, diff }, ...(created ? { operation: "create" as const } : deleted ? { operation: "delete" as const } : {}) };
}

/**
 * Build a full unified patch (with file headers) for PatchDiff. The `diff --git` line keeps a removed
 * `-- x` or an added `++ x` from reading as the next file's header.
 */
export function buildApplyChangePatch(change: ApplyChangesFileChange): string {
  if (!isWholeFile(change) && (change.diff.startsWith("---") || change.diff.startsWith("diff --git"))) {
    return change.diff.endsWith("\n") ? change.diff : `${change.diff}\n`;
  }
  const body = toHunkDiff(change);
  const newPath = change.movePath ?? change.path;
  return `diff --git a/${change.path} b/${newPath}\n--- a/${change.path}\n+++ b/${newPath}\n${body}${body.endsWith("\n") ? "" : "\n"}`;
}

export function countApplyChangesLines(
  changes: ApplyChangesFileChange[]
): FileChangeLineCounts {
  let additions = 0;
  let deletions = 0;
  // A file named without its diff (Copilot's, when cut): no total, which would read as the whole patch's.
  if (changes.some((change) => change.diff === "")) return { additions: 0, deletions: 0 };
  for (const change of changes) {
    // File headers come before the first hunk; inside one, `+++i` is an added `++i`.
    let inHunk = false;
    for (const line of toHunkDiff(change).split("\n")) {
      if (line.startsWith("@@")) inHunk = true;
      else if (inHunk && line.startsWith("+")) additions += 1;
      else if (inHunk && line.startsWith("-")) deletions += 1;
    }
  }
  return { additions, deletions };
}

export function getApplyChangesTitle(payload: ApplyChangesToolPayload): string {
  const count = payload.changes.length;
  if (count === 1)
    return `Apply changes to ${getFilenameFromPath(payload.changes[0].path)}`;
  if (count > 1) return `Apply changes to ${count} files`;
  return "Apply changes";
}
