"use client";

import { useMutation, useQuery } from "convex/react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { errors } from "@/convex/cli/errors";
import { scrollEdgeFadeClass, useScrollEdges } from "@/hooks/browser/use-scroll-edges";
import { getErrorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { QueuedMessageRow, type QueuedRowActions, type QueuedStripMessage } from "./queued-message-row";
import { ScheduledMessageRow } from "./scheduled-message-row";

type Busy = { id: Id<"cliScheduledMessages">; label: "Sending…" | "Deleting…" };

/** Past this many rows the list collapses behind a header row. */
const COLLAPSE_AFTER = 3;

/**
 * Queued and scheduled messages above the composer, as one bordered list: queued first,
 * then scheduled by send time. Spec: docs/specs/scheduled-thread-messages.md#ui.
 */
export function MessageQueue({
  threadId,
  organizationSlug,
  projectAlias,
  queued,
  className,
  ...queuedActions
}: QueuedRowActions & { threadId: Id<"cliThreads">; organizationSlug: string; projectAlias: string; queued: QueuedStripMessage[]; className?: string }) {
  const scheduled = useQuery(api.cli.scheduledMessages.listPending, { threadId }) ?? [];
  const sendNow = useMutation(api.cli.scheduledMessages.sendNow);
  const remove = useMutation(api.cli.scheduledMessages.remove);
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  // One action at a time: a second click on an in-flight row would toast "not found" for a success.
  const [busy, setBusy] = useState<Busy | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  // The focused row and action, so focus can land on the same action next door once the
  // row leaves: after Send now or Delete, or when it fires or the CLI removes it.
  const focused = useRef<{ id: string; index: number; action: string } | null>(null);
  // Same order the CLI is handed (cliMessagesRepo.listUnprocessedUserMessages).
  const orderedQueued = [...queued.filter((message) => message.queueFirst), ...queued.filter((message) => !message.queueFirst)];
  const rowIds = [...orderedQueued, ...scheduled].map((row) => row._id).join(",");
  const rowCount = orderedQueued.length + scheduled.length;
  const [scrollRef, { atTop, atBottom }] = useScrollEdges(rowCount);
  const setListRef = useCallback(
    (node: HTMLUListElement | null) => {
      listRef.current = node;
      scrollRef(node);
    },
    [scrollRef]
  );
  // A row that left mid-flight (fired, or removed elsewhere) frees the other rows at once.
  const liveBusy = busy !== null && scheduled.some((message) => message._id === busy.id) ? busy : null;

  useEffect(() => {
    const last = focused.current;
    if (last === null || rowIds.split(",").includes(last.id)) return;
    focused.current = null;
    if (document.activeElement === null || document.activeElement === document.body) {
      const rows = listRef.current?.children;
      rows?.[Math.min(last.index, rows.length - 1)]?.querySelector<HTMLElement>(`[data-action="${last.action}"]`)?.focus();
    }
  }, [rowIds]);

  const trackFocus = (event: React.FocusEvent<HTMLUListElement>) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>("[data-action]");
    const row = button?.closest("li");
    if (!button || !row || !listRef.current) return;
    focused.current = { id: row.dataset.id ?? "", index: Array.from(listRef.current.children).indexOf(row), action: button.dataset.action ?? "" };
  };
  // Focus that moved elsewhere (not a removed row) is the user's choice; stop following it.
  const untrackFocus = (event: React.FocusEvent<HTMLUListElement>) => {
    const target = event.target;
    setTimeout(() => {
      if (target.isConnected && !listRef.current?.contains(document.activeElement)) focused.current = null;
    }, 0);
  };

  if (rowCount === 0) {
    return null;
  }

  const run = async (next: Busy, action: () => Promise<unknown>, onGone: string | null, fallback: string) => {
    if (liveBusy !== null) return;
    setBusy(next);
    try {
      await action();
    } catch (error) {
      const message = getErrorMessage(error, fallback);
      // Already fired or removed elsewhere: Delete got what it asked for.
      if (message !== errors.SCHEDULED_MESSAGE_NOT_FOUND) toast.error(message);
      else if (onGone !== null) toast.error(onGone);
    } finally {
      setBusy((current) => (current?.id === next.id ? null : current));
    }
  };

  const collapsible = rowCount > COLLAPSE_AFTER;
  const summary = [
    orderedQueued.length > 0 && `${orderedQueued.length} queued`,
    scheduled.length > 0 && `${scheduled.length} scheduled`,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className={cn("min-w-0 max-w-full", className)}>
      <div className="overflow-hidden rounded-lg border bg-card">
        {/* The accordion header is a row: same height, padding and type as the rows below it. */}
        {collapsible && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={() => setExpanded((open) => !open)}
            className={cn(
              "flex min-h-10 w-full min-w-0 cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-sm outline-none hover:bg-muted/50 focus-visible:bg-muted/50",
              expanded && "border-b"
            )}
          >
            <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", expanded && "rotate-90")} />
            <span className="min-w-0 flex-1 truncate">{summary}</span>
          </button>
        )}
        {/* Expanded past four and a half rows it scrolls; the cut-off row and the edge fade show there is more. */}
        <ul
          ref={setListRef}
          id={listId}
          hidden={collapsible && !expanded}
          aria-label="Queued and scheduled messages"
          onFocus={trackFocus}
          onBlur={untrackFocus}
          className={cn("max-h-[11.5rem] divide-y divide-border overflow-y-auto", scrollEdgeFadeClass(atTop, atBottom))}
        >
          {orderedQueued.map((message, index) => (
            <QueuedMessageRow
              key={message._id}
              message={message}
              first={index === 0}
              organizationSlug={organizationSlug}
              projectAlias={projectAlias}
              {...queuedActions}
            />
          ))}
          {scheduled.map((message) => (
            <ScheduledMessageRow
              key={message._id}
              message={message}
              organizationSlug={organizationSlug}
              projectAlias={projectAlias}
              busyLabel={liveBusy?.id === message._id ? liveBusy.label : null}
              disabled={liveBusy !== null}
              onSendNow={() =>
                void run({ id: message._id, label: "Sending…" }, () => sendNow({ scheduledMessageId: message._id }), "Already sent or deleted", "Failed to send the scheduled message")
              }
              onDelete={() =>
                void run({ id: message._id, label: "Deleting…" }, () => remove({ scheduledMessageId: message._id }), null, "Failed to delete the scheduled message")
              }
            />
          ))}
        </ul>
      </div>
    </div>
  );
}
