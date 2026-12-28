"use client";

import { useCallback, useMemo, useState } from "react";
import type { AttachmentLightboxSlide } from "@/components/blocks/tasks/attachment-lightbox";
import {
  isPreviewableAudioAttachment,
  isPreviewableImageAttachment,
  isPreviewableTextAttachment,
  isPreviewableVideoAttachment,
  resolveContentType,
} from "@/lib/tasks/files";

interface PreviewableAttachment {
  contentType: string;
  url: string | null;
  fileName: string;
  /** Unknown size never previews as text. */
  fileSize?: number;
  caption?: string;
}

interface UseAttachmentPreviewOptions<T extends PreviewableAttachment> {
  attachments: T[];
  onDownload: (attachment: T) => void | Promise<void>;
}

function isPreviewableText<T extends PreviewableAttachment>(
  attachment: T
): attachment is T & { url: string } {
  return (
    attachment.fileSize !== undefined &&
    isPreviewableTextAttachment(
      attachment.contentType,
      attachment.url,
      attachment.fileSize
    )
  );
}

function isPreviewableAttachment<T extends PreviewableAttachment>(
  attachment: T
): attachment is T & { url: string } {
  const contentType = resolveContentType(attachment.contentType, attachment.fileName);
  return (
    isPreviewableImageAttachment(contentType, attachment.url) ||
    isPreviewableVideoAttachment(contentType, attachment.url) ||
    isPreviewableAudioAttachment(contentType, attachment.url)
  );
}

function isSamePreviewAttachment<T extends PreviewableAttachment>(
  left: T,
  right: T
): boolean {
  return left.url === right.url && left.fileName === right.fileName;
}

function toLightboxSlide<T extends PreviewableAttachment & { url: string }>(
  attachment: T
): AttachmentLightboxSlide {
  const download = {
    url: attachment.url,
    filename: attachment.fileName,
  };
  const contentType = resolveContentType(attachment.contentType, attachment.fileName);

  if (isPreviewableVideoAttachment(contentType, attachment.url)) {
    return {
      type: "video",
      sources: [{ src: attachment.url, type: contentType }],
      fileName: attachment.fileName,
      caption: attachment.caption,
      download,
    };
  }

  if (isPreviewableAudioAttachment(contentType, attachment.url)) {
    return {
      type: "audio",
      src: attachment.url,
      fileName: attachment.fileName,
      caption: attachment.caption,
      download,
    };
  }

  return {
    src: attachment.url,
    alt: attachment.fileName,
    fileName: attachment.fileName,
    caption: attachment.caption,
    download,
  };
}

export function useAttachmentPreview<T extends PreviewableAttachment>({
  attachments,
  onDownload,
}: UseAttachmentPreviewOptions<T>) {
  const [previewTarget, setPreviewTarget] = useState<T | null>(null);
  const textTarget =
    previewTarget && isPreviewableText(previewTarget) ? previewTarget : null;

  const tryOpenPreview = useCallback((attachment: T) => {
    if (!isPreviewableAttachment(attachment) && !isPreviewableText(attachment)) {
      return false;
    }

    setPreviewTarget(attachment);
    return true;
  }, []);

  const previewableAttachments = useMemo(
    () => attachments.filter(isPreviewableAttachment),
    [attachments]
  );

  const slides = useMemo<AttachmentLightboxSlide[]>(
    () => previewableAttachments.map(toLightboxSlide),
    [previewableAttachments]
  );

  const initialIndex = useMemo(() => {
    if (!previewTarget) {
      return 0;
    }

    const index = previewableAttachments.findIndex((attachment) =>
      isSamePreviewAttachment(attachment, previewTarget)
    );
    return index >= 0 ? index : 0;
  }, [previewTarget, previewableAttachments]);

  const handleDownload = useCallback(
    (index: number) => {
      const attachment = previewableAttachments[index];
      if (!attachment) {
        return;
      }

      void onDownload(attachment);
    },
    [onDownload, previewableAttachments]
  );

  return {
    tryOpenPreview,
    lightboxProps: {
      open: previewTarget !== null && textTarget === null,
      slides,
      initialIndex,
      onClose: () => setPreviewTarget(null),
      onDownload: handleDownload,
      textPreview: textTarget
        ? {
            fileName: textTarget.fileName,
            url: textTarget.url,
            contentType: textTarget.contentType,
            onDownload: () => void onDownload(textTarget),
          }
        : null,
    },
  };
}
