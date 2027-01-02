import { ConvexError } from "convex/values";
import { EXTENDED_COLOR_PALETTE } from "@/lib/colors/palette";
import { artifactContentCodec } from "../../lib/contracts/taskDescription";
import { dataImageSources } from "../../lib/contracts/artifactImages";
import { ensure } from "../../lib/shared/ensure";
import { clampChars } from "../../lib/shared/strings";
import { errors } from "../errors";
import { errors as taskErrors } from "../../tasks/errors";
import type { TaskArtifactContentType } from "./validators";

const MAX_ARTIFACT_NAME_LENGTH = 120;
const MAX_RUN_ID_LENGTH = 200;
export const MAX_ARTIFACT_PREVIEW_LENGTH = 500;

function normalizeName(rawName: string, required: string, tooLong: (max: number) => string): string {
  const trimmed = rawName.trim();
  ensure(trimmed).notEq("", required);
  ensure(trimmed.length).lte(MAX_ARTIFACT_NAME_LENGTH, tooLong(MAX_ARTIFACT_NAME_LENGTH));
  return trimmed;
}

export const normalizeArtifactName = (rawName: string) => normalizeName(rawName, errors.ARTIFACT_NAME_REQUIRED, errors.artifactNameTooLong);

export const normalizeArtifactFolderName = (rawName: string) =>
  normalizeName(rawName, errors.ARTIFACT_FOLDER_NAME_REQUIRED, errors.artifactFolderNameTooLong);

export function validateArtifactFolderColor(color: string): string {
  ensure(EXTENDED_COLOR_PALETTE.some((supported) => supported === color)).isTrue(errors.ARTIFACT_FOLDER_COLOR_INVALID);
  return color;
}

// Every image needs `![`, so Markdown without it skips the parse.
const dataImagesIn = (markdown: string) => (markdown.includes("![") ? dataImageSources(artifactContentCodec().parse(markdown)) : []);

/**
 * Throws when a Markdown write adds a `data:` image that `before` didn't hold: images are uploaded
 * and linked (docs/specs/task-artifacts.md#images). One already stored doesn't block other edits.
 */
export function ensureNoNewDataImage(after: string, before: string, contentType: TaskArtifactContentType): void {
  if (contentType !== "markdown") return;
  const added = dataImagesIn(after);
  if (added.length === 0) return;
  const kept = new Set(dataImagesIn(before));
  if (added.some((src) => !kept.has(src))) throw new ConvexError(errors.ARTIFACT_DATA_IMAGE);
}

/** Trims the runId; empty/whitespace-only and null inputs normalize to `undefined`. */
export function normalizeArtifactRunId(rawRunId: string | null | undefined): string | undefined {
  if (rawRunId == null) {
    return undefined;
  }

  const trimmed = rawRunId.trim();
  if (!trimmed) {
    return undefined;
  }

  ensure(trimmed.length).lte(MAX_RUN_ID_LENGTH, taskErrors.runIdTooLong(MAX_RUN_ID_LENGTH));
  return trimmed;
}

type PreviewNode = { type?: string; text?: string; attrs?: { level?: number }; content?: PreviewNode[] };

const inlineText = (node: PreviewNode): string =>
  node.type === "text" ? (node.text ?? "") : node.type === "hardBreak" ? "\n" : (node.content ?? []).map(inlineText).join("");

// One string per text block; a table row reads as one line.
const blockTexts = (node: PreviewNode): string[] => {
  if (node.type === "paragraph" || node.type === "heading" || node.type === "codeBlock") return [inlineText(node)];
  if (node.type === "tableRow") return [(node.content ?? []).flatMap(blockTexts).join(" ")];
  return (node.content ?? []).flatMap(blockTexts);
};

/** A Markdown artifact's card text (docs/specs/project-artifacts.md#artifacts): the parsed doc's text, a leading H1 dropped. */
export function deriveMarkdownPreview(markdown: string): string {
  const blocks = (artifactContentCodec().parse(clampChars(markdown, MAX_ARTIFACT_PREVIEW_LENGTH * 8)) as PreviewNode).content ?? [];
  const body = blocks[0]?.type === "heading" && blocks[0].attrs?.level === 1 ? blocks.slice(1) : blocks;
  const lines = body.flatMap(blockTexts).flatMap((text) => text.split("\n"));
  return clampChars(lines.filter((line) => line.trim() !== "").join("\n"), MAX_ARTIFACT_PREVIEW_LENGTH);
}

/** A writer-supplied preview: trimmed and capped. Markdown artifacts derive theirs, so they reject one. */
export function normalizeArtifactPreview(rawPreview: string, contentType: TaskArtifactContentType): string {
  ensure(contentType).notEq("markdown", errors.ARTIFACT_PREVIEW_MARKDOWN);
  return clampChars(rawPreview.trim(), MAX_ARTIFACT_PREVIEW_LENGTH);
}

// Convex search takes at most 16 terms (as task search, convex/tasks/core/search.ts).
const MAX_SEARCH_TERMS = 16;

/** A name search as the terms Convex reads (letter and digit runs), at most 16; none means no search. */
export function normalizeArtifactSearch(raw: string | undefined): string | undefined {
  const terms = (raw ?? "").match(/[\p{L}\p{N}]+/gu)?.slice(0, MAX_SEARCH_TERMS) ?? [];
  return terms.length > 0 ? terms.join(" ") : undefined;
}
