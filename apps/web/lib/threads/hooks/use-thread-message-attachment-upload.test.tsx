/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { StrictMode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import type { Id } from "@/convex/_generated/dataModel";
import {
  isThreadAttachmentSubmitError,
  useThreadMessageAttachmentUpload,
  type ThreadComposerFilePart,
} from "./use-thread-message-attachment-upload";

const useMutationMock = vi.fn();
const generateUploadUrlMutationMock = vi.fn();
const deletePendingAttachmentMutationMock = vi.fn();
const registerPendingAttachmentMutationMock = vi.fn();
const fetchMock = vi.fn();

vi.mock("convex/react", () => ({
  useMutation: (...args: unknown[]) => useMutationMock(...args),
}));
const renderAnnotatedCropsMock = vi.fn();
vi.mock("@/components/blocks/thread/image-annotations/render", () => ({
  renderAnnotatedCrops: (...args: unknown[]) => renderAnnotatedCropsMock(...args),
}));

describe("useThreadMessageAttachmentUpload", () => {
  const projectId = "project_1" as Id<"projects">;

  beforeEach(() => {
    useMutationMock.mockReset();
    generateUploadUrlMutationMock.mockReset();
    deletePendingAttachmentMutationMock.mockReset();
    registerPendingAttachmentMutationMock.mockReset();
    fetchMock.mockReset();

    useMutationMock.mockImplementation((ref: unknown) => {
      const mutationName = getFunctionName(
        ref as Parameters<typeof getFunctionName>[0]
      );
      if (mutationName === "cli/messages:generateMessageAttachmentUploadUrl") {
        return generateUploadUrlMutationMock;
      }
      if (mutationName === "cli/messages:deletePendingUploadedAttachment") {
        return deletePendingAttachmentMutationMock;
      }
      if (mutationName === "cli/messages:registerPendingUploadedAttachment") {
        return registerPendingAttachmentMutationMock;
      }
      throw new Error(`Unexpected mutation ref: ${mutationName}`);
    });

    generateUploadUrlMutationMock.mockResolvedValue("https://upload.test");
    deletePendingAttachmentMutationMock.mockResolvedValue(null);
    registerPendingAttachmentMutationMock.mockResolvedValue(null);
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    cleanup();
  });

  const pastePart: ThreadComposerFilePart = { id: "part_1", type: "file", filename: "paste.png", mediaType: "image/png", url: "blob:paste" };
  const serveBlobAndUpload = (upload: unknown) => (input: RequestInfo | URL) =>
    Promise.resolve(input === "https://upload.test" ? upload : { ok: true, blob: async () => new Blob(["img"], { type: "image/png" }) });

  test("uploads and exposes uploaded pending attachment state", async () => {
    fetchMock.mockImplementation(serveBlobAndUpload({ ok: true, json: async () => ({ storageId: "storage_1" }) }));

    const { result } = renderHook(() =>
      useThreadMessageAttachmentUpload(projectId)
    );

    await act(async () => {
      await result.current.syncFileParts([pastePart]);
    });

    await waitFor(() => {
      expect(result.current.pendingAttachments).toHaveLength(1);
      expect(result.current.pendingAttachments[0]?.status).toBe("uploaded");
    });
    expect(registerPendingAttachmentMutationMock).toHaveBeenCalledWith({
      projectId,
      storageId: "storage_1",
    });
  });

  test("sets error state when upload fails", async () => {
    fetchMock.mockImplementation(serveBlobAndUpload({ ok: false, status: 500, text: async () => "fail" }));

    const { result } = renderHook(() =>
      useThreadMessageAttachmentUpload(projectId)
    );

    await act(async () => {
      await result.current.syncFileParts([pastePart]);
    });

    await waitFor(() => {
      expect(result.current.pendingAttachments).toHaveLength(1);
      expect(result.current.pendingAttachments[0]?.status).toBe("error");
    });
  });

  test("syncFileParts uploads new file parts and cleans up removed parts", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (input === "blob://attachment-1") {
        return {
          ok: true,
          blob: async () => new Blob(["img-1"], { type: "image/png" }),
        };
      }
      if (input === "https://upload.test") {
        return {
          ok: true,
          json: async () => ({ storageId: "storage_1" }),
        };
      }
      throw new Error(`Unexpected fetch call: ${String(input)}`);
    });

    const { result } = renderHook(() =>
      useThreadMessageAttachmentUpload(projectId)
    );

    const filePart: ThreadComposerFilePart = {
      id: "file_part_1",
      type: "file",
      filename: "paste.png",
      mediaType: "image/png",
      url: "blob://attachment-1",
    };

    await act(async () => {
      await result.current.syncFileParts([filePart]);
    });

    await waitFor(() => {
      expect(result.current.pendingAttachments[0]?.status).toBe("uploaded");
      expect(result.current.pendingAttachments[0]?.filePartId).toBe("file_part_1");
    });

    await act(async () => {
      await result.current.syncFileParts([]);
    });

    expect(deletePendingAttachmentMutationMock).toHaveBeenCalledWith({
      projectId,
      storageId: "storage_1",
    });
  });

  test("overlapping syncs upload each file once and clean up removal before completion", async () => {
    let finishUpload!: (value: unknown) => void;
    const upload = new Promise(resolve => { finishUpload = resolve; });
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => input === "https://upload.test" ? upload : {
      ok: true, blob: async () => new Blob(["img"], { type: "image/png" }),
    });
    const { result } = renderHook(() => useThreadMessageAttachmentUpload(projectId));
    const first: ThreadComposerFilePart = { id: "first", type: "file", filename: "image.png", mediaType: "image/png", url: "blob:first" };
    const second: ThreadComposerFilePart = { ...first, id: "second", filename: "image-2.png", url: "blob:second" };
    let firstSync!: Promise<void>;
    let secondSync!: Promise<void>;
    act(() => { firstSync = result.current.syncFileParts([first]); });
    await waitFor(() => expect(result.current.pendingAttachments).toHaveLength(1));
    act(() => { secondSync = result.current.syncFileParts([first, second]); });
    await waitFor(() => expect(result.current.pendingAttachments).toHaveLength(2));
    act(() => { void result.current.syncFileParts([second]); });
    await act(async () => {
      finishUpload({ ok: true, json: async () => ({ storageId: "storage_1" }) });
      await Promise.all([firstSync, secondSync]);
    });
    expect(fetchMock.mock.calls.filter(([url]) => url === "blob:first")).toHaveLength(1);
    expect(result.current.pendingAttachments.map(item => item.fileName)).toEqual(["image-2.png"]);
    expect(deletePendingAttachmentMutationMock).toHaveBeenCalledWith({ projectId, storageId: "storage_1" });
  });

  test("submit waits for file preparation before reading uploaded metadata", async () => {
    let resolveBlob!: (blob: Blob) => void;
    const blob = new Promise<Blob>(resolve => { resolveBlob = resolve; });
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => input === "https://upload.test" ? {
      ok: true, json: async () => ({ storageId: "storage_1" }),
    } : { ok: true, blob: () => blob });
    const { result } = renderHook(() => useThreadMessageAttachmentUpload(projectId));
    let sync!: Promise<void>;
    let submit!: ReturnType<typeof result.current.prepareAttachmentsForSubmit>;
    act(() => {
      sync = result.current.syncFileParts([{ id: "file", type: "file", filename: "image-2.png", mediaType: "image/png", url: "blob:pending" }]);
      submit = result.current.prepareAttachmentsForSubmit();
    });
    await act(async () => { resolveBlob(new Blob(["image"], { type: "image/png" })); await sync; });
    expect(await submit).toEqual([{ storageId: "storage_1", fileName: "image-2.png", fileSize: 5, contentType: "image/png" }]);
  });

  test("an image's dimensions reach the submit input and the draft", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 800, height: 400, close: vi.fn() }));
    fetchMock.mockImplementation(serveBlobAndUpload({ ok: true, json: async () => ({ storageId: "storage_1" }) }));
    const save = vi.fn();
    const { result } = renderHook(() => useThreadMessageAttachmentUpload(projectId, { attachments: undefined, save }));

    await act(async () => {
      await result.current.syncFileParts([pastePart]);
    });

    const dimensions = { width: 800, height: 400 };
    expect(await result.current.prepareAttachmentsForSubmit()).toEqual([expect.objectContaining({ storageId: "storage_1", dimensions })]);
    await waitFor(() => expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ uploaded: [expect.objectContaining({ dimensions })] })));
  });

  test("restored and seeded uploads keep their dimensions", async () => {
    const dimensions = { width: 800, height: 400 };
    const uploaded = { filePartId: "part_1", storageId: "storage_1", fileName: "paste.png", fileSize: 3, contentType: "image/png", dimensions };
    const { result } = renderHook(() =>
      useThreadMessageAttachmentUpload(projectId, { attachments: { pending: true, uploaded: [uploaded] }, save: vi.fn() })
    );
    act(() => {
      result.current.seedUploadedAttachments([{ filePartId: "part_2", storageId: "storage_2" as Id<"_storage">, fileName: "seed.png", fileSize: 3, contentType: "image/png", dimensions }]);
    });

    expect(await result.current.prepareAttachmentsForSubmit()).toEqual([
      expect.objectContaining({ storageId: "storage_1", dimensions }),
      expect.objectContaining({ storageId: "storage_2", dimensions }),
    ]);
  });

  test("file preparation failures expose an error and block submit until removal", async () => {
    fetchMock.mockResolvedValue({ ok: false });
    const { result } = renderHook(() => useThreadMessageAttachmentUpload(projectId));
    await act(async () => {
      await expect(result.current.syncFileParts([{ id: "broken", type: "file", filename: "image.png", mediaType: "image/png", url: "blob:broken" }])).rejects.toThrow("Failed to read attachment");
    });
    expect(result.current.pendingAttachments).toEqual([expect.objectContaining({ filePartId: "broken", status: "error" })]);
    await expect(result.current.prepareAttachmentsForSubmit()).rejects.toMatchObject({ code: "error" });
    await act(async () => { await result.current.syncFileParts([]); });
    expect(await result.current.prepareAttachmentsForSubmit()).toEqual([]);
  });

  test("draft-bound uploads are saved to the draft and survive unmount (OS-2141)", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) =>
      input === "https://upload.test"
        ? { ok: true, json: async () => ({ storageId: "storage_1" }) }
        : { ok: true, blob: async () => new Blob(["img"], { type: "image/png" }) }
    );
    registerPendingAttachmentMutationMock.mockResolvedValue("https://files.test/storage_1");
    const save = vi.fn();

    const { result, unmount } = renderHook(() =>
      useThreadMessageAttachmentUpload(projectId, { attachments: undefined, save })
    );
    await act(async () => {
      await result.current.syncFileParts([{ id: "part_1", type: "file", filename: "paste.png", mediaType: "image/png", url: "blob:paste" }]);
    });

    await waitFor(() => {
      expect(save).toHaveBeenLastCalledWith({
        pending: true,
        uploaded: [{ filePartId: "part_1", storageId: "storage_1", fileName: "paste.png", fileSize: 3, contentType: "image/png", url: "https://files.test/storage_1" }],
      });
    });

    unmount();
    await Promise.resolve();
    expect(deletePendingAttachmentMutationMock).not.toHaveBeenCalled();
  });

  test("restores draft uploads without uploading them again (OS-2141)", async () => {
    const uploaded = { filePartId: "part_1", storageId: "storage_1", fileName: "paste.png", fileSize: 3, contentType: "image/png", url: "https://files.test/storage_1" };
    const save = vi.fn();

    const { result } = renderHook(() =>
      useThreadMessageAttachmentUpload(projectId, { attachments: { pending: true, uploaded: [uploaded] }, save })
    );

    expect(result.current.pendingAttachments).toEqual([expect.objectContaining({ filePartId: "part_1", status: "uploaded", storageId: "storage_1" })]);
    expect(result.current.draftFileParts).toEqual([{ id: "part_1", type: "file", filename: "paste.png", mediaType: "image/png", url: "https://files.test/storage_1" }]);
    await act(async () => {
      await result.current.syncFileParts(result.current.draftFileParts);
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await result.current.prepareAttachmentsForSubmit()).toEqual([
      { storageId: "storage_1", fileName: "paste.png", fileSize: 3, contentType: "image/png" },
    ]);
    // Re-registering keeps the restored blob from aging into the retention sweep.
    expect(registerPendingAttachmentMutationMock).toHaveBeenCalledWith({ projectId, storageId: "storage_1" });
  });

  test("a Strict Mode remount keeps restored draft uploads queued (OS-517)", async () => {
    const uploaded = { filePartId: "part_1", storageId: "storage_1", fileName: "paste.png", fileSize: 3, contentType: "image/png" };

    const { result } = renderHook(
      () => useThreadMessageAttachmentUpload(projectId, { attachments: { pending: true, uploaded: [uploaded] }, save: vi.fn() }),
      { wrapper: StrictMode }
    );
    await act(async () => {});

    expect(result.current.pendingAttachments).toEqual([expect.objectContaining({ filePartId: "part_1", status: "uploaded", storageId: "storage_1" })]);
    expect(deletePendingAttachmentMutationMock).not.toHaveBeenCalled();
  });

  test("cleans up uploaded storage on unmount", async () => {
    fetchMock.mockImplementation(serveBlobAndUpload({ ok: true, json: async () => ({ storageId: "storage_1" }) }));

    const { result, unmount } = renderHook(() =>
      useThreadMessageAttachmentUpload(projectId)
    );

    await act(async () => {
      await result.current.syncFileParts([pastePart]);
    });

    await waitFor(() => {
      expect(result.current.pendingAttachments[0]?.status).toBe("uploaded");
    });

    unmount();

    await waitFor(() => {
      expect(deletePendingAttachmentMutationMock).toHaveBeenCalledWith({
        projectId,
        storageId: "storage_1",
      });
    });
  });

  describe("annotated images (OS-2773)", () => {
    const original = { storageId: "shot" as Id<"_storage">, fileName: "shot.png", url: "https://files.test/shot", width: 100, height: 100 };
    const marks = { shapes: [{ kind: "note" as const, id: "n1", at: { x: 10, y: 10 }, comment: "Owner" }] };
    const annotation = { group: "g", original: { storageId: original.storageId, fileName: "shot.png", width: 100, height: 100 }, crop: { y0: 0, y1: 100 }, marks: [{ kind: "note" as const, n: 1, x: 10, y: 10, comment: "Owner" }] };
    const uploadReturns = (...ids: string[]) =>
      fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ storageId: ids.shift() }) }));

    beforeEach(() => {
      // A registered upload answers with its URL; null means the server refused it.
      registerPendingAttachmentMutationMock.mockResolvedValue("https://files.test/registered");
      renderAnnotatedCropsMock.mockReset();
      renderAnnotatedCropsMock.mockResolvedValue([{ blob: new Blob(["png"], { type: "image/png" }), fileName: "shot-annotated.png", annotation }]);
    });

    test("a thread image uploads nothing until Send, then sends its rendered crop with the annotation", async () => {
      uploadReturns("crop_1");
      const { result } = renderHook(() => useThreadMessageAttachmentUpload(projectId));

      act(() => result.current.imageAnnotations.saveThreadImage(original, marks));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.current.imageAnnotations.pills).toEqual([expect.objectContaining({ uploadBacked: false, original })]);

      expect(await act(() => result.current.prepareAttachmentsForSubmit())).toEqual([
        { storageId: "crop_1", fileName: "shot-annotated.png", fileSize: 3, contentType: "image/png", dimensions: { width: 100, height: 100 }, annotation },
      ]);
      expect(registerPendingAttachmentMutationMock).toHaveBeenCalledWith({ projectId, storageId: "crop_1" });
    });

    test("your own annotated image sends only its crops", async () => {
      uploadReturns("storage_1", "crop_1");
      fetchMock.mockImplementationOnce(async () => ({ ok: true, blob: async () => new Blob(["img"], { type: "image/png" }) }));
      const { result } = renderHook(() => useThreadMessageAttachmentUpload(projectId));
      await act(async () => {
        await result.current.syncFileParts([pastePart]);
      });

      act(() => result.current.imageAnnotations.savePill("part_1", { ...original, storageId: "storage_1" as Id<"_storage"> }, marks, true));

      expect((await act(() => result.current.prepareAttachmentsForSubmit())).map((input) => input.storageId)).toEqual(["crop_1"]);
    });

    test("after a reload, your own annotated image renders from its stored URL, not its dead blob: URL", async () => {
      fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ storageId: "crop_1" }) }));
      registerPendingAttachmentMutationMock.mockResolvedValue("https://files.test/crop_1");
      const uploaded = [{ filePartId: "part_1", storageId: "storage_1", fileName: "paste.png", fileSize: 3, contentType: "image/png", url: "https://files.test/storage_1" }];
      const annotated = [{ key: "part_1", uploadBacked: true, original: { ...original, storageId: "storage_1" as Id<"_storage">, url: "blob:revoked" }, marks }];
      const { result } = renderHook(() => useThreadMessageAttachmentUpload(projectId, { attachments: { pending: false, uploaded, annotated }, save: vi.fn() }));

      await act(() => result.current.prepareAttachmentsForSubmit());

      expect(renderAnnotatedCropsMock).toHaveBeenCalledWith(expect.objectContaining({ url: "https://files.test/storage_1" }), marks, "part_1");
    });

    test("Edit last groups crops before their original's URL arrives, and a late URL never brings back a removed pill", () => {
      const { result } = renderHook(() => useThreadMessageAttachmentUpload(projectId));
      const metadata = { storageId: "c1" as Id<"_storage">, fileName: "shot-annotated.png", fileSize: 3, contentType: "image/png", uploadedAt: 1, annotation };
      act(() => {
        result.current.restoreAnnotatedAttachments([metadata]);
      });
      expect(result.current.imageAnnotations.pills).toEqual([expect.objectContaining({ key: "g", original: expect.objectContaining({ url: "" }) })]);

      act(() => result.current.setAnnotationOriginalUrls(new Map([["shot", "https://files.test/shot"]])));
      expect(result.current.imageAnnotations.pills[0]?.original.url).toBe("https://files.test/shot");
      act(() => result.current.imageAnnotations.removePill("g"));
      act(() => result.current.setAnnotationOriginalUrls(new Map([["shot", "https://files.test/shot"]])));
      expect(result.current.imageAnnotations.pills).toEqual([]);
    });

    test("a crop the server refuses to register fails Send as a named attachment error and releases the crops already uploaded", async () => {
      uploadReturns("crop_1", "crop_2");
      registerPendingAttachmentMutationMock.mockResolvedValueOnce("https://files.test/crop_1").mockResolvedValueOnce(null);
      renderAnnotatedCropsMock.mockResolvedValue([1, 2].map(() => ({ blob: new Blob(["png"], { type: "image/png" }), fileName: "shot-annotated.png", annotation })));
      const { result } = renderHook(() => useThreadMessageAttachmentUpload(projectId));
      act(() => result.current.imageAnnotations.saveThreadImage(original, marks));

      const error = await act(() => result.current.prepareAttachmentsForSubmit().catch((e: unknown) => e));

      expect(isThreadAttachmentSubmitError(error) && error.message).toBe("Couldn't render or upload shot.png. Nothing was sent.");
      expect(deletePendingAttachmentMutationMock).toHaveBeenCalledWith({ projectId, storageId: "crop_1" });
    });

    test("after a failed send, an unchanged retry reuses the uploaded crops, and removing the pill releases them", async () => {
      uploadReturns("crop_1", "crop_2");
      registerPendingAttachmentMutationMock.mockResolvedValue("https://files.test/crop");
      const { result } = renderHook(() => useThreadMessageAttachmentUpload(projectId));
      act(() => result.current.imageAnnotations.saveThreadImage(original, marks));

      const first = await act(() => result.current.prepareAttachmentsForSubmit());
      // The message mutation failed: no clearAfterSubmit. Send again.
      const retry = await act(() => result.current.prepareAttachmentsForSubmit());

      expect(retry.map((input) => input.storageId)).toEqual(first.map((input) => input.storageId));
      expect(renderAnnotatedCropsMock).toHaveBeenCalledTimes(1);
      act(() => result.current.imageAnnotations.removePill(result.current.imageAnnotations.pills[0]!.key));
      expect(deletePendingAttachmentMutationMock).toHaveBeenCalledWith({ projectId, storageId: "crop_1" });
    });

    test("restored crops of one image become one pill and go again unchanged; a render failure sends nothing", async () => {
      const { result } = renderHook(() => useThreadMessageAttachmentUpload(projectId));
      const crop = (storageId: string, y0: number, y1: number) => ({
        storageId: storageId as Id<"_storage">, fileName: "shot-annotated.png", fileSize: 3, contentType: "image/png", uploadedAt: 1, url: "u",
        originalUrl: "https://files.test/shot", annotation: { ...annotation, crop: { y0, y1 } },
      });
      let plain: unknown[] = [];
      act(() => {
        plain = result.current.restoreAnnotatedAttachments([crop("c1", 0, 50), crop("c2", 50, 100)]);
      });

      expect(plain).toEqual([]);
      expect(result.current.imageAnnotations.pills).toHaveLength(1);
      expect((await act(() => result.current.prepareAttachmentsForSubmit())).map((input) => input.storageId)).toEqual(["c1", "c2"]);
      expect(renderAnnotatedCropsMock).not.toHaveBeenCalled();

      renderAnnotatedCropsMock.mockRejectedValue(new Error("tainted"));
      act(() => result.current.imageAnnotations.savePill("g", { ...original, url: "https://files.test/shot" }, { shapes: [...marks.shapes, { kind: "note", id: "n2", at: { x: 20, y: 20 }, comment: "" }] }, false));
      await expect(act(() => result.current.prepareAttachmentsForSubmit())).rejects.toThrow("Couldn't render or upload shot.png");
    });
  });
});
