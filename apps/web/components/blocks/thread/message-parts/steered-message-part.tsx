"use client";

import { useMemo } from "react";
import type { RuntimeNoticePart as RuntimeNoticePartModel } from "@/lib/cli-stream-ui";
import { ResponseAttachments, type ThreadMessageAttachment } from "@/components/blocks/thread/response-attachments";
import { AnnotationNotes } from "@/components/blocks/thread/image-annotations";
import type { Id } from "@/convex/_generated/dataModel";
import type { CliMessageArtifact, CliMessageSentBy } from "@/convex/lib/contracts/validators";
import { ThreadArtifactPill } from "@/components/blocks/thread/thread-artifact-pill";
import { UserMessageText } from "./components/user-message-text";

export interface SteeredUserMessage {
  attachments: ThreadMessageAttachment[];
  artifacts?: CliMessageArtifact[];
  sentBy?: CliMessageSentBy;
}

interface SteeredMessagePartProps {
  part: RuntimeNoticePartModel;
  /** Resolves the steered user message's attachments (fresh signed URLs), artifacts and sender. */
  getSteeredUserMessage?: (messageId: string) => SteeredUserMessage | undefined;
  /** The thread's project, for PR chip hover cards. */
  projectId?: Id<"projects">;
}

function parseSteeredMessageId(detailsJson: string | undefined): string | null {
  if (!detailsJson) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(detailsJson);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as { messageId?: unknown }).messageId === "string"
    ) {
      return (parsed as { messageId: string }).messageId;
    }
  } catch {
    // Legacy markers have no details payload.
  }
  return null;
}

/**
 * A user message steered into the active run, rendered as a user-style bubble inline
 * in the assistant stream at its injection position. The standalone user bubble is hidden
 * once `steeredAt` is set, so this part is its visible representation — attachments
 * and artifacts included (metadata from the hidden envelope; rendered like a reply's files).
 */
export function SteeredMessagePart({
  part,
  getSteeredUserMessage,
  projectId,
}: SteeredMessagePartProps) {
  const messageId = useMemo(
    () => parseSteeredMessageId(part.detailsJson),
    [part.detailsJson]
  );
  const steered = messageId ? getSteeredUserMessage?.(messageId) : undefined;
  const attachments = steered?.attachments ?? [];

  return (
    <div className="ml-auto flex w-fit max-w-[85%] flex-col items-end gap-2">
      {steered?.artifacts?.length ? (
        <div className="flex flex-wrap justify-end gap-2">
          {steered.artifacts.map((artifact) => <ThreadArtifactPill key={artifact.artifactId} artifact={artifact} />)}
        </div>
      ) : null}
      {messageId && attachments.length > 0 && (
        <>
          <ResponseAttachments
            messageId={messageId}
            attachments={attachments}
            className="items-end"
          />
          <AnnotationNotes attachments={attachments} className="max-w-sm self-end" />
        </>
      )}
      {part.message.length > 0 && (
        <div className="w-fit rounded-lg bg-secondary px-4 py-3 text-sm text-foreground">
          <UserMessageText text={part.message} sentBy={steered?.sentBy} messageId={messageId ?? undefined} attachments={attachments} projectId={projectId} />
        </div>
      )}
    </div>
  );
}
