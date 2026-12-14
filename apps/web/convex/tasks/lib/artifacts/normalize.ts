import { ConvexError } from "convex/values";
import { artifactContentCodec } from "../../../lib/contracts/taskDescription";
import { dataImageSources } from "../../../lib/contracts/artifactImages";
import { ensure } from "../../../lib/shared/ensure";
import { errors } from "../../errors";
import { resolveArtifactContentType, type TaskArtifactContentType } from "./validators";

const MAX_ARTIFACT_NAME_LENGTH = 120;
const MAX_RUN_ID_LENGTH = 200;

export function normalizeArtifactName(rawName: string): string {
  const trimmed = rawName.trim();
  ensure(trimmed).notEq("", errors.ARTIFACT_NAME_REQUIRED);
  ensure(trimmed.length).lte(MAX_ARTIFACT_NAME_LENGTH, errors.artifactNameTooLong(MAX_ARTIFACT_NAME_LENGTH));
  return trimmed;
}

// Every image needs `![`, so Markdown without it skips the parse.
const dataImagesIn = (markdown: string) => (markdown.includes("![") ? dataImageSources(artifactContentCodec().parse(markdown)) : []);

/**
 * Throws when a Markdown write adds a `data:` image that `before` didn't hold: images are uploaded
 * and linked (docs/specs/task-artifacts.md#images). One already stored doesn't block other edits.
 */
export function ensureNoNewDataImage(after: string, before: string, contentType: TaskArtifactContentType | undefined): void {
  if (resolveArtifactContentType(contentType) !== "markdown") return;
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

  ensure(trimmed.length).lte(MAX_RUN_ID_LENGTH, errors.runIdTooLong(MAX_RUN_ID_LENGTH));
  return trimmed;
}
