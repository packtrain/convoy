/** Per-file attachment cap, checked against the stored blob (OS-1676). Clients import it for their pre-upload check. */
export const MAX_ATTACHMENT_SIZE_MB = 50;
export const MAX_ATTACHMENT_SIZE = MAX_ATTACHMENT_SIZE_MB * 1024 * 1024;
/** Image types a project file (docs/specs/project-files.md) or a task cover (docs/specs/task-covers.md) may have, with the extension a download gives each. */
export const IMAGE_EXTENSIONS_BY_CONTENT_TYPE: ReadonlyMap<string, string> = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["image/avif", "avif"],
  ["image/svg+xml", "svg"],
]);
/** Per-message attachment count; the composer and the thread handoff check it client-side. */
export const MAX_MESSAGE_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_CAPTION_LENGTH = 500;
/** Per annotated image (docs/specs/cli-thread-image-annotations.md#stored-data). */
export const MAX_ANNOTATION_MARKS = 50;
export const MAX_ANNOTATION_PEN_POINTS = 1000;
/** Bounds for `tasks.core.listClosed`, shared with the MCP tool (docs/specs/task-closed-at.md). */
export const DEFAULT_CLOSED_TASKS_LIMIT = 50;
export const MAX_CLOSED_TASKS_LIMIT = 200;
/** Files and folders together in one `artifacts.batch` call, shared with the MCP tools and the page. */
export const ARTIFACT_BATCH_MAX = 100;
