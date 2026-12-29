"use client";

import { useEffect, useRef, useState, type ComponentProps } from "react";
import { useConvex, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Spinner } from "@/components/custom/spinner";
import {
  buildComposerJsonFromPromptContent,
  buildSkillComposerItems,
  buildSlashCommandMarkdownLink,
  SLASH_COMMAND_MARKDOWN_LINK_PATTERN,
  type ThreadComposerCommandRef,
} from "@/lib/slash-commands/composer";
import { toast } from "sonner";
import { ThreadComposer } from "../thread-composer";
import { splitQuotes } from "../thread-quotes";
import { ImageAnnotationsProvider } from "../image-annotations";
import { readMessageAttachmentUrls } from "../response-attachments";
import { useTranscriptReadCache } from "../transcript-read-cache-context";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { useThreadMessageAttachmentUpload } from "@/lib/threads/hooks/use-thread-message-attachment-upload";
import type { EditCliMessageOptions, UseCliMessagesResult } from "@/lib/threads/hooks/use-cli-messages";
import { getErrorMessage } from "@/lib/errors";

type ComposerProps = ComponentProps<typeof ThreadComposer>;

interface EditLastMessageProps {
  message: UseCliMessagesResult["envelopes"][number];
  initialText: string;
  context: Pick<ComposerProps,
    | "projectId" | "organizationId" | "runtimeSlashCommands" | "selectorsProps"
    | "readOnlyAgent" | "readOnlyWorkspace" | "getTaskHref" | "onOpenAttachedTask"
  >;
  onCancel: () => void;
  onSubmit: (content: string, options: EditCliMessageOptions) => Promise<void>;
}

type AttachmentUrls = Awaited<ReturnType<typeof readMessageAttachmentUrls>>;

/** The message's image URLs, usually cached by its bubble; undefined while loading. A failed read only costs the previews. */
function useImageUrls({ _id, attachments }: EditLastMessageProps["message"]): AttachmentUrls | undefined {
  const convex = useConvex();
  const cache = useTranscriptReadCache();
  const [read] = useState(() => ({ _id, attachments }));
  const [urls, setUrls] = useState<AttachmentUrls | undefined>(() =>
    attachments.some((attachment) => attachment.contentType.startsWith("image/")) ? undefined : new Map()
  );
  const loading = urls === undefined;
  useEffect(() => {
    if (!loading) return;
    let live = true;
    readMessageAttachmentUrls(convex, cache, read._id, read.attachments).then(
      (next) => {
        if (live) setUrls(next);
      },
      (error: unknown) => {
        console.warn("[EditLastMessage] Failed to load image URLs", error);
        if (live) setUrls(new Map());
      }
    );
    return () => {
      live = false;
    };
  }, [cache, convex, loading, read]);
  return urls;
}

export function EditLastMessage(props: EditLastMessageProps) {
  const links = [...props.initialText.matchAll(SLASH_COMMAND_MARKDOWN_LINK_PATTERN)];
  const { organizationId, projectId } = props.context;
  const commands = useQuery(api.slashCommands.core.listComposerCatalog,
    links.length > 0 && organizationId ? { organizationId, projectId } : "skip");
  const skills = useQuery(api.skills.core.listByProject,
    links.length > 0 && projectId ? { projectId } : "skip");
  const urls = useImageUrls(props.message);
  if (!urls || (links.length > 0 && ((organizationId && commands === undefined) || (projectId && skills === undefined)))) {
    return <Spinner />;
  }
  const catalog: ThreadComposerCommandRef[] = [
    ...(commands ?? []).map(({ id, scope, key, canonicalKey, displayLabel }) => ({ type: "slash-command" as const, id, scope, key, canonicalKey, displayLabel })),
    ...buildSkillComposerItems(skills ?? []).map(({ id, scope, key, canonicalKey, displayLabel }) => ({ type: "skill" as const, id, scope, key, canonicalKey, displayLabel })),
  ];
  const refs = links.flatMap((link) => {
    const ref = catalog.find((item) => buildSlashCommandMarkdownLink(item) === link[0]);
    return ref ? [ref] : [];
  });
  // Keyed as the composer keys them: a file by its storage id, an annotated image's original by its crops' group.
  const files = [
    ...new Map(
      props.message.attachments.map(({ storageId, fileName, annotation }) =>
        annotation ? [annotation.group, annotation.original.fileName] as const : [storageId as string, fileName] as const
      )
    ),
  ].map(([id, filename]) => ({ id, filename }));
  // Quotes open as quote blocks, as they were composed (docs/specs/thread-selection-quote.md#editing-a-message).
  const content = splitQuotes(props.initialText, { citations: true }).flatMap((part) =>
    part.type === "quote" ? [{ type: "quoteBlock" as const, attrs: { text: part.text } }] : buildComposerJsonFromPromptContent(part.value, refs, files).content
  );
  return <EditLastMessageForm {...props} urls={urls} initialContent={content.length ? { type: "doc", content } : buildComposerJsonFromPromptContent("", refs)} />;
}

function EditLastMessageForm({ message, initialText, context, onCancel, onSubmit, urls, initialContent }: EditLastMessageProps & {
  urls: AttachmentUrls;
  initialContent: ReturnType<typeof buildComposerJsonFromPromptContent>;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      hostRef.current?.querySelector<HTMLElement>('[data-thread-composer-editor="true"]')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const [mode, setMode] = useState(message.cliMode);
  const [model, setModel] = useState(message.cliModel);
  const [effort, setEffort] = useState(message.cliEffort);
  const [saving, setSaving] = useState(false);
  // The sent files open as the composer's own attachments, already uploaded.
  const [sent] = useState(() => ({
    pending: false,
    uploaded: message.attachments.flatMap(({ storageId, fileName, fileSize, contentType, dimensions, annotation }) =>
      annotation ? [] : [{ filePartId: storageId, storageId, fileName, fileSize, contentType, dimensions, url: urls.get(storageId)?.url ?? undefined }]
    ),
  }));
  const uploads = useThreadMessageAttachmentUpload(context.projectId, { attachments: sent });
  const isMobile = useIsMobile();
  const { restoreAnnotatedAttachments } = uploads;
  // Crops of one annotated image come back as one pill.
  const [annotated] = useState(() =>
    message.attachments.flatMap((attachment) => (attachment.annotation ? [{ ...attachment, originalUrl: urls.get(attachment.storageId)?.originalUrl }] : []))
  );
  useEffect(() => {
    if (annotated.length) restoreAnnotatedAttachments(annotated);
  }, [annotated, restoreAnnotatedAttachments]);
  const hasAnnotatedPills = uploads.imageAnnotations.pills.some((pill) => !pill.uploadBacked);

  return (
    <div
      ref={hostRef}
      className="w-full"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && !saving) {
          event.preventDefault();
          onCancel();
        }
      }}
    >
      <ImageAnnotationsProvider value={uploads.imageAnnotations}>
        <ThreadComposer
          hideContextBar
          projectId={context.projectId}
          organizationId={context.organizationId}
          runtimeSlashCommands={context.runtimeSlashCommands}
          readOnlyAgent={context.readOnlyAgent}
          readOnlyWorkspace={context.readOnlyWorkspace}
          getTaskHref={context.getTaskHref}
          onOpenAttachedTask={context.onOpenAttachedTask}
          initialInput={initialText}
          initialComposerContent={initialContent}
          initialAttachedTask={message.task}
          initialAttachedPullRequest={message.pullRequest}
          // Kept, never swapped: the edit keeps the message's Issue (docs/specs/github-issues.md#attached-issues).
          initialAttachedIssue={message.issue}
          isAttachedIssueRemovable={false}
          // Kept as sent, like the Issue: the resend leaves the stored artifacts in place (docs/specs/task-artifacts.md).
          initialAttachedArtifacts={message.artifacts}
          isAttachedArtifactsRemovable={false}
          textareaPlaceholder="Edit message..."
          textareaDisabled={saving}
          isSubmitting={saving}
          submitDisabled={saving}
          initialAttachments={uploads.draftFileParts}
          pendingAttachments={uploads.pendingAttachments}
          onAttachmentsChange={(files) => {
            void uploads.syncFileParts(files).catch((error: unknown) => {
              toast.error(getErrorMessage(error, "Failed to process attachments"));
            });
          }}
          extraSubmitActions={
            <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
              Cancel
            </Button>
          }
          selectorsProps={{
            ...context.selectorsProps,
            mode,
            cliModel: model,
            cliEffort: effort,
            disabled: saving,
            onModeChange: setMode,
            onCliModelChange: (value) => {
              setModel(value);
              setEffort(undefined);
            },
            onCliEffortChange: setEffort,
            lockAgentContext: true,
            // Icon-only on mobile so Cancel and Send fit the bubble (OS-2151).
            compact: isMobile,
          }}
          onSubmit={async (draft) => {
            setSaving(true);
            try {
              const attachments = await uploads.prepareAttachmentsForSubmit();
              await onSubmit(draft.text, {
                composerDocument: draft.composerDocument,
                cliMode: mode ?? null,
                cliModel: model ?? null,
                cliEffort: effort ?? null,
                taskId: draft.taskId ?? null,
                pullRequestUrl: draft.pullRequestUrl ?? null,
                runtimeCommand: !hasAnnotatedPills && draft.runtimeCommand === true,
                attachments,
              });
              uploads.clearAfterSubmit();
            } catch (error) {
              toast.error(getErrorMessage(error, "Failed to edit message"));
              throw error;
            } finally {
              setSaving(false);
            }
          }}
        />
      </ImageAnnotationsProvider>
    </div>
  );
}
