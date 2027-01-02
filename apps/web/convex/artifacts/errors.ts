import { EXTENDED_COLOR_PALETTE } from "@/lib/colors/palette";

/** User-facing error messages thrown by the artifacts domain. Specs and tests assert on these strings. */
export const errors = {
  ARTIFACT_NOT_FOUND: "Artifact not found",
  ARTIFACT_MOVED: "This artifact moved in the meantime. Check where it is now and try again.",
  ARTIFACT_DATA_IMAGE:
    "Markdown artifacts can't hold data: image URLs. Upload the image with `convoy tasks artifacts upload-image <taskId> <file>` and link the /files/ URL it prints.",
  ARTIFACT_LIVE_MARKDOWN_ONLY: "Only Markdown artifacts can be edited live",
  ARTIFACT_ARCHIVED_READ_ONLY: "Artifacts on an archived task are read-only",
  ARTIFACT_COMMENT_ANCHOR_REQUIRED: "Comment anchor text is required",
  ARTIFACT_COMMENT_ANCHOR_AMBIGUOUS: "Provide either anchor or anchorText, not both",
  ARTIFACT_COMMENT_ANCHOR_TEXT_NOT_FOUND: "Anchor text not found in the artifact content",
  ARTIFACT_COMMENT_REPLY_TO_REPLY: "Replies cannot have their own replies",
  ARTIFACT_COMMENT_RESOLVE_ROOT_ONLY: "Only root comments can be resolved",
  ARTIFACT_COMMENT_STATUS_BATCH_SIZE: "Status change accepts 1 to 100 comments",
  ARTIFACT_COMMENT_MARKDOWN_ONLY: "Comments are only supported on markdown artifacts",
  ARTIFACT_COMMENT_CONTENT_REQUIRED: "Comment text is required",
  ARTIFACT_PREVIEW_MARKDOWN: "Markdown artifacts derive their preview; pass preview only for HTML",
  ARTIFACT_TARGET_REQUIRED:
    "Pass a task or a project. Leaving both out works only inside a Convoy thread run, whose context picks the thread's task or a private artifact",
  ARTIFACT_TARGET_AMBIGUOUS: "Pass a task or a project, not both",
  ARTIFACT_PRIVATE_PROJECT_ONLY: "Only workspace artifacts can be private; task artifacts are always Team",
  ARTIFACT_VISIBILITY_OWNER_ONLY: "Only the artifact's owner can change its visibility",
  ARTIFACT_PIN_PROJECT_ONLY: "Only workspace artifacts can be pinned to the sidebar",
  ARTIFACT_PIN_PRIVATE: "Private artifacts can't be pinned. Share it with the team first",
  ARTIFACT_VERSION_NOT_FOUND: "Version not found on this artifact",
  ARTIFACT_NAME_REQUIRED: "Artifact name is required",
  ARTIFACT_FOLDER_NOT_FOUND: "Folder not found",
  ARTIFACT_FOLDER_MOVED: "This folder moved in the meantime. Check where it is now and try again.",
  ARTIFACT_FOLDER_INTO_ITSELF: "A folder can't move into itself or a folder inside it",
  ARTIFACT_FOLDER_PROJECT_ONLY: "Only workspace artifacts go in folders; leave out the task",
  ARTIFACT_FOLDER_PRIVATE: "Artifacts in a private folder are private. To share one, move it out of the folder first",
  ARTIFACT_FOLDER_OWNER_ONLY: "Only the artifact's owner can move it into a private folder",
  ARTIFACT_FOLDER_VISIBILITY: "A folder can't change between Team and Private. Private folders go at the root or in another private folder, Team folders at the root or in another Team folder",
  ARTIFACT_FOLDER_NAME_REQUIRED: "Folder name is required",
  ARTIFACT_FOLDER_COLOR_INVALID: `Folder color must be one of ${EXTENDED_COLOR_PALETTE.join(", ")}`,
  // One message whatever it holds: a private artifact in it is hidden from everyone but its owner.
  ARTIFACT_FOLDER_NOT_EMPTY: "This folder isn't empty, so it can't be deleted. It can also hold private artifacts that only their owner sees",
  artifactFolderNameTooLong: (max: number) => `Folder name must be at most ${max} characters`,
  artifactFolderLimit: (max: number) => `At most ${max} folders fit in one place. Choose another folder`,
  artifactPinLimit: (max: number) => `A workspace can pin at most ${max} artifacts. Unpin one first`,
  artifactNameTooLong: (max: number) => `Artifact name must be at most ${max} characters`,
} as const;
