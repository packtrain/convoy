"use client";

import type { CliMessageArtifact } from "@/convex/lib/contracts/validators";
import { CornerDownRight, ListEnd, Paperclip, Pencil, Send, Trash2 } from "lucide-react";
import type { ReactElement } from "react";
import { type AttachmentFile, UserMessageText } from "@/components/blocks/thread/message-parts/components/user-message-text";
import { Spinner } from "@/components/custom/spinner";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { AutomatedSenderBadge, type AutomatedSentBy } from "@/components/blocks/thread/message-sent-by-badge";
import type { Id } from "@/convex/_generated/dataModel";

export interface QueuedStripMessage {
  _id: Id<"cliMessages">;
  text: string;
  steerRequested: boolean;
  /** Runtime slash commands are never steerable (they wait for their own run). */
  runtimeCommand?: boolean;
  /** Delivered before the rest of the queue (OS-2339), so it leads the strip. */
  queueFirst?: boolean;
  /** The message's attachments — fallback label + count badge (OS-1877), and `#name` ref labels. */
  attachments?: readonly AttachmentFile[];
  /** Referenced artifacts (OS-3036), named beside the files. */
  artifacts?: readonly CliMessageArtifact[];
  /** Sent by Convoy (a Pull request watch, a usage-limit continuation): the row keeps the badge it shows once processed. */
  automatedSender?: AutomatedSentBy;
}

export interface QueuedRowActions {
  canSteer: boolean;
  onSteer: (messageId: Id<"cliMessages">) => Promise<void> | void;
  /** Remove the queued message and restore its text into the composer. */
  onEdit: (messageId: Id<"cliMessages">) => Promise<void> | void;
  /** Remove the queued message without sending it. */
  onDelete: (messageId: Id<"cliMessages">) => Promise<void> | void;
  /** When set, Edit is disabled and this explains why (shown as a tooltip). */
  editDisabledReason?: string;
  /** Held queue (OS-1374): the first row's Steer slot becomes "Send now", releasing the queue as-is. */
  onSendNow?: () => void;
}

const NO_ATTACHMENTS: readonly AttachmentFile[] = [];

/** One queued message: Steer (or Send now on a held queue's first row), Edit, Delete. */
export function QueuedMessageRow({
  message,
  first,
  organizationSlug,
  projectAlias,
  canSteer,
  onSteer,
  onEdit,
  onDelete,
  editDisabledReason,
  onSendNow,
}: QueuedRowActions & { message: QueuedStripMessage; first: boolean; organizationSlug: string; projectAlias: string }) {
  const attachments = message.attachments ?? NO_ATTACHMENTS;
  const fileNames = [...attachments.map((attachment) => attachment.fileName), ...(message.artifacts ?? []).map((artifact) => artifact.name)];
  return (
    <li data-id={message._id} className="flex min-w-0 max-w-full items-center gap-2 px-3 py-1.5">
      <ListEnd className="size-4 shrink-0 text-muted-foreground" />
      {message.automatedSender && <AutomatedSenderBadge sentBy={message.automatedSender} organizationSlug={organizationSlug} projectAlias={projectAlias} />}
      {message.text !== "" && fileNames.length > 0 && (
        <span className="flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground" title={fileNames.join(", ")}>
          <Paperclip className="size-3.5" />
          {fileNames.length}
        </span>
      )}
      <QueuedMessagePreview text={message.text} sentBy={message.automatedSender} attachments={attachments}>
        <span className="min-w-0 flex-1 truncate text-sm">
          {message.text === "" && fileNames.length > 0 ? (
            <span className="italic text-muted-foreground" title={fileNames.join(", ")}>
              {fileNames.length === 1 ? fileNames[0] : `${fileNames.length} attachments`}
            </span>
          ) : (
            <UserMessageText text={message.text} sentBy={message.automatedSender} attachmentFiles={attachments} oneLine />
          )}
        </span>
      </QueuedMessagePreview>
      {message.steerRequested ? (
        <Spinner className="text-xs text-muted-foreground" text="Steering…" textClassName="text-current" textPlacement="inline" />
      ) : (
        <>
          {/* Below `sm` Send now and Steer show their icons only, so the row stays on one line. */}
          {onSendNow && first && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="cursor-pointer text-muted-foreground hover:text-foreground"
              title="Send the held messages now"
              data-action="send"
              onClick={onSendNow}
            >
              <Send className="size-3.5 sm:mr-1" />
              <span className="max-sm:sr-only">Send now</span>
            </Button>
          )}
          {canSteer && message.runtimeCommand !== true && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="cursor-pointer text-muted-foreground hover:text-foreground"
              data-action="steer"
              onClick={() => void onSteer(message._id)}
            >
              <CornerDownRight className="size-3.5 sm:mr-1" />
              <span className="max-sm:sr-only">Steer</span>
            </Button>
          )}
          {/* A decision is settled, and an automation's event would become the person's own text. */}
          {message.automatedSender?.kind !== "connectorApproval" && !(message.automatedSender?.kind === "automation" && message.automatedSender.event) && (
            <span title={editDisabledReason ?? "Edit: move back into the composer"}>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="cursor-pointer text-muted-foreground hover:text-foreground"
                aria-label="Edit queued message"
                data-action="edit"
                disabled={editDisabledReason !== undefined}
                onClick={() => void onEdit(message._id)}
              >
                <Pencil className="size-3.5" />
              </Button>
            </span>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="cursor-pointer text-muted-foreground hover:text-destructive"
            aria-label="Delete queued message"
            title="Delete: remove without sending"
            data-action="delete"
            onClick={() => void onDelete(message._id)}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </>
      )}
    </li>
  );
}

/** Hover card with the full message, rendered like the sent bubble, timed like the prompt preview (OS-2564). */
export function QueuedMessagePreview({
  text,
  sentBy,
  children,
  label = "Queued message preview",
  attachments,
}: {
  text: string;
  sentBy?: AutomatedSentBy;
  attachments?: readonly AttachmentFile[];
  children: ReactElement;
  label?: string;
}) {
  if (text === "") return children;
  return (
    <HoverCard openDelay={1000} closeDelay={150}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent
        side="top"
        align="start"
        sideOffset={8}
        aria-label={label}
        className="max-h-80 w-96 max-w-[calc(100vw-2rem)] overflow-y-auto break-words p-3"
      >
        <UserMessageText text={text} sentBy={sentBy} attachmentFiles={attachments} />
      </HoverCardContent>
    </HoverCard>
  );
}
