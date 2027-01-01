"use client";

import { MAX_ATTACHMENT_SIZE, MAX_MESSAGE_ATTACHMENTS } from "@/convex/lib/constants";
import { dedupeAttachmentFileName } from "@/lib/threads/message-attachments";

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type Dispatch, type SetStateAction, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { useHotkey } from "@tanstack/react-hotkeys";
import type { FileUIPart } from "ai";
import type { JSONContent } from "@tiptap/react";
import { ChevronDown, Folder, FolderGit2, GitBranch, Laptop, Paperclip, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import type { CliThreadGoal, CliThreadRepoBranch } from "@/convex/lib/contracts/validators";
import { folderRepos, isWorktreeParent, MAX_MESSAGE_ARTIFACTS, type CliMessageArtifact } from "@/convex/lib/contracts/validators";
import {
  PromptInput,
  PromptInputFooter,
  PromptInputHeader,
  PromptInputProvider,
  PromptInputSubmit,
  PromptInputTools,
  usePromptInputAttachments,
  usePromptInputController,
} from "@/components/ai-elements/prompt-input";
import { useQuery } from "convex/react";
import { ContextWindowMeter } from "@/components/blocks/thread/context-window-meter";
import { AttachmentLightbox } from "@/components/blocks/tasks/attachment-lightbox";
import { CostIndicator } from "@/components/blocks/thread/cost-indicators";
import { UsageLimitPills } from "@/components/blocks/thread/usage-limit-pill";
import { GoalButton } from "@/components/blocks/thread/goal";
import { DeletedBaseNotice, WorkspaceSelectors } from "@/components/blocks/thread/base-ref-selector";
import { ThreadAgentSelector } from "@/components/blocks/thread/thread-agent-selector";
import { WorkflowSelector } from "@/components/blocks/workflows/workflow-selector";
import { OverloadWarning } from "@/components/blocks/cli/environment-load";
import type { ManagedSend } from "@/components/blocks/cli/environment-setup";
import { WorkingDirectorySelector } from "@/components/blocks/thread/working-directory-selector";
import { TaskRefWithType } from "@/components/blocks/tasks/task-ref-with-type";
import { ThreadAttachmentMenu } from "@/components/blocks/thread/thread-attachment-menu";
import { ThreadComposerTaskDropZone } from "@/components/blocks/thread/thread-composer-task-drop-zone";
import { ThreadAttachmentPill } from "@/components/blocks/thread/thread-attachment-pill";
import { ThreadArtifactPill } from "@/components/blocks/thread/thread-artifact-pill";
import { useComposerAnnotations, type ComposerImage } from "@/components/blocks/thread/image-annotations";
import { ThreadContextSelectors } from "@/components/blocks/thread/thread-context-selectors";
import { ThreadPrBadges } from "@/components/blocks/thread/thread-pr-badge";
import { ThreadPlanProgress } from "@/components/blocks/thread/thread-plan-progress";
import { ThreadTaskSelectorDialog } from "@/components/blocks/thread/thread-task-selector-dialog";
import { AttachedIssuePill, AttachedPullRequestPill, PullRequestSelectorDialog, type OpenPullRequest } from "@/components/blocks/integrations";
import { attachedIssueUrl, attachedPullRequestUrl, type AttachedIssue, type AttachedPullRequest } from "@/convex/lib/contracts/github";
import { ThreadAgentChip, type ThreadAgentChipAgent } from "@/components/blocks/thread/thread-agent-chip";
import { Spinner } from "@/components/custom/spinner";
import { TooltipExt } from "@/components/custom/tooltip-ext";
import { MiddleTruncate } from "@/components/ui/middle-truncate";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Pill, PillAction, PillContent, PillIcon, PillText } from "@/components/ui/pill";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { Id } from "@/convex/_generated/dataModel";
import { api } from "@/convex/_generated/api";
import { OrgPermission, ProjectPermission, hasOrgPermission, hasProjectPermission } from "@/lib/authz/permissions";
import { useOptionalCurrentOrgProject } from "@/lib/routing/current-org-project-context";
import type { SlashCommandCatalogItem } from "@/lib/slash-commands/composer";
import type { RuntimeSlashCommand } from "@/convex/cli/lib/runtimes/validators";
import { getEffortStepFromEvent, PLAN_MODE_TOGGLE_SHORTCUT, THREAD_ATTACH_FILES_SHORTCUT } from "@/lib/browser/hotkeys";
import { useAttachmentPreview } from "@/hooks/uploads/use-attachment-preview";
import type { ContextWindowUsage, UsageLimitUsage } from "@/lib/cli-stream-ui";
import {
  downloadFile,
  getFileIcon,
  isPreviewableAudioAttachment,
  isPreviewableImageAttachment,
  isPreviewableTextAttachment,
  resolveContentType,
} from "@/lib/tasks/files";
import type { TaskSelectorOption } from "@/lib/tasks/task-selector";
import { getPlanModeToggleTarget, getSteppedCliEffort } from "@/lib/threads/types";
import { cn } from "@/lib/utils";
import type { ThreadComposerDocument } from "@/lib/slash-commands/composer";
import {
  buildRuntimeSlashCommandItems,
  buildSkillComposerItems,
  createEmptyThreadComposerDocument,
  isRuntimeCommandMessage,
  getComposerRuntimeCommands,
} from "@/lib/slash-commands/composer";
import type { ThreadComposerSerializedContent } from "@/lib/threads/draft-storage";
import type { FileMentionContext } from "@/lib/threads/hooks/use-file-mention-search";
import type { ModelMention } from "@/lib/threads/mention-links";
import { getModelMentions } from "@/lib/threads/model-mentions";
import { getCliEffortOptions, getCliModes, offersCli } from "@/lib/cli-runtime-ui/registry";
import type { PlanProgress } from "@/lib/threads/plan-progress";
import {
  ATTACHED_ISSUE_MIN_CLI_VERSION,
  MESSAGE_ARTIFACTS_MIN_CLI_VERSION,
  supportsAttachedIssue,
  supportsAttachedPullRequest,
  supportsMessageArtifacts,
} from "@/lib/threads/cli-version";
import type { ThreadPullRequest } from "@/lib/threads/pull-request";
import { threadBranchLabel } from "@/lib/threads/repo-branches";
import { isRecord } from "@/lib/type-guards";
import { AppLink, appRoute, href, useRouteParams } from "@/lib/navigation";
import { PromptInputTiptapTextarea, type PromptInputMentionApi } from "./prompt-input-tiptap-textarea";
import { InsertVariableButton } from "./event-variables";
import { usePullRequestMentions, type PullRequestMentions } from "./pull-request-mentions";
import { useArtifactMentions, type ArtifactMentions } from "./artifact-mentions";
import { useResourceMentions, type ResourceMentions } from "./resource-mentions";
import type { ThreadSettingControls } from "./mention-menu";
import { useOptionalComposerCatalog } from "./composer-catalog-context";
import { ComposerTray, TOP_RIM_CLASS, useCollapsibleComposer } from "@/components/custom/collapsible-composer";

/**
 * [contain:inline-size]: without it this non-wrapping row reports its full chip sum as intrinsic width,
 * and intrinsically sized ancestors grow past the viewport instead of letting the chips shrink.
 * @container/composer-bar: below 2xl the environment, agent, and workflow pills collapse to icons.
 */
const TOP_BAR_CLASS = "flex items-center gap-1 @container/composer-bar [contain:inline-size]";

export type ThreadComposerAttachedTask = Pick<TaskSelectorOption, "_id" | "refId" | "name" | "taskType">;

function toComposerAttachedTask(task: TaskSelectorOption): ThreadComposerAttachedTask {
  return {
    _id: task._id,
    refId: task.refId,
    name: task.name,
    taskType: task.taskType,
  };
}

export interface ThreadComposerSubmitMessage {
  text: string;
  composerDocument?: ThreadComposerDocument;
  files: FileUIPart[];
  taskId?: Id<"tasks">;
  /** The attached task's summary (branch naming and other task-aware submit handling). */
  attachedTask?: ThreadComposerAttachedTask | null;
  /** The message's Attached pull request, as a github.com URL. */
  pullRequestUrl?: string;
  /** The message's Attached issue, as a github.com URL. */
  issueUrl?: string;
  /** Artifacts the message references, by ID (OS-3036). */
  artifactIds?: Id<"artifacts">[];
  /** Whole message is a runtime slash command ("/compact args") — forward raw to the agent. */
  runtimeCommand?: boolean;
}

/**
 * Imperative access to the composer input for callers outside the prompt
 * provider (e.g. "edit queued message" restoring text into the composer).
 */
export interface ThreadComposerControllerApi {
  getInput: () => string;
  setInput: (value: string) => void;
  /** Append an `@path` mention pill to the draft and focus (OS-1159). */
  insertFileMention: (path: string) => void;
  /** Insert a quote block at the cursor (OS-2874, docs/specs/thread-selection-quote.md). */
  insertQuote: (markdown: string) => void;
  /** Focus the draft's end, e.g. after a callout holding focus unmounts (OS-2584). */
  focus: () => void;
  /**
   * Attach pre-built file parts with caller-supplied ids (e.g. restoring an
   * edited queued message's already-uploaded attachments).
   */
  addFileParts: (parts: (FileUIPart & { id: string })[]) => void;
  /** What the draft has attached, e.g. to check room before restoring a queued message's. */
  getAttached: () => ComposerAttached;
  /** Attach a message's task, PR and issue in place of the draft's, and its artifacts after the draft's, each once. */
  addAttached: (added: { [K in keyof ComposerAttached]?: ComposerAttached[K] }) => void;
}

/** The references that ride beside a message's text and files. */
export interface ComposerAttached {
  task: ThreadComposerAttachedTask | null;
  pullRequest: AttachedPullRequest | null;
  issue: AttachedIssue | null;
  artifacts: CliMessageArtifact[];
}

function ThreadComposerControllerBridge({
  controllerRef,
  mentionApiRef,
  attached,
  addAttached,
}: {
  controllerRef: RefObject<ThreadComposerControllerApi | null>;
  mentionApiRef: RefObject<PromptInputMentionApi | null>;
  attached: ComposerAttached;
  addAttached: ThreadComposerControllerApi["addAttached"];
}) {
  const controller = usePromptInputController();

  useEffect(() => {
    controllerRef.current = {
      getInput: () => controller.textInput.value,
      setInput: (value: string) => controller.textInput.setInput(value),
      insertFileMention: (path: string) => mentionApiRef.current?.insertFileMention(path),
      insertQuote: (markdown: string) => mentionApiRef.current?.insertQuote(markdown),
      focus: () => mentionApiRef.current?.focus(),
      addFileParts: (parts) => controller.attachments.addParts(parts),
      getAttached: () => attached,
      addAttached,
    };
    return () => {
      controllerRef.current = null;
    };
  }, [addAttached, attached, controller, controllerRef, mentionApiRef]);

  return null;
}

const THREAD_COMPOSER_PLACEHOLDER = "Describe a task or ask a question";

interface ThreadComposerProps {
  projectId?: Id<"projects">;
  organizationId?: Id<"organizations">;
  /** Slash commands advertised by the thread's runtime (offered in the `/` autocomplete). */
  runtimeSlashCommands?: RuntimeSlashCommand[];
  onSubmit: (message: ThreadComposerSubmitMessage) => void | Promise<void>;
  /** Defaults to `THREAD_COMPOSER_PLACEHOLDER`. */
  textareaPlaceholder?: string;
  selectorsProps: ComponentProps<typeof ThreadContextSelectors>;
  draftScopeKey?: string;
  initialInput?: string;
  /** File parts the composer mounts with, e.g. a draft's uploaded attachments (OS-2141). */
  initialAttachments?: (FileUIPart & { id: string })[];
  /**
   * Changes when the host rewrites this draft, as an agent's or workflow's prompt does: the mounted editor
   * takes the new `initialInput` or `initialComposerContent`, and files, pills and focus stay (OS-1716, OS-3446).
   */
  seedKey?: string | number;
  initialAttachedTask?: ThreadComposerAttachedTask | null;
  /** The task open in the host's sidebar, offered as "Attach opened task". */
  openedTask?: ThreadComposerAttachedTask | null;
  initialAttachedPullRequest?: AttachedPullRequest | null;
  /** Kept like the PR: a new value from the host replaces it. */
  initialAttachedIssue?: AttachedIssue | null;
  isAttachedTaskRemovable?: boolean;
  /** False locks the PR pill, as on the PR page's own composer. */
  isAttachedPullRequestRemovable?: boolean;
  /** False locks the issue pill, as in the issue reader's composer. */
  isAttachedIssueRemovable?: boolean;
  /** Artifacts the composer opens with (OS-3036), e.g. an edited message's. */
  initialAttachedArtifacts?: CliMessageArtifact[];
  /** False locks the artifact pills and refuses artifact drops, as when editing a sent message. */
  isAttachedArtifactsRemovable?: boolean;
  onOpenAttachedTask?: (task: ThreadComposerAttachedTask) => void;
  getTaskHref?: (task: Pick<TaskSelectorOption, "refId" | "isArchived">) => string;
  onAttachedTaskChange?: (task: ThreadComposerAttachedTask | null) => void;
  /**
   * Notified when a task drag lands on the input box (first dragged root task).
   * Optional: attaching is the composer's own state, so a drop attaches with or
   * without this — hosts that mirror the attachment into the URL pass it.
   */
  onTaskDrop?: (task: { id: string; refId: string }) => void;
  onInputChange?: (value: string) => void;
  onComposerContentChange?: (content: ThreadComposerSerializedContent) => void;
  onAttachmentsChange?: (files: (FileUIPart & { id: string })[]) => void;
  pendingAttachments?: ThreadComposerPendingAttachment[];
  onStop?: () => void | Promise<void>;
  showStopWhenIdleInput?: boolean;
  isSubmitting?: boolean;
  stopDisabled?: boolean;
  focusRequestKey?: number;
  /** Focus the editor on mount and each time it becomes enabled, for surfaces that open to type. */
  autoFocus?: boolean;
  textareaDisabled?: boolean;
  submitDisabled?: boolean;
  contextWindowUsage?: ContextWindowUsage | null;
  /**
   * Reserve space for the context-window meter even before the agent reports
   * usage, so the footer layout doesn't shift when it appears (OS-1132).
   */
  showContextWindowMeter?: boolean;
  /** Shows the thread cost indicator when set (OS-1132). */
  costThreadId?: Id<"cliThreads"> | null;
  /** Thread's associated task; shows the task cost indicator when set (OS-1132). */
  costTaskId?: Id<"tasks"> | null;
  /** The thread's associated task: its artifacts lead `@` when the draft attaches no task (OS-2865). */
  threadTaskId?: Id<"tasks"> | null;
  usageLimits?: UsageLimitUsage[];
  goal?: CliThreadGoal;
  /** Sends `/goal clear`; offered only when the runtime advertises `/goal`. */
  onClearGoal?: () => void;
  /** Sends `/compact` ahead of the queue; offered only when the runtime advertises it (OS-2339). */
  onCompact?: () => void;
  containerClassName?: string;
  contentClassName?: string;
  textareaClassName?: string;
  initialComposerContent?: ThreadComposerSerializedContent;
  /** Receives imperative input access while the composer is mounted. */
  controllerRef?: RefObject<ThreadComposerControllerApi | null>;
  // Config-editor mode (agent automation): the composer edits a stored prompt
  // instead of sending a message, so the sending affordances are hidden and
  // the slash-command document streams out continuously.
  /** Hide the attach-file / attach-task tools. */
  hideAttachmentTools?: boolean;
  /** Hide the send/stop control (onSubmit is never called). */
  hideSubmit?: boolean;
  /** Omit thread context above the input, as in the last-message editor. */
  hideContextBar?: boolean;
  /** Continuous slash-command document updates (config editors persist it with the text). */
  onComposerDocumentChange?: (document: ThreadComposerDocument) => void;
  /** Extra pill controls rendered before the context selectors, in the working-directory slot (e.g. a workspace preference). */
  extraSelectorTools?: ReactNode;
  /** Secondary actions immediately before Send or Stop in the footer. */
  extraSubmitActions?: ReactNode;
  /** New-thread composers' workflow picker, rendered in the top context bar (docs/specs/workflows.md → Start). */
  workflowSelector?: ComponentProps<typeof WorkflowSelector>;
  /** A config composer's stored Work locally / New worktree picker, in the context bar in place of the workspace summary. */
  workspaceSelector?: ReactNode;
  /** A config composer whose prompt is built elsewhere: this shows in place of the input. */
  inputReplacement?: ReactNode;
  /** Extra pills in the attachment row above the input (e.g. pending review comments); counts as queued content for send. */
  extraAttachmentPills?: ReactNode;
  /**
   * The input and footer always show; on focus the context bar and pills rise over what sits
   * above. A draft keeps them out. Timeline hosts only (docs/specs/task-timeline.md).
   */
  collapsible?: boolean;
  /** A collapsible composer's open state, for a host that clears room above it. */
  onOpenChange?: (open: boolean) => void;
  /** Existing-thread composers show the immutable bound persona below the input. */
  readOnlyAgent?: ThreadAgentChipAgent;
  /** Started threads use their execution metadata, even after a profile path disappears. */
  /** `changesHref` turns the environment chip into a link to the worktree's changes view. */
  readOnlyWorkspace?: { kind: WorkspaceKind; branch?: string; repoBranches?: CliThreadRepoBranch[]; changesHref?: string };
  /** Existing-thread composers show branch-derived PR info after the workspace controls; one per repo in a multi-repo folder. */
  pullRequests?: ThreadPullRequest[];
  /** Opens a PR badge's PR in the host's sidebar; when omitted, badges navigate. */
  onOpenPullRequest?: OpenPullRequest;
  /** The agent's current plan, shown as a progress chip after the PR badge. */
  planProgress?: PlanProgress | null;
}

export interface ThreadComposerPendingAttachment {
  id: string;
  filePartId?: string;
  storageId?: Id<"_storage">;
  fileName: string;
  fileSize: number;
  contentType: string;
  status: "uploading" | "uploaded" | "error";
  error?: string;
}

interface ThreadComposerSubmitControlProps {
  /** The selected profile, whose CLI must read annotated images' notes. */
  annotationProfile?: { appVersion?: string };
  isSubmitting: boolean;
  submitDisabled: boolean;
  hasBlockingAttachmentState: boolean;
  hasAttachedTask: boolean;
  hasExtraQueuedContent: boolean;
  showStopWhenIdleInput: boolean;
  stopDisabled: boolean;
  onStop?: () => void | Promise<void>;
}

interface ThreadComposerTiptapInputProps {
  pendingAttachments: ThreadComposerPendingAttachment[];
  projectId?: Id<"projects">;
  organizationId?: Id<"organizations">;
  runtimeSlashCommands?: RuntimeSlashCommand[];
  fileMention?: FileMentionContext | null;
  modelMentions?: readonly ModelMention[];
  threadSettings: ThreadSettingControls | null;
  mentionApiRef?: RefObject<PromptInputMentionApi | null>;
  textareaPlaceholder: string;
  textareaDisabled: boolean;
  autoFocus?: boolean;
  isSubmitting: boolean;
  textareaClassName?: string;
  seedKey?: string | number;
  initialInput: string;
  initialComposerContent?: ThreadComposerSerializedContent;
  onInputChange?: (value: string) => void;
  onComposerContentChange?: (content: ThreadComposerSerializedContent) => void;
  onComposerDocumentChange: (document: ThreadComposerDocument) => void;
  onAutoSubmit?: () => void;
  /** The draft's task, then the thread's: their artifacts lead the `@` menu's Artifacts section. */
  artifactTaskIds: Parameters<typeof useArtifactMentions>[0]["taskIds"];
  /** Whether the message can take files. */
  acceptsFiles: boolean;
  /** Attaches an artifact picked from `@`; absent where the composer takes no artifacts (OS-2865). */
  onSelectArtifact?: (artifact: CliMessageArtifact) => boolean;
  /** The draft's artifact pills, which the `@` menu marks as attached. */
  attachedArtifactIds?: readonly string[];
}

interface AttachmentDisplayItem {
  file: FileUIPart & { id: string };
  pending?: ThreadComposerPendingAttachment;
}

function getAttachmentPresentation({ file, pending }: AttachmentDisplayItem) {
  const fileName = file.filename ?? "attachment";
  const storedType = pending?.contentType ?? (typeof file.mediaType === "string" ? file.mediaType : "application/octet-stream");
  const contentType = resolveContentType(storedType, fileName);
  const Icon = getFileIcon(contentType);
  const isUploading = pending?.status === "uploading";
  const isError = pending?.status === "error";
  const url = typeof file.url === "string" ? file.url : null;
  // Text needs a known size; a part without an upload row has none.
  const canPreview =
    isPreviewableImageAttachment(contentType, url) ||
    isPreviewableAudioAttachment(contentType, url) ||
    (pending !== undefined && isPreviewableTextAttachment(contentType, url, pending.fileSize));

  return {
    fileName,
    Icon,
    canPreview,
    isUploading,
    isError,
    error: pending?.error,
  };
}

function ThreadComposerTiptapInput({ projectId, organizationId, artifactTaskIds, onSelectArtifact, attachedArtifactIds, ...props }: ThreadComposerTiptapInputProps) {
  if (!organizationId) {
    return <ThreadComposerTiptapInputBase {...props} slashCommands={[]} />;
  }

  return (
    <ThreadComposerTiptapInputWithCatalog
      {...props}
      organizationId={organizationId}
      projectId={projectId}
      artifactTaskIds={artifactTaskIds}
      onSelectArtifact={onSelectArtifact}
      attachedArtifactIds={attachedArtifactIds}
    />
  );
}

function hasSlashInitialContent(
  initialInput?: string,
  initialComposerContent?: ThreadComposerTiptapInputProps["initialComposerContent"]
): boolean {
  if (initialInput?.includes("/")) {
    return true;
  }
  if (!isTiptapDocJsonContent(initialComposerContent)) {
    return false;
  }
  const serialized = JSON.stringify(initialComposerContent);
  return serialized.includes("slashCommand") || serialized.includes("/");
}

function ThreadComposerTiptapInputWithCatalog({
  projectId,
  organizationId,
  artifactTaskIds,
  onSelectArtifact,
  attachedArtifactIds,
  onInputChange,
  ...props
}: Omit<ThreadComposerTiptapInputProps, "organizationId"> & {
  organizationId: Id<"organizations">;
}) {
  const sharedCatalog = useOptionalComposerCatalog();
  const useSharedCatalog =
    sharedCatalog !== null &&
    sharedCatalog.organizationId === organizationId &&
    sharedCatalog.projectId === projectId;
  const shouldActivateInitially = Boolean(
    props.autoFocus || hasSlashInitialContent(props.initialInput, props.initialComposerContent)
  );
  const [localActivated, setLocalActivated] = useState(shouldActivateInitially);

  useEffect(() => {
    if (shouldActivateInitially && useSharedCatalog) {
      sharedCatalog.activate();
    }
  }, [sharedCatalog, shouldActivateInitially, useSharedCatalog]);

  const activateCatalog = useCallback(() => {
    if (useSharedCatalog) {
      sharedCatalog.activate();
    } else {
      setLocalActivated(true);
    }
  }, [sharedCatalog, useSharedCatalog]);

  const handleInputChange = useCallback(
    (value: string) => {
      if (value.includes("/")) {
        activateCatalog();
      }
      onInputChange?.(value);
    },
    [activateCatalog, onInputChange]
  );

  // Restored text (a queued message's Edit) lands without focus or typing, and its links need the catalog.
  const hasCommandLink = usePromptInputController().textInput.value.includes("](convoy://");
  useEffect(() => {
    if (hasCommandLink && useSharedCatalog) sharedCatalog.activate();
  }, [hasCommandLink, sharedCatalog, useSharedCatalog]);

  const shouldQueryLocal = !useSharedCatalog && (localActivated || hasCommandLink);
  const slashCommands = useQuery(
    api.slashCommands.core.listComposerCatalog,
    shouldQueryLocal
      ? {
          organizationId,
          ...(projectId ? { projectId } : {}),
        }
      : "skip"
  );
  // The project's Skills join the same `/` menu (docs/specs/skills.md#composer-mentions).
  const skills = useQuery(
    api.skills.core.listByProject,
    shouldQueryLocal && projectId ? { projectId } : "skip"
  );
  const localSkills = useMemo(() => skills && buildSkillComposerItems(skills), [skills]);
  const localCatalog = useMemo(() => [...(slashCommands ?? []), ...(localSkills ?? [])], [localSkills, slashCommands]);
  const catalog = useSharedCatalog ? sharedCatalog.catalog : localCatalog;
  // Both queries are already subscribed by the sidebar, so these add no reads.
  const orgRoute = useOptionalCurrentOrgProject();
  const orgRole = useQuery(api.organizations.members.getMyRole, { organizationId });
  const projects = useQuery(api.projects.core.listByOrganization, projectId ? { organizationId } : "skip");
  const project = projects?.find((row) => row._id === projectId);
  const organizationSlug = orgRoute?.organizationId === organizationId ? orgRoute.organizationSlug : null;
  // Edit link on a manageable Prompt row (docs/specs/slash-commands.md#composer-behavior).
  const getPromptEditHref = (item: SlashCommandCatalogItem) => {
    if (!organizationSlug) return null;
    if (item.scope === "organization") {
      return hasOrgPermission(orgRole, OrgPermission.SLASH_COMMANDS_MANAGE) ? appRoute.organizationPromptDetail(organizationSlug, item.id) : null;
    }
    return project && hasProjectPermission(project.myRole, ProjectPermission.SLASH_COMMANDS_MANAGE)
      ? appRoute.projectPromptDetail(organizationSlug, project.alias, item.id)
      : null;
  };

  const pullRequestMentions = usePullRequestMentions(projectId, organizationId);
  const artifactMentions = useArtifactMentions({ projectId, organizationId, taskIds: artifactTaskIds, onSelect: onSelectArtifact, attachedIds: attachedArtifactIds });
  const resourceMentions = useResourceMentions(projectId);
  const skillMentions = projectId ? { items: useSharedCatalog ? sharedCatalog.skills : localSkills } : null;

  return (
    <div className="w-full" onFocusCapture={activateCatalog}>
      <ThreadComposerTiptapInputBase
        {...props}
        onInputChange={handleInputChange}
        slashCommands={catalog}
        getPromptEditHref={getPromptEditHref}
        pullRequestMentions={pullRequestMentions}
        artifactMentions={artifactMentions}
        resourceMentions={resourceMentions}
        skillMentions={skillMentions}
      />
    </div>
  );
}

function ThreadComposerTiptapInputBase({
  pendingAttachments,
  textareaPlaceholder,
  textareaDisabled,
  autoFocus,
  isSubmitting,
  textareaClassName,
  seedKey,
  initialInput,
  initialComposerContent,
  onInputChange,
  onComposerContentChange,
  onComposerDocumentChange,
  onAutoSubmit,
  runtimeSlashCommands,
  fileMention,
  modelMentions,
  threadSettings,
  mentionApiRef,
  acceptsFiles,
  slashCommands,
  getPromptEditHref,
  pullRequestMentions,
  artifactMentions,
  resourceMentions,
  skillMentions,
}: Omit<ThreadComposerTiptapInputProps, "organizationId" | "projectId" | "artifactTaskIds" | "onSelectArtifact" | "attachedArtifactIds"> & {
  slashCommands: ComponentProps<typeof PromptInputTiptapTextarea>["slashCommands"];
  getPromptEditHref?: ComponentProps<typeof PromptInputTiptapTextarea>["getPromptEditHref"];
  pullRequestMentions?: PullRequestMentions;
  artifactMentions?: ArtifactMentions | null;
  resourceMentions?: ResourceMentions | null;
  skillMentions?: ComponentProps<typeof PromptInputTiptapTextarea>["skillMentions"];
}) {
  const initialEditorContent = isTiptapDocJsonContent(initialComposerContent) ? initialComposerContent : initialInput;
  const mergedSlashCommands = useMemo(
    () => [...buildRuntimeSlashCommandItems(runtimeSlashCommands ?? []), ...(slashCommands ?? [])],
    [runtimeSlashCommands, slashCommands]
  );

  return (
    <PromptInputTiptapTextarea
      pendingAttachments={pendingAttachments}
      placeholder={textareaPlaceholder}
      className={textareaClassName}
      disabled={textareaDisabled || isSubmitting}
      autoFocus={autoFocus}
      initialContent={initialEditorContent}
      seedKey={seedKey}
      slashCommands={mergedSlashCommands}
      getPromptEditHref={getPromptEditHref}
      fileMention={fileMention}
      modelMentions={modelMentions}
      threadSettings={threadSettings}
      pullRequestMentions={pullRequestMentions}
      acceptsFiles={acceptsFiles}
      artifactMentions={artifactMentions}
      resourceMentions={resourceMentions}
      skillMentions={skillMentions}
      mentionApiRef={mentionApiRef}
      onChange={onInputChange}
      onComposerDocumentChange={onComposerDocumentChange}
      onEditorContentChange={onComposerContentChange}
      onAutoSubmit={onAutoSubmit}
    />
  );
}

function isTiptapDocJsonContent(value: ThreadComposerSerializedContent | undefined): value is JSONContent {
  return isEditorNode(value) && value.type === "doc";
}

/** A stored draft is whatever JSON was saved; one broken node falls back to the draft's text. */
function isEditorNode(value: unknown): value is JSONContent {
  return isRecord(value) && typeof value.type === "string" && (value.content === undefined || (Array.isArray(value.content) && value.content.every(isEditorNode)));
}

/** Why Send is disabled (an old CLI, too many crops), behind one warning icon. */
function SendBlockedWarning({ reasons }: { reasons: (string | null)[] }) {
  const shown = reasons.filter((reason): reason is string => reason !== null);
  if (!shown.length) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Why Send is disabled"
          className="flex size-7 cursor-pointer items-center justify-center rounded-md text-warning hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <TriangleAlert className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-auto max-w-80 gap-1 px-3 py-2 text-xs">
        {shown.map((reason) => (
          <p key={reason}>{reason}</p>
        ))}
      </PopoverContent>
    </Popover>
  );
}

function AttachmentPill({
  item,
  image,
  onPreview,
  onRemove,
}: {
  item: AttachmentDisplayItem;
  image: ComposerImage | null;
  onPreview: (item: AttachmentDisplayItem) => void;
  onRemove: (id: string) => void;
}) {
  const { file } = item;
  const { fileName, Icon, canPreview, isUploading, isError, error } = getAttachmentPresentation(item);
  if (image) {
    return (
      <ThreadAttachmentPill
        fileName={image.name}
        icon={Icon}
        clickLabel={`Preview ${image.name}`}
        onClick={image.open}
        onRemove={() => onRemove(file.id)}
        state={image.loading ? "loading" : "idle"}
        tooltipContent={image.tooltip}
      />
    );
  }

  return (
    <ThreadAttachmentPill
      fileName={fileName}
      icon={Icon}
      clickLabel={canPreview ? `Preview ${fileName}` : undefined}
      onClick={canPreview ? () => onPreview(item) : undefined}
      onRemove={() => onRemove(file.id)}
      state={isUploading ? "loading" : isError ? "error" : "idle"}
      tooltipContent={isError ? (error ?? fileName) : fileName}
    />
  );
}

function MoreAttachmentsPill({
  items,
  imageFor,
  onPreview,
  onRemove,
}: {
  items: AttachmentDisplayItem[];
  imageFor: (item: AttachmentDisplayItem) => ComposerImage | null;
  onPreview: (item: AttachmentDisplayItem) => void;
  onRemove: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const hiddenCount = items.length;
  const label = hiddenCount === 1 ? "1 more attachment" : `${hiddenCount} more attachments`;
  const hasError = items.some((item) => item.pending?.status === "error");
  const hasUploading = items.some((item) => item.pending?.status === "uploading");

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className="cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <Pill className="max-w-[240px]">
            <PillContent>
              <PillIcon>
                {hasError ? (
                  <TriangleAlert className="size-4 text-destructive" />
                ) : hasUploading ? (
                  <Spinner className="size-4 text-muted-foreground" />
                ) : (
                  <Paperclip className="size-4 text-muted-foreground" />
                )}
              </PillIcon>
              <PillText className={cn(hasError && "text-destructive")}>{label}</PillText>
              <ChevronDown className="size-3 text-muted-foreground" />
            </PillContent>
          </Pill>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80 p-1.5">
        <div className="flex flex-col gap-1">
          {items.map((item) => {
            const { file } = item;
            const presentation = getAttachmentPresentation(item);
            const { Icon, isUploading, isError, error } = presentation;
            const image = imageFor(item);
            const fileName = image?.name ?? presentation.fileName;
            const canPreview = image !== null || presentation.canPreview;

            return (
              <div key={file.id} className="flex items-center gap-2 rounded-md px-1 py-0.5">
                {isUploading ? (
                  <Spinner className="size-4 shrink-0 text-muted-foreground" />
                ) : (
                  <Icon className={cn("size-4 shrink-0", isError ? "text-destructive" : "text-muted-foreground")} />
                )}
                {canPreview ? (
                  <button
                    type="button"
                    aria-label={`Preview ${fileName}`}
                    className={cn(
                      "min-w-0 flex-1 cursor-pointer truncate rounded-sm text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isError && "text-destructive"
                    )}
                    title={isError ? (error ?? fileName) : fileName}
                    onClick={() => {
                      setOpen(false);
                      if (image) image.open();
                      else onPreview(item);
                    }}
                  >
                    {fileName}
                  </button>
                ) : (
                  <span
                    className={cn("min-w-0 flex-1 truncate text-sm", isError && "text-destructive")}
                    title={isError ? (error ?? fileName) : fileName}
                  >
                    {fileName}
                  </span>
                )}
                <button
                  type="button"
                  className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  onClick={() => onRemove(file.id)}
                  aria-label={`Remove ${fileName}`}
                >
                  <X className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ThreadComposerAttachmentTools({
  projectId,
  disabled,
  attachTaskDisabled = false,
  openedTask,
  hotkeyTargetRef,
  onSelectTask,
  onSelectPullRequest,
  getTaskHref,
}: {
  projectId?: Id<"projects">;
  disabled: boolean;
  attachTaskDisabled?: boolean;
  /** Offered as "Attach opened task"; null when absent or already attached. */
  openedTask: ThreadComposerAttachedTask | null;
  hotkeyTargetRef: RefObject<HTMLDivElement | null>;
  onSelectTask: (task: ThreadComposerAttachedTask) => void;
  /** Absent while the PR is locked or the profile's CLI predates PRs: the menu offers no picker. */
  onSelectPullRequest?: (pullRequest: AttachedPullRequest) => void;
  getTaskHref?: (task: Pick<TaskSelectorOption, "refId" | "isArchived">) => string;
}) {
  const { openFileDialog } = usePromptInputAttachments();
  const [isTaskSelectorOpen, setIsTaskSelectorOpen] = useState(false);
  const [isPullRequestSelectorOpen, setIsPullRequestSelectorOpen] = useState(false);
  const canAttachTask = !!projectId && !attachTaskDisabled;
  const canAttachPullRequest = !!projectId && !!onSelectPullRequest;

  const handleOpenTaskSelector = useCallback(() => {
    if (!canAttachTask) {
      return;
    }
    setIsTaskSelectorOpen(true);
  }, [canAttachTask]);

  const handleSelectTask = useCallback(
    (task: TaskSelectorOption) => {
      onSelectTask(toComposerAttachedTask(task));
    },
    [onSelectTask]
  );
  const organizationSlug = useRouteParams<{ organizationSlug: string }>()?.organizationSlug ?? "";
  // The task page, never a relative `?task=`: the current page may be a thread (OS-2326).
  const getSelectorTaskHref = useCallback(
    (task: TaskSelectorOption) => getTaskHref?.(task) ?? href(appRoute.task(organizationSlug, task.refId)),
    [getTaskHref, organizationSlug]
  );

  useHotkey(
    THREAD_ATTACH_FILES_SHORTCUT,
    (event) => {
      event.preventDefault();
      openFileDialog();
    },
    {
      target: hotkeyTargetRef,
      enabled: !disabled,
      ignoreInputs: false,
    }
  );

  return (
    <>
      <ThreadAttachmentMenu
        disabled={disabled}
        attachTaskDisabled={!canAttachTask}
        onAttachTask={handleOpenTaskSelector}
        onAttachOpenedTask={canAttachTask && openedTask ? () => onSelectTask(openedTask) : undefined}
        onAttachPullRequest={canAttachPullRequest ? () => setIsPullRequestSelectorOpen(true) : undefined}
      />
      {canAttachPullRequest && projectId && onSelectPullRequest ? (
        <PullRequestSelectorDialog
          projectId={projectId}
          open={isPullRequestSelectorOpen}
          onOpenChange={setIsPullRequestSelectorOpen}
          onSelect={onSelectPullRequest}
        />
      ) : null}
      <ThreadTaskSelectorDialog
        projectId={projectId}
        open={isTaskSelectorOpen}
        onOpenChange={setIsTaskSelectorOpen}
        onSelectTask={handleSelectTask}
        getTaskHref={getSelectorTaskHref}
      />
    </>
  );
}

/** `space`: a team Space's own folder, which runs on the machine, never on this computer. */
type WorkspaceKind = "local" | "worktree" | "space";
const WORKSPACE_KINDS: Record<WorkspaceKind, { label: string; name: string; icon: typeof Laptop }> = {
  local: { label: "Work locally", name: "Worktree: Work locally", icon: Laptop },
  worktree: { label: "Worktree", name: "Worktree: Worktree", icon: FolderGit2 },
  space: { label: "Folder", name: "Folder", icon: Folder },
};

// A folder of repos has no one repo to branch from (cli-multi-repo-projects.md#picking-a-repo).
const FOLDER_WORKTREE_TOOLTIP = "Pick a repo of this folder in the working directory menu to use a worktree.";
/** A Space's folder that holds repositories can't run a thread (`spaceWorktree`); an empty Space runs in it. */
function spaceFolderTooltip(machine: string, hasRepos: boolean) {
  return hasRepos ? `Pick a repository on ${machine} in the working directory menu to start a thread.` : `Runs in your space's folder on ${machine}.`;
}
const WORKTREE_UNAVAILABLE_TOOLTIP =
  "Worktree options are unavailable because no Git origin was detected for this directory. Add an origin remote, then reconnect the CLI.";

function ThreadComposerWorkspaceSummary({
  kind,
  branch: knownBranch,
  repoBranches,
  changesHref,
  tooltip,
}: NonNullable<ThreadComposerProps["readOnlyWorkspace"]> & { tooltip?: string }) {
  const branchLabel = threadBranchLabel({ branch: knownBranch, repoBranches });
  const branch = branchLabel?.branch;
  const { label, name, icon: EnvironmentIcon } = WORKSPACE_KINDS[kind];
  const chipClassName =
    // px-1 in the narrowest bar: a thread with per-repo PRs needs the room for its meters (UX OS-2523 round 2).
    "flex h-7 min-w-0 max-w-44 shrink items-center gap-1.5 rounded-[min(var(--radius-md),12px)] px-1 text-[0.8rem] leading-4 text-muted-foreground @sm/composer-bar:px-2";
  const summary = changesHref ? (
    <AppLink
      href={changesHref}
      className={cn(chipClassName, "cursor-pointer hover:bg-muted hover:text-foreground")}
      aria-label="Open worktree changes"
      title="Open this worktree's changes"
    >
      <EnvironmentIcon className="size-3.5 shrink-0 opacity-70" />
      <span className="hidden min-w-0 truncate @2xl/composer-bar:inline">{label}</span>
    </AppLink>
  ) : (
    <div
      className={cn(chipClassName, tooltip && "cursor-help")}
      role="img"
      aria-label={name}
      title={tooltip ? undefined : name}
      tabIndex={tooltip ? 0 : undefined}
    >
      <EnvironmentIcon className="size-3.5 shrink-0 opacity-70" />
      {/* Icon-only in a narrow composer bar, like the editable environment selector. */}
      <span className="hidden min-w-0 truncate @2xl/composer-bar:inline">{label}</span>
    </div>
  );

  return (
    <>
      {tooltip ? (
        <TooltipExt content={tooltip} delayDuration={500}>
          {summary}
        </TooltipExt>
      ) : summary}
      {branch ? (
        <button
          type="button"
          className={cn(chipClassName, "cursor-pointer hover:bg-muted hover:text-foreground")}
          title={`${kind === "worktree" ? "Worktree branch" : "Branch checked out locally"}: ${branch} · Click to copy`}
          aria-label={`Copy branch name ${branch}`}
          onClick={() => {
            navigator.clipboard.writeText(branch).then(
              () => toast.success("Branch name copied to clipboard"),
              () => toast.error("Failed to copy branch name"),
            );
          }}
        >
          <GitBranch className="size-3.5 shrink-0 opacity-70" />
          <MiddleTruncate text={branch} />
        </button>
      ) : branchLabel ? (
        <TooltipExt content={branchLabel.title} delayDuration={300}>
          <span className={cn(chipClassName, "shrink-0 cursor-default")} role="img" tabIndex={0} aria-label={`${branchLabel.text}: ${branchLabel.repoLines?.join(", ")}`}>
            <GitBranch className="size-3.5 shrink-0 opacity-70" />
            {/* The count alone in a narrow bar, as the environment pill drops its label. */}
            <span className="@md/composer-bar:hidden">{branchLabel.shortText}</span>
            <span className="hidden truncate @md/composer-bar:inline">{branchLabel.text}</span>
          </span>
        </TooltipExt>
      ) : null}
    </>
  );
}

function AttachmentsDisplay({
  projectId,
  attachedTask,
  isAttachedTaskRemovable,
  onOpenTask,
  onRemoveTask,
  attachedPullRequest,
  onRemovePullRequest,
  attachedIssue,
  onRemoveIssue,
  issueBlocked,
  attachedArtifacts,
  onRemoveArtifact,
  artifactsBlocked,
  annotationProfile,
  pendingAttachments,
  onAttachmentsChange,
  extraAttachmentPills,
}: {
  projectId?: Id<"projects">;
  attachedTask: ThreadComposerAttachedTask | null;
  isAttachedTaskRemovable: boolean;
  onOpenTask?: (task: ThreadComposerAttachedTask) => void;
  onRemoveTask: () => void;
  attachedPullRequest: AttachedPullRequest | null;
  /** Absent for a locked PR pill. */
  onRemovePullRequest?: () => void;
  attachedIssue: AttachedIssue | null;
  onRemoveIssue?: () => void;
  /** The selected profile's CLI is too old to read the issue line. */
  issueBlocked: boolean;
  attachedArtifacts: CliMessageArtifact[];
  onRemoveArtifact?: (artifactId: Id<"artifacts">) => void;
  /** The selected profile's CLI is too old to read the artifact lines. */
  /** Why the CLI can't take the artifact pills, or null when it can. */
  artifactsBlocked: string | null;
  annotationProfile?: { appVersion?: string };
  pendingAttachments: ThreadComposerPendingAttachment[];
  onAttachmentsChange?: (files: (FileUIPart & { id: string })[]) => void;
  extraAttachmentPills?: ReactNode;
}) {
  const { files, remove } = usePromptInputAttachments();
  const annotations = useComposerAnnotations(annotationProfile);
  const lastNotifiedFilesSignatureRef = useRef<string | null>(null);

  const filesSignature = useMemo(
    () =>
      files
        .map((file) => [file.id, file.filename ?? "", file.mediaType ?? "", typeof file.url === "string" ? file.url : ""].join(":"))
        .join("|"),
    [files]
  );

  useEffect(() => {
    if (!onAttachmentsChange) {
      return;
    }

    if (lastNotifiedFilesSignatureRef.current === filesSignature) {
      return;
    }

    lastNotifiedFilesSignatureRef.current = filesSignature;
    onAttachmentsChange?.(files);
  }, [files, filesSignature, onAttachmentsChange]);

  const displayItems = useMemo(() => {
    const pendingByFilePartId = new Map(
      pendingAttachments
        .filter((pending) => typeof pending.filePartId === "string")
        .map((pending) => [pending.filePartId as string, pending] as const)
    );
    const unmatchedPending = pendingAttachments.filter((pending) => !pending.filePartId);
    // Each name-matched row backs one pill at most.
    const claimed = new Set<string>();

    return files.map((file) => {
      const byId = pendingByFilePartId.get(file.id);
      if (byId) {
        return { file, pending: byId };
      }

      const pending = unmatchedPending.find(
        (candidate) =>
          !claimed.has(candidate.id) &&
          candidate.fileName === file.filename &&
          (!file.mediaType || candidate.contentType === file.mediaType)
      );
      if (pending) claimed.add(pending.id);
      return { file, pending };
    });
  }, [files, pendingAttachments]);
  const hasReferencePills = Boolean(attachedTask || attachedPullRequest || attachedIssue) || attachedArtifacts.length > 0;
  const maxVisibleFiles = hasReferencePills ? 1 : 2;
  const visibleItems = displayItems.length > maxVisibleFiles ? displayItems.slice(0, maxVisibleFiles) : displayItems;
  const groupedItems = displayItems.length > maxVisibleFiles ? displayItems.slice(maxVisibleFiles) : [];
  const previewAttachments = useMemo(
    () =>
      displayItems.map(({ file, pending }) => ({
        id: file.id,
        fileName: file.filename ?? "attachment",
        contentType: pending?.contentType ?? file.mediaType ?? "application/octet-stream",
        url: typeof file.url === "string" ? file.url : null,
        fileSize: pending?.fileSize,
      })),
    [displayItems]
  );
  const handlePreviewDownload = useCallback(async (attachment: (typeof previewAttachments)[number]) => {
    if (!attachment.url) {
      return;
    }

    const success = await downloadFile(attachment.url, attachment.fileName);
    if (!success) {
      toast.error(`Download failed: ${attachment.fileName}`);
    }
  }, []);
  const { tryOpenPreview, lightboxProps } = useAttachmentPreview({
    attachments: previewAttachments,
    onDownload: handlePreviewDownload,
  });
  const handlePreview = useCallback(
    (item: AttachmentDisplayItem) => {
      const attachment = previewAttachments.find((candidate) => candidate.id === item.file.id);
      if (attachment) {
        tryOpenPreview(attachment);
      }
    },
    [previewAttachments, tryOpenPreview]
  );

  if (!hasReferencePills && files.length === 0 && !extraAttachmentPills && !annotations.hasPills) return null;
  const imageFor = (item: AttachmentDisplayItem) => annotations.image(item.file, item.pending);

  return (
    <PromptInputHeader className="items-center gap-2 pt-3 pb-1">
      {extraAttachmentPills}
      {annotations.row}
      {attachedTask ? (
        <TooltipExt
          content={`${attachedTask.refId} ${attachedTask.name}`}
          delayDuration={500}
        >
          <Pill
            // Locked pills have no trailing remove action; pr-1 would leave the
            // task name flush against the rounded edge.
            className={cn("max-w-[280px]", !isAttachedTaskRemovable && "pr-2")}
            style={{ borderColor: attachedTask.taskType.color }}
          >
            {onOpenTask ? (
              <PillContent asChild>
                <button
                  type="button"
                  onClick={() => onOpenTask(attachedTask)}
                  className="cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  aria-label={`Open ${attachedTask.refId}`}
                >
                  <TaskRefWithType
                    refId={attachedTask.refId}
                    taskType={attachedTask.taskType}
                    refInteractive={false}
                    className="shrink-0 gap-1.5"
                    refClassName="shrink-0 font-medium text-foreground"
                    typeClassName="shrink-0"
                  />
                  <PillText className="text-muted-foreground">{attachedTask.name}</PillText>
                </button>
              </PillContent>
            ) : (
              <PillContent>
                <TaskRefWithType
                  refId={attachedTask.refId}
                  taskType={attachedTask.taskType}
                  refInteractive={false}
                  className="shrink-0 gap-1.5"
                  refClassName="shrink-0 font-medium text-foreground"
                  typeClassName="shrink-0"
                />
                <PillText className="text-muted-foreground">{attachedTask.name}</PillText>
              </PillContent>
            )}
            {isAttachedTaskRemovable ? <PillAction onClick={onRemoveTask} aria-label={`Remove ${attachedTask.refId}`} /> : null}
          </Pill>
        </TooltipExt>
      ) : null}
      {attachedPullRequest ? (
        <AttachedPullRequestPill pullRequest={attachedPullRequest} projectId={projectId} onRemove={onRemovePullRequest} />
      ) : null}
      {attachedIssue ? <AttachedIssuePill issue={attachedIssue} projectId={projectId} onRemove={onRemoveIssue} /> : null}
      {attachedArtifacts.map((artifact) => (
        <ThreadArtifactPill key={artifact.artifactId} artifact={artifact} onRemove={onRemoveArtifact ? () => onRemoveArtifact(artifact.artifactId) : undefined} />
      ))}
      <SendBlockedWarning
        reasons={[
          issueBlocked ? `Update the Convoy CLI to ${ATTACHED_ISSUE_MIN_CLI_VERSION} to send an issue.` : null,
          artifactsBlocked,
          annotations.block,
        ]}
      />
      {hasReferencePills && displayItems.length > 0 ? (
        <div className="mx-2 flex h-7 items-center">
          <div aria-hidden="true" className="bg-border h-5 w-px" />
        </div>
      ) : null}
      {visibleItems.map((item) => (
        <AttachmentPill key={item.file.id} item={item} image={imageFor(item)} onPreview={handlePreview} onRemove={remove} />
      ))}
      {groupedItems.length > 0 ? (
        <MoreAttachmentsPill items={groupedItems} imageFor={imageFor} onPreview={handlePreview} onRemove={remove} />
      ) : null}
      <AttachmentLightbox {...lightboxProps} />
    </PromptInputHeader>
  );
}

function ThreadComposerSubmitControl({
  annotationProfile,
  isSubmitting,
  submitDisabled,
  hasBlockingAttachmentState,
  hasAttachedTask,
  hasExtraQueuedContent,
  showStopWhenIdleInput,
  stopDisabled,
  onStop,
}: ThreadComposerSubmitControlProps) {
  const { attachments, textInput } = usePromptInputController();
  const annotations = useComposerAnnotations(annotationProfile);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const hasQueuedContent = textInput.value.trim().length > 0 || attachments.files.length > 0 || hasAttachedTask || hasExtraQueuedContent || annotations.hasPills;
  const showStopAction = !isSubmitting && !!onStop && showStopWhenIdleInput && !hasQueuedContent;
  const canStop = showStopAction && !stopDisabled;

  const stop = useCallback(() => {
    if (!onStop) return;
    void Promise.resolve(onStop()).catch((error: unknown) => {
      console.error("[ThreadComposer] Stop handler failed", error);
    });
  }, [onStop]);

  // Escape anywhere in the composer stops the run while Stop is offered; menus
  // that consume Escape first (the suggestion list) mark it handled.
  useEffect(() => {
    const form = buttonRef.current?.closest("form");
    if (!canStop || !form) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      stop();
    };
    form.addEventListener("keydown", handleKeyDown);
    return () => form.removeEventListener("keydown", handleKeyDown);
  }, [canStop, stop]);

  return (
    <PromptInputSubmit
      ref={buttonRef}
      disabled={isSubmitting ? true : showStopAction ? stopDisabled : submitDisabled || hasBlockingAttachmentState || annotations.block !== null || !hasQueuedContent}
      status={isSubmitting ? "submitted" : showStopAction ? "streaming" : undefined}
      onStop={showStopAction ? stop : undefined}
    />
  );
}

/**
 * Resolves a dropped task's label, then hands it back once. Mounted only while
 * a drop is pending: the subscription (and its Convex provider requirement)
 * must not exist just because a composer rendered.
 */
function DroppedTaskResolver({
  taskId,
  onResolved,
}: {
  taskId: Id<"tasks">;
  onResolved: (task: ThreadComposerAttachedTask) => void;
}) {
  const summaries = useQuery(api.tasks.core.getSummariesByIds, { taskIds: [taskId] });
  const resolved = summaries?.find((task) => task._id === taskId);

  useEffect(() => {
    if (resolved) {
      onResolved(resolved);
    }
  }, [onResolved, resolved]);

  return null;
}

type ThreadComposerContentProps = ThreadComposerProps & {
  attachedPullRequest: AttachedPullRequest | null;
  setAttachedPullRequest: (pullRequest: AttachedPullRequest | null) => void;
  attachedIssue: AttachedIssue | null;
  setAttachedIssue: (issue: AttachedIssue | null) => void;
  attachedArtifacts: CliMessageArtifact[];
  setAttachedArtifacts: Dispatch<SetStateAction<CliMessageArtifact[]>>;
};

function ThreadComposerContent({
  projectId,
  organizationId,
  runtimeSlashCommands: advertisedRuntimeSlashCommands,
  onSubmit,
  textareaPlaceholder = THREAD_COMPOSER_PLACEHOLDER,
  selectorsProps,
  draftScopeKey = "default",
  initialInput = "",
  initialAttachments,
  seedKey,
  initialAttachedTask = null,
  openedTask = null,
  isAttachedTaskRemovable = true,
  isAttachedPullRequestRemovable = true,
  attachedPullRequest,
  setAttachedPullRequest,
  isAttachedIssueRemovable = true,
  isAttachedArtifactsRemovable = true,
  attachedIssue,
  setAttachedIssue,
  attachedArtifacts,
  setAttachedArtifacts,
  onOpenAttachedTask,
  getTaskHref,
  onAttachedTaskChange,
  onTaskDrop,
  onInputChange,
  onComposerContentChange,
  onAttachmentsChange,
  pendingAttachments = [],
  onStop,
  showStopWhenIdleInput = false,
  isSubmitting = false,
  stopDisabled = false,
  focusRequestKey,
  autoFocus = false,
  textareaDisabled = false,
  submitDisabled = false,
  contextWindowUsage = null,
  showContextWindowMeter = false,
  costThreadId = null,
  costTaskId = null,
  threadTaskId = null,
  usageLimits = [],
  goal,
  onClearGoal,
  onCompact,
  containerClassName,
  contentClassName,
  textareaClassName,
  initialComposerContent,
  controllerRef,
  hideAttachmentTools = false,
  hideSubmit = false,
  hideContextBar = false,
  onComposerDocumentChange,
  extraSelectorTools,
  extraSubmitActions,
  workflowSelector,
  workspaceSelector,
  inputReplacement,
  extraAttachmentPills,
  readOnlyAgent,
  readOnlyWorkspace,
  pullRequests,
  onOpenPullRequest,
  planProgress,
  collapsible = false,
  onOpenChange,
}: ThreadComposerContentProps) {
  const runtimeSlashCommands = useMemo(
    () => getComposerRuntimeCommands(selectorsProps.cliType, advertisedRuntimeSlashCommands),
    [selectorsProps.cliType, advertisedRuntimeSlashCommands],
  );
  const hotkeyTargetRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const mentionApiRef = useRef<PromptInputMentionApi | null>(null);
  const [attachedTask, setAttachedTask] = useState<ThreadComposerAttachedTask | null>(initialAttachedTask);
  const composerDocumentRef = useRef<ThreadComposerDocument>(createEmptyThreadComposerDocument());
  const handleComposerDocumentChange = useCallback(
    (document: ThreadComposerDocument) => {
      composerDocumentRef.current = document;
      onComposerDocumentChange?.(document);
    },
    [onComposerDocumentChange]
  );
  const [hasText, setHasText] = useState(() => initialInput.trim() !== "");
  // Keeps a message while the selected computer is set up, then sends it, unless it was edited meanwhile.
  const managedSendRef: ManagedSend["ref"] = useRef(null);
  const inputRef = useRef(initialInput);
  const handleInputChange = useCallback(
    (value: string) => {
      setHasText(value.trim() !== "");
      if (value !== inputRef.current) managedSendRef.current?.drop();
      inputRef.current = value;
      onInputChange?.(value);
    },
    [onInputChange]
  );
  const { open, focusHandlers } = useCollapsibleComposer({
    enabled: collapsible,
    // `initialInput` too: a host's seed (a PR card's Fix) lands without an editor change.
    // Dropped artifacts too: a drop lands without focus, and the pills live in the tray.
    hasDraft: hasText || initialInput.trim() !== "" || pendingAttachments.length > 0 || attachedArtifacts.length > 0,
    onOpenChange,
  });
  const controlsDisabled = isSubmitting || selectorsProps.disabled === true;
  const attachmentActionsDisabled = textareaDisabled || isSubmitting || selectorsProps.disabled === true;

  // A drag carries only ids, so the pill's label is resolved for the host
  // rather than pushed onto every one of them. Resolution lives in a child
  // mounted by the drop: composers without a Convex provider (the automation
  // prompt field) must not subscribe just by rendering.
  const [droppedTaskId, setDroppedTaskId] = useState<Id<"tasks"> | null>(null);
  const handleDroppedTaskResolved = useCallback(
    (task: ThreadComposerAttachedTask) => {
      // Cleared as it is applied, so dropping the same task again after
      // removing the pill re-attaches it instead of being a no-op.
      setDroppedTaskId(null);
      setAttachedTask(task);
      onAttachedTaskChange?.(task);
    },
    [onAttachedTaskChange, setAttachedTask]
  );

  const attached = useMemo<ComposerAttached>(
    () => ({ task: attachedTask, pullRequest: attachedPullRequest, issue: attachedIssue, artifacts: attachedArtifacts }),
    [attachedArtifacts, attachedIssue, attachedPullRequest, attachedTask]
  );
  const addAttached = useCallback<ThreadComposerControllerApi["addAttached"]>(
    ({ task, pullRequest, issue, artifacts = [] }) => {
      if (task) handleDroppedTaskResolved(task);
      if (pullRequest) setAttachedPullRequest(pullRequest);
      if (issue) setAttachedIssue(issue);
      setAttachedArtifacts((current) => [
        ...current,
        ...artifacts.filter((artifact) => !current.some((item) => item.artifactId === artifact.artifactId)),
      ]);
    },
    [handleDroppedTaskResolved, setAttachedArtifacts, setAttachedIssue, setAttachedPullRequest]
  );

  const attachArtifact = useCallback(
    (dropped: { artifactId: string; name: string }) => {
      if (attachedArtifacts.some((attached) => attached.artifactId === dropped.artifactId)) return true;
      if (attachedArtifacts.length >= MAX_MESSAGE_ARTIFACTS) {
        toast.error(`A message can reference up to ${MAX_MESSAGE_ARTIFACTS} artifacts`);
        return false;
      }
      setAttachedArtifacts([...attachedArtifacts, { artifactId: dropped.artifactId as Id<"artifacts">, name: dropped.name }]);
      return true;
    },
    [attachedArtifacts, setAttachedArtifacts]
  );
  // Dropping and picking from `@` attach artifacts under the same conditions.
  const acceptsFiles = !hideAttachmentTools && !attachmentActionsDisabled;
  const acceptsArtifacts = acceptsFiles && isAttachedArtifactsRemovable;
  const removeArtifact = useCallback(
    (artifactId: Id<"artifacts">) => setAttachedArtifacts(attachedArtifacts.filter((artifact) => artifact.artifactId !== artifactId)),
    [attachedArtifacts, setAttachedArtifacts]
  );

  const handleTaskDrop = useCallback(
    (task: { id: string; refId: string }) => {
      setDroppedTaskId(task.id as Id<"tasks">);
      onTaskDrop?.(task);
    },
    [onTaskDrop]
  );

  // Single composer layout on every surface (OS-1377): the context bar above the input owns the
  // working directory, workspace/base-ref, agent and right-aligned meters; the footer toolbar owns
  // the labeled CLI/model and mode selectors. Only content availability varies, never placement.
  const onBaseRefChange = selectorsProps.onBaseRefChange;
  const baseRefProfile = onBaseRefChange ? selectorsProps.profiles.find((profile) => profile._id === selectorsProps.profileId) : undefined;
  const showWorkspaceSelectors = Boolean(
    baseRefProfile?.paths.some((path) => path.id === selectorsProps.pathId && isWorktreeParent(baseRefProfile.paths, path) && path.gitRemoteUrl)
  );
  // A stored id with no active agents left (last agent deleted) must stay clearable.
  const showTopBarAgentSelector =
    Boolean(selectorsProps.onProjectAgentChange) &&
    ((selectorsProps.projectAgents?.length ?? 0) > 0 || selectorsProps.projectAgentId !== undefined);
  const selectedProfile = selectorsProps.profiles.find((profile) => profile._id === selectorsProps.profileId);
  const selectedPath = selectedProfile?.paths.find((path) => path.id === selectorsProps.pathId);
  // An older CLI drops the issue line, so an issue-only message would reach the agent empty.
  const issueBlocked = attachedIssue !== null && selectedProfile !== undefined && !supportsAttachedIssue(selectedProfile.appVersion);
  // An offline CLI reports no version, so it gets "connect" rather than "update".
  const artifactsBlocked =
    attachedArtifacts.length === 0 || selectedProfile === undefined || supportsMessageArtifacts(selectedProfile.appVersion)
      ? null
      : selectedProfile.appVersion
        ? `Update the Convoy CLI to ${MESSAGE_ARTIFACTS_MIN_CLI_VERSION} to send artifacts.`
        : `Connect a Convoy CLI ${MESSAGE_ARTIFACTS_MIN_CLI_VERSION} or later to send artifacts${isAttachedArtifactsRemovable ? ", or remove them to send now" : ""}.`;
  const space = selectedProfile?.environment?.scope === "team";
  const workspaceSummary = readOnlyWorkspace ?? (selectedPath ? {
    kind: selectedPath.kind === "worktree" ? "worktree" as const : space ? "space" as const : "local" as const,
    branch: selectedPath.kind === "worktree" ? selectedPath.branch : undefined,
  } : undefined);
  const showWorkspaceSummary = !showWorkspaceSelectors && !workspaceSelector && Boolean(workspaceSummary);
  const workspaceSummaryTooltip = !onBaseRefChange || selectedPath?.kind === "worktree"
    ? undefined
    : space && selectedProfile ? spaceFolderTooltip(selectedProfile.environment?.name ?? selectedProfile.name, folderRepos(selectedProfile.paths, selectedPath?.id).length > 0)
    : selectedProfile && folderRepos(selectedProfile.paths, selectedPath?.id).length > 0
      ? FOLDER_WORKTREE_TOOLTIP
      : !selectedPath?.gitRemoteUrl ? WORKTREE_UNAVAILABLE_TOOLTIP : undefined;
  const showReadOnlyAgent = Boolean(readOnlyAgent);
  const showTopBarWorkingDirectory = !selectorsProps.hideWorkingDirectory;
  const showMeters =
    showContextWindowMeter || Boolean(contextWindowUsage) || Boolean(costThreadId) || Boolean(costTaskId) || usageLimits.length > 0;
  const showTopBar =
    showTopBarWorkingDirectory ||
    showWorkspaceSelectors ||
    showWorkspaceSummary ||
    Boolean(workspaceSelector) ||
    Boolean(pullRequests?.length) ||
    showTopBarAgentSelector ||
    showReadOnlyAgent ||
    Boolean(workflowSelector) ||
    showMeters;
  // @-file mentions search the selected working directory via the connected
  // CLI (OS-1144); disabled without a resolved profile + path.
  const fileMentionContext = useMemo<FileMentionContext | null>(() => {
    if (!selectedProfile || !selectedPath) {
      return null;
    }
    return {
      profileId: selectedProfile._id,
      pathId: selectedPath.id,
      isProfileOnline: selectedProfile.isOnline,
    };
  }, [selectedProfile, selectedPath]);
  const selectedAvailableClis = selectedProfile?.availableClis;
  const modelMentions = useMemo(() => getModelMentions(selectedAvailableClis), [selectedAvailableClis]);

  useHotkey(
    PLAN_MODE_TOGGLE_SHORTCUT,
    (event) => {
      if (controlsDisabled) return;
      const nextMode = getPlanModeToggleTarget(selectorsProps.cliType, selectorsProps.mode);
      if (!nextMode) return;
      event.preventDefault();
      selectorsProps.onModeChange(nextMode);
    },
    {
      target: hotkeyTargetRef,
      enabled: !controlsDisabled,
      ignoreInputs: false,
    }
  );
  // Mod+Shift+comma / period step the effort pill (docs/specs/cli-thread-effort-selection.md#ui).
  const onCliEffortChange = controlsDisabled || selectorsProps.hideRuntimeSelector ? undefined : selectorsProps.onCliEffortChange;
  // What `@@` offers: the controls below, under the same conditions (docs/specs/cli-composer-file-mentions.md#thread-settings-os-3446).
  const { cliType, cliModel, cliEffort, onProjectAgentChange, onCliTypeChange, onCliModelChange, onModeChange } = selectorsProps;
  const runtimeSelection = { cliType, cliModel, availableClis: selectedAvailableClis };
  const runtimeLocked = selectorsProps.lockAgentContext || !onCliTypeChange;
  const threadSettings: ThreadSettingControls | null = controlsDisabled ? null : {
    agent: showTopBarAgentSelector && onProjectAgentChange && !selectorsProps.projectAgentLocked && !hideContextBar
      ? { agents: selectorsProps.projectAgents ?? [], value: selectorsProps.projectAgentId, onChange: onProjectAgentChange }
      : null,
    workflow: workflowSelector && !workflowSelector.disabled && !hideContextBar ? workflowSelector : null,
    model: onCliModelChange && !selectorsProps.hideRuntimeSelector
      ? { ...runtimeSelection, onCliModelChange, onCliTypeChange: runtimeLocked ? undefined : onCliTypeChange }
      : null,
    mode: getCliModes(cliType).length > 0 ? { cliType, value: selectorsProps.mode, onChange: onModeChange } : null,
    effort: onCliEffortChange && (runtimeLocked || offersCli(selectedAvailableClis, cliType)) && getCliEffortOptions(cliType, runtimeSelection).length > 0
      ? { ...runtimeSelection, value: cliEffort, onChange: onCliEffortChange }
      : null,
  };
  const handleEffortStepKeyDown = (event: ReactKeyboardEvent) => {
    const step = getEffortStepFromEvent(event);
    if (!step || !onCliEffortChange) return;
    event.preventDefault();
    const next = getSteppedCliEffort({ ...selectorsProps, availableClis: selectedAvailableClis }, step);
    if (next) onCliEffortChange(next);
  };
  const hasBlockingAttachmentState = pendingAttachments.some(
    (attachment) => attachment.status === "uploading" || attachment.status === "error"
  );
  // Sending disables the editor, which drops its focus; hand it back if nothing
  // else took it meanwhile. Spec: docs/specs/cli-thread-drafts.md.
  const refocusAfterSendRef = useRef(false);
  useEffect(() => {
    if (isSubmitting || !refocusAfterSendRef.current) {
      return;
    }
    refocusAfterSendRef.current = false;
    if (document.activeElement === null || document.activeElement === document.body) {
      mentionApiRef.current?.focus();
    }
  }, [isSubmitting]);
  const handleSubmit = async (message: { text: string; files: FileUIPart[] }) => {
    // Throwing keeps the message in the composer.
    if (managedSendRef.current?.hold()) throw new Error("Waiting for the computer to be set up");
    refocusAfterSendRef.current = containerRef.current?.contains(document.activeElement) ?? false;
    // Runtime command = whole message is "/name args" with a known agent
    // command and nothing attached; it is forwarded to the runtime raw.
    // An attached issue or artifact rides the message envelope, which a raw command skips.
    const runtimeCommand =
      message.files.length === 0 && !attachedIssue && attachedArtifacts.length === 0 && isRuntimeCommandMessage(message.text, runtimeSlashCommands ?? []);
    await onSubmit({
      text: message.text,
      composerDocument: composerDocumentRef.current,
      files: message.files,
      taskId: attachedTask?._id,
      attachedTask,
      ...(attachedPullRequest ? { pullRequestUrl: attachedPullRequestUrl(attachedPullRequest) } : {}),
      ...(attachedIssue ? { issueUrl: attachedIssueUrl(attachedIssue) } : {}),
      ...(attachedArtifacts.length > 0 ? { artifactIds: attachedArtifacts.map((artifact) => artifact.artifactId) } : {}),
      ...(runtimeCommand ? { runtimeCommand } : {}),
    });
    composerDocumentRef.current = createEmptyThreadComposerDocument();
    if (isAttachedTaskRemovable) setAttachedTask(null);
    if (isAttachedPullRequestRemovable) setAttachedPullRequest(null);
    if (isAttachedIssueRemovable) setAttachedIssue(null);
    if (isAttachedArtifactsRemovable) setAttachedArtifacts([]);
    onAttachedTaskChange?.(null);
  };

  const handleAutoSubmit = useCallback(() => {
    const submitButton = containerRef.current?.querySelector('button[type="submit"]');
    if (!(submitButton instanceof HTMLButtonElement) || submitButton.disabled) {
      return;
    }

    submitButton.form?.requestSubmit(submitButton);
  }, []);

  // Only steal focus when the key actually changes (an explicit focus request),
  // never on the initial mount. The composer mounts (hidden) whenever the task
  // sidebar opens; focusing on mount would yank focus out of whatever the user
  // was editing — e.g. the inline task-name input in the table.
  const lastFocusRequestKey = useRef(focusRequestKey);
  useEffect(() => {
    if (focusRequestKey === undefined) {
      return;
    }
    if (focusRequestKey === lastFocusRequestKey.current) {
      return;
    }
    lastFocusRequestKey.current = focusRequestKey;

    const input = containerRef.current?.querySelector('textarea[name="message"], [data-thread-composer-editor="true"]');
    if (!(input instanceof HTMLTextAreaElement) && !(input instanceof HTMLElement)) {
      return;
    }

    input.focus();
    if (input instanceof HTMLTextAreaElement) {
      const length = input.value.length;
      input.setSelectionRange(length, length);
    }
  }, [focusRequestKey]);

  // Changing any of these after Send drops a held message; an upload finishing changes none.
  const managedSendScope = JSON.stringify([
    draftScopeKey, seedKey, attachedTask?._id, attachedPullRequest, attachedIssue,
    attachedArtifacts.map((artifact) => artifact.artifactId), pendingAttachments.map((attachment) => attachment.filePartId ?? attachment.id),
  ]);
  const topBar = showTopBar && !hideContextBar ? (
    <>
      {showTopBarWorkingDirectory && (
        <WorkingDirectorySelector
          profiles={selectorsProps.profiles}
          profileId={selectorsProps.profileId}
          pathId={selectorsProps.pathId}
          onChange={selectorsProps.onPathChange ?? (() => {})}
          onSetUp={selectorsProps.onSetUp}
          disabled={controlsDisabled || selectorsProps.lockAgentContext === true}
          projectId={projectId}
          managedSend={{ ref: managedSendRef, send: hasBlockingAttachmentState ? undefined : handleAutoSubmit, scope: managedSendScope }}
        />
      )}
      {showWorkspaceSelectors && baseRefProfile && onBaseRefChange && (
        <WorkspaceSelectors
          profileId={selectorsProps.profileId}
          pathId={selectorsProps.pathId}
          paths={baseRefProfile.paths}
          isProfileOnline={baseRefProfile.isOnline}
          value={selectorsProps.baseRef}
          onChange={onBaseRefChange}
          disabled={controlsDisabled}
          worktreeOnly={baseRefProfile.environment?.scope === "team"}
        />
      )}
      {showWorkspaceSummary && workspaceSummary ? (
        <ThreadComposerWorkspaceSummary {...workspaceSummary} tooltip={workspaceSummaryTooltip} />
      ) : null}
      {workspaceSelector}
      {pullRequests && pullRequests.length > 1 ? (
        // One badge and +N below 2xl, so the meters keep their room (UX OS-2523 round 2).
        <>
          <span className="contents @2xl/composer-bar:hidden">
            <ThreadPrBadges pullRequests={pullRequests} onOpen={onOpenPullRequest} max={1} className="h-7 px-1 @sm/composer-bar:px-2" refClassName="hidden @sm/composer-bar:inline" />
          </span>
          <span className="hidden @2xl/composer-bar:contents">
            <ThreadPrBadges pullRequests={pullRequests} onOpen={onOpenPullRequest} className="h-7 px-2" />
          </span>
        </>
      ) : pullRequests ? (
        <ThreadPrBadges pullRequests={pullRequests} onOpen={onOpenPullRequest} className="h-7 px-2" />
      ) : null}
      <ThreadPlanProgress plan={planProgress ?? null} />
      {showTopBarAgentSelector && selectorsProps.onProjectAgentChange ? (
        <ThreadAgentSelector
          projectId={projectId}
          agents={selectorsProps.projectAgents ?? []}
          value={selectorsProps.projectAgentId}
          onChange={selectorsProps.onProjectAgentChange}
          disabled={controlsDisabled}
          locked={selectorsProps.projectAgentLocked}
        />
      ) : null}
      {showReadOnlyAgent && readOnlyAgent ? (
        <ThreadAgentChip
          agent={readOnlyAgent}
          className="max-w-40 px-2"
        />
      ) : null}
      {workflowSelector ? <WorkflowSelector {...workflowSelector} /> : null}
      {showMeters ? (
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <UsageLimitPills usageLimits={usageLimits} />
          {costTaskId || costThreadId ? (
            <CostIndicator taskId={costTaskId ?? undefined} threadId={costThreadId ?? undefined} />
          ) : null}
          {showContextWindowMeter || contextWindowUsage ? (
            <ContextWindowMeter
              usage={contextWindowUsage}
              onCompact={onCompact && isRuntimeCommandMessage("/compact", runtimeSlashCommands ?? []) ? onCompact : undefined}
            />
          ) : null}
        </div>
      ) : null}
    </>
  ) : null;
  const attachments = (
    <AttachmentsDisplay
      projectId={projectId}
      attachedPullRequest={attachedPullRequest}
      onRemovePullRequest={isAttachedPullRequestRemovable ? () => setAttachedPullRequest(null) : undefined}
      attachedIssue={attachedIssue}
      onRemoveIssue={isAttachedIssueRemovable ? () => setAttachedIssue(null) : undefined}
      issueBlocked={issueBlocked}
      attachedArtifacts={attachedArtifacts}
      onRemoveArtifact={isAttachedArtifactsRemovable ? removeArtifact : undefined}
      artifactsBlocked={artifactsBlocked}
      annotationProfile={selectedProfile}
      attachedTask={attachedTask}
      isAttachedTaskRemovable={isAttachedTaskRemovable}
      onOpenTask={onOpenAttachedTask}
      onRemoveTask={() => {
        setAttachedTask(null);
        onAttachedTaskChange?.(null);
      }}
      pendingAttachments={pendingAttachments}
      onAttachmentsChange={onAttachmentsChange}
      extraAttachmentPills={extraAttachmentPills}
    />
  );

  return (
    <div
      ref={(node) => {
        containerRef.current = node;
        hotkeyTargetRef.current = node;
      }}
      {...focusHandlers}
      onKeyDown={handleEffortStepKeyDown}
      className={cn(
        "shrink-0",
        // Conversations render full-screen on mobile (the global nav bar hides
        // there), so the composer only needs safe-area clearance. A host's
        // padding replaces this whole default: `p-0` can't cancel `max-md:pb-*`.
        containerClassName ?? "px-4 pb-5 max-md:pb-[max(1.25rem,env(safe-area-inset-bottom))]"
      )}
    >
      <div className={cn("mx-auto max-w-3xl", contentClassName)}>
        <PromptInputProvider key={draftScopeKey} initialInput={initialInput} initialFiles={initialAttachments}>
          {controllerRef ? <ThreadComposerControllerBridge controllerRef={controllerRef} mentionApiRef={mentionApiRef} attached={attached} addAttached={addAttached} /> : null}
          {/* Not where the composer is stored for a later run, which has no submit. */}
          {topBar && showTopBarWorkingDirectory && !hideSubmit && !controlsDisabled && !selectorsProps.lockAgentContext && selectorsProps.onPathChange ? (
            <OverloadWarning
              projectId={projectId}
              profiles={selectorsProps.profiles}
              profileId={selectorsProps.profileId}
              pathId={selectorsProps.pathId}
              cliType={selectorsProps.cliType}
              onChange={(profileId, pathId) => {
                selectorsProps.onPathChange?.(profileId, pathId);
                // The warning and its button are gone then.
                mentionApiRef.current?.focus();
              }}
            />
          ) : null}
          {topBar && showWorkspaceSelectors ? (
            <DeletedBaseNotice profileId={selectorsProps.profileId} pathId={selectorsProps.pathId} value={selectorsProps.baseRef} />
          ) : null}
          <div className={cn("flex flex-col", collapsible && "relative")}>
            {collapsible ? (
              <ComposerTray open={open} className="rounded-t-xl">
                {topBar ? <div className={cn(TOP_BAR_CLASS, "rounded-t-xl border border-b-0 border-border/50 bg-muted px-2 pt-1 pb-4")}>{topBar}</div> : null}
                {/* A rounded top over the bar's bottom, the pills, and the 12px that covers the input's corners (ComposerTray). Focusing never pushes the typed text down. */}
                <div className="relative -mt-3 min-h-3 rounded-t-xl border-x border-t border-border/50 bg-thread-composer-input pb-3 first:mt-0">{attachments}</div>
              </ComposerTray>
            ) : topBar ? (
              // Overlapped by the box's full radius, so the side borders meet.
              <div className={cn(TOP_BAR_CLASS, TOP_RIM_CLASS, "-mb-3 rounded-t-xl border border-b-0 border-border/50 bg-muted/50 px-2 pt-1 pb-4")}>{topBar}</div>
            ) : null}
            <ThreadComposerTaskDropZone
              projectId={projectId ?? null}
              taskDropDisabled={!isAttachedTaskRemovable}
              onDropTask={handleTaskDrop}
              onDropArtifact={acceptsArtifacts ? attachArtifact : undefined}
            >
              {droppedTaskId ? (
                <DroppedTaskResolver taskId={droppedTaskId} onResolved={handleDroppedTaskResolved} />
              ) : null}
              <PromptInput
                nameFile={dedupeAttachmentFileName}
                maxFiles={MAX_MESSAGE_ATTACHMENTS}
                maxFileSize={MAX_ATTACHMENT_SIZE}
                onError={({ message }) => toast.error(message)}
                as={hideSubmit ? "div" : "form"}
                className={cn(
                  "[&>[data-slot=input-group]]:bg-thread-composer-input",
                  "[&>[data-slot=input-group]]:edge-quiet",
                  // Focus keeps the tray's border color, so the side borders meet without a seam.
                  collapsible && "[&>[data-slot=input-group]]:has-[[data-slot=input-group-control]:focus-visible]:border-border/50"
                )}
                onSubmit={handleSubmit}
                multiple
              >
                {collapsible ? null : attachments}
                {inputReplacement ?? (
                  <ThreadComposerTiptapInput
                    pendingAttachments={pendingAttachments}
                    projectId={projectId}
                    organizationId={organizationId}
                    runtimeSlashCommands={runtimeSlashCommands}
                    fileMention={fileMentionContext}
                    modelMentions={modelMentions}
                    threadSettings={threadSettings}
                    artifactTaskIds={[attachedTask?._id, threadTaskId ?? undefined]}
                    acceptsFiles={acceptsFiles}
                    onSelectArtifact={acceptsArtifacts ? attachArtifact : undefined}
                    attachedArtifactIds={attachedArtifacts.map((artifact) => artifact.artifactId)}
                    mentionApiRef={mentionApiRef}
                    textareaPlaceholder={textareaPlaceholder}
                    textareaDisabled={textareaDisabled}
                    autoFocus={autoFocus}
                    isSubmitting={isSubmitting}
                    textareaClassName={
                      collapsible
                        ? cn(
                            textareaClassName,
                            // The scroll fade shrinks to the tighter padding, so a resting line isn't faded.
                            "min-h-[72px] px-3 py-2.5 [mask-image:linear-gradient(to_bottom,transparent,black_10px,black_calc(100%-10px),transparent)]"
                          )
                        : textareaClassName
                    }
                    seedKey={seedKey}
                    initialInput={initialInput}
                    initialComposerContent={initialComposerContent}
                    onInputChange={handleInputChange}
                    onComposerContentChange={onComposerContentChange}
                    onComposerDocumentChange={handleComposerDocumentChange}
                    onAutoSubmit={hideSubmit ? undefined : handleAutoSubmit}
                  />
                )}
                {/* [contain:inline-size]: same as the top bar, so long model labels truncate
                    instead of widening the host past the viewport (OS-2144). */}
                <PromptInputFooter className="[contain:inline-size]">
                  <PromptInputTools className="min-w-0">
                    {!hideAttachmentTools && (
                      <ThreadComposerAttachmentTools
                        projectId={projectId}
                        disabled={attachmentActionsDisabled}
                        attachTaskDisabled={!isAttachedTaskRemovable}
                        openedTask={openedTask && openedTask._id !== attachedTask?._id ? openedTask : null}
                        hotkeyTargetRef={hotkeyTargetRef}
                        onSelectTask={(task) => {
                          setAttachedTask(task);
                          onAttachedTaskChange?.(task);
                        }}
                        onSelectPullRequest={
                          isAttachedPullRequestRemovable && supportsAttachedPullRequest(selectedProfile?.appVersion)
                            ? setAttachedPullRequest
                            : undefined
                        }
                        getTaskHref={getTaskHref}
                      />
                    )}
                    {extraSelectorTools}
                    <InsertVariableButton onInsert={() => mentionApiRef.current?.insertVariable()} />
                    <ThreadContextSelectors
                      {...selectorsProps}
                      disabled={controlsDisabled}
                    />
                    <GoalButton
                      goal={goal}
                      onClear={onClearGoal && isRuntimeCommandMessage("/goal clear", runtimeSlashCommands ?? []) ? onClearGoal : undefined}
                    />
                  </PromptInputTools>
                  <div className="flex shrink-0 items-center gap-2">
                    {extraSubmitActions}
                    {!hideSubmit && (
                      <ThreadComposerSubmitControl
                        annotationProfile={selectedProfile}
                        isSubmitting={isSubmitting}
                        submitDisabled={submitDisabled || issueBlocked || artifactsBlocked !== null}
                        hasBlockingAttachmentState={hasBlockingAttachmentState}
                        hasAttachedTask={attachedTask !== null || attachedPullRequest !== null || attachedIssue !== null || attachedArtifacts.length > 0}
                        hasExtraQueuedContent={extraAttachmentPills != null}
                        showStopWhenIdleInput={showStopWhenIdleInput}
                        stopDisabled={stopDisabled}
                        onStop={onStop}
                      />
                    )}
                  </div>
                </PromptInputFooter>
              </PromptInput>
            </ThreadComposerTaskDropZone>
          </div>
        </PromptInputProvider>
      </div>
    </div>
  );
}


/** Locked pills show the host's current names, so a renamed artifact's pill follows it (CR OS-3074 round 1 #4). */
function lockedArtifactNames(attached: CliMessageArtifact[], props: Pick<ThreadComposerProps, "initialAttachedArtifacts" | "isAttachedArtifactsRemovable">) {
  if (props.isAttachedArtifactsRemovable !== false || !props.initialAttachedArtifacts) return attached;
  const names = new Map(props.initialAttachedArtifacts.map((artifact) => [artifact.artifactId, artifact.name]));
  return attached.map((artifact) => ({ ...artifact, name: names.get(artifact.artifactId) ?? artifact.name }));
}

export function ThreadComposer(props: ThreadComposerProps) {
  const draftScopeKey = props.draftScopeKey ?? "default";
  const attachedTaskKey = props.initialAttachedTask?._id ?? "none";
  // The PR lives above the keyed content, so a task attachment's remount keeps it.
  // A new `initialAttachedPullRequest` from the host replaces it.
  const initialPullRequest = props.initialAttachedPullRequest ?? null;
  const [attachedPullRequest, setAttachedPullRequest] = useState(initialPullRequest);
  const [initialPullRequestRef, setInitialPullRequestRef] = useState(initialPullRequest?.ref);
  if (initialPullRequest?.ref !== initialPullRequestRef) {
    setInitialPullRequestRef(initialPullRequest?.ref);
    setAttachedPullRequest(initialPullRequest);
  }
  const initialIssue = props.initialAttachedIssue ?? null;
  const [attachedIssue, setAttachedIssue] = useState(initialIssue);
  const [initialIssueRef, setInitialIssueRef] = useState(initialIssue?.ref);
  if (initialIssue?.ref !== initialIssueRef) {
    setInitialIssueRef(initialIssue?.ref);
    setAttachedIssue(initialIssue);
  }
  // Artifacts live here too, so a task's remount keeps them; a new draft scope starts over.
  const [attachedArtifacts, setAttachedArtifacts] = useState(props.initialAttachedArtifacts ?? []);
  const [artifactsScopeKey, setArtifactsScopeKey] = useState(draftScopeKey);
  if (draftScopeKey !== artifactsScopeKey) {
    setArtifactsScopeKey(draftScopeKey);
    setAttachedArtifacts(props.initialAttachedArtifacts ?? []);
  }
  const { initialAttachedArtifacts, isAttachedArtifactsRemovable } = props;
  const shownArtifacts = useMemo(
    () => lockedArtifactNames(attachedArtifacts, { initialAttachedArtifacts, isAttachedArtifactsRemovable }),
    [attachedArtifacts, initialAttachedArtifacts, isAttachedArtifactsRemovable]
  );

  return (
    <ThreadComposerContent
      key={`${draftScopeKey}:${attachedTaskKey}`}
      {...props}
      draftScopeKey={draftScopeKey}
      attachedPullRequest={attachedPullRequest}
      setAttachedPullRequest={setAttachedPullRequest}
      attachedIssue={attachedIssue}
      setAttachedIssue={setAttachedIssue}
      attachedArtifacts={shownArtifacts}
      setAttachedArtifacts={setAttachedArtifacts}
    />
  );
}
