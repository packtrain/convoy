"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import type { CliMessageAttachmentInput, CliMessageAttachmentMetadata } from "@/convex/lib/contracts/validators";
import { MAX_ATTACHMENT_SIZE, MAX_ATTACHMENT_SIZE_MB, MAX_MESSAGE_ATTACHMENTS } from "@/convex/lib/constants";
import { ANNOTATED_IMAGE_MIN_CLI_VERSION, supportsAnnotatedImages } from "@/lib/threads/cli-version";
import { cropsFor, fromStoredMarks, marksSignature, newMarkId, type AnnotationOriginal, type Marks } from "./model";
import { renderAnnotatedCrops } from "./render";

/** A restored attachment: a queued message's summary, or Edit last's metadata without URLs. */
type RestorableAttachment = CliMessageAttachmentMetadata & { originalUrl?: string | null };

export type AnnotationCropInput = Pick<CliMessageAttachmentInput, "storageId" | "fileName" | "fileSize" | "contentType" | "dimensions" | "annotation">;

/**
 * A composer image with marks. `uploadBacked`: your own upload, keyed by its file-part id;
 * otherwise a marks-only pill (a thread image, or crops restored from a sent message).
 */
export interface AnnotatedPill {
  key: string;
  uploadBacked: boolean;
  original: AnnotationOriginal;
  marks: Marks;
  /** Crops restored from a sent message, sent again while the marks stay the same. */
  restored?: { signature: string; crops: AnnotationCropInput[] };
  /** Pending uploads this pill holds, released when it's removed. */
  release?: Id<"_storage">[];
}

export interface ImageAnnotationsApi {
  pills: AnnotatedPill[];
  /** Number of images rendering while Send runs, else null. */
  rendering: number | null;
  /** Adds a pill for a thread image, or updates the pill it already has. */
  saveThreadImage: (original: AnnotationOriginal, marks: Marks) => void;
  /** Sets a composer pill's marks; no marks turns your own image back into a plain attachment. */
  savePill: (key: string, original: AnnotationOriginal, marks: Marks, uploadBacked: boolean) => void;
  removePill: (key: string) => void;
  /** Why Send is blocked, given the composer's file count and the selected profile's CLI, else null. */
  sendBlock: (composerFileCount: number, profile: { appVersion?: string } | undefined) => string | null;
}

/** Composer state for annotated images: nothing renders or uploads before Send. Spec: docs/specs/cli-thread-image-annotations.md#upload-only-at-send. */
export function useAnnotationPills({
  initial,
  upload,
  release,
}: {
  initial: AnnotatedPill[] | undefined;
  /** Uploads a rendered crop as the sender's pending upload. */
  upload: (blob: Blob) => Promise<Id<"_storage">>;
  release: (storageId: Id<"_storage">) => Promise<void>;
}) {
  const [pills, setPills] = useState<AnnotatedPill[]>(initial ?? []);
  const [rendering, setRendering] = useState<number | null>(null);
  const pillsRef = useRef(pills);
  useEffect(() => {
    pillsRef.current = pills;
  }, [pills]);

  const releasePill = useCallback((pill: AnnotatedPill) => {
    for (const storageId of pill.release ?? []) void release(storageId);
  }, [release]);

  const removePill = useCallback(
    (key: string) => {
      const pill = pillsRef.current.find((p) => p.key === key);
      if (pill) releasePill(pill);
      setPills((all) => all.filter((p) => p.key !== key));
    },
    [releasePill]
  );

  const savePill = useCallback(
    (key: string, original: AnnotationOriginal, marks: Marks, uploadBacked: boolean) => {
      if (!marks.shapes.length) {
        if (uploadBacked) setPills((all) => all.filter((p) => p.key !== key));
        else removePill(key);
        return;
      }
      setPills((all) =>
        all.some((p) => p.key === key) ? all.map((p) => (p.key === key ? { ...p, original, marks } : p)) : [...all, { key, uploadBacked, original, marks }]
      );
    },
    [removePill]
  );

  const saveThreadImage = useCallback(
    (original: AnnotationOriginal, marks: Marks) => {
      const existing = pillsRef.current.find((p) => !p.uploadBacked && p.original.storageId === original.storageId);
      savePill(existing?.key ?? newMarkId(), original, marks, false);
    },
    [savePill]
  );

  /** Crops of one sent image become one pill again; returns the attachments that aren't annotated. */
  const restore = useCallback(<T extends RestorableAttachment>(summaries: T[]): T[] => {
    const groups = new Map<string, AnnotatedPill>();
    const plain: T[] = [];
    for (const summary of summaries) {
      const { annotation } = summary;
      if (!annotation) {
        plain.push(summary);
        continue;
      }
      const crop: AnnotationCropInput = {
        storageId: summary.storageId,
        fileName: summary.fileName,
        fileSize: summary.fileSize,
        contentType: summary.contentType,
        dimensions: summary.dimensions,
        annotation,
      };
      const pill = groups.get(annotation.group);
      if (pill?.restored) {
        pill.restored.crops.push(crop);
        pill.release?.push(summary.storageId);
        continue;
      }
      const marks = fromStoredMarks(annotation);
      const { storageId, fileName, width, height } = annotation.original;
      groups.set(annotation.group, {
        key: annotation.group,
        uploadBacked: false,
        // Edit last has no URLs yet: `setOriginalUrls` fills them in.
        original: { storageId, fileName, width, height, url: summary.originalUrl ?? "" },
        marks,
        restored: { signature: marksSignature(marks), crops: [crop] },
        release: [storageId, summary.storageId],
      });
    }
    if (groups.size) setPills((all) => [...all.filter((p) => !groups.has(p.key)), ...groups.values()]);
    return plain;
  }, []);

  /** Fills in restored originals' URLs; a pill removed meanwhile stays removed. */
  const setOriginalUrls = useCallback((urls: ReadonlyMap<string, string>) => {
    setPills((all) => all.map((p) => (!p.original.url && urls.has(p.original.storageId) ? { ...p, original: { ...p.original, url: urls.get(p.original.storageId)! } } : p)));
  }, []);

  /** Drops your own images' marks once their pill leaves the composer. */
  const syncFileParts = useCallback((filePartIds: ReadonlySet<string>) => {
    setPills((all) => (all.some((p) => p.uploadBacked && !filePartIds.has(p.key)) ? all.filter((p) => !p.uploadBacked || filePartIds.has(p.key)) : all));
  }, []);

  /**
   * Renders and uploads every changed pill's crops. They become the pill's crops at once, so a retry after a
   * failed send reuses them and removing the pill releases them. On failure nothing is kept and the error names the image.
   * `storedUrl`: your own image's registered URL; the pill's own may be a revoked `blob:` URL after a reload.
   */
  const prepare = useCallback(async (storedUrl: (storageId: string) => string | undefined): Promise<{ inputs: AnnotationCropInput[]; originals: Set<string> }> => {
    const current = pillsRef.current;
    const originals = new Set(current.filter((p) => p.uploadBacked).map((p) => p.original.storageId as string));
    const changed = current.filter((p) => p.restored?.signature !== marksSignature(p.marks));
    const uploaded: Id<"_storage">[] = [];
    const inputs: AnnotationCropInput[] = [];
    const fresh = new Map<string, NonNullable<AnnotatedPill["restored"]>>();
    if (changed.length) setRendering(changed.length);
    try {
      for (const pill of current) {
        if (!changed.includes(pill)) {
          inputs.push(...(pill.restored?.crops ?? []));
          continue;
        }
        try {
          const url = (pill.uploadBacked && storedUrl(pill.original.storageId)) || pill.original.url;
          const crops: AnnotationCropInput[] = [];
          for (const crop of await renderAnnotatedCrops({ ...pill.original, url }, pill.marks, pill.key)) {
            if (crop.blob.size > MAX_ATTACHMENT_SIZE) throw new Error(`${crop.fileName} is over ${MAX_ATTACHMENT_SIZE_MB} MB`);
            const storageId = await upload(crop.blob);
            uploaded.push(storageId);
            const { height, width } = crop.annotation.original;
            crops.push({
              storageId,
              fileName: crop.fileName,
              fileSize: crop.blob.size,
              contentType: "image/png",
              dimensions: { width, height: crop.annotation.crop.y1 - crop.annotation.crop.y0 || height },
              annotation: crop.annotation,
            });
          }
          inputs.push(...crops);
          fresh.set(pill.key, { signature: marksSignature(pill.marks), crops });
        } catch (error) {
          console.error("[useAnnotationPills] Failed to render or upload", error);
          throw new Error(`Couldn't render or upload ${pill.original.fileName}. Nothing was sent.`);
        }
      }
    } catch (error) {
      for (const storageId of uploaded) void release(storageId);
      throw error;
    } finally {
      setRendering(null);
    }
    // Replaced crops go now: a queued edit's are pending rows; Edit last's are the message's, which the resend drops.
    for (const pill of changed) for (const crop of pill.restored?.crops ?? []) void release(crop.storageId);
    if (fresh.size) {
      setPills((all) =>
        all.map((p) => {
          const next = fresh.get(p.key);
          if (!next) return p;
          const replaced = new Set(p.restored?.crops.map((c) => c.storageId));
          return { ...p, restored: next, release: [...(p.release ?? []).filter((id) => !replaced.has(id)), ...next.crops.map((c) => c.storageId)] };
        })
      );
    }
    return { inputs, originals };
  }, [release, upload]);

  /** After a successful send the crops belong to the message, so the pills just clear. */
  const clearAfterSubmit = useCallback(() => setPills([]), []);

  const sendBlock = useCallback(
    (composerFileCount: number, profile: { appVersion?: string } | undefined) => {
      if (!pills.length) return null;
      // An older CLI would send the crops without their notes.
      if (profile && !supportsAnnotatedImages(profile.appVersion)) return `Update the Convoy CLI to ${ANNOTATED_IMAGE_MIN_CLI_VERSION} to send annotated images.`;
      const crops = pills.reduce((sum, p) => sum + cropsFor(p.original, p.marks).length, 0);
      const total = composerFileCount - pills.filter((p) => p.uploadBacked).length + crops;
      const over = total - MAX_MESSAGE_ATTACHMENTS;
      return over > 0 ? `Remove ${over} ${over === 1 ? "attachment" : "attachments"}: annotated images go out as ${crops} ${crops === 1 ? "image" : "images"}.` : null;
    },
    [pills]
  );

  const api = useMemo<ImageAnnotationsApi>(
    () => ({ pills, rendering, saveThreadImage, savePill, removePill, sendBlock }),
    [pills, rendering, saveThreadImage, savePill, removePill, sendBlock]
  );

  return { api, pills, restore, setOriginalUrls, syncFileParts, prepare, clearAfterSubmit, releasePill };
}
