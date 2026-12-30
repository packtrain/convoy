/**
 * User-facing error messages thrown by the agents domain. Specs and tests
 * assert on these strings.
 */
export const errors = {
  ORGANIZATION_NOT_FOUND: "Organization not found",
  ORGANIZATION_MEMBERSHIP_REQUIRED: "Not a member of this organization",
  AGENT_NOT_FOUND: "Agent not found",
  PROJECT_AGENT_NOT_FOUND: "Workspace agent not found",
  AGENT_NAME_REQUIRED: "Agent name is required",
  AGENT_NAME_DUPLICATE: "An agent with this name already exists",
  AGENT_COLOR_INVALID: "Agent color must be one of the supported palette colors",
  AGENT_PROJECT_MISMATCH: "Agent must belong to the same organization as the workspace",
  PROJECT_AGENT_HAS_LOCAL_EDITS: "This workspace agent has local changes that updating would overwrite",
  PROJECT_AGENT_DIFFERENT_PROJECT: "Workspace agent must belong to the thread's workspace",
  AGENT_FILE_PATH_FORMAT: "Agent file path must be a relative path of 200 characters or less, without '..' segments, backslashes or \"</agent-\"",
  AGENT_MEMORY_PATH_FIXED: "MEMORY.md cannot be moved, deleted or replaced by a move; write empty content to clear it",
  AGENT_FILE_NOT_FOUND: "Agent file not found",
  AGENT_FILE_PATH_TAKEN: "An agent file with this path already exists",
  AGENT_FILE_BYTES: "Each agent file other than MEMORY.md must be 256 KB or less",
  AGENT_FILE_COUNT: "An agent can have at most 50 files, MEMORY.md included",
  AGENT_FILES_TOTAL_BYTES: "An agent's files must total 1 MB or less",
  AGENT_MEMORY_BYTES: "MEMORY.md must be 16 KB or less. Consolidate its entries and retry",
  AGENT_FILE_OLD_STRING_REQUIRED: "oldString is required",
  AGENT_FILE_CLOSING_TAG: 'Agent files cannot contain the text "</agent-"',
  AGENT_FILES_NEED_AGENT_THREAD: "Agent files work only in a thread bound to an agent",
} as const;

/** A path held for later (docs/specs/agent-files.md#path-rules). */
export function reservedAgentFilePath(name: string): string {
  return `${name} is reserved`;
}

export function duplicateAgentName(name: string): string {
  return `An agent named "${name}" already exists`;
}
