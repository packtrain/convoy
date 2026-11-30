"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { format } from "date-fns";
import { CalendarClock, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { MessageUsageLimitBadge } from "@/components/blocks/thread/message-sent-by-badge";
import { QueuedMessagePreview } from "@/components/blocks/thread/queued-messages-strip";
import { Button } from "@/components/ui/button";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { getErrorMessage } from "@/lib/errors";
import { formatAbsoluteTime } from "@/lib/format-relative-time";
import { cn } from "@/lib/utils";

/**
 * A thread's scheduled messages, docked above the queued strip in its style, each with
 * its send time, Send now and Delete. Spec: docs/specs/scheduled-thread-messages.md.
 */
export function ScheduledMessagesStrip({ threadId, className }: { threadId: Id<"cliThreads">; className?: string }) {
  const messages = useQuery(api.cli.scheduledMessages.listPending, { threadId });
  const sendNow = useMutation(api.cli.scheduledMessages.sendNow);
  const remove = useMutation(api.cli.scheduledMessages.remove);
  // One action at a time: a second click on an in-flight row would toast "not found" for a success.
  const [busyId, setBusyId] = useState<Id<"cliScheduledMessages"> | null>(null);

  if (!messages || messages.length === 0) {
    return null;
  }

  const run = async (id: Id<"cliScheduledMessages">, action: () => Promise<unknown>, fallback: string) => {
    if (busyId !== null) return;
    setBusyId(id);
    try {
      await action();
    } catch (error) {
      toast.error(getErrorMessage(error, fallback));
    } finally {
      setBusyId(null);
    }
  };
  const thisYear = new Date().getFullYear();

  return (
    <div className={cn("min-w-0 max-w-full", className)}>
      {/* At the 20-row cap the list scrolls instead of pushing the composer out of view. */}
      <ul className="max-h-40 divide-y divide-border overflow-y-auto rounded-lg border bg-card">
        {messages.map((message) => (
          <li key={message._id} className="flex min-w-0 max-w-full items-center gap-2 px-3 py-1.5">
            <CalendarClock className="size-4 shrink-0 text-muted-foreground" aria-label="Scheduled" />
            <span className="shrink-0 text-xs text-muted-foreground" title={formatAbsoluteTime(message.sendAt)}>
              {format(message.sendAt, new Date(message.sendAt).getFullYear() === thisYear ? "MMM d, p" : "MMM d, yyyy, p")}
            </span>
            {message.sentBy?.kind === "usageLimit" && <MessageUsageLimitBadge />}
            <QueuedMessagePreview text={message.content} label="Scheduled message preview">
              <span className="min-w-0 flex-1 truncate text-sm">{message.content}</span>
            </QueuedMessagePreview>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="cursor-pointer text-muted-foreground hover:text-foreground"
              title="Send this message now"
              disabled={busyId !== null}
              onClick={() => void run(message._id, () => sendNow({ scheduledMessageId: message._id }), "Failed to send the scheduled message")}
            >
              <Send className="mr-1 size-3.5" />
              Send now
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="cursor-pointer text-muted-foreground hover:text-destructive"
              aria-label="Delete scheduled message"
              title="Delete: remove without sending"
              disabled={busyId !== null}
              onClick={() => void run(message._id, () => remove({ scheduledMessageId: message._id }), "Failed to delete the scheduled message")}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
