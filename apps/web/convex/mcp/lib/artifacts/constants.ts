/** Each artifact tool's name and its old `*_task_artifact*` name, both listed and callable (docs/specs/mcp-server.md#artifact-tool-names). */
export const LEGACY_ARTIFACT_TOOL_NAMES = {
  list_artifacts: "list_task_artifacts",
  get_artifact: "get_task_artifact",
  list_artifact_versions: "list_task_artifact_versions",
  create_artifact: "create_task_artifact",
  update_artifact: "update_task_artifact",
  replace_in_artifact: "replace_in_task_artifact",
  move_artifact: "move_task_artifact",
  delete_artifact: "delete_task_artifact",
} as const;

export type LegacyArtifactToolName = (typeof LEGACY_ARTIFACT_TOOL_NAMES)[keyof typeof LEGACY_ARTIFACT_TOOL_NAMES];

/** Old name → new name, for display. */
export const ARTIFACT_TOOL_NAME_BY_LEGACY: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(LEGACY_ARTIFACT_TOOL_NAMES).map(([name, legacy]) => [legacy, name])
);
