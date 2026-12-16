"use client";

import { createContext, useCallback, useContext, useState } from "react";
import { FileImage } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import type { ImageAnnotation } from "@/convex/lib/contracts/validators";
import { usePromptInputAttachments } from "@/components/ai-elements/prompt-input";
import { ThreadAttachmentPill } from "@/components/blocks/thread/thread-attachment-pill";
import { ImageAnnotator } from "./image-annotator";
import { annotatedName, cropsFor, fromStoredMarks, notes, type AnnotationOriginal, type Marks } from "./model";
import type { AnnotatedPill, ImageAnnotationsApi } from "./use-annotation-pills";

const ImageAnnotationsContext = createContext<ImageAnnotationsApi | null>(null);
/** Provides one composer's annotated images to its pills and to the thread images above it. */
export const ImageAnnotationsProvider = ImageAnnotationsContext.Provider;

/** PNG, JPEG and WebP; GIFs and SVGs can't be annotated. */
const isAnnotatableImage = (contentType: string) => /^image\/(png|jpeg|webp)$/i.test(contentType);
const EMPTY: Marks = { shapes: [] };

type Viewing = { original: AnnotationOriginal; marks: Marks; startInEdit: boolean; saveLabel: string; onSave: (marks: Marks, original: AnnotationOriginal) => void };

function Annotator({ viewing, onClose }: { viewing: Viewing | null; onClose: () => void }) {
  if (!viewing) return null;
  const { original } = viewing;
  return (
    <ImageAnnotator
      src={original.url}
      fileName={original.fileName}
      marks={viewing.marks}
      startInEdit={viewing.startInEdit}
      saveLabel={viewing.saveLabel}
      onSave={(marks, size) => {
        viewing.onSave(marks, { ...original, ...size });
        onClose();
      }}
      onClose={onClose}
    />
  );
}

function pillLabel(pill: AnnotatedPill) {
  const name = annotatedName(pill.original.fileName);
  const count = notes(pill.marks.shapes).length;
  const crops = cropsFor(pill.original, pill.marks).length;
  const detail = [count ? `${count} ${count === 1 ? "note" : "notes"}` : null, crops > 1 ? `sent as ${crops} crops` : null].filter(Boolean);
  return { name, tooltip: [name, ...detail].join(" · ") };
}

/** Your own uploaded image, when it can be annotated: its label, and the annotator in place of the preview. */
export type ComposerImage = { name: string; tooltip: string; loading: boolean; open: () => void };
/** What the composer knows about one of its own files. */
type ComposerFile = { id: string; filename?: string; url?: unknown };
type ComposerUpload = { status: string; contentType: string; storageId?: Id<"_storage"> };

/**
 * The composer's side of annotations, called inside the prompt input: `row` holds the marks-only pills,
 * the Send progress line and the annotator; `image` labels and opens your own uploaded images.
 */
export function useComposerAnnotations(profile: { appVersion?: string } | undefined) {
  const api = useContext(ImageAnnotationsContext);
  const { files } = usePromptInputAttachments();
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const marksOnly = api?.pills.filter((p) => !p.uploadBacked) ?? [];

  /** Null when the file can't be annotated: no provider, not an image we draw on, or not stored yet. */
  const image = (file: ComposerFile, upload: ComposerUpload | undefined): ComposerImage | null => {
    const url = typeof file.url === "string" && file.url ? file.url : null;
    if (!api || !url || upload?.status !== "uploaded" || !upload.storageId || !isAnnotatableImage(upload.contentType)) return null;
    const fileName = file.filename ?? "image";
    const pill = api.pills.find((p) => p.uploadBacked && p.key === file.id);
    // The file part's URL, not the pill's: a `blob:` URL saved with the pill is revoked by a reload.
    const original: AnnotationOriginal = pill ? { ...pill.original, url } : { storageId: upload.storageId, fileName, url, width: 0, height: 0 };
    return {
      ...(pill ? pillLabel(pill) : { name: fileName, tooltip: fileName }),
      loading: Boolean(pill && api.rendering),
      open: () => setViewing({ original, marks: pill?.marks ?? EMPTY, startInEdit: Boolean(pill), saveLabel: "Save", onSave: (marks, saved) => api.savePill(file.id, saved, marks, true) }),
    };
  };

  const row = api ? (
    <>
      {marksOnly.map((pill) => {
        const { name, tooltip } = pillLabel(pill);
        // Edit last fills the original's URL in a moment later.
        const open = pill.original.url
          ? () => setViewing({ original: pill.original, marks: pill.marks, startInEdit: true, saveLabel: "Save", onSave: (marks, original) => api.savePill(pill.key, original, marks, false) })
          : undefined;
        return (
          <ThreadAttachmentPill
            key={pill.key}
            fileName={name}
            icon={FileImage}
            state={api.rendering ? "loading" : "idle"}
            clickLabel={open ? `Preview ${name}` : undefined}
            tooltipContent={tooltip}
            onClick={open}
            onRemove={api.rendering ? undefined : () => api.removePill(pill.key)}
          />
        );
      })}
      <Annotator viewing={viewing} onClose={() => setViewing(null)} />
    </>
  ) : null;

  return {
    /** Why Send is blocked (too old a CLI, too many crops), else null. */
    block: api?.sendBlock(files.length, profile) ?? null,
    /** Marks-only pills are content to send, like files. */
    hasPills: marksOnly.length > 0,
    image,
    row,
  };
}

/** A thread image the reader can annotate: its own pixels, or for a sent crop the original with the stored marks. */
export interface AnnotatableThreadImage {
  storageId: string;
  fileName: string;
  contentType: string;
  url: string | null;
  annotation?: ImageAnnotation;
  originalUrl?: string | null;
}

/** For a thread's images: `annotate` opens the annotator (undefined when the image can't be), `annotator` renders it. */
export function useThreadImageAnnotation() {
  const api = useContext(ImageAnnotationsContext);
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const annotate = useCallback((image: AnnotatableThreadImage): (() => void) | undefined => {
    if (!api) return undefined;
    const { annotation } = image;
    // A sent crop reopens its original with the stored marks; any other image opens as itself.
    let original: AnnotationOriginal;
    let sent: Marks = EMPTY;
    if (annotation) {
      if (!image.originalUrl) return undefined;
      original = { ...annotation.original, url: image.originalUrl };
      sent = fromStoredMarks(annotation);
    } else {
      if (!image.url || !isAnnotatableImage(image.contentType)) return undefined;
      original = { storageId: image.storageId as Id<"_storage">, fileName: image.fileName, url: image.url, width: 0, height: 0 };
    }
    return () => {
      // An image that already has a composer pill edits that pill, newer marks included.
      const pill = api.pills.find((p) => !p.uploadBacked && p.original.storageId === original.storageId);
      setViewing({
        original: pill?.original ?? original,
        marks: pill?.marks ?? sent,
        startInEdit: true,
        saveLabel: pill ? "Save" : "Add to message",
        onSave: (marks, saved) => api.saveThreadImage(saved, marks),
      });
    };
  }, [api]);
  return { annotate, annotator: <Annotator viewing={viewing} onClose={() => setViewing(null)} /> };
}
