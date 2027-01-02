"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import { toast } from "@/lib/toast";
import { TaskArtifactPanelSkeleton } from "@/components/blocks/artifacts/task-artifact-panel-skeleton";
import { TaskArtifactPanelHeader } from "@/components/blocks/artifacts/task-artifact-panel-header";
import { HtmlArtifactFrame, PRINT_MESSAGE } from "@/components/blocks/artifacts/html-artifact-frame";
import { ArtifactDocEditor } from "@/components/blocks/artifacts/artifact-editor";
import { ArtifactTitleInput } from "@/components/blocks/artifacts/artifact-title-input";
import { UNTITLED_ARTIFACT_NAME, useArtifactNameAutosave } from "@/lib/artifacts/hooks/use-artifact-name-autosave";
import { ArtifactVersionCompareView, ArtifactVersionView, ArtifactVersionsRail, type ComparePair } from "@/components/blocks/artifacts/artifact-versions";
import type { ArtifactVersion } from "@/convex/artifacts/lib/validators";
import {
  ArtifactCommentsRail,
  type CommentSort,
  type PendingArtifactComment,
} from "@/components/blocks/artifacts/artifact-comments/artifact-comments-rail";
import {
  readCommentPrefs,
  writeCommentPrefs,
} from "@/components/blocks/artifacts/artifact-comments/lib/comment-prefs";
import { readCommentPlacement, scrollToComment, useCommentDecorations } from "@/components/blocks/artifacts/artifact-comments/comment-decorations";
import { CommentSelectionArea } from "@/components/blocks/artifacts/artifact-comments/comment-selection-area";
import { SendCommentsToThreadMenu } from "@/components/blocks/artifacts/artifact-comments/send-comments-to-thread-menu";
import {
  composeArtifactCommentsMessage,
  filterOpenCommentThreads,
} from "@/lib/threads/artifact-comments-handoff";
import {
  locateAnchorLines,
  type CommentAnchor,
} from "@/components/blocks/artifacts/artifact-comments/lib/locate-anchor";
import { useArtifactComments } from "@/lib/artifacts/hooks/use-artifact-comments";
import { appRoute, href, useRouteParams, type RouteTarget } from "@/lib/navigation";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useElementWidth } from "@/hooks/browser/use-element-width";
import { useResizePanel } from "@/hooks/ui/use-resize-panel";
import { useToolbarHeight } from "@/hooks/ui/use-toolbar-height";
import { SidebarResizeHandle } from "@/components/custom/sidebar-resize-handle";
import { ARTIFACT_COMMENTS_RESIZE_BOUNDS, ARTIFACT_DETAILS_OPEN_STORAGE_KEY, ARTIFACT_DETAILS_RESIZE_BOUNDS } from "@/lib/tasks/constants";
import { useTaskArtifact } from "@/lib/artifacts/hooks/use-task-artifacts";
import { copyArtifactDocOnPrint, downloadArtifact, downloadMarkdownArtifact, printArtifactDoc } from "@/lib/artifacts/download-artifact";
import { cn } from "@/lib/utils";
import type { Id } from "@/convex/_generated/dataModel";
import { readLocalString, writeLocalString } from "@/lib/browser/local-storage";

// Editor content defaults to a narrow readable measure; the header toggle
// switches to full width and the choice persists across artifacts/sessions.
const FULL_WIDTH_STORAGE_KEY = "task-artifact-full-width";
const VERSIONS_RAIL_WIDTH = 288;
// The width a docked history rail leaves a comparison; below it the rail floats (docs/specs/project-artifacts.md#comparing-versions).
const COMPARE_MIN_WIDTH = 480;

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
  onUpdateArtifact: (args: { artifactId: Id<"artifacts">; name: string }) => Promise<void>;
  disabled?: boolean;
  // Task context for the send-comments-to-thread action; the menu is hidden
  // when any of these are missing.
  projectId?: Id<"projects">;
  taskId?: Id<"tasks">;
  taskRefId?: string;
  /** Host-owned thread switch for the send action (thread workspace, OS-1716). */
  onNavigateToThread?: (threadId: Id<"cliThreads">) => void;
  /** A comment or reply to open the rail on, e.g. from a notification. */
  focusCommentId?: string;
  /** The details sidebar (full page): a docked rail on wide screens, a drawer on mobile, behind the header's Details button. */
  details?: (actions: { openHistory: () => void }) => ReactNode;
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
  focusCommentId,
  details,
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
        <TaskArtifactPanelSkeleton details={Boolean(details)} />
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
      focusCommentId={focusCommentId}
      details={details}
    />
  );

  if (!useDrawer) {
    return panelContent;
  }

  return (
    <ArtifactPanelDrawer onClose={onClose}>{panelContent}</ArtifactPanelDrawer>
  );
}

/** The editor's rendered doc, which a print copies. */
function findRenderedDoc(container: HTMLElement | null) {
  return container?.querySelector("[data-task-description-editor]");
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
  focusCommentId,
  details,
}: {
  artifact: NonNullable<ReturnType<typeof useTaskArtifact>>;
  widthCss?: string;
  compact: boolean;
  fullPage: boolean;
  backTarget?: RouteTarget;
  isMobile: boolean;
  onClose: () => void;
  onUpdateArtifact: (args: { artifactId: Id<"artifacts">; name: string }) => Promise<void>;
  disabled: boolean;
  projectId?: Id<"projects">;
  taskId?: Id<"tasks">;
  taskRefId?: string;
  onNavigateToThread?: (threadId: Id<"cliThreads">) => void;
  focusCommentId?: string;
  details?: (actions: { openHistory: () => void }) => ReactNode;
}) {
  const params = useRouteParams<{ organizationSlug?: string; projectAlias?: string }>();
  const isHtml = artifact.contentType === "html";
  // One autosave feeds the header's name and, on a Markdown project artifact, the title above the doc.
  const name = useArtifactNameAutosave({ artifact, onUpdateArtifact, disabled });
  const showTitle = !isHtml && !artifact.taskId;
  // A new, empty document starts in its name, as in Notion and Linear.
  const startInName = !disabled && artifact.name === UNTITLED_ARTIFACT_NAME && !artifact.content;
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
  // A task artifact's page names its task; a project artifact's, its folder or the Artifacts page.
  const taskBreadcrumb = !fullPage || !params.organizationSlug
    ? null
    : taskRefId
      ? appRoute.task(params.organizationSlug, taskRefId)
      : !artifact.taskId && params.projectAlias
        ? appRoute.projectArtifacts(params.organizationSlug, params.projectAlias, artifact.folder?._id)
        : null;
  const fullPageHref =
    params.organizationSlug && params.projectAlias
      ? href(appRoute.projectArtifact(params.organizationSlug, params.projectAlias, artifact._id))
      : null;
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

  // Version history (docs/specs/project-artifacts.md#versions) takes the comments rail's slot.
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [viewedVersion, setViewedVersion] = useState<ArtifactVersion | null>(null);
  // A comparison covers the viewed version, which its Exit returns to.
  const [comparePair, setComparePair] = useState<ComparePair | null>(null);

  // Details (docs/specs/project-artifacts.md#artifact-sidebar): wide screens remember the rail; mobile opens a drawer each time.
  const [isDetailsDocked, setIsDetailsDocked] = useState(() => readLocalString(ARTIFACT_DETAILS_OPEN_STORAGE_KEY) !== "false");
  const [isDetailsDrawerOpen, setIsDetailsDrawerOpen] = useState(false);
  const isDetailsOpen = isMobile ? isDetailsDrawerOpen : isDetailsDocked;
  const toggleDetails = () => {
    if (isMobile) return setIsDetailsDrawerOpen(!isDetailsDrawerOpen);
    setIsDetailsDocked(!isDetailsDocked);
    writeLocalString(ARTIFACT_DETAILS_OPEN_STORAGE_KEY, String(!isDetailsDocked));
  };
  const detailsContainerRef = useRef<HTMLDivElement>(null);
  const detailsResize = useResizePanel(detailsContainerRef, { bounds: ARTIFACT_DETAILS_RESIZE_BOUNDS });
  const detailsContent = details?.({
    openHistory: () => {
      setIsDetailsDrawerOpen(false);
      setIsHistoryOpen(true);
    },
  });

  // The live doc as Markdown, else the stored copy (HTML, or a read-only copy with no live doc).
  const currentMarkdown = () => liveMarkdownRef.current?.() ?? artifact.content;

  const isDownloadingRef = useRef(false);
  const handleDownload = async () => {
    if (isHtml) {
      if (!downloadArtifact(currentMarkdown(), artifact.fileName, artifact.contentType)) toast.error("Could not download artifact");
      return;
    }
    // Markdown with images downloads as a zip, after fetching them (docs/specs/task-artifacts.md#images).
    if (isDownloadingRef.current) return;
    isDownloadingRef.current = true;
    try {
      await toast.busy("Preparing download…", { errorMessage: "Could not download artifact" }).then(async () => {
        if (!(await downloadMarkdownArtifact(currentMarkdown(), artifact.fileName))) throw new Error("The browser couldn't save the file.");
      });
    } finally {
      isDownloadingRef.current = false;
    }
  };

  // The browser's print dialog saves the PDF; Cmd/Ctrl+P on an open markdown artifact prints its doc too
  // (docs/specs/task-artifacts.md#download-as-pdf).
  const htmlFrameRef = useRef<HTMLIFrameElement>(null);
  // Not while an earlier version is on screen: the hidden current doc would print instead.
  const isViewingVersion = viewedVersion !== null || comparePair !== null;
  useEffect(
    () =>
      isHtml || isViewingVersion ? undefined : copyArtifactDocOnPrint(() => findRenderedDoc(editorScrollContainerRef.current), artifact.name),
    [isHtml, isViewingVersion, artifact.name]
  );
  const handleDownloadPdf = () => {
    if (isHtml) return htmlFrameRef.current?.contentWindow?.postMessage(PRINT_MESSAGE, "*");
    const doc = findRenderedDoc(editorScrollContainerRef.current);
    if (doc) void printArtifactDoc(doc, artifact.name);
    else toast.error("The artifact is still loading");
  };

  // --- Artifact comments (markdown artifacts only; see docs/specs/artifact-comments.md)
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
    isLoading: commentsLoading,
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
  // Comments need the current doc, so opening them closes history and its viewed version.
  // `persist: false` opens the rail for this visit only.
  const openComments = useCallback((persist = true) => {
    setViewedVersion(null);
    setComparePair(null);
    setIsHistoryOpen(false);
    if (persist) setCommentsOpen(true);
    else setIsCommentsOpen(true);
  }, [setCommentsOpen]);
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

  const setShowResolved = useCallback((show: boolean) => {
    setShowResolvedState(show);
    writeCommentPrefs({ showResolved: show });
  }, []);
  const setCommentSort = useCallback((sort: CommentSort) => {
    setCommentSortState(sort);
    writeCommentPrefs({ sort });
  }, []);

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
        return positions;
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

  // The rail scrolls a thread's card on each request.
  // `focus` also moves keyboard focus to the card, as after a notification's link.
  const [railScroll, setRailScroll] = useState<{ id: Id<"artifactComments">; seq: number; focus?: boolean } | null>(null);
  const scrollRailTo = useCallback(
    (id: Id<"artifactComments">, focus = false) => setRailScroll((previous) => ({ id, seq: (previous?.seq ?? 0) + 1, focus })),
    []
  );

  const activateComment = useCallback(
    (commentId: Id<"artifactComments">) => {
      setActiveCommentId(commentId);
      openComments();
      scrollRailTo(commentId);
    },
    [openComments, scrollRailTo]
  );

  /** The Comment button's and Mod+Alt+M's action. An open draft keeps its quote; asking again refocuses it. */
  const openPendingComment = useCallback(
    (anchor: CommentAnchor) => {
      openComments();
      if (!pendingComment) return setPendingComment({ anchor });
      // After the commit: a rail history hid can't take focus until it shows again.
      requestAnimationFrame(() => commentsContainerRef.current?.querySelector<HTMLTextAreaElement>("[data-pending-comment] textarea")?.focus());
    },
    [pendingComment, openComments]
  );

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

  /** Scroll to a comment's highlight. From Markdown source, a placed one shows the rich text first. */
  const revealHighlight = (id: Id<"artifactComments">) => {
    if (!isSourceMode) return scrollToHighlight(id);
    if (!anchorPositions.has(id) || !leaveSourceMode()) return;
    requestAnimationFrame(() => scrollToHighlight(id));
  };

  // A notification's comment opens the rail on its thread, for this visit only (docs/specs/notifications.md#artifact-comments).
  const focusedThread = focusCommentId
    ? threads.find((t) => t.root._id === focusCommentId || t.replies.some((r) => r._id === focusCommentId))
    : undefined;
  const focusedRootId = focusedThread?.root._id;
  const focusedResolved = focusedThread?.root.status === "resolved";
  const appliedFocusRef = useRef<string | undefined>(undefined);
  const focusRequestRef = useRef<{ id: Id<"artifactComments">; resolved: boolean; editor: Editor | null; wasActive: boolean; focused: boolean } | null>(null);
  useEffect(() => {
    // Back to a URL without one: going Forward applies it again.
    if (!focusCommentId) appliedFocusRef.current = undefined;
    if (!focusCommentId || appliedFocusRef.current === focusCommentId) return;
    if (!focusedRootId) {
      // A deleted comment: show the ones left, and say why none is picked.
      if (commentsLoading || isHtml) return;
      appliedFocusRef.current = focusCommentId;
      focusRequestRef.current = null;
      setActiveCommentId(null);
      openComments(false);
      toast.info("This comment was deleted.");
      return;
    }
    appliedFocusRef.current = focusCommentId;
    if (focusedResolved) setShowResolvedState(true);
    setActiveCommentId(focusedRootId);
    openComments(false);
    focusRequestRef.current = { id: focusedRootId, resolved: focusedResolved, editor: null, wasActive: false, focused: false };
  }, [focusCommentId, focusedRootId, focusedResolved, openComments, commentsLoading, isHtml]);
  // Scroll once the thread is active and shown, the current doc shows, and the rail's placement copy matches this
  // editor's, so the rail's order is final. Once per editor, so the live editor replacing a read copy scrolls again;
  // picking another comment ends it.
  useEffect(() => {
    const request = focusRequestRef.current;
    if (!request) return;
    if (activeCommentId !== request.id) {
      if (request.wasActive) focusRequestRef.current = null;
      return;
    }
    request.wasActive = true;
    if ((request.resolved && !showResolved) || isViewingVersion || !isCommentsOpen) return;
    if (!liveEditor || liveEditor.isDestroyed || liveEditor === request.editor) return;
    const placement = readCommentPlacement(liveEditor);
    const synced = anchoredComments.every((c) => {
      if (c.hidden) return true;
      const placed = placement.get(c.id);
      return placed === undefined ? false : placed ? anchorPositions.has(c.id) : detachedIds.has(c.id);
    });
    if (!synced) return;
    request.editor = liveEditor;
    // Focus once per link: a replacement editor scrolls again but leaves focus where the reader put it.
    scrollRailTo(request.id, !request.focused);
    request.focused = true;
    if (placement.get(request.id)) revealHighlight(request.id);
  });

  const rootCommentCount = threads.length;
  const showCommentsToggle = !isHtml && (rootCommentCount > 0 || !disabled);

  // Keep the comments-rail header exactly as tall as the editor toolbar so
  // their bottom borders form one continuous line.
  const toolbarHeight = useToolbarHeight(
    editorScrollContainerRef,
    !isHtml && (isCommentsOpen || isHistoryOpen || (Boolean(details) && isDetailsDocked)),
    liveEditor
  );

  // Where focus goes in the rail: its selected row, its first, or the rail itself while rows load (it passes focus on).
  const railTarget = () => {
    const rail = commentsContainerRef.current?.querySelector<HTMLElement>('aside[aria-label="Version history"]');
    return rail?.querySelector<HTMLElement>('ol button[aria-current="true"]') ?? rail?.querySelector<HTMLElement>("ol button") ?? rail ?? null;
  };
  const moreActions = () =>
    commentsContainerRef.current?.closest('[data-testid="task-artifact-panel-frame"]')?.querySelector<HTMLElement>('button[aria-label="More actions"]');
  // Set when a comparison's floating rail closes, so Exit docks it again; hiding it from the menu clears it.
  const redockOnExit = useRef(false);
  // Closing the rail keeps a viewed version; its banner's Back to current leaves it.
  const toggleHistory = () => {
    redockOnExit.current = false;
    setIsHistoryOpen(!isHistoryOpen);
  };
  // Once the menu that opened it lets go of focus.
  const focusHistory = () => railTarget()?.focus();
  // Focus on the banner would drop to the page: hand it to the open rail's rows, else the menu that opens it.
  const leaveBanner = useCallback((leave: () => void) => {
    const active = document.activeElement;
    const hadBannerFocus = active === document.body || active?.closest("[data-artifact-version-view]") != null;
    leave();
    if (!hadBannerFocus) return;
    requestAnimationFrame(() => {
      (railTarget() ?? moreActions())?.focus();
    });
  }, []);
  const backToCurrent = useCallback(() => leaveBanner(() => setViewedVersion(null)), [leaveBanner]);
  const exitCompare = useCallback(
    () =>
      leaveBanner(() => {
        setComparePair(null);
        if (redockOnExit.current) setIsHistoryOpen(true);
        redockOnExit.current = false;
      }),
    [leaveBanner]
  );
  // The rail's next pick replaces a side that can't be loaded.
  const keepCompareSide = useCallback(
    (keepId: Id<"artifactVersions">) => setComparePair((pair) => (pair && pair.pinnedId !== keepId ? { ...pair, pinnedId: keepId } : pair)),
    []
  );
  // Live comments never sit beside an old version.
  const showComments = isCommentsOpen && !isHistoryOpen && !isViewingVersion;
  const toggleComments = () => (showComments ? setCommentsOpen(false) : openComments());
  // A comparison needs more room than a version: where a docked rail would leave it too little, the rail floats.
  const floatHistory =
    floatComments || (comparePair !== null && commentsContainerWidth !== null && commentsContainerWidth - VERSIONS_RAIL_WIDTH < COMPARE_MIN_WIDTH);
  // A floating or mobile rail would cover the version's banner, Restore included.
  const closeFloatingRail = () => {
    if (!(floatHistory || isMobile)) return;
    // The focused row leaves with the rail: hand focus to the version's banner.
    const hadRailFocus = document.activeElement?.closest('aside[aria-label="Version history"]') != null;
    setIsHistoryOpen(false);
    // Only a comparison floats a rail that would dock: it was docked when Compare started.
    redockOnExit.current = comparePair !== null && !floatComments && !isMobile;
    if (hadRailFocus) {
      requestAnimationFrame(() => (commentsContainerRef.current?.querySelector<HTMLElement>("[data-version-back]") ?? moreActions())?.focus());
    }
  };
  const selectVersion = (version: ArtifactVersion | null) => {
    setViewedVersion(version);
    if (version) closeFloatingRail();
  };
  // Starting keeps a floating rail open to pick the pair; a pick closes it.
  const changeCompare = (pair: ComparePair | null) => {
    setComparePair(pair);
    if (pair && comparePair) closeFloatingRail();
  };
  const railClassName = (float: boolean) => cn(
    "shrink-0",
    // Mobile covers the editor below the header, like the task details drawer; narrow hosts float it over
    // the editor's right edge — a docked column would squeeze the editor to nothing.
    isMobile
      ? "absolute inset-0 z-20 w-full bg-background"
      : float
        ? cn(
            "absolute right-0 bottom-0 z-20 max-w-[85%] border-l border-border bg-background shadow-lg",
            // Below a viewed version's banner (h-10), so it never covers Back to current or Restore.
            isViewingVersion ? "top-10" : "top-0"
          )
        : "border-l border-border"
  );
  const historyRail = isHistoryOpen ? (
    <ArtifactVersionsRail
      artifactId={artifact._id}
      selected={viewedVersion}
      onSelect={selectVersion}
      compare={comparePair}
      onCompareChange={changeCompare}
      onClose={isMobile || floatHistory ? closeFloatingRail : undefined}
      // Its border meets the toolbar's, or a viewed version's banner (h-10).
      headerHeight={isMobile ? undefined : isViewingVersion ? 40 : isHtml ? undefined : toolbarHeight}
      headerClassName={!isMobile && isViewingVersion ? "bg-muted" : undefined}
      style={isMobile ? undefined : { width: VERSIONS_RAIL_WIDTH }}
      className={railClassName(floatHistory)}
    />
  ) : null;
  const versionView = comparePair ? (
    <ArtifactVersionCompareView
      artifactId={artifact._id}
      contentType={artifact.contentType}
      pair={comparePair}
      fullWidth={isFullWidth}
      onExit={exitCompare}
      onSideMissing={keepCompareSide}
    />
  ) : viewedVersion ? (
    <ArtifactVersionView
      key={viewedVersion._id}
      artifactId={artifact._id}
      contentType={artifact.contentType}
      version={viewedVersion}
      canRestore={!disabled}
      fullWidth={isFullWidth}
      onBack={backToCurrent}
    />
  ) : null;

  return (
    <ArtifactPanelFrame
      widthCss={widthCss}
      isMobile={isMobile}
      compact={compact}
      fullPage={fullPage}
    >
      <TaskArtifactPanelHeader
        artifact={artifact}
        name={name}
        autoFocusName={startInName && !showTitle}
        disabled={disabled}
        isHtml={isHtml}
        isSourceMode={isSourceMode}
        onToggleSourceMode={() => (isSourceMode ? leaveSourceMode() : setIsSourceMode(true))}
        showWidthToggle={showWidthToggle}
        isFullWidth={isFullWidth}
        onToggleFullWidth={toggleFullWidth}
        fullPage={fullPage}
        fullPageHref={fullPageHref}
        backTarget={backTarget}
        onDownload={handleDownload}
        onDownloadPdf={handleDownloadPdf}
        showCommentsToggle={showCommentsToggle}
        isCommentsOpen={showComments}
        onToggleComments={toggleComments}
        isHistoryOpen={isHistoryOpen}
        onToggleHistory={toggleHistory}
        onFocusHistory={focusHistory}
        isViewingVersion={isViewingVersion}
        rootCommentCount={rootCommentCount}
        onClose={onClose}
        taskBreadcrumb={taskBreadcrumb}
        folder={artifact.folder ?? undefined}
        taskRefId={taskRefId}
        isDetailsOpen={isDetailsOpen}
        onToggleDetails={details ? toggleDetails : undefined}
      />

      <div ref={detailsContainerRef} className="flex min-h-0 flex-1">
        {isHtml ? (
          // html artifacts are render-only in-app; content edits happen via MCP/CLI.
          <div ref={commentsContainerRef} className={cn("relative flex min-h-0 min-w-0 flex-1", isMobile && "flex-col")}>
            {versionView ?? <HtmlArtifactFrame ref={htmlFrameRef} html={artifact.content} title={artifact.name} printable />}
            {historyRail}
          </div>
        ) : (
          <div
            ref={commentsContainerRef}
            className={cn("relative flex min-h-0 min-w-0 flex-1", isMobile && "flex-col")}
          >
            {versionView}
            {/* Hidden, not unmounted, behind a viewed version, so the live doc stays joined. */}
            <div
              ref={editorScrollContainerRef}
              className={cn("flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden", versionView && "hidden")}
            >
              <CommentSelectionArea
                editor={liveEditor}
                disabled={disabled}
                isSourceMode={isSourceMode}
                onComment={openPendingComment}
                onActivateComment={activateComment}
              >
                <ArtifactDocEditor
                  artifactId={artifact._id}
                  projectId={artifact.projectId}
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
                  titleInput={
                    showTitle ? (
                      <ArtifactTitleInput
                        value={name.nameInputValue}
                        onChange={name.setNameInputValue}
                        disabled={disabled}
                        autoFocus={startInName}
                        onEnter={() => liveEditor?.commands.focus("start")}
                      />
                    ) : undefined
                  }
                />
              </CommentSelectionArea>
            </div>
            {historyRail}
            {/* Kept mounted, hidden, while history holds the slot, so a draft keeps its text. */}
            {isCommentsOpen && (
              <>
                {showComments && !isMobile && !floatComments && (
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
                  scrollRequest={railScroll}
                  onActivate={(id) => {
                    setActiveCommentId(id);
                    revealHighlight(id);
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
                  onClose={isMobile ? () => setCommentsOpen(false) : undefined}
                  headerHeight={isMobile ? undefined : toolbarHeight}
                  style={isMobile ? undefined : { width: floatComments ? commentsResize.width : dockedCommentsWidth }}
                  className={cn(railClassName(floatComments), !showComments && "hidden")}
                />
              </>
            )}
          </div>
        )}
        {detailsContent && !isMobile && isDetailsDocked ? (
          <>
            <SidebarResizeHandle
              ariaLabel="Resize details panel"
              currentWidth={detailsResize.width}
              bounds={ARTIFACT_DETAILS_RESIZE_BOUNDS}
              expandDirection="left"
              onResizeMouseDown={detailsResize.handleMouseDown}
              onResizeByStep={detailsResize.adjustWidthBy}
              className="relative z-10 -mr-1 shrink-0"
            />
            <aside aria-label="Artifact details" style={{ width: detailsResize.width }} className="flex shrink-0 flex-col border-l border-border">
              {/* Matches the Comments rail's header, its border on the toolbar's. */}
              <div className="flex h-10 shrink-0 items-center border-b border-border px-5" style={toolbarHeight && !isHtml ? { height: toolbarHeight } : undefined}>
                <h2 className="text-sm font-medium text-foreground">Properties</h2>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-5">{detailsContent}</div>
            </aside>
          </>
        ) : null}
      </div>
      {detailsContent && isMobile ? (
        <Sheet open={isDetailsDrawerOpen} onOpenChange={setIsDetailsDrawerOpen}>
          <SheetContent aria-describedby={undefined} className="gap-0 data-[side=right]:w-full p-0" onOpenAutoFocus={(event) => event.preventDefault()}>
            <SheetTitle className="sr-only">Artifact details</SheetTitle>
            {/* h-14 centers the title on the sheet's Close button. */}
            <div className="flex h-14 shrink-0 items-center border-b border-border px-5">
              <h2 className="text-sm font-medium text-foreground">Properties</h2>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-5 pb-(--mobile-nav-clearance)">{detailsContent}</div>
          </SheetContent>
        </Sheet>
      ) : null}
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
  const contentRef = useRef<HTMLDivElement>(null);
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
        ref={contentRef}
        // The drawer takes Escape first; a viewed version goes back to current before the drawer closes.
        onEscapeKeyDown={(event) => {
          const back = contentRef.current?.querySelector<HTMLElement>("[data-artifact-version-view] [data-version-back]");
          if (!back) return;
          event.preventDefault();
          back.click();
        }}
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
        // Ends above the floating mobile nav, like the drawer, so it covers neither the editor nor the comments.
        className={cn("flex h-svh min-h-0 flex-col bg-background", isMobile && "pb-(--mobile-nav-clearance)")}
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
