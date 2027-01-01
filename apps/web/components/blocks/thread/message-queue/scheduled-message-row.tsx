"use client";

import { useState } from "react";
import type { FunctionReturnType } from "convex/server";
import { isToday, isTomorrow } from "date-fns";
import { CalendarClock, Send, Trash2 } from "lucide-react";
import {
  AUTOMATED_SENDERS,
  AutomatedSenderBadge,
  automatedSender,
  type AutomatedSenderKind,
} from "@/components/blocks/thread/message-sent-by-badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/custom/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { api } from "@/convex/_generated/api";
import { formatAbsoluteTime } from "@/lib/format-relative-time";
import { SlashCommandDisplayText, slashCommandDisplayText } from "@/lib/slash-commands/display";
import { cn } from "@/lib/utils";
import { QueuedMessagePreview } from "./queued-message-row";

export type ScheduledMessage = FunctionReturnType<typeof api.cli.scheduledMessages.listPending>[number];

/** The transcript footer's time format, with "Today" / "Tomorrow" for the near ones. */
function formatSendTime(sendAt: number): string {
  const time = new Date(sendAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (isToday(sendAt)) return `Today, ${time}`;
  if (isTomorrow(sendAt)) return `Tomorrow, ${time}`;
  const year = new Date(sendAt).getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return new Date(sendAt).toLocaleString([], { month: "short", day: "numeric", year, hour: "2-digit", minute: "2-digit" });
}

// Looks like `disabled` while staying focusable; the click is ignored upstream.
const ACTION_DISABLED = "aria-disabled:cursor-default aria-disabled:opacity-50";

/** The row's text for a button's accessible name, so a screen reader can tell rows apart. */
function snippet(content: string): string {
  const text = slashCommandDisplayText(content);
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

/** The row's icon; its tooltip and name carry the send time, which phones hide inline. Opens on tap too. */
function ScheduleIcon({ sendAt, automated }: { sendAt: number; automated: AutomatedSenderKind | undefined }) {
  const [open, setOpen] = useState(false);
  const label = `${automated ? `${AUTOMATED_SENDERS[automated].label}, scheduled` : "Scheduled"} for ${formatSendTime(sendAt)}`;
  const AutomatedIcon = automated && AUTOMATED_SENDERS[automated].Icon;
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger
        type="button"
        aria-label={label}
        className="shrink-0 cursor-default rounded-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        // Radix closes on click; a tap is the only way to open it on touch.
        onClick={(event) => {
          event.preventDefault();
          setOpen(true);
        }}
      >
        {/* A continuation row keeps its own icon on phones, where the label is hidden. */}
        <CalendarClock className={cn("size-4", AutomatedIcon && "max-sm:hidden")} />
        {AutomatedIcon && <AutomatedIcon className="size-4 sm:hidden" />}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** One scheduled message: send time, Send now, Delete. `busyLabel` marks the acted-on row. */
export function ScheduledMessageRow({
  message,
  organizationSlug,
  projectAlias,
  busyLabel,
  disabled,
  onSendNow,
  onDelete,
}: {
  message: ScheduledMessage;
  organizationSlug: string;
  projectAlias: string;
  busyLabel: string | null;
  disabled: boolean;
  onSendNow: () => void;
  onDelete: () => void;
}) {
  const automated = automatedSender(message.sentBy);
  return (
    // One line on phones too: below `sm` the time and label move into the icon's tooltip.
    <li data-id={message._id} className="flex min-w-0 max-w-full items-center gap-2 px-3 py-1.5">
      <ScheduleIcon sendAt={message.sendAt} automated={automated?.kind} />
      <span className="shrink-0 text-xs text-muted-foreground max-sm:hidden" title={formatAbsoluteTime(message.sendAt)}>
        {formatSendTime(message.sendAt)}
      </span>
      {automated && (
        <span className="shrink-0 max-sm:hidden">
          <AutomatedSenderBadge sentBy={automated} organizationSlug={organizationSlug} projectAlias={projectAlias} />
        </span>
      )}
      <QueuedMessagePreview text={message.content} label="Scheduled message preview">
        <span className="min-w-0 flex-1 truncate text-sm"><SlashCommandDisplayText text={message.content} /></span>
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
        aria-disabled={disabled}
        onClick={onSendNow}
      >
        {busyLabel ? (
          <Spinner className="text-xs" text={busyLabel} textClassName="text-current max-sm:sr-only" textPlacement="inline" />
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
        aria-disabled={disabled}
        onClick={onDelete}
      >
        <Trash2 className="size-3.5" />
      </Button>
    </li>
  );
}
