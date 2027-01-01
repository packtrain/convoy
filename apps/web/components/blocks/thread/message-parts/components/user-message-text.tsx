import { Fragment, type ReactNode } from "react";
import { useQuery } from "convex/react";
import { ChevronRight } from "lucide-react";
import { SlashCommandDisplayText } from "@/lib/slash-commands/display";

import { PullRequestReferenceChip, TriggerIcon } from "@/components/blocks/integrations";
import { SentVariables } from "@/components/blocks/thread/event-variables";
import { ModelMentionPill } from "@/components/blocks/thread/model-mentions";
import { ResourceMentionPill } from "@/components/blocks/thread/resource-mentions";
import { FileMentionLabel, SentMessageText } from "@/components/blocks/thread/sent-attachment-references";
import { CodeCitationChip, SentQuote, splitCodeCitations, splitQuotes, type QuotePart } from "@/components/blocks/thread/thread-quotes";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { withValues } from "@/convex/lib/contracts/eventVariables";
import type { CliMessageSentBy, MessageEvent } from "@/convex/lib/contracts/validators";
import { decisionLine, visibleName } from "@/lib/integrations/naming";
import { splitMentionLinks } from "@/lib/threads/mention-links";
import { splitPullRequestMentions } from "@/lib/threads/pull-request-mentions";
import { splitAttachmentReferences, splitFileMentions } from "@/lib/threads/message-attachments";
import { useOptionalCurrentOrgProject } from "@/lib/routing/current-org-project-context";
import { getFileIcon } from "@/lib/tasks/files";
import { cn } from "@/lib/utils";
import type { ThreadMessageAttachment } from "@/components/blocks/thread/response-attachments";

interface UserMessageTextProps {
  text: string;
  /** Who sent it, when that wasn't a person. A decision on a change, and the event under an automation's prompt, show as one line, and a click opens the text. */
  sentBy?: CliMessageSentBy;
  messageId?: string;
  attachments?: ThreadMessageAttachment[];
  /** The thread's project; its connected repositories fill the PR chips' hover cards. */
  projectId?: Id<"projects">;
  /** A one-line row: no wrapping, and a `>` quote stays text. */
  oneLine?: boolean;
  /** A queued message's files: their `#name` refs show as static file labels. */
  attachmentFiles?: readonly AttachmentFile[];
}

export interface AttachmentFile {
  fileName: string;
  contentType: string;
}

const NO_FILES: readonly AttachmentFile[] = [];

const NO_REPOS: readonly { owner: string; name: string }[] = [];

export function UserMessageText({ sentBy, ...props }: UserMessageTextProps) {
  if (sentBy?.kind === "automation" && sentBy.event) {
    const { line, at, values = [], trigger } = sentBy.event;
    const prompt = <MessageText {...props} text={props.text.slice(0, at)} values={values} />;
    if (props.oneLine) return prompt;
    return (
      <div className="flex flex-col gap-2">
        {prompt}
        {/* Someone else's text: shown as it is, with nothing in it a link or a command. */}
        <ClosedText line={visibleName(line)} icon={trigger && <TriggerIcon trigger={trigger} />} className="text-muted-foreground">
          <span className="whitespace-pre-wrap wrap-anywhere">{props.text.slice(at).trim()}</span>
        </ClosedText>
      </div>
    );
  }
  const line = decisionLine(sentBy);
  if (line === null) return <MessageText {...props} />;
  if (props.oneLine) return line;
  return (
    <ClosedText line={line}>
      <MessageText {...props} />
    </ClosedText>
  );
}

function ClosedText({ line, icon, className, children }: { line: string; icon?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <details className={cn("group/closed", className)}>
      <summary className="flex cursor-pointer list-none items-start gap-1.5 rounded-sm wrap-anywhere outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground group-open/closed:rotate-90" />
        {icon ? <span aria-hidden className="mt-0.5 flex shrink-0">{icon}</span> : null}
        <span className="min-w-0">{line}</span>
      </summary>
      <div className="mt-2 pl-5.5 text-foreground/75">
        {children}
      </div>
    </details>
  );
}

function MessageText({ text, messageId, attachments, projectId, oneLine, attachmentFiles = NO_FILES, values }: Omit<UserMessageTextProps, "sentBy"> & { values?: MessageEvent["values"] }) {
  const route = useOptionalCurrentOrgProject();
  // One subscription per organization, shared with PullRequestLink and the composer's `#` menu.
  const repos = useQuery(api.integrations.github.core.listLinkTargets, route ? { organizationId: route.organizationId } : "skip") ?? NO_REPOS;
  const attachmentNames = attachmentFiles.map((file) => file.fileName);
  if (messageId && attachments?.length) {
    return <SentMessageText key={messageId} text={text} messageId={messageId} attachments={attachments} repos={repos} projectId={projectId} values={values} />;
  }
  const chunks = splitCodeCitations(text).flatMap<ReturnType<typeof splitCodeCitations>[number] | QuotePart>((chunk) =>
    chunk.type === "citation" || oneLine ? [chunk] : splitQuotes(chunk.value)
  );
  return (
    <span className={cn("whitespace-pre-wrap wrap-anywhere", oneLine && "whitespace-nowrap")}>
      {chunks.map((chunk, chunkIndex) =>
        chunk.type === "citation" ? (
          <CodeCitationChip key={chunkIndex} citation={chunk.citation} />
        ) : chunk.type === "quote" ? (
          <SentQuote key={chunkIndex} text={values ? withValues(chunk.text, values) : chunk.text} first={chunkIndex === 0} last={chunkIndex === chunks.length - 1} />
        ) : (
          <Fragment key={chunkIndex}>
            {splitMentionLinks(chunk.value).map((part, index) =>
              part.type === "model" ? (
                <ModelMentionPill key={index} mention={part.mention} />
              ) : part.type === "resource" ? (
                <ResourceMentionPill key={index} mention={part.mention} />
              ) : (
                splitPullRequestMentions(part.value, repos).map((segment, segmentIndex) =>
                  segment.type === "pullRequest" ? (
                    <PullRequestReferenceChip key={`${index}-${segmentIndex}`} pullRequest={segment.mention} projectId={projectId} />
                  ) : (
                    splitAttachmentReferences(segment.value, attachmentNames).map((piece, pieceIndex) =>
                      piece.type === "attachment" ? (
                        renderAttachmentLabel(`${index}-${segmentIndex}-${pieceIndex}`, piece.filename, attachmentFiles)
                      ) : (
                        splitFileMentions(piece.value).map((ref, refIndex) =>
                          ref.type === "file" ? (
                            <FileMentionLabel key={`${index}-${segmentIndex}-${pieceIndex}-${refIndex}`} path={ref.path} />
                          ) : (
                            <SentVariables key={`${index}-${segmentIndex}-${pieceIndex}-${refIndex}`} text={ref.value} values={values}>
                              {(text) => <SlashCommandDisplayText text={text} />}
                            </SentVariables>
                          )
                        )
                      )
                    )
                  )
                )
              )
            )}
          </Fragment>
        )
      )}
    </span>
  );
}

/** Same icon as the composer chip, picked from the file's content type. */
function renderAttachmentLabel(key: string, filename: string, files: readonly AttachmentFile[]) {
  const Icon = getFileIcon(files.find((file) => file.fileName === filename)?.contentType ?? "");
  return (
    <span key={key} data-attachment-reference className="inline rounded bg-muted px-1 py-0.5 font-medium text-info">
      <Icon className="mr-0.5 inline-block size-3.5 align-[-0.125em]" aria-hidden />
      {filename}
    </span>
  );
}
