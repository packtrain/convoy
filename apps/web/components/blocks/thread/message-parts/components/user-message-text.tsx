import { SlashCommandDisplayText } from "@/lib/slash-commands/display";

import { ModelMentionPill } from "@/components/blocks/thread/model-mentions";
import { SentMessageText } from "@/components/blocks/thread/sent-attachment-references";
import { splitModelMentions } from "@/lib/threads/model-mentions";
import type { ThreadMessageAttachment } from "@/components/blocks/thread/response-attachments";

interface UserMessageTextProps {
  text: string;
  messageId?: string;
  attachments?: ThreadMessageAttachment[];
}

export function UserMessageText({ text, messageId, attachments }: UserMessageTextProps) {
  if (messageId && attachments?.length) {
    return <SentMessageText key={messageId} text={text} messageId={messageId} attachments={attachments} />;
  }
  return (
    <span className="whitespace-pre-wrap wrap-anywhere">
      {splitModelMentions(text).map((part, index) =>
        part.type === "model" ? <ModelMentionPill key={index} mention={part.mention} /> : <SlashCommandDisplayText key={index} text={part.value} />
      )}
    </span>
  );
}
