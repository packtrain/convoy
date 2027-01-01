"use client";

import { useMemo, useState } from "react";
import { useConvex } from "convex/react";
import { toast } from "sonner";
import { AttachmentLightbox } from "@/components/blocks/tasks/attachment-lightbox";
import { AttachmentReferencePreview } from "@/components/blocks/thread/attachment-references";
import type { ThreadMessageAttachment } from "@/components/blocks/thread/response-attachments";
import { api } from "@/convex/_generated/api";
import { useCachedRead, useTranscriptReadCache } from "@/components/blocks/thread/transcript-read-cache-context";
import type { Id } from "@/convex/_generated/dataModel";
import { withValues } from "@/convex/lib/contracts/eventVariables";
import type { MessageEvent } from "@/convex/lib/contracts/validators";
import { SlashCommandDisplayText, splitSlashCommandDisplayLinks } from "@/lib/slash-commands/display";
import { splitAttachmentReferences, splitFileMentions } from "@/lib/threads/message-attachments";
import { splitMentionLinks } from "@/lib/threads/mention-links";
import { SentVariables } from "@/components/blocks/thread/event-variables";
import { ModelMentionPill } from "@/components/blocks/thread/model-mentions";
import { ResourceMentionPill } from "@/components/blocks/thread/resource-mentions";
import { CodeCitationChip, SentQuote, splitCodeCitations, splitQuotes, type QuotePart } from "@/components/blocks/thread/thread-quotes";
import { PullRequestReferenceChip } from "@/components/blocks/integrations";
import { splitPullRequestMentions } from "@/lib/threads/pull-request-mentions";
import { downloadFile, getFileIcon, isPreviewableImageAttachment } from "@/lib/tasks/files";

type DisplayPart =
  | Extract<ReturnType<typeof splitCodeCitations>[number], { type: "citation" }>
  | Extract<QuotePart, { type: "quote" }>
  | ReturnType<typeof splitSlashCommandDisplayLinks>[number]
  | ReturnType<typeof splitAttachmentReferences>[number]
  | ReturnType<typeof splitFileMentions>[number]
  | ReturnType<typeof splitMentionLinks>[number]
  | ReturnType<typeof splitPullRequestMentions>[number];

interface Props {
  text: string;
  messageId: string;
  attachments: ThreadMessageAttachment[];
  /** Connected repositories whose `owner/repo#123` renders as a PR chip. */
  repos: readonly { owner: string; name: string }[];
  projectId?: Id<"projects">;
  /** What an automation's message shows in place of its variables. */
  values?: MessageEvent["values"];
}

/** An `@path` repository file, colored like its composer pill. */
export function FileMentionLabel({ path }: { path: string }) {
  return (
    <span data-file-mention={path} className="font-medium text-foreground">
      @{path}
    </span>
  );
}

export function SentMessageText({ text, messageId, attachments, repos, projectId, values }: Props) {
  const [requested, setRequested] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  // One-shot through the view's cache: a row the live window remounts reuses
  // the URLs, even a read still in flight (OS-3176). Edit-last keeps the id and
  // can swap the files, so the set is part of the key.
  const convex = useConvex();
  const cache = useTranscriptReadCache();
  const resolved = useCachedRead(
    cache,
    requested ? `sent-attachments:${messageId}:${attachments.map((attachment) => attachment.storageId).join(",")}` : null,
    () => convex.query(api.cli.messages.getMessageAttachmentUrls, { messageId: messageId as Id<"cliMessages"> })
  );
  const files = useMemo(
    () =>
      attachments.map((attachment) => ({
        type: "file" as const,
        id: attachment.storageId,
        filename: attachment.fileName,
        mediaType: attachment.contentType,
        url: resolved?.find((file) => file.storageId === attachment.storageId)?.url ?? "",
      })),
    [attachments, resolved]
  );
  // A name typed before annotating still means that image: its first crop (OS-2773).
  const fileFor = (name: string) =>
    files.find((file) => file.filename === name) ?? files[attachments.findIndex((attachment) => attachment.annotation?.original.fileName === name)];
  // Duplicate file names stay ambiguous on purpose; an original adds its name once per annotated image.
  const names = useMemo(() => {
    const groups = new Map(attachments.flatMap((file) => (file.annotation ? [[file.annotation.group, file.annotation.original.fileName] as const] : [])));
    return [...attachments.map((file) => file.fileName), ...groups.values()];
  }, [attachments]);
  const images = files.filter((file) => file.url && isPreviewableImageAttachment(file.mediaType, file.url));
  const index = images.findIndex((file) => file.id === previewId);
  const parts = useMemo(
    () =>
      splitCodeCitations(text).flatMap<DisplayPart>((chunk) =>
        chunk.type === "citation"
          ? [chunk]
          : splitQuotes(chunk.value).flatMap<DisplayPart>((quote) =>
              quote.type === "quote"
                ? [quote]
                : splitSlashCommandDisplayLinks(quote.value).flatMap<DisplayPart>((part) => {
                    if (part.type === "slash-command") return [part];
                    return splitMentionLinks(part.value).flatMap<DisplayPart>((segment) =>
                      segment.type !== "text"
                        ? [segment]
                        : splitPullRequestMentions(segment.value, repos).flatMap<DisplayPart>((piece) =>
                            piece.type === "pullRequest"
                              ? [piece]
                              : splitAttachmentReferences(piece.value, names).flatMap<DisplayPart>((ref) =>
                                  ref.type === "text" ? splitFileMentions(ref.value) : [ref]
                                )
                          )
                    );
                  })
            )
      ),
    [text, names, repos]
  );

  return (
    <>
      <span className="whitespace-pre-wrap wrap-anywhere">
        {parts.map((part, partIndex) => {
          if (part.type === "slash-command") {
            const scheme = part.isSkill ? "skill" : "command";
            const key = part.isSkill ? part.canonicalKey.slice(6) : part.canonicalKey;
            return <SlashCommandDisplayText key={partIndex} text={`[${part.label}](convoy://${scheme}/${key})`} />;
          }
          if (part.type === "citation") return <CodeCitationChip key={partIndex} citation={part.citation} />;
          if (part.type === "quote") return <SentQuote key={partIndex} text={values ? withValues(part.text, values) : part.text} first={partIndex === 0} last={partIndex === parts.length - 1} />;
          if (part.type === "text") return <SentVariables key={partIndex} text={part.value} values={values}>{(text) => text}</SentVariables>;
          if (part.type === "file") return <FileMentionLabel key={partIndex} path={part.path} />;
          if (part.type === "model") return <ModelMentionPill key={partIndex} mention={part.mention} />;
          if (part.type === "resource") return <ResourceMentionPill key={partIndex} mention={part.mention} />;
          if (part.type === "pullRequest") return <PullRequestReferenceChip key={partIndex} pullRequest={part.mention} projectId={projectId} />;
          const file = fileFor(part.filename)!;
          const className = "inline rounded bg-muted px-1 py-0.5 font-medium text-info break-all";
          // A file icon, not `#`, which reads as a PR reference now.
          const Icon = getFileIcon(file.mediaType);
          const label = (
            <>
              <Icon className="mr-0.5 inline-block size-3.5 align-[-0.125em]" aria-hidden />
              {part.filename}
            </>
          );
          if (!file.mediaType.startsWith("image/")) {
            return (
              <span key={partIndex} data-attachment-reference className={className}>
                {label}
              </span>
            );
          }
          return (
            <AttachmentReferencePreview
              key={partIndex}
              file={file}
              openOnClick
              onRequestPreview={() => setRequested(true)}
              onPreview={setPreviewId}
              status={!resolved ? "loading" : !file.url ? "unavailable" : undefined}
            >
              <button
                type="button"
                data-attachment-reference
                aria-label={`Preview ${file.filename}`}
                className={`${className} cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
              >
                {label}
              </button>
            </AttachmentReferencePreview>
          );
        })}
      </span>
      {index >= 0 ? (
        <AttachmentLightbox
          open
          initialIndex={index}
          slides={images.map((file) => ({
            src: file.url,
            alt: file.filename,
            fileName: file.filename,
            download: { url: file.url, filename: file.filename },
          }))}
          onClose={() => setPreviewId(null)}
          onDownload={async (slideIndex) => {
            const file = images[slideIndex];
            if (file && !(await downloadFile(file.url, file.filename))) toast.error(`Download failed: ${file.filename}`);
          }}
        />
      ) : null}
    </>
  );
}
