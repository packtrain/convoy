"use client";

import { useContext } from "react";
import { mergeAttributes } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { Spinner } from "@/components/custom/spinner";
import { cn } from "@/lib/utils";
import { useAnnotatedFiles } from "../image-annotations";
import { PromptInputFileMention } from "../prompt-input-file-mention-extension";
import { AttachmentStatusContext, useReferenceFiles } from "./provider";
import { serializeAttachmentReference } from "@/lib/threads/message-attachments";
import { getFileIcon, isPreviewableImageAttachment } from "@/lib/tasks/files";
import { AttachmentReferencePreview } from "./preview";

/** `#` opens the PR menu, so the pill shows a file icon; the text still carries `#name`. While uploading, a spinner takes the icon's slot so the name never shifts. */
function renderLabel(mediaType: string, name: string, uploading: boolean) {
  const Icon = getFileIcon(mediaType);
  return (
    <>
      {uploading ? (
        <Spinner className="mr-0.5 size-3.5 align-[-0.125em]" />
      ) : (
        <Icon className="mr-0.5 inline-block size-3.5 align-[-0.125em]" aria-hidden />
      )}
      {name}
    </>
  );
}

function Reference({ node }: NodeViewProps) {
  const files = useReferenceFiles();
  const annotated = useAnnotatedFiles();
  const pending = useContext(AttachmentStatusContext);
  if (node.attrs.kind !== "attachment") {
    return (
      <NodeViewWrapper as="span" data-file-mention={node.attrs.path} contentEditable={false}>
        @{node.attrs.path}
      </NodeViewWrapper>
    );
  }
  const file = files.find((file) => file.id === node.attrs.attachmentId);
  const upload = pending.find((item) => item.filePartId === node.attrs.attachmentId);
  // An annotated original is stored already; its crops upload at Send.
  const state = !file ? "unavailable" : annotated.some((item) => item.id === file.id) ? "uploaded" : (upload?.status ?? "uploading");
  const description =
    state === "unavailable"
      ? "Attachment unavailable"
      : state === "error"
        ? (upload?.error ?? "Upload failed")
        : state === "uploading"
          ? "Uploading attachment"
          : "Attachment uploaded";
  const canPreview = !!file?.url && isPreviewableImageAttachment(file.mediaType, file.url);
  const label = renderLabel(file?.mediaType ?? "", node.attrs.path, state === "uploading");
  return (
    <NodeViewWrapper
      as="span"
      contentEditable={false}
      data-attachment-reference={node.attrs.attachmentId}
      data-attachment-state={state}
      title={canPreview && state !== "error" ? undefined : description}
      aria-label={`${node.attrs.path}: ${description}`}
      className={cn(
        "mx-0.5 inline-flex items-center gap-1 rounded bg-muted px-1 align-baseline font-medium",
        state === "unavailable" ? "text-muted-foreground opacity-60" : state === "error" ? "text-destructive" : "text-info"
      )}
    >
      <AttachmentReferencePreview file={file} openOnClick>
        {canPreview ? (
          <button
            type="button"
            className="cursor-zoom-in rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onMouseDown={(event) => event.preventDefault()}
          >
            {label}
          </button>
        ) : (
          <span>{label}</span>
        )}
      </AttachmentReferencePreview>
    </NodeViewWrapper>
  );
}

/** Local identity and live status; the message contract stays plain text. */
export const AttachmentFileMention = PromptInputFileMention.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      kind: { default: "file", parseHTML: (element) => element.getAttribute("data-mention-kind") ?? "file" },
      attachmentId: { default: null, parseHTML: (element) => element.getAttribute("data-attachment-id") },
    };
  },
  renderHTML({ HTMLAttributes, node }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-file-mention": node.attrs.path,
        "data-mention-kind": node.attrs.kind,
        "data-attachment-id": node.attrs.attachmentId,
      }),
      node.attrs.kind === "attachment" ? serializeAttachmentReference(node.attrs.path) : `@${node.attrs.path}`,
    ];
  },
  renderText({ node }) {
    return node.attrs.kind === "attachment" ? serializeAttachmentReference(node.attrs.path) : `@${node.attrs.path}`;
  },
  addNodeView() {
    return ReactNodeViewRenderer(Reference);
  },
});
