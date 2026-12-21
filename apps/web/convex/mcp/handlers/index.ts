import type { ActionCtx } from "../../_generated/server";
import { createOrganizationIdGetter } from "../lib/organizations/resolution";
import { createProjectIdGetter } from "../lib/projects/resolution";
import type { ToolCallParams } from "../lib/protocol/parsers";
import { isRecord } from "@/lib/type-guards";
import type { ToolName } from "../tools";
import { LEGACY_ARTIFACT_TOOL_NAMES, type LegacyArtifactToolName } from "../lib/artifacts/constants";
import type { ToolHandler, ToolHandlerContext, ToolResult } from "./context";
import { handleListCliProfiles } from "./cliProfiles";
import { handleListProjects } from "./projects";
import { handleListConnectors, handleRunConnector } from "./connectors";
import {
  handleAttachTaskToThread,
  handleAttachIssueToThread,
  handleAttachPullRequestToThread,
  handleCreateThread,
  handleGetThread,
  handleMarkThreadDone,
  handleStopThread,
  handleUnsubscribeThread,
  handleListThreadMessages,
  handleListThreads,
  handleSendThreadMessage,
} from "./threads";
import {
  handleCreateProjectAgent,
  handleListProjectAgents,
  handleUpdateProjectAgent,
} from "./projectAgents";
import { handleEditAgentFiles, handleListAgentFiles, handleReadAgentFile } from "./agentFiles";
import { handleCreatePrompt, handleListPrompts, handleUpdatePrompt } from "./prompts";
import {
  handleCreateSkill,
  handleDeleteSkill,
  handleGetSkill,
  handleInstallSkill,
  handleListSkills,
  handleLoadSkill,
  handleReadSkillFile,
  handleUpdateSkill,
} from "./skills";
import {
  handleListTasks,
  handleSearchTasks,
  handleListClosedTasks,
  handleGetTask,
  handleGetTasks,
  handleCreateTask,
  handleUpdateTask,
  handleUpdateTaskLink,
  handleReplaceInTaskDescription,
  handleMoveTask,
  handleDeleteTask,
  handleListTaskTypes,
} from "./tasks/core";
import { handleRunRecurringTask } from "./tasks/recurrences";
import {
  handleListTaskLists,
  handleCreateTaskList,
  handleUpdateTaskList,
  handleMoveTasksToList,
} from "./tasks/lists";
import {
  handleListTaskLabels,
  handleCreateTaskLabel,
  handleUpdateTaskLabel,
  handleDeleteTaskLabel,
} from "./tasks/labels";
import { handleCreateTaskSection, handleDeleteTaskSection, handleListTaskSections, handleUpdateTaskSection } from "./tasks/sections";
import {
  handleCreateCheck,
  handleCreateChecklist,
  handleDeleteCheck,
  handleDeleteChecklist,
  handleListChecklists,
  handleListChecks,
  handleGetChecks,
  handleUpdateCheck,
  handleUpdateChecklist,
} from "./checks";
import { handleCreateTaskComment } from "./tasks/comments";
import { handleReadPullRequestGuide, handleRerunFailedChecks, handleSubmitPullRequestGuide, handleUnwatchPullRequest, handleWatchPullRequest } from "./integrations/github";
import {
  handleListTaskArtifacts,
  handleGetTaskArtifact,
  handleListTaskArtifactVersions,
  handleCreateTaskArtifact,
  handleUpdateTaskArtifact,
  handleReplaceInTaskArtifact,
  handleMoveTaskArtifact,
  handleDeleteTaskArtifact,
} from "./artifacts/artifacts";
import {
  handleListArtifactComments,
  handleCreateArtifactComment,
  handleReplyToArtifactComment,
  handleSetArtifactCommentStatus,
} from "./artifacts/artifactComments";

const PRIMARY_HANDLERS: Record<Exclude<ToolName, LegacyArtifactToolName>, ToolHandler> = {
  list_projects: handleListProjects,
  list_connectors: handleListConnectors,
  run_connector: handleRunConnector,
  list_tasks: handleListTasks,
  list_task_types: handleListTaskTypes,
  list_task_lists: handleListTaskLists,
  create_task_list: handleCreateTaskList,
  update_task_list: handleUpdateTaskList,
  list_task_labels: handleListTaskLabels,
  list_task_sections: handleListTaskSections,
  create_task_section: handleCreateTaskSection,
  update_task_section: handleUpdateTaskSection,
  delete_task_section: handleDeleteTaskSection,
  create_task_label: handleCreateTaskLabel,
  update_task_label: handleUpdateTaskLabel,
  delete_task_label: handleDeleteTaskLabel,
  list_checks: handleListChecks,
  get_checks: handleGetChecks,
  create_check: handleCreateCheck,
  update_check: handleUpdateCheck,
  delete_check: handleDeleteCheck,
  list_checklists: handleListChecklists,
  create_checklist: handleCreateChecklist,
  update_checklist: handleUpdateChecklist,
  delete_checklist: handleDeleteChecklist,
  list_project_agents: handleListProjectAgents,
  create_project_agent: handleCreateProjectAgent,
  update_project_agent: handleUpdateProjectAgent,
  list_prompts: handleListPrompts,
  create_prompt: handleCreatePrompt,
  update_prompt: handleUpdatePrompt,
  list_skills: handleListSkills,
  get_skill: handleGetSkill,
  create_skill: handleCreateSkill,
  update_skill: handleUpdateSkill,
  delete_skill: handleDeleteSkill,
  install_skill: handleInstallSkill,
  load_skill: handleLoadSkill,
  read_skill_file: handleReadSkillFile,
  list_agent_files: handleListAgentFiles,
  read_agent_file: handleReadAgentFile,
  edit_agent_files: handleEditAgentFiles,
  search_tasks: handleSearchTasks,
  list_closed_tasks: handleListClosedTasks,
  get_task: handleGetTask,
  get_tasks: handleGetTasks,
  create_task: handleCreateTask,
  create_task_comment: handleCreateTaskComment,
  update_task: handleUpdateTask,
  update_task_link: handleUpdateTaskLink,
  replace_in_task_description: handleReplaceInTaskDescription,
  move_task: handleMoveTask,
  move_tasks_to_list: handleMoveTasksToList,
  delete_task: handleDeleteTask,
  run_recurring_task: handleRunRecurringTask,
  list_artifacts: handleListTaskArtifacts,
  get_artifact: handleGetTaskArtifact,
  list_artifact_versions: handleListTaskArtifactVersions,
  create_artifact: handleCreateTaskArtifact,
  update_artifact: handleUpdateTaskArtifact,
  replace_in_artifact: handleReplaceInTaskArtifact,
  move_artifact: handleMoveTaskArtifact,
  delete_artifact: handleDeleteTaskArtifact,
  list_artifact_comments: handleListArtifactComments,
  create_artifact_comment: handleCreateArtifactComment,
  reply_to_artifact_comment: handleReplyToArtifactComment,
  set_artifact_comment_status: handleSetArtifactCommentStatus,
  list_cli_profiles: handleListCliProfiles,
  get_thread: handleGetThread,
  list_threads: handleListThreads,
  list_thread_messages: handleListThreadMessages,
  create_thread: handleCreateThread,
  send_thread_message: handleSendThreadMessage,
  mark_thread_done: handleMarkThreadDone,
  stop_thread: handleStopThread,
  unsubscribe_thread: handleUnsubscribeThread,
  attach_task_to_thread: handleAttachTaskToThread,
  attach_pull_request_to_thread: handleAttachPullRequestToThread,
  attach_issue_to_thread: handleAttachIssueToThread,
  submit_pull_request_guide: handleSubmitPullRequestGuide,
  read_pull_request_guide: handleReadPullRequestGuide,
  rerun_failed_checks: handleRerunFailedChecks,
  watch_pull_request: handleWatchPullRequest,
  unwatch_pull_request: handleUnwatchPullRequest,
};

// An old artifact tool name calls its new name's handler (docs/specs/mcp-server.md#artifact-tool-names).
const HANDLERS: Record<ToolName, ToolHandler> = {
  ...PRIMARY_HANDLERS,
  ...(Object.fromEntries(
    Object.entries(LEGACY_ARTIFACT_TOOL_NAMES).map(([name, legacy]) => [legacy, PRIMARY_HANDLERS[name as keyof typeof LEGACY_ARTIFACT_TOOL_NAMES]])
  ) as Record<LegacyArtifactToolName, ToolHandler>),
};

function isToolResult(result: unknown): result is ToolResult {
  if (!isRecord(result) || !Array.isArray(result.content)) {
    return false;
  }
  if (
    result.isError !== undefined &&
    typeof result.isError !== "boolean"
  ) {
    return false;
  }
  return result.content.every(
    (item) =>
      isRecord(item) &&
      typeof item.type === "string" &&
      typeof item.text === "string"
  );
}

export async function callTool(
  ctx: ActionCtx,
  apiKey: string,
  params: ToolCallParams,
  defaultProjectParam: string | undefined,
  attributionToken?: string
): Promise<ToolResult> {
  const args = params.arguments ?? {};
  const getProjectId = createProjectIdGetter(ctx, args, defaultProjectParam, apiKey);
  const toolCtx: ToolHandlerContext = {
    ctx,
    apiKey,
    args,
    defaultProjectParam,
    attributionToken,
    getProjectId,
    getOrganizationId: createOrganizationIdGetter(ctx, args, getProjectId, apiKey),
  };

  const handler = HANDLERS[params.name as ToolName];
  if (!handler) {
    throw new Error(`Unknown tool: ${params.name}`);
  }

  const result = await handler(toolCtx);

  if (isToolResult(result)) {
    return result;
  }

  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(result, null, 2),
      },
    ],
  };
}
