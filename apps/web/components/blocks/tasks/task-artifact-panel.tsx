"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import {
  Download,
  FileCode2,
  FilePenLine,
  FileText,
  FoldHorizontal,
  Maximize2,
  MessageSquarePlus,
  MessageSquareText,
  Minimize2,
  UnfoldHorizontal,
  X,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { ARTIFACT_COMMENT_SELECTION_SHORTCUT, formatHotkeyForPlatformLabel } from "@/lib/browser/hotkeys";
import { TaskArtifactPanelSkeleton } from "@/components/blocks/tasks/task-artifact-panel-skeleton";
import { Spinner } from "@/components/custom/spinner";
import { Button } from "@/components/ui/button";
import { TooltipExt } from "@/components/custom/tooltip-ext";
import { HtmlArtifactFrame } from "@/components/blocks/tasks/html-artifact-frame";
import { ArtifactDocEditor } from "@/components/blocks/tasks/artifact-editor";
import {
  ArtifactCommentsRail,
  type CommentSort,
  type PendingArtifactComment,
} from "@/components/blocks/tasks/artifact-comments/artifact-comments-rail";
import {
  readCommentPrefs,
  writeCommentPrefs,
} from "@/components/blocks/tasks/artifact-comments/lib/comment-prefs";
import {
  captureDocSelection,
  commentAtTarget,
  scrollToComment,
  useCommentDecorations,
} from "@/components/blocks/tasks/artifact-comments/comment-decorations";
import { SendCommentsToThreadMenu } from "@/components/blocks/tasks/artifact-comments/send-comments-to-thread-menu";
import {
  composeArtifactCommentsMessage,
  filterOpenCommentThreads,
} from "@/lib/threads/artifact-comments-handoff";
import {
  locateAnchorLines,
  type CommentAnchor,
} from "@/components/blocks/tasks/artifact-comments/lib/locate-anchor";
import { useArtifactComments } from "@/lib/tasks/hooks/comments/use-artifact-comments";
import { AppLink, appRoute, href, useRouteParams, type RouteTarget } from "@/lib/navigation";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { useElementWidth } from "@/hooks/browser/use-element-width";
import { useResizePanel } from "@/hooks/ui/use-resize-panel";
import { SidebarResizeHandle } from "@/components/custom/sidebar-resize-handle";
import { ARTIFACT_COMMENTS_RESIZE_BOUNDS } from "@/lib/tasks/constants";
import { useTaskArtifact } from "@/lib/tasks/hooks/use-task-artifacts";
import {
  UNTITLED_ARTIFACT_NAME,
  useArtifactNameAutosave,
} from "@/lib/tasks/hooks/detail/use-artifact-name-autosave";
import { downloadArtifact, downloadMarkdownArtifact } from "@/lib/tasks/download-artifact";
import { cn } from "@/lib/utils";
import type { Id } from "@/convex/_generated/dataModel";
import { readLocalString, writeLocalString } from "@/lib/browser/local-storage";

// Editor content defaults to a narrow readable measure; the header toggle
// switches to full width and the choice persists across artifacts/sessions.
const FULL_WIDTH_STORAGE_KEY = "task-artifact-full-width";

function readStoredFullWidth() {
  return readLocalString(FULL_WIDTH_STORAGE_KEY) === "true";
}

interface TaskArtifactPanelProps {
  selectedArtifactId: string;
  widthCss?: string;
  // Narrow hosts (thread sidebar): fill the container instead of requesting a
  // fixed width, and float the comments rail over the editor instead of
  // docking it as a column.
  compact?: boolean;
  // Full-page route host: fill the container, never wrap in a drawer, and swap
  // the header's "Open full page" action for a back-to-task link (no close X).
  fullPage?: boolean;
  backTarget?: RouteTarget;
  onClose: () => void;
  onInvalidSelection: () => void;
  onUpdateArtifact: (args: { artifactId: Id<"taskArtifacts">; name: string }) => Promise<void>;
  disabled?: boolean;
  // Task context for the send-comments-to-thread action; the menu is hidden
  // when any of these are missing.
  projectId?: Id<"projects">;
  taskId?: Id<"tasks">;
  taskRefId?: string;
  /** Host-owned thread switch for the send action (thread workspace, OS-1716). */
  onNavigateToThread?: (threadId: Id<"cliThreads">) => void;
}

export function TaskArtifactPanel({
  selectedArtifactId,
  widthCss,
  compact = false,
  fullPage = false,
  backTarget,
  onClose,
  onInvalidSelection,
  onUpdateArtifact,
  disabled = false,
  projectId,
  taskId,
  taskRefId,
  onNavigateToThread,
}: TaskArtifactPanelProps) {
  const artifact = useTaskArtifact(selectedArtifactId);
  const isMobile = useIsMobile();
  // Hosts that lay the panel out themselves never get the mobile drawer: the
  // full-page route is its own viewport, and a compact host (thread sidebar) is
  // already a drawer on mobile — nesting one inside it traps the user.
  const useDrawer = isMobile && !fullPage && !compact;

  useEffect(() => {
    if (artifact === null) {
      onInvalidSelection();
    }
  }, [artifact, onInvalidSelection]);

  if (!artifact) {
    const loadingContent = (
      <ArtifactPanelFrame widthCss={widthCss} isMobile={isMobile} compact={compact} fullPage={fullPage}>
        <TaskArtifactPanelSkeleton />
      </ArtifactPanelFrame>
    );

    if (!useDrawer) {
      return loadingContent;
    }

    return (
      <ArtifactPanelDrawer onClose={onClose}>{loadingContent}</ArtifactPanelDrawer>
    );
  }

  const panelContent = (
    <TaskArtifactPanelContent
      key={artifact._id}
      artifact={artifact}
      widthCss={widthCss}
      compact={compact}
      fullPage={fullPage}
      backTarget={backTarget}
      isMobile={isMobile}
      onClose={onClose}
      onUpdateArtifact={onUpdateArtifact}
      disabled={disabled}
      projectId={projectId}
      taskId={taskId}
      taskRefId={taskRefId}
      onNavigateToThread={onNavigateToThread}
    />
  );

  if (!useDrawer) {
    return panelContent;
  }

  return (
    <ArtifactPanelDrawer onClose={onClose}>{panelContent}</ArtifactPanelDrawer>
  );
}

function TaskArtifactPanelContent({
  artifact,
  widthCss,
  compact,
  fullPage,
  backTarget,
  isMobile,
  onClose,
  onUpdateArtifact,
  disabled,
  projectId,
  taskId,
  taskRefId,
  onNavigateToThread,
}: {
  artifact: NonNullable<ReturnType<typeof useTaskArtifact>>;
  widthCss?: string;
  compact: boolean;
  fullPage: boolean;
  backTarget?: RouteTarget;
  isMobile: boolean;
  onClose: () => void;
  onUpdateArtifact: (args: { artifactId: Id<"taskArtifacts">; name: string }) => Promise<void>;
  disabled: boolean;
  projectId?: Id<"projects">;
  taskId?: Id<"tasks">;
  taskRefId?: string;
  onNavigateToThread?: (threadId: Id<"cliThreads">) => void;
}) {
  const params = useRouteParams<{ organizationSlug?: string; projectAlias?: string }>();
  const artifactContentType = artifact.contentType ?? "markdown";
  const isHtml = artifactContentType === "html";
  const liveMarkdownRef = useRef<(() => string) | null>(null);
  const [liveEditor, setLiveEditor] = useState<Editor | null>(null);
  const [isSourceMode, setIsSourceMode] = useState(false);
  const flushSourceRef = useRef<(() => boolean) | null>(null);
  // A source draft refused for a data: image keeps source mode, so switching doesn't drop it.
  const leaveSourceMode = () => {
    if (flushSourceRef.current?.() === false) return false;
    setIsSourceMode(false);
    return true;
  };
  const fullPageHref =
    params.organizationSlug && params.projectAlias
      ? href(appRoute.projectArtifact(params.organizationSlug, params.projectAlias, artifact._id))
      : null;
  const {
    nameInputValue,
    setNameInputValue,
    saveState,
    saveStatusText,
  } = useArtifactNameAutosave({ artifact, onUpdateArtifact, disabled });
  const editorScrollContainerRef = useRef<HTMLDivElement>(null);
  // The toggle only shows where the narrow measure can bind; source mode is always full width.
  const [canNarrow, setCanNarrow] = useState(true);
  const showWidthToggle = !isSourceMode && canNarrow;

  const [isFullWidth, setIsFullWidth] = useState(readStoredFullWidth);
  const toggleFullWidth = () => {
    const next = !isFullWidth;
    setIsFullWidth(next);
    // Storage may be unavailable (private mode) — the choice just won't persist.
    writeLocalString(FULL_WIDTH_STORAGE_KEY, String(next));
  };

  // The live doc as Markdown, else the stored copy (HTML, or a read-only copy with no live doc).
  const currentMarkdown = () => liveMarkdownRef.current?.() ?? artifact.content;

  const isDownloadingRef = useRef(false);
  const handleDownload = async () => {
    if (isHtml) {
      if (!downloadArtifact(currentMarkdown(), artifact.fileName, artifactContentType)) toast.error("Could not download artifact");
      return;
    }
    // Markdown with images downloads as a zip, after fetching them (docs/specs/task-artifacts.md#images).
    if (isDownloadingRef.current) return;
    isDownloadingRef.current = true;
    await toast.busy("Preparing download…", { errorMessage: "Could not download artifact" }).then(async () => {
      if (!(await downloadMarkdownArtifact(currentMarkdown(), artifact.fileName))) throw new Error("The browser couldn't save the file.");
    });
    isDownloadingRef.current = false;
  };

  // --- Artifact comments (markdown artifacts only; see docs/specs/artifact-comments.md)
  const editorWrapperRef = useRef<HTMLDivElement>(null);
  const commentsContainerRef = useRef<HTMLDivElement>(null);
  const commentsResize = useResizePanel(commentsContainerRef, {
    bounds: ARTIFACT_COMMENTS_RESIZE_BOUNDS,
  });
  // Short of room, the docked rail narrows (to its minimum) so the editor keeps a readable width; below that it
  // floats, as in compact hosts.
  const commentsContainerWidth = useElementWidth(commentsContainerRef);
  const { min: minCommentsWidth, max: maxCommentsWidth, minRemaining } = ARTIFACT_COMMENTS_RESIZE_BOUNDS;
  const commentsWidthCap =
    commentsContainerWidth === null ? maxCommentsWidth : Math.min(maxCommentsWidth, commentsContainerWidth - minRemaining);
  const dockedCommentsWidth = Math.min(commentsResize.width, commentsWidthCap);
  const floatComments = compact || dockedCommentsWidth < minCommentsWidth;
  const {
    threads,
    createComment,
    createReply,
    updateComment,
    deleteComment,
    setStatus,
  } = useArtifactComments(isHtml ? null : artifact._id);
  const [isCommentsOpen, setIsCommentsOpen] = useState(
    () => readCommentPrefs().isOpen
  );
  const setCommentsOpen = useCallback((open: boolean) => {
    setIsCommentsOpen(open);
    writeCommentPrefs({ isOpen: open });
  }, []);
  const [showResolved, setShowResolvedState] = useState(
    () => readCommentPrefs().showResolved
  );
  const [activeCommentId, setActiveCommentId] = useState<Id<"artifactComments"> | null>(null);
  const [detachedIds, setDetachedIds] = useState<ReadonlySet<string>>(new Set());
  const [anchorPositions, setAnchorPositions] = useState<ReadonlyMap<string, number>>(
    new Map()
  );
  const [commentSort, setCommentSortState] = useState<CommentSort>(
    () => readCommentPrefs().sort
  );
  const [pendingComment, setPendingComment] = useState<PendingArtifactComment | null>(null);

  const setShowResolved = useCallback(
    (show: boolean) => {
      setShowResolvedState(show);
      writeCommentPrefs({ showResolved: show, sort: commentSort });
    },
    [commentSort]
  );
  const setCommentSort = useCallback(
    (sort: CommentSort) => {
      setCommentSortState(sort);
      writeCommentPrefs({ showResolved, sort });
    },
    [showResolved]
  );
  const [selectionButton, setSelectionButton] = useState<{
    anchor: CommentAnchor;
    top: number;
    left: number;
  } | null>(null);

  const openThreads = useMemo(() => filterOpenCommentThreads(threads), [threads]);
  // Enrich anchors with their line range in the markdown source so the
  // handoff message can point the agent at the right lines; anchors capture
  // rendered text, so unlocatable (formatted/detached) snippets just omit it.
  // Composed on send, so the live doc is serialized only then.
  const composeHandoffMessage = () => {
    // A source draft refused for a data: image throws; its line hints then come from the read copy.
    let source: string;
    try {
      source = currentMarkdown();
    } catch {
      source = artifact.content;
    }
    return composeArtifactCommentsMessage({
      artifactName: artifact.name,
      artifactId: artifact._id,
      threads: openThreads.map((t) =>
        t.root.anchor
          ? {
              ...t,
              root: {
                ...t.root,
                anchor: {
                  ...t.root.anchor,
                  lines: locateAnchorLines(source, t.root.anchor) ?? undefined,
                },
              },
            }
          : t
      ),
    });
  };
  const sendToThreadAction =
    !disabled &&
    openThreads.length > 0 &&
    projectId &&
    taskId &&
    taskRefId &&
    params.organizationSlug &&
    params.projectAlias ? (
      <SendCommentsToThreadMenu
        projectId={projectId}
        taskId={taskId}
        taskRefId={taskRefId}
        organizationSlug={params.organizationSlug}
        projectAlias={params.projectAlias}
        artifactId={artifact._id}
        composeMessage={composeHandoffMessage}
        onNavigateToThread={onNavigateToThread}
      />
    ) : undefined;

  // Every anchored comment: the Tiptap plugin keeps mapping hidden ones, so showing them again keeps their place.
  const anchoredComments = useMemo(
    () =>
      threads
        .filter((t) => t.root.anchor)
        .map((t) => ({
          id: t.root._id as string,
          anchor: t.root.anchor as CommentAnchor,
          resolved: t.root.status === "resolved",
          hidden: !showResolved && t.root.status === "resolved",
        })),
    [threads, showResolved]
  );
  const handleDetachedChange = useCallback(
    (ids: string[], positions: ReadonlyMap<string, number>) => {
      setDetachedIds((prev) => {
        if (prev.size === ids.length && ids.every((id) => prev.has(id))) return prev;
        return new Set(ids);
      });
      setAnchorPositions((prev) => {
        if (
          prev.size === positions.size &&
          [...positions].every(([id, pos]) => prev.get(id) === pos)
        ) {
          return prev;
        }
        return new Map(positions);
      });
    },
    []
  );

  useCommentDecorations(liveEditor, {
    comments: anchoredComments,
    activeId: activeCommentId,
    onDetachedChange: handleDetachedChange,
  });

  const scrollToHighlight = useCallback(
    (commentId: Id<"artifactComments">) => {
      // Also called a frame later, when the panel may have closed.
      if (liveEditor && !liveEditor.isDestroyed) scrollToComment(liveEditor.view, commentId);
    },
    [liveEditor]
  );

  const activateComment = useCallback(
    (commentId: Id<"artifactComments">) => {
      setActiveCommentId(commentId);
      setCommentsOpen(true);
    },
    [setCommentsOpen]
  );

  /** Puts the Comment button under the editor's text selection; false when there is none. */
  const showCommentButton = useCallback(() => {
    const wrapper = editorWrapperRef.current;
    // Source mode hides the editor, so its selection isn't what the user sees.
    if (!wrapper || !liveEditor || isSourceMode) return false;
    const selected = captureDocSelection(liveEditor.view);
    if (!selected) return false;
    const base = wrapper.getBoundingClientRect();
    setSelectionButton({
      anchor: selected.anchor,
      top: selected.rect.bottom - base.top + 6,
      left: Math.max(0, selected.rect.right - base.left - 40),
    });
    return true;
  }, [liveEditor, isSourceMode]);

  const handleEditorMouseUp = useCallback((event: MouseEvent) => {
    // Pressing Comment itself keeps the quote it shows.
    if (event.target instanceof Element && event.target.closest("[data-comment-button]")) return;
    if (!liveEditor || isSourceMode || showCommentButton()) return;
    setSelectionButton(null);
    const hit = commentAtTarget(liveEditor.view, event.target);
    if (hit) activateComment(hit as Id<"artifactComments">);
  }, [liveEditor, isSourceMode, showCommentButton, activateComment]);

  // A touch selection (long press, dragged handles) fires no mouseup on the editor; a mouse drag waits for it.
  const lastPointerTypeRef = useRef<string | null>(null);
  // From a pointerdown on Comment until its click or the next press: the tap clears the selection first.
  const isPressingCommentRef = useRef(false);
  useEffect(() => {
    const onSelectionChange = () => {
      if (lastPointerTypeRef.current !== "touch" || isPressingCommentRef.current) return;
      if (!showCommentButton()) setSelectionButton(null);
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, [showCommentButton]);

  /** The Comment button's and Mod+Alt+M's action. An open draft keeps its quote; asking again refocuses it. */
  const openPendingComment = useCallback(
    (anchor: CommentAnchor) => {
      setSelectionButton(null);
      setCommentsOpen(true);
      if (!pendingComment) return setPendingComment({ anchor });
      commentsContainerRef.current?.querySelector<HTMLTextAreaElement>("[data-pending-comment] textarea")?.focus();
    },
    [pendingComment, setCommentsOpen]
  );

  const startPendingComment = useCallback(() => {
    isPressingCommentRef.current = false;
    if (!selectionButton) return;
    openPendingComment(selectionButton.anchor);
    window.getSelection()?.removeAllRanges();
  }, [selectionButton, openPendingComment]);

  const startGeneralComment = useCallback(() => {
    setPendingComment({ anchor: null });
  }, []);

  const submitPendingComment = useCallback(
    async (commentContent: string) => {
      if (!pendingComment) return;
      const anchor = pendingComment.anchor;
      const id = await createComment(
        commentContent,
        anchor
          ? { ...anchor, endOffset: anchor.startOffset + anchor.text.length }
          : undefined
      );
      setPendingComment(null);
      setActiveCommentId(id);
    },
    [pendingComment, createComment]
  );

  const rootCommentCount = threads.length;
  const showCommentsToggle = !isHtml && (rootCommentCount > 0 || !disabled);

  // Keep the comments-rail header exactly as tall as the editor toolbar so
  // their bottom borders form one continuous line. The toolbar renders asynchronously.
  const [toolbarHeight, setToolbarHeight] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (isHtml || !isCommentsOpen) return;
    const wrapper = editorWrapperRef.current;
    if (!wrapper) return;

    let resizeObserver: ResizeObserver | null = null;
    const observeToolbar = () => {
      const toolbar = wrapper.querySelector(".tiptap-toolbar");
      if (!toolbar) return false;
      const sync = () => setToolbarHeight(Math.round(toolbar.getBoundingClientRect().height));
      sync();
      resizeObserver = new ResizeObserver(sync);
      resizeObserver.observe(toolbar);
      return true;
    };

    if (observeToolbar()) {
      return () => resizeObserver?.disconnect();
    }
    const mutationObserver = new MutationObserver(() => {
      if (observeToolbar()) mutationObserver.disconnect();
    });
    mutationObserver.observe(wrapper, { childList: true, subtree: true });
    return () => {
      mutationObserver.disconnect();
      resizeObserver?.disconnect();
    };
    // A new editor (the live one replacing the read copy) brings a new toolbar.
  }, [isHtml, isCommentsOpen, liveEditor]);

  return (
    <ArtifactPanelFrame
      widthCss={widthCss}
      isMobile={isMobile}
      compact={compact}
      fullPage={fullPage}
    >
      <div className="flex items-center justify-between border-b border-border px-4 py-1">
        <div className="flex min-w-0 flex-1 items-center gap-2 pr-2">
          <FileText className="size-4 text-muted-foreground" />
          <input
            type="text"
            value={nameInputValue}
            onChange={(event) => setNameInputValue(event.target.value)}
            disabled={disabled}
            placeholder={UNTITLED_ARTIFACT_NAME}
            className="h-8 min-w-0 flex-1 bg-transparent text-sm font-medium text-foreground outline-none placeholder:text-muted-foreground"
            aria-label="Artifact name"
          />
        </div>
        <div className="flex items-center gap-1">
          <div
            aria-live="polite"
            className="w-18 py-2 text-xs text-muted-foreground"
            role="status"
          >
            {/* No spinner slot for the read-only cue, so it gets the whole cell. */}
            {disabled ? (
              <span className="block truncate text-right">Read-only</span>
            ) : (
              <div className="grid grid-cols-[12px_minmax(0,1fr)] items-center gap-1.5">
                <span className="flex size-3 items-center justify-center">
                  {saveState === "saving" ? (
                    <Spinner className="size-3" />
                  ) : null}
                </span>
                <span className="truncate">{saveStatusText}</span>
              </div>
            )}
          </div>
          {!isHtml ? (
            <>
              <TooltipExt content={isSourceMode ? "Rich text" : "Markdown source"}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="cursor-pointer"
                  onClick={() => {
                    setSelectionButton(null);
                    if (isSourceMode) leaveSourceMode();
                    else setIsSourceMode(true);
                  }}
                  aria-label={isSourceMode ? "Rich text" : "Markdown source"}
                >
                  {isSourceMode ? <FilePenLine /> : <FileCode2 />}
                </Button>
              </TooltipExt>
              {showWidthToggle && <TooltipExt content={isFullWidth ? "Narrow width" : "Full width"}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="cursor-pointer"
                  onClick={toggleFullWidth}
                  aria-label={isFullWidth ? "Narrow width" : "Full width"}
                >
                  {isFullWidth ? <FoldHorizontal /> : <UnfoldHorizontal />}
                </Button>
              </TooltipExt>}
            </>
          ) : null}
          {!fullPage && fullPageHref ? (
            <TooltipExt content="Open full page">
              <Button
                variant="ghost"
                size="icon-sm"
                className="cursor-pointer"
                asChild
                aria-label="Open full page"
              >
                <a href={fullPageHref} target="_blank" rel="noopener noreferrer">
                  <Maximize2 />
                </a>
              </Button>
            </TooltipExt>
          ) : null}
          {fullPage && backTarget ? (
            <TooltipExt content="Back to task">
              <Button
                variant="ghost"
                size="icon-sm"
                className="cursor-pointer"
                asChild
                aria-label="Back to task"
              >
                <AppLink href={backTarget}>
                  <Minimize2 />
                </AppLink>
              </Button>
            </TooltipExt>
          ) : null}
          <TooltipExt content="Download artifact">
            <Button
              variant="ghost"
              size="icon-sm"
              className="cursor-pointer"
              onClick={handleDownload}
              aria-label="Download artifact"
            >
              <Download />
            </Button>
          </TooltipExt>
          {showCommentsToggle ? (
            <TooltipExt content={isCommentsOpen ? "Hide comments" : "Show comments"}>
              <Button
                variant="ghost"
                size="icon-sm"
                className={cn(
                  "relative cursor-pointer",
                  isCommentsOpen && "bg-accent text-foreground"
                )}
                onClick={() => setCommentsOpen(!isCommentsOpen)}
                aria-label={isCommentsOpen ? "Hide comments" : "Show comments"}
              >
                <MessageSquareText />
                {rootCommentCount > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-4.5 min-w-4.5 items-center justify-center rounded-full border border-border bg-muted px-1 text-[10px] font-medium leading-none text-muted-foreground">
                    {rootCommentCount}
                  </span>
                )}
              </Button>
            </TooltipExt>
          ) : null}
          {!fullPage && (
            <TooltipExt content="Close">
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={onClose}
                aria-label="Close artifact"
              >
                <X />
              </Button>
            </TooltipExt>
          )}
        </div>
      </div>

      {isHtml ? (
        // html artifacts are render-only in-app; content edits happen via MCP/CLI.
        <div className="flex min-h-0 flex-1">
          <HtmlArtifactFrame html={artifact.content} title={artifact.name} />
        </div>
      ) : (
        <div
          ref={commentsContainerRef}
          className={cn("relative flex min-h-0 flex-1", isMobile && "flex-col")}
        >
          <div
            ref={editorScrollContainerRef}
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden"
          >
            <div
              ref={editorWrapperRef}
              className="relative flex flex-1 flex-col"
              onMouseUp={handleEditorMouseUp}
              // ARTIFACT_COMMENT_SELECTION_SHORTCUT (Mod+Alt+M) comments on the selection, the Comment button's keyboard
              // route. Matched by `code`: on a Mac, Alt+M types "µ".
              onKeyDown={(event) => {
                if (!(event.metaKey || event.ctrlKey) || !event.altKey || event.code !== "KeyM") return;
                if (disabled || !liveEditor || isSourceMode) return;
                const selected = captureDocSelection(liveEditor.view);
                if (!selected) return;
                event.preventDefault();
                openPendingComment(selected.anchor);
              }}
              // Shift+arrows or select-all: a keyboard selection gets the same Comment button.
              onKeyUp={(event) => {
                if (event.target instanceof Element && event.target.closest("[data-comment-button]")) return;
                if (!showCommentButton()) setSelectionButton(null);
              }}
              onPointerDown={(event) => {
                lastPointerTypeRef.current = event.pointerType;
                isPressingCommentRef.current = event.target instanceof Element && !!event.target.closest("[data-comment-button]");
              }}
              onPointerCancel={() => {
                // A press that became a scroll: no click follows, so recheck the selection now.
                if (!isPressingCommentRef.current) return;
                isPressingCommentRef.current = false;
                if (!showCommentButton()) setSelectionButton(null);
              }}
            >
              <ArtifactDocEditor
                artifactId={artifact._id}
                taskId={artifact.taskId}
                content={artifact.content}
                title={artifact.name}
                readOnly={disabled}
                fullWidth={isFullWidth}
                scrollContainerRef={editorScrollContainerRef}
                markdownRef={liveMarkdownRef}
                onEditor={setLiveEditor}
                sourceMode={isSourceMode}
                flushSourceRef={flushSourceRef}
                onCanNarrowChange={setCanNarrow}
                />
              {selectionButton && !disabled && (
                <div
                  data-comment-button
                  // Below the sticky toolbar (z-10) so it scrolls under it.
                  className="absolute z-[5]"
                  style={{ top: selectionButton.top, left: selectionButton.left }}
                >
                  <TooltipExt content={`Comment (${formatHotkeyForPlatformLabel(ARTIFACT_COMMENT_SELECTION_SHORTCUT)})`}>
                    <Button
                      size="sm"
                      className="h-7 cursor-pointer gap-1 shadow-md"
                      onClick={startPendingComment}
                      aria-keyshortcuts="Control+Alt+M Meta+Alt+M"
                    >
                      <MessageSquarePlus className="size-3.5" />
                      Comment
                    </Button>
                  </TooltipExt>
                </div>
              )}
            </div>
          </div>
          {isCommentsOpen && (
            <>
              {!isMobile && !floatComments && (
                <SidebarResizeHandle
                  ariaLabel="Resize comments panel"
                  currentWidth={dockedCommentsWidth}
                  bounds={{ ...ARTIFACT_COMMENTS_RESIZE_BOUNDS, max: commentsWidthCap }}
                  expandDirection="left"
                  onResizeMouseDown={commentsResize.handleMouseDown}
                  onResizeByStep={commentsResize.adjustWidthBy}
                  // Overlap the rail's left border so the handle adds no gap
                  // between the editor and the comments column.
                  className="relative z-10 -mr-1 shrink-0"
                />
              )}
              <ArtifactCommentsRail
                threads={threads}
                detachedIds={detachedIds}
                anchorPositions={anchorPositions}
                sort={commentSort}
                onSortChange={setCommentSort}
                activeId={activeCommentId}
                onActivate={(id) => {
                  setActiveCommentId(id);
                  if (!isSourceMode) return scrollToHighlight(id);
                  // Highlights live in the rich-text editor: show it, then scroll once it's laid out.
                  if (!anchorPositions.has(id) || !leaveSourceMode()) return;
                  requestAnimationFrame(() => scrollToHighlight(id));
                }}
                pending={pendingComment}
                onSubmitPending={submitPendingComment}
                onCancelPending={() => setPendingComment(null)}
                onStartGeneralComment={startGeneralComment}
                showResolved={showResolved}
                onShowResolvedChange={setShowResolved}
                onReply={createReply}
                onUpdate={updateComment}
                onDelete={deleteComment}
                onSetStatus={setStatus}
                readOnly={disabled}
                headerAction={sendToThreadAction}
                headerHeight={isMobile ? undefined : toolbarHeight}
                style={isMobile ? undefined : { width: floatComments ? commentsResize.width : dockedCommentsWidth }}
                className={cn(
                  "shrink-0",
                  // Mobile stacks the comments as a section under the editor;
                  // narrow hosts float them over the editor's right edge —
                  // a docked column would squeeze the editor to nothing.
                  isMobile
                    ? "h-2/5 w-full border-t border-border"
                    : floatComments
                      ? "absolute inset-y-0 right-0 z-20 max-w-[85%] border-l border-border bg-background shadow-lg"
                      : "border-l border-border"
                )}
              />
            </>
          )}
        </div>
      )}
    </ArtifactPanelFrame>
  );
}

function ArtifactPanelDrawer({
  onClose,
  children,
}: {
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Drawer
      open={true}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      direction="bottom"
    >
      <DrawerContent
        data-testid="task-artifact-drawer"
        className="h-[92dvh] overflow-hidden p-0 data-[vaul-drawer-direction=bottom]:max-h-[92dvh] data-[vaul-drawer-direction=bottom]:rounded-t-lg"
      >
        <DrawerHeader className="sr-only">
          <DrawerTitle>Task artifact</DrawerTitle>
          <DrawerDescription>View and edit the selected task artifact.</DrawerDescription>
        </DrawerHeader>
        {/* Ends above the floating mobile nav, so it covers neither the outline nor the comments. */}
        <div className="min-h-0 flex-1 overflow-hidden pb-(--mobile-nav-clearance)">{children}</div>
      </DrawerContent>
    </Drawer>
  );
}

function ArtifactPanelFrame({
  widthCss,
  isMobile,
  compact,
  fullPage = false,
  children,
}: {
  widthCss?: string;
  isMobile: boolean;
  compact: boolean;
  fullPage?: boolean;
  children: ReactNode;
}) {
  if (fullPage) {
    return (
      <div
        data-testid="task-artifact-panel-frame"
        className="flex h-svh min-h-0 flex-col bg-background"
      >
        {children}
      </div>
    );
  }

  return (
    <div
      data-testid="task-artifact-panel-frame"
      style={isMobile || compact ? undefined : { width: widthCss ?? "0px" }}
      className={cn(
        "flex h-full min-h-0 flex-col bg-background",
        isMobile || compact
          ? "min-w-0 flex-1"
          : "shrink-0 border-r border-border"
      )}
    >
      {children}
    </div>
  );
}
