/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { ImageAnnotationsProvider, useThreadImageAnnotation } from "./annotation-pills";
import type { ImageAnnotationsApi } from "./use-annotation-pills";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const note = (id: string, y: number) => ({ kind: "note" as const, id, at: { x: 10, y }, comment: id });
const original = { storageId: "shot" as Id<"_storage">, fileName: "shot.png", width: 1200, height: 800 };

function SentCrop() {
  const { annotate, annotator } = useThreadImageAnnotation();
  const open = annotate({
    storageId: "crop",
    fileName: "shot-annotated.png",
    contentType: "image/png",
    url: "https://files.test/crop",
    originalUrl: "https://files.test/shot",
    annotation: { group: "g", original, crop: { y0: 0, y1: 800 }, marks: [{ kind: "note", n: 1, x: 10, y: 10, comment: "sent" }] },
  });
  return (
    <>
      <button type="button" onClick={open}>
        Annotate crop
      </button>
      {annotator}
    </>
  );
}

test("reopening a sent crop edits the composer pill it already has, newer marks included", async () => {
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 1200;
      naturalHeight = 800;
      onload: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
  );
  const api = {
    pills: [{ key: "g", uploadBacked: false, original: { ...original, url: "https://files.test/shot" }, marks: { shapes: [note("a", 10), note("b", 400)] } }],
    rendering: null,
    saveThreadImage: vi.fn(),
    savePill: vi.fn(),
    removePill: vi.fn(),
    sendBlock: () => null,
  } satisfies ImageAnnotationsApi;

  render(
    <ImageAnnotationsProvider value={api}>
      <SentCrop />
    </ImageAnnotationsProvider>
  );
  fireEvent.click(screen.getByRole("button", { name: "Annotate crop" }));

  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  expect(api.saveThreadImage).toHaveBeenCalledWith(expect.objectContaining({ storageId: "shot" }), expect.objectContaining({ shapes: [expect.objectContaining({ id: "a" }), expect.objectContaining({ id: "b" })] }));
});
