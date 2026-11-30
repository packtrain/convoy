"use client";

import { useMutation, useQuery } from "convex/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { isToday, isTomorrow } from "date-fns";
import { CalendarClock, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { MessageUsageLimitBadge } from "@/components/blocks/thread/message-sent-by-badge";
import { QueuedMessagePreview } from "@/components/blocks/thread/queued-messages-strip";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/custom/spinner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { errors } from "@/convex/cli/errors";
import { scrollEdgeFadeClass, useScrollEdges } from "@/hooks/browser/use-scroll-edges";
import { getErrorMessage } from "@/lib/errors";
import { formatAbsoluteTime } from "@/lib/format-relative-time";
import { cn } from "@/lib/utils";

type Busy = { id: Id<"cliScheduledMessages">; label: "Sending…" | "Deleting…" };

/** The transcript footer's time format, with "Today" / "Tomorrow" for the near ones. */
function formatSendTime(sendAt: number): string {
  const time = new Date(sendAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (isToday(sendAt)) return `Today, ${time}`;
  if (isTomorrow(sendAt)) return `Tomorrow, ${time}`;
  const year = new Date(sendAt).getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return new Date(sendAt).toLocaleString([], { month: "short", day: "numeric", year, hour: "2-digit", minute: "2-digit" });
}

// Looks like `disabled` while staying focusable; `run` ignores the click.
const ACTION_DISABLED = "aria-disabled:cursor-default aria-disabled:opacity-50";

/** The row's text for a button's accessible name, so a screen reader can tell rows apart. */
function snippet(content: string): string {
  return content.length > 60 ? `${content.slice(0, 60)}…` : content;
}

/**
 * A thread's scheduled messages, docked below the queued strip in its style, each with
 * its send time, Send now and Delete. Spec: docs/specs/scheduled-thread-messages.md#ui.
 */
export function ScheduledMessagesStrip({ threadId, className }: { threadId: Id<"cliThreads">; className?: string }) {
  const messages = useQuery(api.cli.scheduledMessages.listPending, { threadId });
  const sendNow = useMutation(api.cli.scheduledMessages.sendNow);
  const remove = useMutation(api.cli.scheduledMessages.remove);
  // One action at a time: a second click on an in-flight row would toast "not found" for a success.
  const [busy, setBusy] = useState<Busy | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  // The focused row and action, so focus can land on the same action next door once the
  // row leaves: after Send now or Delete, or when it fires or the CLI removes it.
  const focused = useRef<{ id: string; index: number; action: string } | null>(null);
  const [scrollRef, { atTop, atBottom }] = useScrollEdges(messages?.length);
  const setListRef = useCallback(
    (node: HTMLUListElement | null) => {
      listRef.current = node;
      scrollRef(node);
    },
    [scrollRef]
  );
  // A row that left mid-flight (fired, or removed elsewhere) frees the other rows at once.
  const liveBusy = busy !== null && messages?.some((message) => message._id === busy.id) ? busy : null;

  useEffect(() => {
    const last = focused.current;
    if (last === null || !messages || messages.some((message) => message._id === last.id)) return;
    focused.current = null;
    if (document.activeElement === null || document.activeElement === document.body) {
      const rows = listRef.current?.children;
      rows?.[Math.min(last.index, rows.length - 1)]?.querySelector<HTMLElement>(`[data-action="${last.action}"]`)?.focus();
    }
  }, [messages]);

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

  if (!messages || messages.length === 0) {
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

  return (
    <div className={cn("min-w-0 max-w-full", className)}>
      <div className="overflow-hidden rounded-lg border bg-card">
        {/* Past four and a half rows the list scrolls; the cut-off row and the edge fade show there is more. */}
        <ul
          ref={setListRef}
          aria-label="Scheduled messages"
          onFocus={trackFocus}
          onBlur={untrackFocus}
          className={cn("max-h-[11.5rem] divide-y divide-border overflow-y-auto", scrollEdgeFadeClass(atTop, atBottom))}
        >
          {messages.map((message) => {
            const rowBusy = liveBusy?.id === message._id ? liveBusy : null;
            return (
              // Below `sm` the text takes its own line, so a phone can read it.
              <li key={message._id} data-id={message._id} className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 sm:flex-nowrap">
                <CalendarClock className="size-4 shrink-0 text-muted-foreground" aria-label="Scheduled" />
                <span className="shrink-0 text-xs text-muted-foreground" title={formatAbsoluteTime(message.sendAt)}>
                  {formatSendTime(message.sendAt)}
                </span>
                {message.sentBy?.kind === "usageLimit" && <MessageUsageLimitBadge />}
                <QueuedMessagePreview text={message.content} label="Scheduled message preview">
                  <span className="min-w-0 flex-1 truncate text-sm max-sm:order-first max-sm:line-clamp-2 max-sm:basis-full max-sm:whitespace-normal">
                    {message.content}
                  </span>
                </QueuedMessagePreview>
                {/* `aria-disabled`, not `disabled`: a disabled button drops keyboard focus to the page body. */}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className={cn("ml-auto cursor-pointer text-muted-foreground hover:text-foreground", ACTION_DISABLED)}
                  title="Send this message now"
                  data-action="send"
                  aria-label={`Send now: ${snippet(message.content)}`}
                  aria-disabled={liveBusy !== null}
                  onClick={() =>
                    void run({ id: message._id, label: "Sending…" }, () => sendNow({ scheduledMessageId: message._id }), "Already sent or deleted", "Failed to send the scheduled message")
                  }
                >
                  {rowBusy ? (
                    <Spinner className="text-xs" text={rowBusy.label} textClassName="text-current max-sm:sr-only" textPlacement="inline" />
                  ) : (
                    <>
                      <Send className="size-3.5 sm:mr-1" />
                      <span className="max-sm:sr-only">Send now</span>
                    </>
                  )}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className={cn("cursor-pointer text-muted-foreground hover:text-destructive", ACTION_DISABLED)}
                  aria-label={`Delete scheduled message: ${snippet(message.content)}`}
                  title="Delete: remove without sending"
                  data-action="delete"
                  aria-disabled={liveBusy !== null}
                  onClick={() =>
                    void run({ id: message._id, label: "Deleting…" }, () => remove({ scheduledMessageId: message._id }), null, "Failed to delete the scheduled message")
                  }
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
