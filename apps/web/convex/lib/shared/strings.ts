/**
 * Truncate to `maxChars` code units without splitting a surrogate pair, so an
 * emoji at the cap can't ship as a lone surrogate. Short input is returned
 * unchanged, so callers can compare lengths to detect a cut.
 */
export function clampChars(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }
  const lastCode = value.charCodeAt(maxChars - 1);
  const isHighSurrogate = lastCode >= 0xd800 && lastCode <= 0xdbff;
  return value.slice(0, isHighSurrogate ? maxChars - 1 : maxChars);
}

/** Trims Markdown, but keeps the first line's indentation: four spaces there start a code block. */
export function trimMarkdown(text: string): string {
  return text.trimEnd().replace(/^(?:[^\S\n]*\n)+/, "");
}

export function countStringOccurrences(content: string, searchString: string): number {
  let count = 0;
  let index = content.indexOf(searchString);

  while (index !== -1) {
    count += 1;
    index = content.indexOf(searchString, index + searchString.length);
  }

  return count;
}

/** Replaces an exact string: one match, or every match with `replaceAll`. `subject` names the content in errors. */
export function exactReplace(
  content: string,
  oldString: string,
  newString: string,
  replaceAll: boolean | undefined,
  subject: string
): { ok: true; content: string } | { ok: false; code: "old_string_not_found" | "multiple_matches"; message: string } {
  const count = countStringOccurrences(content, oldString);
  if (count === 0) return { ok: false, code: "old_string_not_found", message: `oldString was not found in ${subject}` };
  if (count > 1 && replaceAll !== true) {
    return { ok: false, code: "multiple_matches", message: "oldString matches multiple locations; pass replaceAll to replace every occurrence" };
  }
  return { ok: true, content: content.split(oldString).join(newString) };
}

export type ExactReplaceFailure = {
  code: "old_string_not_found" | "multiple_matches";
  message: string;
  occurrences: number;
};

/**
 * One exact-string replace in `path`'s content. A miss or an ambiguous match is reported, not thrown
 * (docs/specs/skills.md#authoring). `fits` sees the occurrence count before the result is built, for a cap check.
 */
export function replaceExactString(
  content: string,
  edit: { path: string; oldString: string; newString: string; replaceAll?: boolean },
  fits: (occurrences: number) => void
): { content: string } | ExactReplaceFailure {
  const occurrences = countStringOccurrences(content, edit.oldString);
  if (occurrences === 0) {
    return { code: "old_string_not_found", message: `oldString was not found in ${edit.path}`, occurrences };
  }
  if (occurrences > 1 && edit.replaceAll !== true) {
    const message = `oldString matches ${occurrences} locations in ${edit.path}; pass replaceAll to replace every occurrence`;
    return { code: "multiple_matches", message, occurrences };
  }
  fits(occurrences);
  return { content: content.split(edit.oldString).join(edit.newString) };
}

/**
 * True for a single path segment: no separators, control characters, `.`/`..`,
 * and at most 255 characters. Attachment file names must pass this (OS-1902).
 */
export function isSafeFileName(fileName: string): boolean {
  return /^(?!\.{1,2}$)[^/\\\u0000-\u001f\u007f]{1,255}$/.test(fileName);
}

/**
 * A relative POSIX path: no leading `/`, backslash, control character (NUL is the classic truncation bypass),
 * empty segment or dot-only segment (docs/specs/skills.md#path-rules).
 */
export function isRelativePosixPath(path: string): boolean {
  return (
    !path.includes("\\") &&
    !path.startsWith("/") &&
    !/[\u0000-\u001f\u007f]/.test(path) &&
    path.split("/").every((segment) => segment !== "" && !/^\.+$/.test(segment))
  );
}

/** The one form we store and match email addresses in: trimmed, lowercase, NFC (as Convex Auth matches them). */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase().normalize("NFC");
}
