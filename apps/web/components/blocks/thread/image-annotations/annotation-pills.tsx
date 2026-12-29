"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ComponentProps } from "react";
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

/** The marks-only pills' originals as file parts, keyed like their pill, for `#name` references to them. */
export function useAnnotatedFiles() {
  const pills = useContext(ImageAnnotationsContext)?.pills;
  return useMemo(
    () =>
      (pills ?? []).flatMap(({ key, uploadBacked, original }) =>
        uploadBacked ? [] : [{ type: "file" as const, id: key, filename: original.fileName, mediaType: "image/png", url: original.url }]
      ),
    [pills]
  );
}

/** PNG, JPEG and WebP; GIFs and SVGs can't be annotated. */
const isAnnotatableImage = (contentType: string) => /^image\/(png|jpeg|webp)$/i.test(contentType);
const EMPTY: Marks = { shapes: [] };

type Viewing = { original: AnnotationOriginal; marks: Marks; onSave: (marks: Marks, original: AnnotationOriginal) => void };

function Annotator({ viewing, onClose, nav }: { viewing: Viewing | null; onClose: () => void; nav?: Partial<ComponentProps<typeof ImageAnnotator>> }) {
  if (!viewing) return null;
  const { original } = viewing;
  return (
    <ImageAnnotator
      src={original.url}
      fileName={original.fileName}
      marks={viewing.marks}
      onSave={(marks, size) => viewing.onSave(marks, { ...original, ...size })}
      onClose={onClose}
      {...nav}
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
      open: () => setViewing({ original, marks: pill?.marks ?? EMPTY, onSave: (marks, saved) => api.savePill(file.id, saved, marks, true) }),
    };
  };

  const row = api ? (
    <>
      {marksOnly.map((pill) => {
        const { name, tooltip } = pillLabel(pill);
        // Edit last has no URL when its read failed.
        const open = pill.original.url
          ? () => setViewing({ original: pill.original, marks: pill.marks, onSave: (marks, original) => api.savePill(pill.key, original, marks, false) })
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
  caption?: string;
  annotation?: ImageAnnotation;
  originalUrl?: string | null;
}

/** The image to draw on and the marks to start from, or null when the image can't be annotated. */
function threadOriginal(image: AnnotatableThreadImage): { original: AnnotationOriginal; sent: Marks } | null {
  const { annotation } = image;
  // A sent crop reopens its original with the stored marks; any other image opens as itself.
  if (annotation) return image.originalUrl ? { original: { ...annotation.original, url: image.originalUrl }, sent: fromStoredMarks(annotation) } : null;
  if (!image.url || !isAnnotatableImage(image.contentType)) return null;
  return { original: { storageId: image.storageId as Id<"_storage">, fileName: image.fileName, url: image.url, width: 0, height: 0 }, sent: EMPTY };
}

/**
 * For a thread's images: `open` starts the annotator on one of them, with arrows to the others; `annotator` renders it.
 * Without a composer to add to, `canAnnotate` is false and the image goes to the lightbox.
 */
export function useThreadImageAnnotation() {
  const api = useContext(ImageAnnotationsContext);
  const [open, setOpen] = useState<{ images: AnnotatableThreadImage[]; index: number } | null>(null);
  const canAnnotate = useCallback((image: AnnotatableThreadImage) => Boolean(api && threadOriginal(image)), [api]);
  const openAt = useCallback((images: AnnotatableThreadImage[], index: number) => setOpen({ images, index }), []);

  const image = open?.images[open.index];
  const found = image && threadOriginal(image);
  let viewing: Viewing | null = null;
  if (api && found) {
    // An image that already has a composer pill edits that pill, newer marks included.
    const pill = api.pills.find((p) => !p.uploadBacked && p.original.storageId === found.original.storageId);
    viewing = {
      original: pill?.original ?? found.original,
      marks: pill?.marks ?? found.sent,
      onSave: (marks, saved) => api.saveThreadImage(saved, marks),
    };
  }
  const step = (by: number) => () => setOpen((o) => o && { ...o, index: o.index + by });
  const annotator = open && viewing ? (
    <Annotator
      key={open.index}
      viewing={viewing}
      onClose={() => setOpen(null)}
      nav={{
        position: open.images.length > 1 ? `${open.index + 1}/${open.images.length}` : undefined,
        caption: image?.caption,
        onPrev: open.index > 0 ? step(-1) : undefined,
        onNext: open.index < open.images.length - 1 ? step(1) : undefined,
      }}
    />
  ) : null;
  return { canAnnotate, open: openAt, annotator };
}
