"use client";

import { useMemo, useState, type ComponentProps } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { isEditableHotkeyTarget } from "@/lib/browser/hotkeys";
import { getErrorMessage } from "@/lib/errors";
import { useThreadMessageAttachmentUpload } from "@/lib/threads/hooks/use-thread-message-attachment-upload";
import { buildHandleThreadComposerAttachmentsChange } from "@/lib/threads/message-attachments";
import { ImageAnnotationsProvider } from "../image-annotations";
import { ThreadComposer, type ThreadComposerSubmitMessage } from "../thread-composer";
import { useThreadDraft } from "../thread-draft-provider";
import { inlineForkDraftKey, type WrapSubmit } from "./inline-forks-provider";

interface InlineForkDraftProps {
  replyId: Id<"cliMessages">;
  isSending: boolean;
  wrapSubmit: WrapSubmit;
  context: Pick<
    ComponentProps<typeof ThreadComposer>,
    | "projectId" | "organizationId" | "runtimeSlashCommands" | "selectorsProps"
    | "readOnlyAgent" | "readOnlyWorkspace" | "getTaskHref" | "onOpenAttachedTask"
  >;
}

/** The composer of a fork that does not exist yet: the first send creates it. */
export function InlineForkDraft({ replyId, isSending, wrapSubmit, context }: InlineForkDraftProps) {
  const draftKey = inlineForkDraftKey(replyId);
  const { draft, setDraft, clearDraft } = useThreadDraft(draftKey);
  // Only on opening: autofocus also fires when a failed send re-enables the editor. A card that
  // was waiting for a send leaves the editor the user moved to alone.
  const [takesFocus, setTakesFocus] = useState(() => !isEditableHotkeyTarget(document.activeElement));
  const forkInline = useMutation(api.cli.threads.core.forkInline);
  const uploads = useThreadMessageAttachmentUpload(context.projectId, {
    attachments: draft?.attachments,
    save: (attachments) => setDraft({ attachments }),
  });
  const { syncFileParts } = uploads;
  const handleAttachmentsChange = useMemo(
    () => buildHandleThreadComposerAttachmentsChange({ syncFileParts, onError: (message) => toast.error(message) }),
    [syncFileParts]
  );
  const mode = draft?.mode ?? context.selectorsProps.mode;
  const cliModel = draft?.cliModel ?? context.selectorsProps.cliModel;
  // The host's effort belongs to its own model.
  const cliEffort = draft?.cliEffort ?? (draft?.cliModel ? undefined : context.selectorsProps.cliEffort);

  const handleSubmit = wrapSubmit(async (message: ThreadComposerSubmitMessage) => {
    setTakesFocus(false);
    try {
      const attachments = await uploads.prepareAttachmentsForSubmit();
      await forkInline({
        messageId: replyId,
        content: message.text,
        composerDocument: message.composerDocument,
        cliMode: mode,
        cliModel,
        cliEffort,
        attachments: attachments.length > 0 ? attachments : undefined,
        taskId: message.taskId,
        pullRequestUrl: message.pullRequestUrl,
        issueUrl: message.issueUrl,
        artifactIds: message.artifactIds,
        runtimeCommand: message.runtimeCommand && attachments.length === 0 ? true : undefined,
      });
      uploads.clearAfterSubmit();
      clearDraft();
    } catch (error) {
      toast.error(getErrorMessage(error, "Failed to create the fork"));
      throw error;
    }
  });

  return (
    <>
      <p className="px-1.5 text-sm text-muted-foreground">Ask a side question here. The main thread stays unchanged.</p>
      <div className="min-w-0 rounded-xl bg-background print:hidden">
        <ImageAnnotationsProvider value={uploads.imageAnnotations}>
          <ThreadComposer
            projectId={context.projectId}
            organizationId={context.organizationId}
            runtimeSlashCommands={context.runtimeSlashCommands}
            readOnlyAgent={context.readOnlyAgent}
            readOnlyWorkspace={context.readOnlyWorkspace}
            getTaskHref={context.getTaskHref}
            onOpenAttachedTask={context.onOpenAttachedTask}
            draftScopeKey={draftKey}
            autoFocus={takesFocus}
            initialInput={draft?.text ?? ""}
            initialComposerContent={draft?.composerContent}
            initialAttachments={uploads.draftFileParts}
            onInputChange={(text) => setDraft({ text })}
            onComposerContentChange={(composerContent) => setDraft({ composerContent })}
            pendingAttachments={uploads.pendingAttachments}
            onAttachmentsChange={handleAttachmentsChange}
            textareaPlaceholder="Reply in this fork…"
            textareaDisabled={isSending}
            isSubmitting={isSending}
            submitDisabled={isSending}
            containerClassName="p-0"
            contentClassName="max-w-none"
            selectorsProps={{
              ...context.selectorsProps,
              mode,
              cliModel,
              cliEffort,
              disabled: isSending,
              onModeChange: (value) => setDraft({ mode: value }),
              onCliModelChange: (value) => setDraft({ cliModel: value, cliEffort: undefined }),
              onCliEffortChange: (value) => setDraft({ cliEffort: value }),
            }}
            onSubmit={handleSubmit}
          />
        </ImageAnnotationsProvider>
      </div>
    </>
  );
}
