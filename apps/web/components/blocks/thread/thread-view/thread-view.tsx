"use client";

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";
import { useMutation, useQuery } from "convex/react";
import type { OpenPullRequest } from "@/components/blocks/integrations";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { MAX_MESSAGE_ARTIFACTS, type CliMessageAttachmentSummary } from "@/convex/lib/contracts/validators";
import type {
  CliRunDiffFile,
  CliRunDiffSummaryPreview,
} from "@/convex/lib/contracts/validators";
import { useAskUserQuestionResponses } from "@/lib/threads/hooks/use-ask-user-question-responses";
import { cliTypeSupportsSteering } from "@/lib/cli-runtime-ui/registry";
import { mergeUsageLimits, toContextWindowUsage, toUsageLimitUsage } from "@/lib/cli-stream-ui";
import { isPendingCompaction } from "@/lib/cli-stream-ui/runtime-notices";
import { appRoute, href, useNavigation, withProjectTaskAndArchive } from "@/lib/navigation";
import { getErrorMessage } from "@/lib/errors";
import {
  resolveChatDetailEffort,
  resolveChatDetailMode,
  resolveChatDetailModel,
} from "@/lib/threads/draft-flow";
import { useCliMessages, type UseCliMessagesResult } from "@/lib/threads/hooks/use-cli-messages";
import { useCliThread } from "@/lib/threads/hooks/use-cli-thread";
import { threadCanWrite, threadIsReadOnly } from "@/lib/threads/sharing";
import type { ThreadWorkspaceTaskTarget } from "@/lib/threads/hooks/use-open-thread-workspace-task";
import { threadChangesRepos } from "@/lib/threads/run-diff-repos";
import { useThreadMessageAttachmentUpload } from "@/lib/threads/hooks/use-thread-message-attachment-upload";
import { ImageAnnotationsProvider } from "@/components/blocks/thread/image-annotations";
import { buildHandleThreadComposerAttachmentsChange } from "@/lib/threads/message-attachments";
import { deriveUserMessageResponseMap, findLatestRowMessage, findLatestRowUserMessage, forkDividerAnchor, isQueueInStrip, splitQueueStrip } from "@/lib/threads/message-rows";
import { hasParkedExitPlanMode } from "@/lib/threads/plan-decision";
import { isParkedAskUserQuestion } from "@/lib/ai-tools/ask-user-question";
import { CLI_TYPE_MAP } from "@/lib/threads/types";
import { InteractionRequestCards } from "@/components/blocks/thread/interaction-request-cards";
import { automatedSender } from "@/components/blocks/thread/message-sent-by-badge";
import { WorkflowWaitCard } from "@/components/blocks/workflows/workflow-wait-card";
import type { ConversationHandle } from "@/components/ai-elements/conversation";
import { toPlanProgress } from "@/lib/threads/plan-progress";
import { MessageQueue, type QueuedStripMessage } from "@/components/blocks/thread/message-queue";
import {
  ThreadComposer,
  type ThreadComposerAttachedTask,
  type ThreadComposerControllerApi,
  type ThreadComposerSubmitMessage,
} from "@/components/blocks/thread/thread-composer";
import {
  buildThreadDraftKey,
  useThreadDraft,
} from "@/components/blocks/thread/thread-draft-provider";
import type { WorkingDirectorySelectorProfile } from "@/components/blocks/thread/working-directory-selector";
import { ThreadCliOfflineBanner } from "./thread-cli-offline-banner";
import { ThreadDestructiveConfirmDialog } from "./thread-destructive-confirm-dialog";
import { InlineForksProvider } from "../inline-forks";
import { cn } from "@/lib/utils";
import { ThreadTranscriptSkeleton } from "../workspace/thread-detail-skeleton";
import { Skeleton } from "@/components/ui/skeleton";
import { ThreadForkDivider, ThreadForkHistory } from "./thread-fork-history";
import { LoadingMessagesPlaceholder, ThreadMessageList } from "./thread-message-list";
import { useThreadDetailMessageActions } from "./use-thread-detail-message-actions";
import { measureTranscriptRows, useThreadDetailMessageVisibility } from "./use-thread-detail-message-visibility";
import { TranscriptReadCacheProvider } from "@/components/blocks/thread/transcript-read-cache-context";
import { useThreadProfileClis } from "./use-thread-profile-clis";
import { threadPullRequests } from "@/lib/threads/pull-request";

const ThreadViewComposer = memo(function ThreadViewComposer(
  props: ComponentProps<typeof ThreadComposer>
) {
  return <ThreadComposer {...props} />;
});

export type ThreadViewChat = NonNullable<
  ReturnType<typeof useCliThread>["thread"]
>;

export type ThreadViewSubmitHandler = (
  message: ThreadComposerSubmitMessage
) => Promise<void>;

export interface ThreadViewProps {
  chat: ThreadViewChat;
  /** Shared `useCliMessages(chat._id)` result — the host owns the subscription
   * so page-level features (run timeline, review comments) can reuse it. */
  cliMessages: UseCliMessagesResult;
  organizationSlug: string;
  projectAlias: string;
  organizationId?: Id<"organizations">;
  /** Task pill href builder; defaults to the project task URL. */
  taskLinkHref?: (task: ThreadWorkspaceTaskTarget) => string;
  /** Opens a task in a host surface; when omitted, task pills navigate. */
  onOpenTask?: (task: ThreadWorkspaceTaskTarget) => void;
  /** Opens an artifact in a host surface; when omitted, links navigate (OS-1569). */
  onOpenArtifact?: (artifactId: string) => void;
  /** Opens a task ref from a task tool part in the host's sidebar (OS-1686). */
  onOpenTaskRef?: (refId: string) => void;
  /** Opens a PR from a reply link or the composer's badge in the host's sidebar (OS-3398). */
  onOpenPullRequest?: OpenPullRequest;
  initialAttachedTask?: ThreadComposerAttachedTask | null;
  /** The task open in the host's sidebar, offered as "Attach opened task". */
  openedTask?: ThreadComposerAttachedTask | null;
  onAttachedTaskChange?: (taskRefId: string | null) => void;
  /** Wraps the send handler (e.g. to append run-review feedback). */
  wrapSubmit?: (submit: ThreadViewSubmitHandler) => ThreadViewSubmitHandler;
  /** A composer that is gone still has a send in flight; this one is locked until it settles. */
  isSendPending?: boolean;
  extraAttachmentPills?: ReactNode;
  /** Shared composer controller (e.g. for "mention in reply" from a host sidebar). */
  composerControllerRef?: RefObject<ThreadComposerControllerApi | null>;
  onOpenDiffFile?: (file: CliRunDiffFile, diffSummary: CliRunDiffSummaryPreview) => void;
  onRevertRun?: (diffSummary: CliRunDiffSummaryPreview) => void;
  onRevertFile?: (file: CliRunDiffFile, diffSummary: CliRunDiffSummaryPreview) => void;
  /**
   * Renders the transcript without any write affordance — a project teammate
   * viewing a shared thread (`chat.isOwner === false`, OS-1575). Drops the
   * composer, the queued strip, the interaction cards and every action
   * handler, and skips the three subscriptions only those surfaces read.
   * See `docs/specs/cli-thread-sharing.md`.
   */
  readOnly?: boolean;
  /** Opens a fork created as a tab beside this thread (OS-2224); absent disables "In a new tab". */
  onBranchedIntoTab?: (scope: { containerId: Id<"cliThreads">; threadId: Id<"cliThreads"> }) => void;
  /** Handoff from here → In a new thread (docs/specs/cli-thread-handoff.md); absent where the host can't seed the new-thread draft. */
  onHandoffToNewThread?: (messageId: Id<"cliMessages">) => void;
  /** Handoff from here → In a new tab; absent without a group that can take a tab. */
  onHandoffToNewTab?: (messageId: Id<"cliMessages">) => void;
  composerContainerClassName?: string;
  composerContentClassName?: string;
  /** Focus the composer once it is editable (a just-created thread, docs/specs/cli-thread-drafts.md). */
  autoFocusComposer?: boolean;
  /**
   * Renders an Inline fork: its own messages without the copied run, and its composer. "card" sits in the
   * parent's transcript with no scroller of its own; "panel" fills a sidebar. Spec: docs/specs/cli-thread-fork.md#inline-forks.
   */
  inline?: "card" | "panel";
  /** The side chat open in the host's sidebar, and how to close it there (docs/specs/cli-thread-fork.md#the-side-chats-panel). */
  panelSideChatReplyId?: string | null;
  onLeaveSideChatPanel?: () => void;
}

/** Messages an Inline fork opens on: the latest question and its answer. */
const INLINE_START_ROWS = 2;

/**
 * Embeddable thread conversation (OS-1130): message stream, queued-messages strip,
 * interaction cards, follow-up composer, retry dialog. The host provides the resolved
 * thread and the `useCliMessages` result and lays the fragment out in a column whose
 * first row can grow. Requires a `ThreadDraftProvider` ancestor.
 */
export function ThreadView({
  chat,
  cliMessages,
  organizationSlug,
  projectAlias,
  organizationId,
  taskLinkHref,
  onOpenTask,
  onOpenArtifact,
  onOpenTaskRef,
  onOpenPullRequest,
  initialAttachedTask,
  openedTask = null,
  onAttachedTaskChange,
  wrapSubmit,
  isSendPending = false,
  extraAttachmentPills,
  composerControllerRef,
  onOpenDiffFile,
  onRevertRun,
  onRevertFile,
  readOnly = false,
  onBranchedIntoTab,
  onHandoffToNewThread,
  onHandoffToNewTab,
  composerContainerClassName,
  composerContentClassName,
  autoFocusComposer = false,
  inline,
  panelSideChatReplyId,
  onLeaveSideChatPanel,
}: ThreadViewProps) {
  const isCard = inline === "card";
  const threadId = chat._id;
  const {
    envelopes,
    envelopesById,
    getSteeredUserMessage,
    visibleMessageIds,
    isLoading: isLoadingMessages,
    loadedChunkCount,
    hasOlderChunks,
    isLoadingOlderChunks,
    olderHistoryPaused,
    olderHistoryStalled,
    loadOlderChunks,
    releaseHistory,
    sendMessage,
    retryMessage,
    steerMessage,
    removeQueuedMessage,
    editLastMessage,
    cancelProcessing,
    renderStateByMessageId,
    userTextById,
    latestContextWindow,
    latestUsageLimits,
  } = cliMessages;
  const conversationRef = useRef<ConversationHandle | null>(null);
  const questionHost = useRef<HTMLDivElement>(null);

  const threadKey = buildThreadDraftKey(String(threadId));
  const { draft, setDraft } = useThreadDraft(threadKey);
  const {
    pendingAttachments,
    seedUploadedAttachments,
    syncFileParts,
    prepareAttachmentsForSubmit,
    clearAfterSubmit,
    draftFileParts,
    imageAnnotations,
    restoreAnnotatedAttachments,
  } = useThreadMessageAttachmentUpload(chat.projectId, {
    attachments: draft?.attachments,
    save: (attachments) => setDraft({ attachments }),
  });
  const { activeProfile, activeProfileClis, spaceMachine } = useThreadProfileClis({
    projectId: chat.projectId,
    profileId: chat.profileId,
    readOnly,
  });
  // Runtime slash commands the agent advertised on its last run (empty until
  // the first run reports); offered in the composer's `/` autocomplete, so a
  // read-only viewer (which has no composer) never subscribes.
  const runtimeSlashCommands = useQuery(
    api.cli.facts.getThreadRuntimeCommands,
    readOnly ? "skip" : { threadId }
  );

  // An Inline fork sits under the run it copied, so it never shows the copy.
  const hiddenRunId = inline ? chat.forkedFrom?.runId : undefined;
  const messages = useMemo(() => {
    const loaded = visibleMessageIds.flatMap((messageId) => {
      const envelope = envelopesById.get(messageId);
      return envelope && (hiddenRunId === undefined || envelope.runId !== hiddenRunId) ? [envelope] : [];
    });

    // A run's user messages sit just before its reply, whenever they were sent: a steer joins
    // a run already answering, and a queued message can run after a later continuation (OS-3288).
    // One still waiting comes last.
    const assistantCreatedAtByRun = new Map<string, number>();
    for (const message of loaded) {
      if (message.role === "assistant" && message.runId) {
        assistantCreatedAtByRun.set(message.runId, message.createdAt);
      }
    }
    const sortKey = (message: (typeof loaded)[number]): number => {
      if (message.role !== "user") return message.createdAt;
      if (message.processedAt === undefined) return Number.MAX_SAFE_INTEGER;
      const anchor = message.runId ? assistantCreatedAtByRun.get(message.runId) : undefined;
      return anchor === undefined ? message.createdAt : anchor - 0.5;
    };
    return loaded.slice().sort((a, b) => sortKey(a) - sortKey(b) || a.createdAt - b.createdAt);
  }, [envelopesById, hiddenRunId, visibleMessageIds]);
  // Chunks page newest first, so once the copied run has some, every message of the fork is loaded.
  const hasOlderToShow =
    hasOlderChunks &&
    (hiddenRunId === undefined || !envelopes.some((envelope) => envelope.runId === hiddenRunId && renderStateByMessageId.has(envelope._id)));

  // Denormalized on the thread, not derived from chunks: the message list is
  // paginated, so the plan's source chunks may not be loaded (OS-1442).
  const planProgress = useMemo(
    () => toPlanProgress(chat.metadata?.plan?.steps),
    [chat.metadata?.plan?.steps]
  );

  // Also denormalized on the thread (OS-1454) so the pills are right on the
  // first frame: scanning the message list meant waiting on a much heavier
  // query than the one already gating this view.
  const lastUsed = chat.metadata?.cli;

  // Stream first (live), thread snapshot as the floor: the bootstrap window is
  // bounded, so the latest snapshot chunk may not be loaded (OS-1889). A live
  // per-call event has no max of its own; the thread's is the floor (OS-1900).
  const contextWindowUsage = useMemo(() => {
    const persisted = chat.metadata?.contextWindow;
    return toContextWindowUsage(
      latestContextWindow
        ? { ...latestContextWindow, maxTokens: latestContextWindow.maxTokens ?? persisted?.maxTokens }
        : persisted
    );
  }, [latestContextWindow, chat.metadata?.contextWindow]);
  const usageLimits = useMemo(
    () =>
      mergeUsageLimits(
        (chat.metadata?.usageLimits ?? []).map(toUsageLimitUsage),
        latestUsageLimits
      ),
    [chat.metadata?.usageLimits, latestUsageLimits]
  );
  const activeMode = resolveChatDetailMode({
    cliType: chat.cliType,
    draftMode: draft?.mode,
    lastUsedMode: lastUsed?.lastUsedMode,
  });
  const activeCliModel = resolveChatDetailModel({
    cliType: chat.cliType,
    draftCliModel: draft?.cliModel,
    lastUsedCliModel: lastUsed?.lastUsedModel,
  });
  const activeCliEffort = resolveChatDetailEffort({
    cliType: chat.cliType,
    cliModel: activeCliModel,
    availableClis: activeProfileClis,
    draftCliEffort: draft?.cliEffort,
    lastUsedCliEffort: lastUsed?.lastUsedEffort,
  });

  // Same subscription the approval cards use (Convex dedupes it); the plan
  // request is split out because its decision lives in the plan panel.
  // Answering an interaction request is a write, so the query is owner-only on
  // the backend and returns nothing for a viewer — skipped rather than mounted.
  const pendingInteractions = useQuery(
    api.cli.interactionRequests.listPendingByThread,
    readOnly ? "skip" : { threadId }
  );
  const pendingPlanApprovalRequestId = pendingInteractions?.find(
    (request) => request.kind === "plan-approval"
  )?.requestId;
  const hasPendingInteraction = (pendingInteractions?.length ?? 0) > 0;
  const pendingProposedPlan =
    chat.status === "waiting_input" &&
    chat.processingState === "idle" &&
    !hasPendingInteraction &&
    chat.metadata?.proposedPlan?.ready
      ? chat.metadata.proposedPlan
      : undefined;

  // Orphaned run (OS-1463): the run died while parked, leaving its gate or question unsettled
  // with no live request to answer. This keeps the plan panel's approve buttons and the inline
  // questionnaire AND gates the hook's send fallback — both must agree, or a stale click could
  // send into a live run.
  //
  // `waiting_input` is what a clean wind-down leaves; a hard-killed CLI leaves `streaming`
  // until the watchdog fires, so an offline profile counts too — otherwise the buttons vanish
  // for minutes on exactly the thread that needs them.
  const { orphanedParkedPlan, orphanedParkedQuestion } = useMemo(() => {
    const none = { orphanedParkedPlan: false, orphanedParkedQuestion: false };
    // `undefined` is still loading and `null` is a missing profile — neither
    // is evidence the CLI is gone, so only a loaded offline profile counts.
    const windDownPending =
      chat.status === "waiting_input" || activeProfile?.isOnline === false;
    if (!windDownPending || hasPendingInteraction) {
      return none;
    }
    for (let index = envelopes.length - 1; index >= 0; index -= 1) {
      const message = envelopes[index];
      if (message?.role !== "assistant") {
        continue;
      }
      const parts = renderStateByMessageId.get(message._id)?.parts;
      if (parts === undefined) {
        return none;
      }
      return {
        orphanedParkedPlan: hasParkedExitPlanMode(parts),
        orphanedParkedQuestion: parts.some(isParkedAskUserQuestion),
      };
    }
    return none;
  }, [
    chat.status,
    activeProfile,
    hasPendingInteraction,
    envelopes,
    renderStateByMessageId,
  ]);

  useEffect(() => {
    if (draft?.attachments) {
      return;
    }

    setDraft({ attachments: { pending: false } });
  }, [draft?.attachments, setDraft]);

  const scrollToLatest = useCallback(() => {
    conversationRef.current?.scrollToBottom();
  }, []);
  const localControllerRef = useRef<ThreadComposerControllerApi | null>(null);
  const focusComposer = useCallback(() => {
    (composerControllerRef ?? localControllerRef).current?.focus();
  }, [composerControllerRef]);

  const queueInStrip = isQueueInStrip(chat);
  const {
    continuingFailedMessageId,
    isRetrying,
    isStopping,
    isSubmitting: isSubmittingHere,
    retryConfirmMessageId,
    handleContinueFailedSession,
    handlePlanDecision,
    handleRetry,
    handleRetryNow,
    handleRetryConfirm,
    handleRetryDialogOpenChange,
    handleSteer,
    handleStopProcessing,
    handleSubmit,
    handleSubmitAskUserQuestion,
    handleClearGoal,
    handleCompact,
  } = useThreadDetailMessageActions({
    threadId,
    pendingPlanApprovalRequestId,
    orphanedParkedPlan,
    pendingProposedPlan,
    hasPendingInteraction,
    cliType: chat.cliType,
    activeMode,
    activeCliModel,
    activeCliEffort,
    envelopes,
    queueInStrip,
    sendMessage,
    retryMessage,
    steerMessage,
    cancelProcessing,
    prepareAttachmentsForSubmit,
    clearAfterSubmit,
    setDraft,
    onMessageSent: scrollToLatest,
    focusComposer,
  });
  const isSubmitting = isSubmittingHere || isSendPending;
  // One-shot: later sends use the composer's own refocus rule.
  const [hasSentHere, setHasSentHere] = useState(false);
  if (isSubmitting && !hasSentHere) {
    setHasSentHere(true);
  }
  const composerAutoFocus = autoFocusComposer && !hasSentHere;

  const submitHandler = useMemo(
    () => (wrapSubmit ? wrapSubmit(handleSubmit) : handleSubmit),
    [handleSubmit, wrapSubmit]
  );

  // The copied reply lands in batches; sending before it finishes would leave the live cursor past them.
  const isForkCopying = (chat.forkedFrom?.copiesInFlight ?? 0) > 0;
  // An Inline fork never shows the copy, so its composer needs no wait.
  const isComposerCopying = isForkCopying && !inline;

  const askUserQuestionResponses = useAskUserQuestionResponses(envelopes, userTextById);
  const userMessageResponseMap = useMemo(
    () => deriveUserMessageResponseMap(envelopes, userTextById),
    [envelopes, userTextById]
  );

  const handleAttachmentsChange = useMemo(
    () =>
      buildHandleThreadComposerAttachmentsChange({
        syncFileParts,
        onError: (message) => {
          toast.error(message);
        },
      }),
    [syncFileParts]
  );

  const projectPathname = appRoute.project(organizationSlug, projectAlias).pathname;
  const defaultTaskLinkHref = useCallback(
    (task: ThreadWorkspaceTaskTarget) =>
      href(
        withProjectTaskAndArchive(
          projectPathname,
          {},
          task.refId,
          task.isArchived === true
        )
      ),
    [projectPathname]
  );
  const resolvedTaskLinkHref = taskLinkHref ?? defaultTaskLinkHref;

  const chatProcessingState = chat.processingState;
  const chatHasPendingUserMessages = chat.hasPendingUserMessages === true;
  // A held queue (Stop kept the messages, OS-1374) is parked, not processing:
  // the composer stays in Submit mode and no "waiting" placeholder shows.
  const isQueueHeld = chat.queueHeldAt !== undefined;
  const isThreadProcessing =
    !isQueueHeld &&
    (chat.status === "pending" ||
      chat.status === "streaming" ||
      (chatProcessingState != null && chatProcessingState !== "idle") ||
      chatHasPendingUserMessages);
  const isThreadStreaming = chatProcessingState === "streaming";
  const measureTranscript = useCallback(() => measureTranscriptRows(conversationRef.current), []);
  const transcriptScroller = useCallback(() => conversationRef.current?.scrollElement() ?? null, []);
  const transcriptFollowing = useCallback(() => conversationRef.current?.isFollowing() ?? true, []);
  const {
    visibleMessages,
    farRowHeights,
    showOlderMessagesCut,
    showOlderMessagesLabel,
    showOlderMessagesPlaceholder,
    showOlderMessagesStalled,
    handleShowOlderMessages,
  } = useThreadDetailMessageVisibility({
    threadId,
    messages,
    queueInStrip,
    loadedChunkCount,
    hasOlderChunks: hasOlderToShow,
    isLoadingOlderChunks,
    olderHistoryPaused,
    olderHistoryStalled,
    loadOlderChunks,
    fixedStartRows: isCard ? INLINE_START_ROWS : undefined,
    measure: measureTranscript,
    isFollowing: transcriptFollowing,
    scrollElement: transcriptScroller,
    onViewportShrink: scrollToLatest,
    onSlideToLive: releaseHistory,
  });
  // A long answer can fill the first page on its own: read on until the question above it is there.
  const needsMoreRows = inline !== undefined && !isLoadingMessages && splitQueueStrip(messages, queueInStrip).rows.length < INLINE_START_ROWS && hasOlderToShow && !olderHistoryPaused;
  useEffect(() => {
    if (needsMoreRows && !isLoadingOlderChunks) loadOlderChunks();
  }, [isLoadingOlderChunks, loadOlderChunks, needsMoreRows]);
  const runtimeSupportsSteering = cliTypeSupportsSteering(chat.cliType);
  // Subscribed from claim time (not stream time) so the capability is
  // already loaded when streaming starts and the Steer button shows with
  // the queued strip instead of a beat later.
  const claimingSessionCapabilities = useQuery(
    api.cli.sessions.getSessionCapabilities,
    !readOnly && runtimeSupportsSteering && chat.claimedBySessionId
      ? { sessionId: chat.claimedBySessionId, cliType: chat.cliType }
      : "skip"
  );
  // No Steer while the run compacts context (docs/specs/cli-steering.md).
  const isCompacting = useMemo(() => {
    if (!isThreadStreaming) return false;
    const lastAssistant = envelopes.findLast((message) => message.role === "assistant");
    return lastAssistant !== undefined &&
      (renderStateByMessageId.get(lastAssistant._id)?.parts.some(isPendingCompaction) ?? false);
  }, [isThreadStreaming, envelopes, renderStateByMessageId]);
  const canSteer =
    isThreadStreaming &&
    !isCompacting &&
    runtimeSupportsSteering &&
    (claimingSessionCapabilities?.supportsSteering ?? false);

  // Restore a removed message's text and attachments into the composer, appending after a
  // blank line when a draft already exists. The blobs survived as pending-upload rows, so the
  // returned storage ids are re-attached without re-uploading (seed the queue first so
  // `syncFileParts` skips them).
  const restoreMessageToComposer = useCallback(
    (text: string, restored: CliMessageAttachmentSummary[]) => {
      const controller = (composerControllerRef ?? localControllerRef).current;
      const existing = controller?.getInput() ?? draft?.text ?? "";
      const merged =
        existing.trim().length > 0 ? `${existing.trimEnd()}\n\n${text}` : text;
      controller?.setInput(merged);

      // Crops of one annotated image come back as one pill holding the original and its marks.
      const plain = restoreAnnotatedAttachments(restored);
      if (plain.length > 0) {
        const seeds = plain.map((attachment) => ({
          filePartId: crypto.randomUUID(),
          storageId: attachment.storageId,
          fileName: attachment.fileName,
          fileSize: attachment.fileSize,
          contentType: attachment.contentType,
          url: attachment.url,
          dimensions: attachment.dimensions,
        }));
        seedUploadedAttachments(seeds);
        controller?.addFileParts(
          seeds.map((seed) => ({
            id: seed.filePartId,
            type: "file" as const,
            // Signed URL: preview-only; the seeded queue item already holds
            // the storageId, so this part is never uploaded.
            url: seed.url ?? "",
            mediaType: seed.contentType,
            filename: seed.fileName,
          }))
        );
      }

      setDraft({ text: merged, composerContent: undefined });
    },
    [composerControllerRef, draft?.text, restoreAnnotatedAttachments, seedUploadedAttachments, setDraft]
  );

  // Remove a queued message and restore it into the composer.
  const handleEditQueued = useCallback(
    async (messageId: Id<"cliMessages">) => {
      // Checked before the delete: attached items that don't fit would be lost (OS-3036).
      const controller = (composerControllerRef ?? localControllerRef).current;
      const queued = envelopesById.get(messageId);
      const attached = controller?.getAttached();
      // The composer holds one of each; replacing the draft's would lose it as silently.
      const taken =
        queued?.task && attached?.task && attached.task._id !== queued.task._id ? "task"
        : queued?.pullRequest && attached?.pullRequest && attached.pullRequest.ref !== queued.pullRequest.ref ? "pull request"
        : queued?.issue && attached?.issue && attached.issue.ref !== queued.issue.ref ? "issue"
        : null;
      if (taken) {
        toast.error(`The composer already has another ${taken} attached. Remove it first to edit this message.`);
        return;
      }
      const artifactIds = new Set([...(attached?.artifacts ?? []), ...(queued?.artifacts ?? [])].map((artifact) => artifact.artifactId));
      if (artifactIds.size > MAX_MESSAGE_ARTIFACTS) {
        toast.error(`A message can reference up to ${MAX_MESSAGE_ARTIFACTS} artifacts. Remove some from the composer first.`);
        return;
      }
      let restored;
      try {
        restored = await removeQueuedMessage(messageId, { preserveAttachments: true });
      } catch (error) {
        const errorMessage =
          getErrorMessage(error, "Failed to edit queued message");
        toast.error(errorMessage);
        return;
      }

      restoreMessageToComposer(restored.text, restored.attachments);
      controller?.addAttached({ task: queued?.task, pullRequest: queued?.pullRequest, issue: queued?.issue, artifacts: restored.artifacts });
    },
    [composerControllerRef, envelopesById, removeQueuedMessage, restoreMessageToComposer]
  );

  // Fork from here (OS-1397): fork at the reply's run, then open the fork.
  const forkThread = useMutation(api.cli.threads.core.fork);
  const navigation = useNavigation();
  // Read through a ref so the handler stays stable for the memoized transcript.
  const navigationRef = useRef(navigation);
  useEffect(() => {
    navigationRef.current = navigation;
  }, [navigation]);
  const handleBranchFromHere = useCallback(
    (messageId: Id<"cliMessages">) => {
      forkThread({ messageId })
        .then(({ threadId: forkId }) => {
          navigationRef.current.push(appRoute.projectThreadDetail(organizationSlug, projectAlias, String(forkId)));
        })
        .catch((error) => {
          toast.error(getErrorMessage(error, "Failed to branch the thread"));
        });
    },
    [forkThread, organizationSlug, projectAlias]
  );
  // In a new tab (OS-2224): the fork joins this thread's group; the host adopts it and switches tabs.
  const handleBranchIntoTab = useCallback(
    (messageId: Id<"cliMessages">) => {
      forkThread({ messageId, groupWithThreadId: threadId })
        .then(({ threadId: forkId, containerId }) => {
          if (containerId) onBranchedIntoTab?.({ containerId, threadId: forkId });
        })
        .catch((error) => {
          toast.error(getErrorMessage(error, "Failed to branch the thread"));
        });
    },
    [forkThread, onBranchedIntoTab, threadId]
  );

  // A subscription message's badge unsubscribes this thread, not whoever a copied message named (docs/specs/thread-subscriptions.md).
  const unsubscribe = useMutation(api.cli.threads.subscriptions.unsubscribe);
  const handleUnsubscribe = useCallback((childThreadId: Id<"cliThreads">) => {
    unsubscribe({ threadId: childThreadId, subscriberThreadId: threadId }).then(
      (removed) => toast.success(removed ? "Unsubscribed. Convoy won't message this thread about that one again." : "This thread isn't subscribed to that one."),
      (error: unknown) => toast.error(getErrorMessage(error, "Could not unsubscribe"))
    );
  }, [unsubscribe, threadId]);

  // "Send now" on a held queue (OS-1374): release the hold so the queued
  // messages run as-is, without composing a new message.
  const releaseQueueHold = useMutation(api.cli.threads.runControl.releaseQueueHold);
  const handleSendHeldQueue = useCallback(() => {
    releaseQueueHold({ threadId }).catch((error) => {
      const errorMessage =
        getErrorMessage(error, "Failed to send queued messages");
      toast.error(errorMessage);
    });
  }, [releaseQueueHold, threadId]);

  // The queued strip's Edit restores into the composer, so it is gated while
  // the composer already holds a draft (the restore would merge into it).
  const composerBusyReason =
    (draft?.text ?? "").trim().length > 0
      ? "Send or clear the message in the composer first"
      : undefined;

  // The newest user message with a bubble of its own is the only editable one. With a queue,
  // that message lives in the queued strip, which has its own Edit. A steer has no bubble to
  // hang Edit on, so the action falls back to the newest that does (OS-1463) — editing it
  // resends from before the steer, which is what Edit has always meant for the last bubble.
  const latestUserMessageId = useMemo(
    () => findLatestRowUserMessage(envelopes)?._id,
    [envelopes]
  );

  // "Mention in reply" (OS-1159): append the file's @path pill to the
  // composer draft and focus it. Fail-soft when the composer isn't mounted.
  const handleMentionFile = useCallback(
    (path: string) => {
      (composerControllerRef ?? localControllerRef).current?.insertFileMention(path);
    },
    [composerControllerRef]
  );

  const handleQuoteSelection = useCallback(
    (markdown: string) => {
      (composerControllerRef ?? localControllerRef).current?.insertQuote(markdown);
    },
    [composerControllerRef]
  );

  // Delete a queued message without sending it (no composer restore).
  const handleDeleteQueued = useCallback(
    async (messageId: Id<"cliMessages">) => {
      try {
        await removeQueuedMessage(messageId);
      } catch (error) {
        const errorMessage =
          getErrorMessage(error, "Failed to delete queued message");
        toast.error(errorMessage);
      }
    },
    [removeQueuedMessage]
  );

  // Messages queued behind a run or held (OS-2171), shown in the composer strip (hidden from
  // the list) so Steer/Edit/Delete stay stationary.
  const isCliOffline = activeProfile?.isOnline === false;
  const queuedStripMessages = useMemo<QueuedStripMessage[]>(() => {
    return splitQueueStrip(envelopes, queueInStrip).strip
      .map((message) => ({
        _id: message._id,
        text: userTextById.get(message._id) ?? "",
        steerRequested: message.steerRequestedAt !== undefined,
        runtimeCommand: message.runtimeCommand,
        queueFirst: message.queueFirst,
        attachments: message.attachments,
        artifacts: message.artifacts,
        automatedSender: automatedSender(message.sentBy),
      }));
  }, [envelopes, queueInStrip, userTextById]);

  const chatProfileId = chat.profileId;
  const chatProfileName = chat.profileName;
  const chatPathId = chat.pathId;
  const chatPathLabel = chat.pathLabel;
  const chatPathString = chat.pathString;
  // A repo thread's own checkout, relative to its folder: run-card mentions name files from there.
  const checkoutLabel = useMemo(() => {
    const [own] = threadChangesRepos(activeProfile?.paths ?? [], chatPathId);
    return own?.id === chatPathId ? own.label : undefined;
  }, [activeProfile?.paths, chatPathId]);
  const chatWorkspaceKind = chat.worktree || activeProfile?.paths.some((path) => path.id === chatPathId && path.kind === "worktree")
    ? "worktree" : spaceMachine ? "space" : "local";
  // The same changes view its Connected CLIs row opens; only while the profile still lists the worktree.
  const worktreeChangesHref = chatProfileId && chatPathId && activeProfile?.paths.some((path) => path.id === chatPathId && path.kind === "worktree")
    ? href(appRoute.projectThreadsWithPreselection(organizationSlug, projectAlias, { profileId: String(chatProfileId), pathId: chatPathId, view: "changes" }))
    : undefined;
  const lockedProfiles = useMemo<WorkingDirectorySelectorProfile[]>(() => {
    if (
      !chatProfileId ||
      !chatProfileName ||
      !chatPathId ||
      !chatPathString ||
      !chatPathLabel
    ) {
      return [];
    }

    const fallbackPath = {
      id: chatPathId,
      path: chatPathString,
      label: chatPathLabel,
    };

    return [
      {
        _id: chatProfileId,
        name: activeProfile?.name ?? chatProfileName,
        profileKey: activeProfile?.profileKey,
        hostname: activeProfile?.hostname,
        isOnline: activeProfile?.isOnline ?? false,
        appVersion: activeProfile?.appVersion,
        availableClis: activeProfileClis,
        keyUsageLimits: activeProfile?.keyUsageLimits,
        paths: activeProfile
          ? activeProfile.paths.some((path) => path.id === chatPathId)
            ? activeProfile.paths
            : [...activeProfile.paths, fallbackPath]
          : [fallbackPath],
      },
    ];
  }, [
    activeProfile,
    activeProfileClis,
    chatPathId,
    chatPathLabel,
    chatPathString,
    chatProfileId,
    chatProfileName,
  ]);

  const chatProjectId = chat.projectId;
  const chatCliType = chat.cliType;
  // Set only once the draft was seeded from outside the composer (OS-1716), so
  // a normal thread never runs the composer's seed sync.
  const composerSeedKey = draft?.seedCount
    ? `seed:${draft.seedCount}`
    : undefined;
  const conversationComposerProps =
    useMemo<ComponentProps<typeof ThreadComposer> | null>(() => {
      // A viewer gets no composer at all — and with it none of the selectors,
      // the cost indicator or the context-window meter it hosts.
      if (readOnly) {
        return null;
      }

      if (!chatProjectId || !chatProfileId || !chatPathId || !chatCliType) {
        return null;
      }

      return {
        projectId: chatProjectId,
        organizationId,
        runtimeSlashCommands,
        onSubmit: submitHandler,
        extraAttachmentPills,
        onStop: handleStopProcessing,
        showStopWhenIdleInput: isThreadProcessing,
        isSubmitting,
        stopDisabled: isStopping,
        draftScopeKey: threadKey,
        initialInput: draft?.text ?? "",
        initialAttachments: draftFileParts,
        seedKey: composerSeedKey,
        initialComposerContent: draft?.composerContent,
        initialAttachedTask,
        openedTask,
        onOpenAttachedTask: onOpenTask,
        getTaskHref: resolvedTaskLinkHref,
        onAttachedTaskChange: (task: ThreadComposerAttachedTask | null) =>
          onAttachedTaskChange?.(task?.refId ?? null),
        onTaskDrop: (task: { refId: string }) =>
          onAttachedTaskChange?.(task.refId),
        onInputChange: (value: string) => setDraft({ text: value }),
        onComposerContentChange: (composerContent) =>
          setDraft({ composerContent }),
        onAttachmentsChange: handleAttachmentsChange,
        pendingAttachments,
        controllerRef: composerControllerRef ?? localControllerRef,
        contextWindowUsage,
        showContextWindowMeter: true,
        costThreadId: chat._id,
        costTaskId: chat.associatedTask?._id ?? null,
        threadTaskId: chat.associatedTask?._id ?? null,
        usageLimits,
        goal: chat.metadata?.goal,
        onClearGoal: () => void handleClearGoal(),
        onCompact: () => void handleCompact(),
        readOnlyAgent: chat.agent,
        readOnlyWorkspace: { kind: chatWorkspaceKind, branch: chat.branch, repoBranches: chat.repoBranches, changesHref: worktreeChangesHref },
        pullRequests: threadPullRequests({ pullRequest: chat.pullRequest, repoPullRequests: chat.repoPullRequests }),
        onOpenPullRequest,
        planProgress,
        // Undefined keeps the composer's default placeholder.
        textareaPlaceholder: inline ? "Reply in this fork…" : isComposerCopying ? "Copying the original response…" : undefined,
        textareaDisabled: isSubmitting || isComposerCopying,
        submitDisabled: isSubmitting || isComposerCopying,
        containerClassName: composerContainerClassName,
        contentClassName: composerContentClassName,
        autoFocus: composerAutoFocus,
        selectorsProps: {
          profiles: lockedProfiles,
          profileId: chatProfileId,
          pathId: chatPathId,
          cliType: chatCliType,
          mode: activeMode,
          cliModel: activeCliModel,
          cliEffort: activeCliEffort,
          disabled: isSubmitting,
          onModeChange: (mode) => setDraft({ mode }),
          onCliModelChange: (cliModel) => setDraft({ cliModel }),
          onCliEffortChange: (cliEffort) => setDraft({ cliEffort }),
          lockAgentContext: true,
        },
      };
    }, [
      activeCliEffort,
      activeCliModel,
      activeMode,
      chatCliType,
      chatPathId,
      chatProfileId,
      chatProjectId,
      composerContainerClassName,
      composerContentClassName,
      composerControllerRef,
      composerAutoFocus,
      draft?.text,
      draft?.composerContent,
      draftFileParts,
      composerSeedKey,
      extraAttachmentPills,
      handleAttachmentsChange,
      handleStopProcessing,
      initialAttachedTask,
      openedTask,
      isStopping,
      isSubmitting,
      isComposerCopying,
      inline,
      isThreadProcessing,
      contextWindowUsage,
      usageLimits,
      chat.metadata?.goal,
      handleClearGoal,
      handleCompact,
      chat.agent,
      chatWorkspaceKind,
      worktreeChangesHref,
      chat.branch,
      chat.repoBranches,
      chat.pullRequest,
      chat.repoPullRequests,
      chat._id,
      chat.associatedTask?._id,
      lockedProfiles,
      onOpenPullRequest,
      onAttachedTaskChange,
      onOpenTask,
      pendingAttachments,
      planProgress,
      organizationId,
      readOnly,
      resolvedTaskLinkHref,
      runtimeSlashCommands,
      setDraft,
      submitHandler,
      threadKey,
    ]);

  const latestThreadMessageId = findLatestRowMessage(envelopes, queueInStrip)?._id;

  // A live gate, orphaned gate, or completed native proposal enables approval.
  // Composer mode alone never does. Viewers cannot submit a decision.
  const showPlanDecisions =
    !readOnly &&
    (pendingPlanApprovalRequestId !== undefined || orphanedParkedPlan || pendingProposedPlan !== undefined);

  const canBranch = !readOnly && !isForkCopying;
  const canBranchIntoTab = canBranch && onBranchedIntoTab !== undefined;

  // Stable elements, or the memoized list re-renders on every fork render (OS-1397).
  const forkHistory = useMemo(
    () =>
      chat.forkedFrom && !inline ? (
        <ThreadForkHistory
          forkedFrom={chat.forkedFrom}
          organizationSlug={organizationSlug}
          projectAlias={projectAlias}
          projectId={chat.projectId}
          taskLinkHref={resolvedTaskLinkHref}
          onBranchFromHere={canBranch ? handleBranchFromHere : undefined}
          onBranchIntoTab={canBranchIntoTab ? handleBranchIntoTab : undefined}
          onOpenDiffFile={onOpenDiffFile}
          onOpenTaskInSidebar={onOpenTask}
          onOpenArtifact={onOpenArtifact}
          onOpenTaskRef={onOpenTaskRef}
          onOpenPullRequest={onOpenPullRequest}
        />
      ) : undefined,
    [canBranch, canBranchIntoTab, inline, chat.forkedFrom, handleBranchFromHere, handleBranchIntoTab, onOpenArtifact, onOpenDiffFile, onOpenPullRequest, onOpenTask, onOpenTaskRef, organizationSlug, projectAlias, chat.projectId, resolvedTaskLinkHref]
  );
  const forkDividerAnchorId = chat.forkedFrom ? forkDividerAnchor(visibleMessages, chat.forkedFrom.runId) : null;
  const forkDivider = useMemo(
    () =>
      chat.forkedFrom && !inline
        ? {
            afterMessageId: forkDividerAnchorId,
            node: <ThreadForkDivider forkedFrom={chat.forkedFrom} organizationSlug={organizationSlug} projectAlias={projectAlias} />,
          }
        : undefined,
    [chat.forkedFrom, forkDividerAnchorId, inline, organizationSlug, projectAlias]
  );

  // Every transcript handler that writes, in one place. Spreading one bundle — rather than
  // repeating `readOnly ? undefined : handler` per prop — means a new write action must be
  // added *here* to reach the transcript at all, so it inherits the read-only gate instead of
  // quietly escaping it. Reads and host-gated run-card props stay outside.
  const transcriptWriteHandlers = readOnly
    ? {}
    : {
        onSubmitEditLast: editLastMessage,
        onMentionFile: handleMentionFile,
        onQuoteSelection: conversationComposerProps ? handleQuoteSelection : undefined,
        onSubmitAskUserQuestion: handleSubmitAskUserQuestion,
        onPlanDecision: handlePlanDecision,
        onContinueFailedSession: handleContinueFailedSession,
        onRetry: handleRetry,
        onRetryWithoutConfirm: handleRetryNow,
        onUnsubscribe: handleUnsubscribe,
        onBranchFromHere: canBranch ? handleBranchFromHere : undefined,
        onBranchIntoTab: canBranchIntoTab ? handleBranchIntoTab : undefined,
        // A copying fork's transcript is still arriving, as for Branch.
        onHandoffToNewThread: isForkCopying ? undefined : onHandoffToNewThread,
        onHandoffToNewTab: isForkCopying ? undefined : onHandoffToNewTab,
      };

  const hasPendingAssistantPlaceholder =
    !envelopes.some(
      (message) =>
        message.role === "assistant" &&
        (message.status === "streaming" || message.status === "pending")
    ) &&
    chatHasPendingUserMessages &&
    // A held queue is parked — nothing is coming until the next send.
    !isQueueHeld;
  const backgroundTasks =
    (chat.cliType === "claude-code" || chat.cliType === "codex") &&
    chat.processingState === "streaming" &&
    chat.metadata?.backgroundTasks?.messageId === chat.activeAssistantMessageId
      ? chat.metadata?.backgroundTasks : undefined;
  const pendingAssistantLabel = CLI_TYPE_MAP[chat.cliType] ?? "CLI";

  const renderInlineFork = useCallback(
    (forkId: Id<"cliThreads">, wrapForkSubmit: NonNullable<ThreadViewProps["wrapSubmit"]>, isForkSending: boolean) => (
      <InlineForkThread
        key={forkId}
        inline="card"
        forkId={forkId}
        hostPathId={chatPathId}
        wrapSubmit={wrapForkSubmit}
        isSendPending={isForkSending}
        readOnly={readOnly}
        organizationSlug={organizationSlug}
        projectAlias={projectAlias}
        organizationId={organizationId}
        taskLinkHref={taskLinkHref}
        onOpenTask={onOpenTask}
        onOpenArtifact={onOpenArtifact}
        onOpenTaskRef={onOpenTaskRef}
        onOpenPullRequest={onOpenPullRequest}
        onOpenDiffFile={onOpenDiffFile}
        onRevertRun={onRevertRun}
        onRevertFile={onRevertFile}
        onBranchedIntoTab={onBranchedIntoTab}
      />
    ),
    [chatPathId, onBranchedIntoTab, onOpenArtifact, onOpenDiffFile, onOpenPullRequest, onOpenTask, onOpenTaskRef, onRevertFile, onRevertRun, organizationId, organizationSlug, projectAlias, readOnly, taskLinkHref]
  );
  // Beside the composer in a page, inside the card in a fork.
  const stripClassName = isCard ? "w-full min-w-0" : "mx-auto w-full max-w-3xl min-w-0 px-4 pb-2";

  const transcript = (
      <ThreadMessageList
        embedded={isCard}
        backgroundTasks={backgroundTasks}
        stopConfirmation={chat.metadata?.stopConfirmation}
        threadId={chat._id}
        availableClis={activeProfileClis}
        keyUsageLimits={activeProfile?.keyUsageLimits}
        checkoutLabel={checkoutLabel}
        taskId={chat.associatedTask?._id}
        projectId={chat.projectId}
        editComposerProps={conversationComposerProps ?? undefined}
        showOlderMessagesCut={showOlderMessagesCut}
        showOlderMessagesPlaceholder={showOlderMessagesPlaceholder}
        showOlderMessagesStalled={showOlderMessagesStalled}
        showOlderMessagesLabel={showOlderMessagesLabel}
        isLoadingMessages={isLoadingMessages}
        visibleMessages={visibleMessages}
        farRowHeights={farRowHeights}
        loadedMessages={cliMessages.envelopes}
        hasPendingAssistantPlaceholder={hasPendingAssistantPlaceholder}
        pendingAssistantLabel={pendingAssistantLabel}
        isCliOffline={isCliOffline}
        isCliSleeping={activeProfile?.isSleeping}
        memoryPressure={chat.processingState === "idle" && !isQueueHeld ? activeProfile?.memoryPressure : undefined}
        latestThreadMessageId={latestThreadMessageId}
        userTextById={userTextById}
        userMessageResponseMap={userMessageResponseMap}
        renderStateByMessageId={renderStateByMessageId}
        askUserQuestionResponses={askUserQuestionResponses}
        isThreadProcessing={isThreadProcessing}
        isThreadStreaming={isThreadStreaming}
        isQueueHeld={isQueueHeld}
        latestUserMessageId={latestUserMessageId}
        continuingFailedMessageId={continuingFailedMessageId}
        isSubmitting={isSubmitting}
        isRetrying={isRetrying}
        profileName={chatProfileName}
        pathString={chatPathString}
        gitRemoteUrl={chat.gitRemoteUrl}
        organizationSlug={organizationSlug}
        projectAlias={projectAlias}
        onOpenDiffFile={onOpenDiffFile}
        onRevertRun={onRevertRun}
        onRevertFile={onRevertFile}
        getSteeredUserMessage={getSteeredUserMessage}
        onShowOlderMessages={handleShowOlderMessages}
        showPlanDecisions={showPlanDecisions}
        orphanedParkedQuestion={orphanedParkedQuestion}
        pendingProposedPlan={pendingProposedPlan}
        transcriptHeader={forkHistory}
        questionHost={readOnly ? undefined : questionHost}
        transcriptDivider={forkDivider}
        {...transcriptWriteHandlers}
        taskLinkHref={resolvedTaskLinkHref}
        onOpenTaskInSidebar={onOpenTask}
        // A read, not a write: a viewer may open an artifact, so this stays
        // outside `transcriptWriteHandlers`.
        onOpenArtifact={onOpenArtifact}
        onOpenTaskRef={onOpenTaskRef}
        onOpenPullRequest={onOpenPullRequest}
        conversationRef={conversationRef}
      />
  );

  return (
    <ImageAnnotationsProvider value={readOnly ? null : imageAnnotations}>
      <TranscriptReadCacheProvider>
        {inline ? transcript : (
          <InlineForksProvider
            threadId={threadId}
            canCreate={canBranch && !chat.inlineForkOf}
            renderFork={renderInlineFork}
            panelReplyId={panelSideChatReplyId}
            onLeavePanel={onLeaveSideChatPanel}
          >
            {transcript}
          </InlineForksProvider>
        )}
      </TranscriptReadCacheProvider>
      {/* The strips are pure write surfaces (send/delete a scheduled message;
          steer/edit/delete a queued one; answer an interaction request), so a
          viewer gets none, and `MessageQueue` (for its scheduled rows) and `InteractionRequestCards`
          carry their own subscriptions. */}
      {readOnly ? null : (
        <>
          <MessageQueue
            threadId={threadId}
            organizationSlug={organizationSlug}
            projectAlias={projectAlias}
            queued={queuedStripMessages}
            canSteer={canSteer}
            onSteer={handleSteer}
            onEdit={handleEditQueued}
            onDelete={handleDeleteQueued}
            editDisabledReason={composerBusyReason}
            onSendNow={isQueueHeld ? handleSendHeldQueue : undefined}
            className={stripClassName}
          />
          {/* All above the requests. Below them, each would move their buttons under the pointer when it comes or goes. */}
          {chat.workflowRunId !== undefined ? (
            <WorkflowWaitCard
              runId={chat.workflowRunId}
              threadId={threadId}
              threadStatus={chat.status}
              className={stripClassName}
            />
          ) : null}
          {conversationComposerProps && !isCard ? <ThreadCliOfflineBanner isOnline={activeProfile?.isOnline} className={stripClassName} /> : null}
          {/* `min-w-0`: these rows sit outside the conversation scroller, so
              without it their min-content width clips the trailing edge inside
              a fixed-width mini-preview host (OS-1602). */}
          <InteractionRequestCards
            questionHost={questionHost}
            threadId={threadId}
            runtimeLabel={CLI_TYPE_MAP[chat.cliType]}
            className={stripClassName}
          />
        </>
      )}
      {conversationComposerProps && isCard ? (
        <div className="min-w-0 rounded-xl bg-background print:hidden">
          <ThreadViewComposer {...conversationComposerProps} />
        </div>
      ) : conversationComposerProps ? (
        <ThreadViewComposer {...conversationComposerProps} />
      ) : null}
      <ThreadDestructiveConfirmDialog
        open={retryConfirmMessageId !== null}
        title="Retry this run?"
        description="We'll run your last message again."
        confirmLabel="Retry"
        isBusy={isRetrying}
        onOpenChange={handleRetryDialogOpenChange}
        onConfirm={() => void handleRetryConfirm()}
      />
    </ImageAnnotationsProvider>
  );
}

/** The card's composer while its thread loads: workspace strip, input and controls. */
function InlineComposerSkeleton() {
  return (
    // The same 200ms hold as the messages above it.
    <div className="rounded-xl border border-border/50 bg-muted/50 animate-in fade-in delay-200 fill-mode-backwards">
      <div className="flex h-9 items-center gap-4 px-4">
        <Skeleton className="h-4 w-44" />
        <Skeleton className="h-4 w-20" />
        <Skeleton className="ml-auto h-4 w-16" />
      </div>
      <div className="flex h-28 flex-col justify-between rounded-xl border-t border-border/50 bg-thread-composer-input p-2.5 pl-4">
        <Skeleton className="mt-2 h-4 w-32" />
        <div className="flex items-center gap-4">
          <Skeleton className="size-4" />
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-4 w-12" />
          <Skeleton className="ml-auto size-8 rounded-lg" />
        </div>
      </div>
    </div>
  );
}

/** An open Inline fork: loads the thread and shows it in its parent's transcript or the Side chats panel. */
export function InlineForkThread({
  forkId,
  inline,
  hostPathId,
  readOnly,
  wrapSubmit,
  isSendPending,
  onOpenDiffFile,
  onRevertRun,
  onRevertFile,
  ...host
}: Omit<ThreadViewProps, "chat" | "cliMessages" | "inline"> & { forkId: Id<"cliThreads">; inline: "card" | "panel"; hostPathId: string }) {
  const { thread, isLoading } = useCliThread(forkId);
  const cliMessages = useCliMessages(forkId, { canWrite: threadCanWrite(thread), queueInStrip: isQueueInStrip(thread) });
  // The first send swaps the draft's composer for this one and takes its focus along. Read once it can take it: a marker
  // click keeps its own focus, and so does an editor the user moved to meanwhile.
  const [takesFocus, setTakesFocus] = useState<boolean>();
  if (thread && !isSendPending && takesFocus === undefined) setTakesFocus(document.activeElement === document.body);
  const wrapForkSubmit = useCallback(
    (submit: ThreadViewSubmitHandler) => {
      const send = wrapSubmit ? wrapSubmit(submit) : submit;
      return (message: ThreadComposerSubmitMessage) => {
        setTakesFocus(false);
        return send(message);
      };
    },
    [wrapSubmit]
  );
  if (!thread) {
    if (inline === "panel" && isLoading) return <ThreadTranscriptSkeleton />;
    return isLoading ? (
      <>
        <LoadingMessagesPlaceholder />
        {readOnly ? null : <InlineComposerSkeleton />}
      </>
    ) : (
      <p className={cn("text-sm text-muted-foreground", inline === "card" ? "px-1.5" : "p-4")}>This fork is no longer available.</p>
    );
  }
  // The host's Changes pane and Revert act on its own checkout.
  const sharesCheckout = thread.pathId === hostPathId;
  return (
    <ThreadView
      // Its editor and attachments read the draft on mount, so they mount again once the send has settled it.
      key={isSendPending ? "locked" : "ready"}
      {...host}
      inline={inline}
      isSendPending={isSendPending}
      chat={thread}
      cliMessages={cliMessages}
      readOnly={threadIsReadOnly(thread)}
      wrapSubmit={wrapForkSubmit}
      onOpenDiffFile={sharesCheckout ? onOpenDiffFile : undefined}
      onRevertRun={sharesCheckout ? onRevertRun : undefined}
      onRevertFile={sharesCheckout ? onRevertFile : undefined}
      composerContainerClassName={inline === "card" ? "p-0" : undefined}
      composerContentClassName="max-w-none"
      autoFocusComposer={takesFocus}
    />
  );
}
