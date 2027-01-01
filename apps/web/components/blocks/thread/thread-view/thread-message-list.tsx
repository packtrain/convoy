"use client";

import type { SteeredUserMessage } from "@/components/blocks/thread/message-parts/steered-message-part";
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ComponentProps,
  type FocusEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { BackgroundTasksStatus } from "@/components/blocks/background-tasks";
import { EditLastMessage } from "../edit-last-message";
import { InlineForkSlot } from "../inline-forks";
import { resolveRunModel } from "../run-model";
import type { ThreadComposer } from "../thread-composer";
import type { EditCliMessageOptions } from "@/lib/threads/hooks/use-cli-messages";
import { ArrowRight, ChevronDown, Pencil, RotateCcw, Terminal } from "lucide-react";
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
  type ConversationHandle,
} from "@/components/ai-elements/conversation";
import { useStickToBottomContext } from "use-stick-to-bottom";
import { flushSync } from "react-dom";
import {
  Message,
  MessageContent,
} from "@/components/ai-elements/message";
import { useThreadChecks } from "@/components/blocks/checks";
import { AssistantCliMessage } from "@/components/blocks/thread/assistant-cli-thread-message";
import { releaseOffscreenRows, renderEveryOffscreenRow } from "@/components/blocks/thread/message-parts/components/offscreen-rows";
import { UserAskUserQuestionResponse } from "@/components/blocks/thread/message-parts/components/user-ask-user-question-response";
import { UserMessageFooter } from "@/components/blocks/thread/message-parts/components/user-message-footer";
import {
  AutomatedSenderBadge,
  automatedSender as toAutomatedSender,
  MessageScheduledBySelfBadge,
  MessageSentByBadge,
  StoppedByThreadLink,
} from "@/components/blocks/thread/message-sent-by-badge";
import { UserMessageText } from "@/components/blocks/thread/message-parts/components/user-message-text";
import { QuoteSelectionButton } from "@/components/blocks/thread/thread-quotes";
import { ResponseAttachments } from "@/components/blocks/thread/response-attachments";
import { AnnotationNotes } from "@/components/blocks/thread/image-annotations";
import { ThreadTaskPillLink } from "@/components/blocks/thread/thread-task-link";
import { AttachedIssuePill, AttachedPullRequestPill, type OpenPullRequest } from "@/components/blocks/integrations";
import { ThreadArtifactPill } from "@/components/blocks/thread/thread-artifact-pill";
import { WorktreeSetupBlockedCallout } from "@/components/blocks/worktree-setups";
import { BASH_ICON_CLASS, BASH_TITLE_CLASS } from "@/components/blocks/workflows/workflow-wait-card";
import {
  DANGER_CALLOUT_ACTION_CLASS,
  DangerCallout,
} from "@/components/custom/danger-callout";
import { Spinner } from "@/components/custom/spinner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { Id } from "@/convex/_generated/dataModel";
import type {
  CliStopConfirmation,
  CliThreadBackgroundTasks,
  CliRunDiffFile,
  CliRunDiffSummaryPreview,
} from "@/convex/lib/contracts/validators";
import type {
  AskUserQuestionResponseMap,
  AskUserQuestionResponsePayload,
} from "@/lib/ai-tools/ask-user-question";
import type { UseCliMessagesResult } from "@/lib/threads/hooks/use-cli-messages";
import { unapprovedWorktreeSetupRepoKey } from "@/lib/cli-stream-ui/runtime-notices";
import { DiffWorkerPool } from "@/lib/code-highlighting/diff-worker-pool";
import { splitQueueStrip } from "@/lib/threads/message-rows";
import type { PlanDecision } from "@/lib/threads/plan-decision";
import { CLI_TYPE_MAP, type CliModel, type CliTypeSlug } from "@/lib/threads/types";
import type { AvailableCliInfo } from "@/lib/cli-runtime-ui/contracts";
import { getCliKeyType, getCliTriggerLabel, getOtherKeyModels, renderCliIcon, splitCliModelKey } from "@/lib/cli-runtime-ui/registry";
import { formatKeyUsageLimit } from "@/lib/cli-stream-ui";
import { useMinuteClock } from "@/lib/threads/hooks/use-minute-clock";
import { findKeyUsageLimit } from "@/convex/cli/lib/keyUsageLimits";
import type { CliKeyUsageLimit } from "@/convex/lib/contracts/validators";
import { InlineCode } from "../message-parts/runtime-notice-part";
import { ToolSurface } from "../message-parts/components/tool-surface";
import type { ContinueOnKey } from "./use-thread-detail-message-actions";

type ThreadDetailMessage = UseCliMessagesResult["envelopes"][number];
type SwitchModel = { cliType: CliTypeSlug; model?: string; label?: string };
type ModelSwitch = { from: SwitchModel; to: SwitchModel };

function modelSwitches(
  messages: ThreadDetailMessage[],
  states: UseCliMessagesResult["renderStateByMessageId"],
) {
  const switches = new Map<string, ModelSwitch>();
  let previous: SwitchModel | undefined;
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const { cliType } = message;
    const run = resolveRunModel(message, states.get(message._id)?.metadata);
    // Compare catalog values: a reported provider id equals the slot that ran it (OS-3133).
    const value = run.option?.value ?? run.model;
    const model = value && (message.status !== "streaming" || run.reported)
      ? splitCliModelKey(cliType, value).model
      : undefined;
    const label = model && model !== "default" ? run.option?.label ?? run.model : undefined;
    const current = { cliType, model, label };
    if (previous && (previous.cliType !== cliType || (previous.label && label && previous.model !== model))) {
      switches.set(message._id, { from: previous, to: current });
    }
    previous = current;
  }
  return switches;
}

function SwitchModelLabel({ cliType, label }: SwitchModel) {
  return (
    <span className="flex min-w-0 items-center gap-1">
      {renderCliIcon(cliType, "size-3.5 shrink-0") ?? <Terminal className="size-3.5 shrink-0" />}
      <span className="truncate">{label ?? "Not reported"}</span>
    </span>
  );
}

function ModelSwitchDivider({ from, to, timestamp }: ModelSwitch & { timestamp: number }) {
  const date = new Date(timestamp);
  const describeModel = ({ cliType, label }: SwitchModel) => `${CLI_TYPE_MAP[cliType]} (${label ?? "Not reported"})`;
  const fromName = describeModel(from);
  const toName = describeModel(to);
  return (
    <div
      role="separator"
      aria-label={`Switched from ${fromName} to ${toName}`}
      title={`${fromName} → ${toName}`}
      className="flex w-full min-w-0 items-center gap-2 py-2 text-xs text-muted-foreground"
    >
      <span className="h-px flex-1 bg-border" />
      <SwitchModelLabel {...from} />
      <span className="shrink-0">→</span>
      <SwitchModelLabel {...to} />
      <time className="shrink-0 tabular-nums" dateTime={date.toISOString()}>
        · {date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}
      </time>
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

export type ThreadDetailTaskLink = NonNullable<ThreadDetailMessage["task"]>;

const EMPTY_RESPONSE_MAP = new Map<string, AskUserQuestionResponsePayload>();
const EMPTY_RESPONSES: AskUserQuestionResponseMap = {};
const CLI_OFFLINE_PENDING_LABEL = "Queued until the CLI reconnects";

const THREAD_MESSAGE_ROW_STYLE = {
  contentVisibility: "auto",
  containIntrinsicSize: "240px",
} satisfies CSSProperties;

/** A row back from far keeps its far height while `content-visibility` skips it, not 240 px. */
function rowStyle(returnedHeight: number | undefined): CSSProperties {
  return returnedHeight === undefined
    ? THREAD_MESSAGE_ROW_STYLE
    : { ...THREAD_MESSAGE_ROW_STYLE, containIntrinsicSize: `auto ${returnedHeight}px` };
}

/**
 * Heights of rows that were far and render again. Without them, rows coming back
 * above the reader grew to 240 px, the anchor corrected, they went far again: a loop.
 */
function useReturnedRowHeights(
  far: ReadonlyMap<string, number> | undefined,
  shown: readonly { _id: string }[]
): ReadonlyMap<string, number> {
  const [seen, setSeen] = useState({ far, returned: new Map<string, number>() as ReadonlyMap<string, number> });
  const shownIds = new Set(shown.map((message) => message._id));
  const left = [...seen.returned.keys()].some((id) => !shownIds.has(id));
  if (seen.far === far && !left) return seen.returned;
  const returned = new Map(seen.returned);
  if (seen.far !== far) seen.far?.forEach((height, id) => returned.set(id, height));
  far?.forEach((_, id) => returned.delete(id));
  // Kept for shown rows only: a row the window let go comes back measured anew.
  [...returned.keys()].forEach((id) => shownIds.has(id) || returned.delete(id));
  setSeen({ far, returned });
  return returned;
}

/**
 * Cmd/Ctrl+P (OS-1748): the transcript lives inside the shell's fixed-height
 * scrollers, so printing it in place yields one page of the viewport. Copy it
 * into a plain body-level block for the duration of the print — normal flow
 * paginates — and let `app/globals.css` hide the app behind it.
 * Spec: docs/specs/cli-thread-print.md
 */
function usePrintTranscript(hostRef: RefObject<HTMLDivElement | null>, setPrinting: (printing: boolean) => void) {
  useEffect(() => {
    const cloneRef: { current: HTMLElement | null } = { current: null };

    const removeClone = () => {
      cloneRef.current?.remove();
      cloneRef.current = null;
      // Split panes print one copy each, so the flag drops with the last one.
      if (!document.querySelector("[data-print-clone]")) {
        delete document.documentElement.dataset.printing;
      }
    };

    const handleBeforePrint = () => {
      // Download as PDF on an artifact prints that artifact alone (docs/specs/task-artifacts.md#download-as-pdf).
      if (document.documentElement.dataset.printing === "artifact") {
        return;
      }
      const source = hostRef.current?.querySelector("[data-thread-print-root]");
      if (!source) {
        return;
      }
      removeClone();
      // Rows far from the viewport are empty until printed (cli-thread-message-pagination.md#oversized-reply-rule).
      renderEveryOffscreenRow();
      // Far rows mount after the print flag, so their own rows mount rendered.
      flushSync(() => setPrinting(true));
      const clone = document.createElement("div");
      clone.dataset.printClone = "";
      clone.append(source.cloneNode(true));
      clone.querySelectorAll("[data-question-host]").forEach((host) => host.remove());
      document.body.append(clone);
      cloneRef.current = clone;
      document.documentElement.dataset.printing = "thread";
    };

    const handleAfterPrint = () => {
      removeClone();
      setPrinting(false);
      releaseOffscreenRows();
    };

    window.addEventListener("beforeprint", handleBeforePrint);
    // Also fires when the print dialog is cancelled.
    window.addEventListener("afterprint", handleAfterPrint);
    return () => {
      window.removeEventListener("beforeprint", handleBeforePrint);
      window.removeEventListener("afterprint", handleAfterPrint);
      removeClone();
    };
  }, [hostRef, setPrinting]);
}

/** The stopping thread is this one or another (OS-2875). */
const AGENT_STOP_TITLES = {
  self: "Response stopped by this thread's agent",
  other: "Response stopped by another thread's agent",
} as const;

/** Git's error for a base branch deleted before the thread started, with what to do. Spec: docs/specs/cli-worktrees.md#a-deleted-base-branch */
function missingBaseBranchCopy(errorMessage: string) {
  const remote = /^fatal: couldn't find remote ref (\S+)$/.exec(errorMessage.trim());
  if (remote) {
    return {
      title: `Base branch \`${remote[1]}\` wasn't found on the remote`,
      detail: "It may have been deleted or renamed. Start a new thread from another base branch. Retry uses the same one.",
    };
  }
  const local = /^fatal: (?:not a valid object name|invalid reference): '?([^\s']+)'?$/.exec(errorMessage.trim());
  return local && {
    title: `Base branch \`${local[1]}\` wasn't found on this machine`,
    detail: "Start a new thread from another base branch, or turn on Start from origin if the remote has it. Retry uses the same one.",
  };
}

/**
 * Failure copy reads as headline + detail: the first line titles the card, the
 * rest is the body. Spec: docs/specs/cli-thread-failed-message-actions.md
 */
function splitFailureMessage(errorMessage: string | undefined) {
  const missingBase = missingBaseBranchCopy(errorMessage ?? "");
  if (missingBase) return missingBase;
  const [firstLine, ...rest] = (errorMessage ?? "").trim().split("\n");
  return {
    title: firstLine?.trim() || "Message failed",
    detail: rest.join("\n").trim(),
  };
}

function OlderMessagesSkeletonRow({ focusRef, onBlur }: Pick<HistoryCutFocus, "focusRef" | "onBlur">) {
  return (
    <div
      ref={focusRef}
      role="status"
      aria-label="Loading earlier messages"
      tabIndex={-1}
      onBlur={onBlur}
      className="flex w-full flex-col gap-4 py-3 outline-none"
      data-testid="older-messages-skeleton"
      data-older-messages-loading
    >
      <div className="flex w-full items-center gap-3">
        <span className="h-px flex-1 bg-border" />
        <Skeleton className="h-4 w-36" />
        <span className="h-px flex-1 bg-border" />
      </div>
      <div
        className="flex w-full max-w-[95%] flex-col gap-2"
        data-testid="older-messages-skeleton-row"
      >
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-3 w-24" />
      </div>
    </div>
  );
}

interface HistoryCutFocus {
  focusRef: (element: HTMLElement | null) => void;
  onBlur: (event: FocusEvent) => void;
  onActivate: () => void;
  announcement: string;
}

/**
 * The history cut swaps between button and skeleton: focus that was on one moves
 * to the other, and the rows a click showed are announced.
 */
function useHistoryCutFocus(ownRowIds: readonly string[], loading: boolean, showCut: boolean): HistoryCutFocus {
  const held = useRef(false);
  // The list the cut sits in: an embedded fork prefix has no body of its own.
  const list = useRef<HTMLElement | null>(null);
  // The first row shown when the click came; the rows above it once loading ends are the ones it showed.
  const firstBefore = useRef<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const focusRef = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    list.current = element.parentElement;
    // Only when focus fell to the body with the element it was on.
    if (held.current && (document.activeElement === document.body || !document.activeElement)) {
      element.focus({ preventScroll: true });
    }
  }, []);
  const onBlur = useCallback((event: FocusEvent) => {
    if (event.relatedTarget) held.current = false;
  }, []);
  const onActivate = useCallback(() => {
    held.current = document.activeElement?.hasAttribute("data-older-messages-cut") ?? false;
    firstBefore.current = ownRowIds[0] ?? null;
    setAnnouncement("");
  }, [ownRowIds]);
  useEffect(() => {
    const before = firstBefore.current;
    if (before === null || loading) return;
    firstBefore.current = null;
    // -1: the row left the window meanwhile, and the count is unknown.
    const shown = ownRowIds.indexOf(before);
    if (shown > 0) setAnnouncement(`${shown} earlier ${shown === 1 ? "message" : "messages"} shown`);
  }, [ownRowIds, loading]);
  // Nothing replaces the cut once all history is shown: the first row takes focus, for this visit.
  useEffect(() => {
    if (showCut || !held.current || (document.activeElement !== document.body && document.activeElement)) return;
    held.current = false;
    const row = list.current?.querySelector<HTMLElement>("[data-thread-message-row]");
    if (!row) return;
    row.tabIndex = -1;
    row.addEventListener("blur", () => row.removeAttribute("tabindex"), { once: true });
    row.focus({ preventScroll: true });
  }, [showCut]);
  return { focusRef, onBlur, onActivate, announcement };
}

/**
 * While the reader is away from the live end, keeps the row at the top of the
 * viewport in place when rows above it change (OS-2170, OS-3177).
 * Spec: cli-thread-message-pagination.md#reading-position.
 */
function KeepReaderAnchored({ rows, farRows, waiting }: { rows: unknown; farRows: unknown; waiting: boolean }) {
  const { scrollRef, contentRef, state } = useStickToBottomContext();
  const waitingRef = useRef(waiting);
  const reconcileRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!scroller || !content) {
      return;
    }
    let anchor: ReaderAnchor | null = null;
    // The scrollTop a correction set, so its scroll event doesn't re-pick the anchor.
    let corrected: number | null = null;
    // The scrollTop the anchor was measured at: a key or find scroll moves it before its scroll event.
    let measuredAt = 0;
    // This corrects every shift itself, so the browser's own anchoring would double it.
    const overflowAnchor = scroller.style.overflowAnchor;
    scroller.style.overflowAnchor = "none";
    const pick = () => {
      anchor = state.isAtBottom ? null : readerAnchor(scroller);
      measuredAt = scroller.scrollTop;
    };
    const handleScroll = () => {
      if (corrected !== null && Math.abs(scroller.scrollTop - corrected) < 1) {
        corrected = null;
        return;
      }
      corrected = null;
      pick();
      // A scrollbar drag escapes the stick-to-bottom lock a moment after its scroll event.
      if (!anchor) setTimeout(pick, 2);
    };
    const reconcile = () => {
      if (state.isAtBottom) {
        // Before output, layout changes would make Working drift back on the stream spring.
        if (waitingRef.current && state.scrollDifference > 0) {
          state.scrollTop = state.calculatedTargetScrollTop;
        }
        return;
      }
      if (!anchor) return;
      // The reader's own scroll since the anchor was measured stays; only the rows' shift is made up.
      // A drop to the end is the browser clamping after rows above shrank, not the reader.
      const clamped = scroller.scrollTop < measuredAt && scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 1;
      const scrolled = clamped ? 0 : scroller.scrollTop - measuredAt;
      if (scrolled !== 0) anchor = anchor.map((point) => ({ ...point, top: point.top - scrolled }));
      // A row that left hands over to the row enclosing it (a group collapsed), then to
      // the message row below (its message was deleted).
      const held = anchor.find((point) => point.element.isConnected);
      if (held) {
        const shift = offsetIn(scroller, held.element) - held.top;
        if (Math.abs(shift) >= 0.5) {
          scroller.scrollTop += shift;
          corrected = scroller.scrollTop;
        }
      }
      measuredAt = scroller.scrollTop;
      // The reader moved: its scroll event may read as this correction's, so pick where it is now.
      if (scrolled !== 0) {
        pick();
        return;
      }
      const [primary, ...fallbacks] = anchor;
      // Picked again after a handover, or once a far reply's rows render under the reader.
      // A fresh pick can't follow every change: a row that just mounted may still resize.
      if (held !== primary || (primary.element.hasAttribute("data-thread-message-row") && primary.element.querySelector("[data-offscreen-row]"))) {
        pick();
        return;
      }
      // The fallbacks follow growth below the reading point; the row read keeps its target.
      anchor = [primary, ...fallbacks.map((point) => (point.element.isConnected ? { ...point, top: offsetIn(scroller, point.element) } : point))];
    };
    reconcileRef.current = reconcile;
    const observer = new ResizeObserver(reconcile);
    scroller.addEventListener("scroll", handleScroll, { passive: true });
    observer.observe(content);
    return () => {
      reconcileRef.current = null;
      scroller.style.overflowAnchor = overflowAnchor;
      scroller.removeEventListener("scroll", handleScroll);
      observer.disconnect();
    };
  }, [scrollRef, contentRef, state]);
  // A row leaving above and one joining below can keep the content's size: no resize reports it.
  useLayoutEffect(() => {
    waitingRef.current = waiting;
    reconcileRef.current?.();
  }, [rows, farRows, waiting]);
  return null;
}

type AnchorPoint = { element: Element; top: number };
/** The row being read, then the rows enclosing it, then the next message row. */
type ReaderAnchor = AnchorPoint[];

/** An element's top, from the scroller's viewport top. */
function offsetIn(scroller: HTMLElement, element: Element): number {
  return element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
}

/** Index of the first of `elements`, in layout order, whose bottom is below `y`. */
function firstBelow(elements: ArrayLike<Element>, y: number): number {
  let low = 0;
  let high = elements.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (elements[middle].getBoundingClientRect().bottom > y) high = middle;
    else low = middle + 1;
  }
  return low;
}

/**
 * The row at the top of the viewport, descending into a reply's rows and a
 * group's tools while the first one below the top is on screen; see ReaderAnchor.
 */
function readerAnchor(scroller: HTMLElement): ReaderAnchor | null {
  const viewportTop = scroller.getBoundingClientRect().top;
  const viewportBottom = viewportTop + scroller.clientHeight;
  const rows = scroller.querySelectorAll("[data-thread-message-row]");
  const index = firstBelow(rows, viewportTop);
  let element: Element | undefined = rows[index];
  if (!element) {
    return null;
  }
  const path = [element];
  // `OffscreenRows` rows are flat siblings, so the first one's parent lists them.
  for (;;) {
    const list: HTMLCollection | undefined = element.querySelector("[data-offscreen-row]")?.parentElement?.children;
    const inner: Element | undefined = list?.[firstBelow(list, viewportTop)];
    if (!inner || inner.getBoundingClientRect().top >= viewportBottom) break;
    element = inner;
    path.unshift(element);
  }
  const next = rows[index + 1];
  return [...path, ...(next ? [next] : [])].map((point) => ({ element: point, top: offsetIn(scroller, point) }));
}

/** Stand-in stream while a thread's first message page loads (OS-1434). */
export function LoadingMessagesPlaceholder() {
  return (
    // Same 200ms hold as the thread skeleton: a fast load shows nothing.
    <div
      className="flex w-full flex-col gap-6 animate-in fade-in delay-200 fill-mode-backwards"
      data-testid="messages-loading-skeleton"
    >
      <div className="ml-auto flex w-full max-w-[95%] flex-col gap-2">
        <Skeleton className="ml-auto h-10 w-48 rounded-lg" />
        <Skeleton className="ml-auto h-3 w-24" />
      </div>
      <div className="flex w-full max-w-[95%] flex-col gap-2">
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    </div>
  );
}

interface ThreadMessageListProps {
  backgroundTasks?: CliThreadBackgroundTasks;
  stopConfirmation?: CliStopConfirmation;
  /** The thread and its task; replies show the Check results they reported (OS-2291, OS-2293). */
  threadId?: Id<"cliThreads">;
  taskId?: Id<"tasks">;
  /** Resolves attached PRs' live title and state. */
  projectId?: Id<"projects">;
  showOlderMessagesCut: boolean;
  showOlderMessagesPlaceholder?: boolean;
  /** The page being loaded has not answered for a while: Retry replaces the skeleton (OS-3187). */
  showOlderMessagesStalled?: boolean;
  showOlderMessagesLabel?: string;
  /** First load of the thread's messages — placeholders fill the stream. */
  isLoadingMessages?: boolean;
  visibleMessages: ThreadDetailMessage[];
  /** Rows rendered empty at this height while the reader is away (OS-3177). */
  farRowHeights?: ReadonlyMap<string, number>;
  /** Every loaded message record, oldest first, so a reply above the cut still marks a model switch. */
  loadedMessages?: ThreadDetailMessage[];
  /** Host-only: the live transcript's "waiting for CLI" row; the fork prefix omits it. */
  hasPendingAssistantPlaceholder?: boolean;
  pendingAssistantLabel?: string;
  /** The thread's CLI profile is offline: pending replies read as queued. */
  isCliOffline?: boolean;
  /** No worker runs for the thread's project: one starts now (cli-user-environments.md#on-demand-projects). */
  isCliSleeping?: boolean;
  memoryPressure?: "warning" | "critical";
  latestThreadMessageId?: Id<"cliMessages">;
  userTextById: Map<string, string>;
  userMessageResponseMap?: Map<string, AskUserQuestionResponsePayload>;
  renderStateByMessageId: UseCliMessagesResult["renderStateByMessageId"];
  askUserQuestionResponses?: AskUserQuestionResponseMap;
  isThreadProcessing: boolean;
  /** A Thread run is streaming, so queued messages move to the composer strip. */
  isThreadStreaming?: boolean;
  /** The queue is held after a Stop; held messages live in the queued strip (OS-2171). */
  isQueueHeld: boolean;
  /** The newest user message — the only one offering the Edit action (OS-1374). */
  latestUserMessageId?: Id<"cliMessages">;
  /** Resend the last message while idle. Rejection keeps its editor open. */
  editComposerProps?: ComponentProps<typeof ThreadComposer>;
  onSubmitEditLast?: (
    messageId: Id<"cliMessages">,
    content: string,
    options?: EditCliMessageOptions
  ) => Promise<void>;
  continuingFailedMessageId?: Id<"cliMessages"> | null;
  isSubmitting: boolean;
  isRetrying?: boolean;
  profileName?: string;
  pathString?: string;
  gitRemoteUrl?: string;
  /** Addresses the sender of an agent-sent message, which is always same-project. */
  organizationSlug?: string;
  projectAlias?: string;
  /** Opens the Changes-card file viewer in the thread sidebar (OS-1143). */
  onOpenDiffFile?: (
    file: CliRunDiffFile,
    diffSummary: CliRunDiffSummaryPreview
  ) => void;
  /** Asks to revert a run to its pre-run checkpoint (OS-1151). */
  onRevertRun?: (diffSummary: CliRunDiffSummaryPreview) => void;
  /** Inserts an `@path` mention into the composer (OS-1159). */
  onMentionFile?: (path: string) => void;
  /** Quotes a transcript selection into the composer; omitted, there is no Add to chat (OS-2874). */
  onQuoteSelection?: (markdown: string) => void;
  /** A repo thread's own checkout relative to its folder, for run-card mentions (OS-2647). */
  checkoutLabel?: string;
  /** Asks to revert one file to its pre-run state (OS-1156). */
  onRevertFile?: (file: CliRunDiffFile, diffSummary: CliRunDiffSummaryPreview) => void;
  /** Resolves a steered user message's attachments and artifacts (inline bubbles). */
  getSteeredUserMessage?: (messageId: string) => SteeredUserMessage | undefined;
  /** Pagination, not a write — required even for a read-only viewer. */
  onShowOlderMessages: () => void;
  /**
   * The four handlers below are omitted for a read-only viewer of a shared
   * thread (OS-1575). Each render site hides its own control when its handler
   * is absent; the failed-run *error text* stays either way.
   */
  onSubmitAskUserQuestion?: (
    payload: AskUserQuestionResponsePayload
  ) => Promise<void> | void;
  onPlanDecision?: (decision: PlanDecision) => Promise<void> | void;
  /** True while the thread has a plan awaiting the user's decision. */
  showPlanDecisions?: boolean;
  /** The run died parked on a question; the latest reply hands it back (OS-1463). */
  orphanedParkedQuestion?: boolean;
  pendingProposedPlan?: PlanDecision["proposedPlan"];
  /** With `onKey`, continues on another key of the connection (OS-2837). */
  onContinueFailedSession?: (
    messageId: Id<"cliMessages">,
    onKey?: ContinueOnKey
  ) => Promise<void> | void;
  /** The thread's connection; its other keys fill the "Continue on" menu (OS-2837). */
  availableClis?: readonly AvailableCliInfo[];
  /** The connection's known usage limits, shown on the "Continue on" rows (OS-2974). */
  keyUsageLimits?: readonly CliKeyUsageLimit[];
  onRetry?: (messageId: Id<"cliMessages">) => void;
  /** Host-only: unsubscribes this thread from a subscription message's thread; absent, the badge is static. */
  onUnsubscribe?: (childThreadId: Id<"cliThreads">) => void;
  /** Retries with no confirm, for "Approve and retry" on a run blocked by a setup script (OS-2584). */
  onRetryWithoutConfirm?: (messageId: Id<"cliMessages">) => Promise<void>;
  /** Forks the thread at a completed reply (OS-1397). */
  onBranchFromHere?: (messageId: Id<"cliMessages">) => void;
  /** Forks into a tab beside the viewed thread (OS-2224). */
  onBranchIntoTab?: (messageId: Id<"cliMessages">) => void;
  /** Handoff from here → In a new thread (docs/specs/cli-thread-handoff.md). */
  onHandoffToNewThread?: (messageId: Id<"cliMessages">) => void;
  /** Handoff from here → In a new tab. */
  onHandoffToNewTab?: (messageId: Id<"cliMessages">) => void;
  /** Rendered above the transcript; the fork history (OS-1397). */
  transcriptHeader?: ReactNode;
  questionHost?: Ref<HTMLDivElement>;
  /** A line after one row (fork divider); nothing when its row is gone. */
  transcriptDivider?: { afterMessageId: Id<"cliMessages"> | null; node: ReactNode };
  taskLinkHref: (task: ThreadDetailTaskLink) => string;
  /** Render the rows only, inside a host transcript's scroll container; the fork prefix (OS-1397) and an Inline fork (OS-3069). */
  embedded?: boolean;
  /** Opens the task in a host surface; when omitted, task pills navigate normally. */
  onOpenTaskInSidebar?: (task: ThreadDetailTaskLink) => void;
  /** Same, for artifact tool-part links (OS-1569). */
  onOpenArtifact?: (artifactId: string) => void;
  /** Same, for the task ref links in task tool parts (OS-1686). */
  onOpenTaskRef?: (refId: string) => void;
  /** Same, for PR links in replies (OS-3398). */
  onOpenPullRequest?: OpenPullRequest;
  conversationRef?: Ref<ConversationHandle>;
}

export const ThreadMessageList = memo(function ThreadMessageList({
  backgroundTasks,
  stopConfirmation,
  threadId,
  taskId,
  projectId,
  showOlderMessagesCut,
  showOlderMessagesPlaceholder = false,
  showOlderMessagesStalled = false,
  showOlderMessagesLabel,
  isLoadingMessages = false,
  visibleMessages,
  farRowHeights,
  loadedMessages,
  hasPendingAssistantPlaceholder = false,
  pendingAssistantLabel = "CLI",
  isCliOffline = false,
  isCliSleeping,
  memoryPressure,
  latestThreadMessageId,
  userTextById,
  userMessageResponseMap = EMPTY_RESPONSE_MAP,
  renderStateByMessageId,
  askUserQuestionResponses = EMPTY_RESPONSES,
  isThreadProcessing,
  isThreadStreaming = false,
  isQueueHeld,
  latestUserMessageId,
  onSubmitEditLast,
  editComposerProps,
  continuingFailedMessageId = null,
  isSubmitting,
  isRetrying = false,
  profileName,
  pathString,
  gitRemoteUrl,
  organizationSlug,
  projectAlias,
  onOpenDiffFile,
  onRevertRun,
  onMentionFile,
  onQuoteSelection,
  checkoutLabel,
  onRevertFile,
  getSteeredUserMessage,
  onShowOlderMessages,
  onSubmitAskUserQuestion,
  onPlanDecision,
  showPlanDecisions = false,
  orphanedParkedQuestion = false,
  pendingProposedPlan,
  onContinueFailedSession,
  availableClis,
  keyUsageLimits,
  onRetry,
  onUnsubscribe,
  onRetryWithoutConfirm,
  onBranchFromHere,
  onBranchIntoTab,
  onHandoffToNewThread,
  onHandoffToNewTab,
  transcriptHeader,
  questionHost,
  transcriptDivider,
  taskLinkHref,
  embedded = false,
  onOpenTaskInSidebar,
  onOpenArtifact,
  onOpenTaskRef,
  onOpenPullRequest,
  conversationRef,
}: ThreadMessageListProps) {
  function waitingLabel(runtime: string) {
    if (isCliOffline) return CLI_OFFLINE_PENDING_LABEL;
    const machine = profileName || "the connected Mac";
    if (isCliSleeping) return `Queued on ${machine}`;
    if (memoryPressure === "critical") return `Waiting for available memory on ${machine}`;
    if (memoryPressure === "warning") return `Waiting for ${runtime}... Low memory on ${machine}`;
    return `Waiting for ${runtime}...`;
  }

  const jobsMessageId = backgroundTasks?.totalCount ? backgroundTasks.messageId : stopConfirmation?.messageId;
  // Same subscription as each reply's checks card, which Convex shares.
  const taskChecks = useThreadChecks(threadId, taskId);
  const reportedMessageIds = useMemo(
    () => new Set<string>((taskChecks?.checks ?? []).flatMap((check) => check.results.map((result) => result.messageId))),
    [taskChecks]
  );
  const [editingMessageId, setEditingMessageId] =
    useState<Id<"cliMessages"> | null>(null);
  const layoutBodyRef = useRef<HTMLDivElement>(null);
  const ownRowIds = useMemo(
    () => splitQueueStrip(visibleMessages, isThreadStreaming || isQueueHeld).rows.map((message) => message._id),
    [visibleMessages, isThreadStreaming, isQueueHeld]
  );
  const ownRowIdSet = useMemo(() => new Set(ownRowIds), [ownRowIds]);
  const { focusRef: cutFocusRef, onBlur: onCutBlur, onActivate: onCutActivate, announcement: cutAnnouncement } = useHistoryCutFocus(
    ownRowIds,
    Boolean(showOlderMessagesPlaceholder),
    showOlderMessagesCut
  );
  // Printing renders the far rows too (cli-thread-print.md).
  const [printing, setPrinting] = useState(false);
  usePrintTranscript(layoutBodyRef, setPrinting);
  const farHeights = printing ? undefined : farRowHeights;
  const returnedHeights = useReturnedRowHeights(farHeights, visibleMessages);

  const handleSubmitEdit = async (
    messageId: Id<"cliMessages">,
    content: string,
    options?: EditCliMessageOptions
  ) => {
    if (!onSubmitEditLast) {
      return;
    }
    await onSubmitEditLast(messageId, content, options);
    setEditingMessageId(null);
  };

  // Plan decisions belong to the run that proposed the plan, so they anchor to
  // the last assistant message — a trailing queued/steered user message must
  // not push them out of the plan panel (OS-1458).
  const latestAssistant = visibleMessages.findLast((message) => message.role === "assistant");
  const latestAssistantMessageId = latestAssistant?._id;
  const waitingForOutput =
    hasPendingAssistantPlaceholder ||
    latestAssistant?.status === "pending" ||
    (latestAssistant?.status === "streaming" && !renderStateByMessageId.get(latestAssistant._id)?.parts.length);

  const switches = useMemo(
    () => modelSwitches(loadedMessages ?? visibleMessages, renderStateByMessageId),
    [loadedMessages, visibleMessages, renderStateByMessageId],
  );

  const body = (
    <>
      {transcriptHeader ? (
        // Hidden while this list has a top cut, so the cut is never mid-transcript; stays mounted to keep its pages.
        <div className={showOlderMessagesCut ? "hidden" : "contents"}>{transcriptHeader}</div>
      ) : null}
      {isLoadingMessages && visibleMessages.length === 0 ? (
        <LoadingMessagesPlaceholder />
      ) : null}
      <span className="sr-only" aria-live="polite">
        {showOlderMessagesStalled ? "Earlier messages are taking too long to load" : cutAnnouncement}
      </span>
      {showOlderMessagesCut &&
        (showOlderMessagesPlaceholder && !showOlderMessagesStalled ? (
          <OlderMessagesSkeletonRow focusRef={cutFocusRef} onBlur={onCutBlur} />
        ) : (
          <button
            ref={cutFocusRef}
            type="button"
            className="flex w-full cursor-pointer items-center gap-3 py-3 text-sm text-muted-foreground transition-colors hover:text-foreground"
            data-older-messages-cut
            onBlur={onCutBlur}
            onClick={() => {
              onCutActivate();
              onShowOlderMessages();
            }}
          >
            <span className="h-px flex-1 bg-border" />
            {showOlderMessagesStalled ? (
              <span>
                Earlier messages are taking too long. <span className="font-medium text-foreground">Retry</span>
              </span>
            ) : (
              <span>{showOlderMessagesLabel ?? "Show earlier messages"}</span>
            )}
            <span className="h-px flex-1 bg-border" />
          </button>
        ))}
      {visibleMessages.map((message, index) => {
        // Steered messages render inline in the assistant stream at their injection position.
        // Queued and held messages live in the composer strip instead.
        if (!ownRowIdSet.has(message._id)) {
          return null;
        }
        // A far row keeps its element, empty at its height; an open edit form never goes far.
        const farHeight = message._id === editingMessageId ? undefined : farHeights?.get(message._id);
        const linkedTask = message.task;
        const textContent =
          message.role === "user" ? (userTextById.get(message._id) ?? "") : "";
        const askUserQuestionResponse =
          message.role === "user"
            ? userMessageResponseMap.get(message._id) ?? null
            : null;
        const isLatestVisibleMessage = index === visibleMessages.length - 1;
        const isLatestThreadMessage = message._id === latestThreadMessageId;
        const streamedRender =
          message.role === "assistant"
            ? renderStateByMessageId.get(message._id)
            : undefined;
        // Set only by MCP `send_thread_message` — absence means a human sent it.
        const sentByThreadId =
          message.role === "user" && message.sentBy?.kind === "thread"
            ? message.sentBy.threadId
            : undefined;
        const automatedSender = message.role === "user" ? toAutomatedSender(message.sentBy) : undefined;
        const isStreaming = message.status === "streaming";
        const isFailed = message.status === "failed";
        const isPending = message.status === "pending";
        // Edit is offered on the newest user message only while no response is in flight — the
        // user must Stop first (OS-1374). Queued and held messages edit from the strip.
        // Never on a decision on a change: the text would no longer be what the person decided.
        const showEditLastAction =
          onSubmitEditLast !== undefined &&
          message.role === "user" &&
          message._id === latestUserMessageId &&
          message.sentBy?.kind !== "connectorApproval" &&
          !isThreadProcessing;
        const isEditingThis =
          showEditLastAction && editingMessageId === message._id;
        const showFailedActions =
          isFailed &&
          isLatestThreadMessage &&
          !isThreadProcessing &&
          continuingFailedMessageId !== message._id;
        // A run blocked on an unapproved setup script reads as one callout, not notice plus failure (OS-2584).
        const blockedSetupRepoKey =
          showFailedActions && projectId && onRetry && onRetryWithoutConfirm
            ? (streamedRender?.parts.map(unapprovedWorktreeSetupRepoKey).find((key) => key !== null) ?? null)
            : null;
        const assistantRender =
          blockedSetupRepoKey && streamedRender
            ? { ...streamedRender, parts: streamedRender.parts.filter((part) => unapprovedWorktreeSetupRepoKey(part) === null) }
            : streamedRender;
        const hasJobs = jobsMessageId === message._id;
        const hasCheckResults = reportedMessageIds.has(message._id);
        // Mount the footer with Working so the first chunk does not add a row below it.
        const showAssistantReply =
          message.role === "assistant" &&
          (isStreaming ||
            (assistantRender &&
              (assistantRender.parts.length > 0 || Object.keys(assistantRender.metadata).length > 0)) ||
            message.attachments.length > 0 ||
            hasCheckResults);
        const failure = splitFailureMessage(message.errorMessage);
        // A usage limit or API error can carry on at once on another key (OS-2837).
        const otherKeys =
          showFailedActions && message.failureReason && onContinueFailedSession
            ? getOtherKeyModels(message.cliType, message.cliModel, availableClis)
            : [];
        const failedKey = (message.cliModel && splitCliModelKey(message.cliType, message.cliModel).key) || undefined;
        // Default names what it is, as the picker's Key section does.
        const failedKeyLabel = failedKey ?? ["Default", getCliKeyType(message.cliType, availableClis)?.title].filter(Boolean).join(" · ");
        // One menu of the other keys, headed by the failed one, beside Continue and Retry.
        const continueOnMenu = otherKeys.length > 0 ? (
          <ContinueOnMenu
            message={message}
            otherKeys={otherKeys}
            failedKeyLabel={failedKeyLabel}
            availableClis={availableClis}
            keyUsageLimits={keyUsageLimits}
            disabled={isSubmitting}
            onContinue={(onKey) => void onContinueFailedSession?.(message._id, onKey)}
          />
        ) : null;
        // An agent's stop keeps the user-stop errorMessage, so the callout names the agent (OS-2875).
        const stoppedByThreadId = message.stoppedBy?.threadId;
        const stoppedBySelf = stoppedByThreadId === message.threadId;
        const modelSwitch = switches.get(message._id);

        return (
          <Fragment key={message._id}>
          {modelSwitch && <ModelSwitchDivider {...modelSwitch} timestamp={message.createdAt} />}
          <div
            data-thread-message-row
            data-message-id={message._id}
            style={farHeight !== undefined ? { height: farHeight } : rowStyle(returnedHeights.get(message._id))}
          >
            {farHeight === undefined && (
            <Message from={message.role}>
              {message.role === "assistant" ? (
                <MessageContent>
                  <>
                    {showAssistantReply ? (
                      <AssistantCliMessage
                        messageId={message._id}
                        status={message.status}
                        cliType={message.cliType}
                        cliModel={message.cliModel}
                        resolvedCliModel={message.resolvedCliModel}
                        cliEffort={message.cliEffort}
                        // Settled runs show when they finished; a run still
                        // in flight shows when it started, so the footer
                        // always carries a time (OS-1480).
                        timestamp={
                          message.status === "completed" || isFailed
                            ? message.updatedAt
                            : message.createdAt
                        }
                        continuationId={message.cliContext?.continuationId}
                        turnId={message.cliContext?.turnId}
                        onBranchFromHere={onBranchFromHere}
                        onBranchIntoTab={onBranchIntoTab}
                        onHandoffToNewThread={onHandoffToNewThread}
                        onHandoffToNewTab={onHandoffToNewTab}
                        backgroundTasks={hasJobs ? backgroundTasks : undefined}
                        stopConfirmation={hasJobs ? stopConfirmation : undefined}
                        diffSummary={message.diffSummary}
                        onOpenDiffFile={onOpenDiffFile}
                        onRevertRun={onRevertRun}
                        onMentionFile={onMentionFile}
                        checkoutLabel={checkoutLabel}
                        onRevertFile={onRevertFile}
                        renderState={assistantRender}
                        onSubmitAskUserQuestion={onSubmitAskUserQuestion}
                        submittedAskUserQuestionResponses={
                          askUserQuestionResponses
                        }
                        onPlanDecision={onPlanDecision}
                        pendingProposedPlan={pendingProposedPlan}
                        showPlanDecisions={
                          showPlanDecisions &&
                          message._id === latestAssistantMessageId
                        }
                        orphanedParkedQuestion={
                          orphanedParkedQuestion &&
                          message._id === latestAssistantMessageId
                        }
                        getSteeredUserMessage={getSteeredUserMessage}
                        projectId={projectId}
                        onOpenArtifact={onOpenArtifact}
                        onOpenTaskRef={onOpenTaskRef}
                        onOpenPullRequest={onOpenPullRequest}
                        attachments={message.attachments}
                        threadId={threadId}
                        taskId={taskId}
                        hasCheckResults={hasCheckResults}
                      />
                    ) : isPending ? (
                      <Spinner
                        className="text-sm text-muted-foreground"
                        shimmer
                        text={waitingLabel(CLI_TYPE_MAP[message.cliType] ?? "CLI")}
                        textClassName="text-current"
                        textPlacement="inline"
                      />
                    ) : null}
                    {!showAssistantReply && (
                      <BackgroundTasksStatus
                        snapshot={hasJobs ? backgroundTasks : undefined}
                        stopConfirmation={hasJobs ? stopConfirmation : undefined}
                      />
                    )}
                    {!showAssistantReply &&
                      !isPending &&
                      !isFailed &&
                      message.chunkCount === 0 && (
                        <div className="text-sm text-muted-foreground">
                          No output generated.
                        </div>
                      )}
                    {blockedSetupRepoKey && projectId && onRetry && onRetryWithoutConfirm ? (
                      <WorktreeSetupBlockedCallout
                        projectId={projectId}
                        repoKey={blockedSetupRepoKey}
                        onRetry={() => onRetry(message._id)}
                        onRetryWithoutConfirm={() => onRetryWithoutConfirm(message._id)}
                        isRetrying={isRetrying}
                      />
                    ) : showFailedActions && (
                      <DangerCallout
                        title={
                          stoppedByThreadId === undefined
                            ? <InlineCode text={failure.title} />
                            : AGENT_STOP_TITLES[stoppedBySelf ? "self" : "other"]
                        }
                        description={
                          stoppedByThreadId && !stoppedBySelf && organizationSlug && projectAlias ? (
                            <StoppedByThreadLink
                              threadId={stoppedByThreadId}
                              organizationSlug={organizationSlug}
                              projectAlias={projectAlias}
                            />
                          ) : failure.detail ? <InlineCode text={failure.detail} /> : undefined
                        }
                        details={
                          // Raw reason and stderr, for troubleshooting only (OS-2840).
                          message.errorDiagnostics ? (
                            <details className="text-xs">
                              <summary className="-mx-1 w-fit cursor-pointer rounded-sm px-1 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">Diagnostics</summary>
                              <ToolSurface className="mt-1 max-h-48 overflow-auto p-2">
                                <pre className="font-mono whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{message.errorDiagnostics}</pre>
                              </ToolSurface>
                            </details>
                          ) : undefined
                        }
                        actions={
                          <>
                            {message.cliType === "claude-code" &&
                              onContinueFailedSession && (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() =>
                                  void onContinueFailedSession(message._id)
                                }
                                disabled={isSubmitting}
                              >
                                <ArrowRight className="mr-1.5 size-3" />
                                Continue
                              </Button>
                            )}
                            {continueOnMenu}
                            {onRetry ? (
                              <Button
                                size="sm"
                                className={DANGER_CALLOUT_ACTION_CLASS}
                                onClick={() => onRetry(message._id)}
                                disabled={isRetrying}
                              >
                                <RotateCcw className="mr-1.5 size-3" />
                                Retry
                              </Button>
                            ) : null}
    </>
                            }
                          />
                        )}
                      </>
                    </MessageContent>
                  ) : (
                    <div
                      className={cn(
                        "flex flex-col gap-2",
                        isEditingThis ? "w-full" : "ml-auto w-fit max-w-full items-end"
                      )}
                    >
                      {askUserQuestionResponse ? (
                        <MessageContent>
                          <UserAskUserQuestionResponse
                            payload={askUserQuestionResponse}
                          />
                        </MessageContent>
                      ) : (
                        <>
                          {(linkedTask || message.pullRequest || message.issue || message.artifacts?.length) && !isEditingThis ? (
                            <div className="flex flex-wrap justify-end gap-2">
                              {linkedTask ? (
                                <ThreadTaskPillLink
                                  task={linkedTask}
                                  href={taskLinkHref(linkedTask)}
                                  onNavigate={
                                    onOpenTaskInSidebar
                                      ? () => onOpenTaskInSidebar(linkedTask)
                                      : undefined
                                  }
                                />
                              ) : null}
                              {message.pullRequest ? (
                                <AttachedPullRequestPill pullRequest={message.pullRequest} projectId={projectId} onOpen={onOpenPullRequest} />
                              ) : null}
                              {message.issue ? <AttachedIssuePill issue={message.issue} projectId={projectId} /> : null}
                              {message.artifacts?.map((artifact) => <ThreadArtifactPill key={artifact.artifactId} artifact={artifact} />)}
                            </div>
                          ) : null}
                          {!isEditingThis && message.attachments.length > 0 && (
                            <>
                              <ResponseAttachments
                                messageId={message._id}
                                attachments={message.attachments}
                                className="items-end"
                              />
                              <AnnotationNotes attachments={message.attachments} className="max-w-sm self-end" />
                            </>
                          )}
                          {isEditingThis && editComposerProps ? (
                            <EditLastMessage
                              // The event under an automation's prompt isn't the person's to change; the server keeps it.
                              initialText={message.sentBy?.kind === "automation" && message.sentBy.event ? textContent.slice(0, message.sentBy.event.at) : textContent}
                              message={message}
                              context={editComposerProps}
                              onCancel={() => setEditingMessageId(null)}
                              onSubmit={(content, options) =>
                                handleSubmitEdit(message._id, content, options)
                              }
                            />
                          ) : (
                            textContent.length > 0 && (
                              <MessageContent
                                className={cn(
                                  // "Not you" (OS-1631): `bg-secondary` is "what I said",
                                  // so an agent's message must not wear it. Teammate
                                  // messages will join this category.
                                  message.sentBy !== undefined &&
                                    "group-[.is-user]:bg-thread-message-foreign",
                                  // A workflow script the CLI runs, in the bash card's exec accent (OS-1886).
                                  message.scriptRequest &&
                                    cn("group-[.is-user]:bg-info-soft font-mono", BASH_TITLE_CLASS)
                                )}
                              >
                                {message.scriptRequest ? (
                                  <span className="flex items-start gap-2">
                                    <Terminal className={cn("mt-0.5 size-4 shrink-0", BASH_ICON_CLASS)} />
                                    <UserMessageText text={textContent} messageId={message._id} attachments={message.attachments} projectId={projectId} />
                                  </span>
                                ) : (
                                  <UserMessageText text={textContent} sentBy={message.sentBy} messageId={message._id} attachments={message.attachments} projectId={projectId} />
                                )}
                              </MessageContent>
                            )
                          )}
                        </>
                      )}
                      {!isEditingThis && (
                        <div className="flex max-w-full items-center gap-1">
                          {/* Question responses use their dedicated controls. */}
                          {showEditLastAction &&
                            !askUserQuestionResponse && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                // -my keeps the hit target size-7 without letting
                                // the button grow the footer row (no height jump
                                // when it appears after Stop).
                                className="-my-1.5 cursor-pointer text-muted-foreground hover:text-foreground"
                                aria-label="Edit message"
                                title="Edit and resend"
                                onClick={() => setEditingMessageId(message._id)}
                              >
                                <Pencil className="size-3.5" />
                              </Button>
                            )}
                          <UserMessageFooter
                            cliType={message.cliType}
                            cliMode={message.cliMode}
                            cliModel={message.cliModel}
                            cliEffort={message.cliEffort}
                            createdAt={message.createdAt}
                            profileName={profileName}
                            pathString={pathString}
                            gitRemoteUrl={gitRemoteUrl}
                          />
                          {/* Rightmost: the arrow points back down-left into its
                              own bubble, so it reads as a terminal accent. */}
                          {automatedSender && (
                            <AutomatedSenderBadge
                              sentBy={automatedSender}
                              onUnsubscribe={onUnsubscribe}
                              organizationSlug={organizationSlug}
                              projectAlias={projectAlias}
                            />
                          )}
                          {sentByThreadId === message.threadId && <MessageScheduledBySelfBadge />}
                          {sentByThreadId && sentByThreadId !== message.threadId && organizationSlug && projectAlias && (
                            <MessageSentByBadge
                              threadId={sentByThreadId}
                              organizationSlug={organizationSlug}
                              projectAlias={projectAlias}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </Message>
            )}
              </div>
              {message.role === "assistant" ? <InlineForkSlot threadId={threadId} replyId={message._id} composerProps={editComposerProps} /> : null}
              {transcriptDivider?.afterMessageId === message._id ? transcriptDivider.node : null}
              </Fragment>
            );
          })}
          {hasPendingAssistantPlaceholder && (
            <div data-thread-message-row style={THREAD_MESSAGE_ROW_STYLE}>
              <Message from="assistant">
                <MessageContent>
                  <Spinner
                    className="text-sm text-muted-foreground"
                    shimmer
                    text={waitingLabel(pendingAssistantLabel)}
                    textClassName="text-current"
                    textPlacement="inline"
                  />
                </MessageContent>
              </Message>
            </div>
          )}
    </>
  );

  if (embedded) {
    // `contents`: rows stay flex children of the host transcript and keep its gap.
    return (
      <div ref={layoutBodyRef} data-testid="thread-fork-prefix" data-thread-fork-prefix className="contents">
        {body}
        {questionHost ? <div ref={questionHost} data-question-host className="min-w-0 empty:hidden" /> : null}
        {onQuoteSelection ? <QuoteSelectionButton rootRef={layoutBodyRef} onQuote={onQuoteSelection} /> : null}
      </div>
    );
  }

  return (
    <div
      ref={layoutBodyRef}
      data-testid="thread-detail-layout-body"
      className="flex min-h-0 min-w-0"
    >
      <Conversation className="min-h-0 flex-1" ref={conversationRef}>
        {/* `data-thread-print-root`: the subtree Cmd/Ctrl+P copies out to print
            (docs/specs/cli-thread-print.md). */}
        <ConversationContent
          data-thread-print-root
          className="mx-auto max-w-3xl px-4 py-6"
        >
          <DiffWorkerPool>{body}</DiffWorkerPool>
          {questionHost ? <div ref={questionHost} data-question-host className="min-w-0 empty:hidden" /> : null}
        </ConversationContent>
        <ConversationScrollButton />
        <KeepReaderAnchored rows={visibleMessages} farRows={farHeights} waiting={waitingForOutput} />
      </Conversation>
      {onQuoteSelection ? <QuoteSelectionButton rootRef={layoutBodyRef} onQuote={onQuoteSelection} /> : null}
    </div>
  );
});

/** One menu of the other keys, headed by the failed one; owns the clock so only an open menu ticks (OS-2837, OS-2974). */
function ContinueOnMenu({
  message,
  otherKeys,
  failedKeyLabel,
  availableClis,
  keyUsageLimits,
  disabled,
  onContinue,
}: {
  message: { _id: Id<"cliMessages">; cliType: CliTypeSlug; cliEffort?: string };
  otherKeys: Array<{ key?: string; cliModel: CliModel }>;
  failedKeyLabel: string;
  availableClis?: readonly AvailableCliInfo[];
  keyUsageLimits?: readonly CliKeyUsageLimit[];
  disabled: boolean;
  onContinue: (onKey: ContinueOnKey) => void;
}) {
  const [open, setOpen] = useState(false);
  const now = useMinuteClock(open && Boolean(keyUsageLimits?.length));
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" disabled={disabled}>
          <ArrowRight className="mr-1.5 size-3" />
          Continue on
          <ChevronDown className="ml-1 size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" collisionPadding={8} className="w-max max-w-[min(20rem,var(--radix-dropdown-menu-content-available-width))]">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">
          Failed on {failedKeyLabel}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {otherKeys.map(({ key, cliModel }) => {
          const keyType = getCliKeyType(message.cliType, availableClis, key);
          const limit = findKeyUsageLimit(keyUsageLimits, { cliType: message.cliType, key, model: splitCliModelKey(message.cliType, cliModel).model }, now);
          const limitText = limit && formatKeyUsageLimit(limit, now, limit.model && getCliTriggerLabel(message.cliType, limit.model, availableClis));
          // Described like the picker's Key rows: key type, then the limit.
          const description = [keyType?.title, limitText].filter(Boolean).join(". ");
          const descriptionId = `${message._id}-continue-on-${key ?? ""}-description`;
          return (
            <DropdownMenuItem
              key={key ?? ""}
              aria-label={key ?? "Default"}
              aria-describedby={description ? descriptionId : undefined}
              onSelect={() => onContinue({ cliModel, cliEffort: message.cliEffort })}
            >
              {keyType && (
                <span title={keyType.title} className="mt-0.5 flex shrink-0 self-start">
                  <keyType.icon className="size-4" />
                </span>
              )}
              <span className="flex min-w-0 flex-col">
                <span className="[overflow-wrap:anywhere]">{key ?? "Default"}</span>
                {limitText && <span aria-hidden className="text-xs text-warning-foreground! dark:text-warning!">{limitText}</span>}
              </span>
              {description && <span id={descriptionId} className="sr-only">{description}</span>}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
