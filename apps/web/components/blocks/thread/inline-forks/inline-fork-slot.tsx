"use client";

import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import { ChevronRight } from "lucide-react";
import { useStickToBottomContext } from "use-stick-to-bottom";
import { Spinner } from "@/components/custom/spinner";
import type { Id } from "@/convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { buildThreadDraftKey, useThreadDraft } from "../thread-draft-provider";
import { ThreadUnreadIndicator } from "../thread-status-indicator";
import { InlineForkDraft } from "./inline-fork-draft";
import { hasDraftContent, inlineForkDraftKey, inlineForkTriggerId, trackSend, useInlineForks, useIsSending, type WrapSubmit } from "./inline-forks-provider";

interface InlineForkSlotProps {
  threadId: Id<"cliThreads"> | undefined;
  replyId: Id<"cliMessages">;
  /** The host's composer, whose machine and runtime a new fork shares. */
  composerProps: ComponentProps<typeof InlineForkDraft>["context"] | undefined;
}

/** A reply's Inline fork under its footer: the marker, or the expanded card. */
export function InlineForkSlot({ threadId, replyId, composerProps }: InlineForkSlotProps) {
  const forks = useInlineForks(threadId);
  if (!forks) return null;
  const isDrafting = forks.canCreate && composerProps !== undefined && forks.openReplyId === replyId;
  if (!forks.byReply.has(replyId) && !isDrafting) return null;
  return <InlineForkCard threadId={threadId} replyId={replyId} composerProps={composerProps} />;
}

function InlineForkCard({ threadId, replyId, composerProps }: InlineForkSlotProps) {
  const forks = useInlineForks(threadId);
  const fork = forks?.byReply.get(replyId);
  const isOpen = forks?.openReplyId === replyId;
  const newDraft = useThreadDraft(inlineForkDraftKey(replyId));
  const forkDraft = useThreadDraft(fork ? buildThreadDraftKey(fork.threadId) : inlineForkDraftKey(replyId));

  // The fork was created elsewhere while this draft was unsent: its text moves to the fork's composer.
  const isSending = useIsSending(replyId);
  const movesDraft = fork !== undefined && !isSending && hasDraftContent(newDraft.draft) && !hasDraftContent(forkDraft.draft);
  useEffect(() => {
    if (!movesDraft || !newDraft.draft) return;
    const { text, composerContent, attachments } = newDraft.draft;
    forkDraft.setDraft({ text, composerContent, attachments });
    newDraft.clearDraft();
  }, [forkDraft, movesDraft, newDraft]);

  const endRef = useKeepEndInView(isOpen);
  if (!forks) return null;
  const title = fork?.title ?? "New fork";
  return (
    // Its own container: the layout follows the transcript's width. The margin leaves 8px of the list's gap.
    <div className="@container -mt-6">
      <section
        data-inline-fork
        aria-label={`Inline fork: ${title}`}
        className={cn("relative @lg:ml-2 @lg:pl-9", isOpen ? "@max-lg:-mx-4" : "ml-2 pl-5")}
      >
        <span
          aria-hidden
          className={cn(
            "absolute top-0 left-0 h-4 w-4 rounded-bl-lg border-b border-l border-muted-foreground/50 @lg:w-8",
            isOpen && "@max-lg:hidden"
          )}
        />
        <div
          className={cn(
            isOpen &&
              "border-y bg-foreground/[0.011] px-4 py-3 @max-lg:bg-muted/40 @lg:rounded-xl @lg:border @lg:px-3 dark:bg-foreground/[0.014]"
          )}
        >
          <button
            type="button"
            id={inlineForkTriggerId(replyId)}
            aria-expanded={isOpen}
            title={title}
            onClick={() => (isOpen ? forks.close() : forks.open(replyId))}
            className="flex max-w-full cursor-pointer items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-xs hover:bg-muted"
          >
            <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground", isOpen && "rotate-90")} />
            <span className="min-w-0 truncate font-medium">{title}</span>
            {!isOpen && fork ? (
              <>
                {fork.isWorking ? (
                  <span title="Working" className="flex shrink-0 text-muted-foreground">
                    <Spinner />
                    <span className="sr-only">Working</span>
                  </span>
                ) : null}
                {fork.hasUnread ? (
                  <>
                    <ThreadUnreadIndicator isUnread className="shrink-0" />
                    <span className="sr-only">Unread</span>
                  </>
                ) : null}
                {forks.canCreate && hasDraftContent(forkDraft.draft) ? (
                  <span className="shrink-0 text-muted-foreground">Draft</span>
                ) : null}
              </>
            ) : null}
          </button>
          {isOpen ? (
            <div className="mt-2 flex min-w-0 flex-col gap-5">
              <InlineForkBody threadId={threadId} replyId={replyId} composerProps={composerProps} isReady={!isSending && !movesDraft} />
            </div>
          ) : null}
        </div>
        <div ref={endRef} className="scroll-mb-4" />
      </section>
    </div>
  );
}

/**
 * The open card's content. A composer reads its draft once, on mount. One mounted while an earlier send may still
 * clear that draft, or while the draft is moving, is locked, and mounts again once the draft is settled.
 */
function InlineForkBody({ threadId, replyId, composerProps, isReady }: InlineForkSlotProps & { isReady: boolean }) {
  const forks = useInlineForks(threadId);
  const fork = forks?.byReply.get(replyId);
  const settled = fork ? "fork" : "draft";
  // The composer that is sending stays until its send settles; null is a card opened before that.
  const [shown, setShown] = useState<"fork" | "draft" | null>(isReady ? settled : null);
  if (isReady && shown !== settled) setShown(settled);
  const isLocked = shown === null;

  const wrapSubmit = useCallback<WrapSubmit>((submit) => (message) => trackSend(replyId, () => submit(message)), [replyId]);
  if ((shown ?? settled) === "fork") return fork ? forks?.renderFork(fork.threadId, wrapSubmit, isLocked) : null;
  if (!composerProps) return null;
  return <InlineForkDraft key={isLocked ? "locked" : "ready"} replyId={replyId} isSending={!isReady} wrapSubmit={wrapSubmit} context={composerProps} />;
}

/**
 * Keeps the open card's end, its composer, on screen while the card grows (it loads, an answer streams),
 * until the reader scrolls it away. Opening also releases the transcript's lock on its live end.
 */
function useKeepEndInView(isOpen: boolean) {
  const endRef = useRef<HTMLDivElement>(null);
  const { stopScroll, state } = useStickToBottomContext();
  useEffect(() => {
    const end = endRef.current;
    const card = end?.parentElement;
    if (!isOpen || !end || !card || typeof ResizeObserver === "undefined" || typeof IntersectionObserver === "undefined") return;
    stopScroll();
    let isInView = true;
    const seen = new IntersectionObserver(([entry]) => {
      isInView = entry?.isIntersecting ?? isInView;
    });
    let previousHeight: number | undefined;
    const grown = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { height } = entry.contentRect;
      const growth = height - (previousHeight ?? height);
      previousHeight = height;
      if (state.isAtBottom) {
        // Offset the card before paint. Only the main reply's growth should animate.
        if (growth > 0 && state.scrollTop < state.calculatedTargetScrollTop) {
          state.scrollTop = Math.min(state.scrollTop + growth, state.calculatedTargetScrollTop);
        }
      } else if (isInView) {
        end.scrollIntoView({ block: "nearest" });
      }
    });
    end.scrollIntoView({ block: "nearest" });
    seen.observe(end);
    grown.observe(card);
    return () => {
      seen.disconnect();
      grown.disconnect();
    };
  }, [isOpen, state, stopScroll]);
  return endRef;
}
