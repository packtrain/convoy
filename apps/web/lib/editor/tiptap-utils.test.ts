/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { ARTIFACT_SCHEMA_EXTENSIONS } from "@/lib/tasks/task-description-markdown";
import { artifactContentCodec } from "@/convex/lib/contracts/taskDescription";
import { insertUploadedImages } from "./tiptap-utils";

const toastMocks = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("@/lib/toast", async (importOriginal) => {
  const { toast } = await importOriginal<typeof import("@/lib/toast")>();
  return { toast: Object.assign(toast, { error: toastMocks.error, loading: vi.fn(() => "id"), dismiss: vi.fn() }) };
});

const editors: Editor[] = [];
afterEach(() => {
  editors.splice(0).forEach((editor) => editor.destroy());
  toastMocks.error.mockClear();
});
const editorWith = (markdown: string) => {
  const editor = new Editor({ extensions: ARTIFACT_SCHEMA_EXTENSIONS, content: artifactContentCodec().parse(markdown) });
  editors.push(editor);
  return editor;
};
const markdownOf = (editor: Editor) => artifactContentCodec().serialize(editor.getJSON());
const png = (name: string) => new File(["x"], name, { type: "image/png" });

describe("insertUploadedImages", () => {
  test("inserts where the target moved to while uploading, keeping the user's selection", async () => {
    const editor = editorWith("Alpha\n\nOmega");
    const target = editor.state.doc.content.size; // after "Omega"'s paragraph
    let finish!: (url: string) => void;
    const done = insertUploadedImages(editor, { from: target, to: target }, [png("a.png")], () => new Promise((resolve) => (finish = resolve)));

    // A peer adds a paragraph at the top and the user selects "Alpha" meanwhile.
    editor.commands.insertContentAt(0, { type: "paragraph", content: [{ type: "text", text: "Peer" }] });
    editor.commands.setTextSelection({ from: 7, to: 12 });
    finish("/files/a");
    await done;

    expect(markdownOf(editor)).toBe("Peer\n\nAlpha\n\nOmega\n\n![](/files/a)");
    expect(editor.state.selection).toMatchObject({ from: 7, to: 12 });
  });

  test("a selection is replaced at once; text typed or added beside it while uploading stays, after the image", async () => {
    const editor = editorWith("ABCD");
    let finish!: (url: string) => void;
    const done = insertUploadedImages(editor, { from: 2, to: 4 }, [png("a.png")], () => new Promise((resolve) => (finish = resolve)));
    expect(markdownOf(editor)).toBe("AD");

    // The user types where the selection was, and a peer adds text at its right edge.
    editor.commands.insertContentAt(2, "xy");
    editor.commands.insertContentAt(4, "Peer");
    finish("/files/a");
    await done;

    expect(markdownOf(editor)).toBe("A\n\n![](/files/a)\n\nxyPeerD");
  });

  test("two pastes at one caret keep their order, whichever upload finishes first, and stay before text typed there", async () => {
    for (const firstDone of ["one", "two"] as const) {
      const editor = editorWith("ABCD");
      const finish: Record<string, (url: string) => void> = {};
      const upload = (file: File) => new Promise<string>((resolve) => (finish[file.name] = resolve));
      const one = insertUploadedImages(editor, { from: 3, to: 3 }, [png("one")], upload);
      const two = insertUploadedImages(editor, { from: 3, to: 3 }, [png("two")], upload);
      editor.commands.insertContentAt(3, "typed");
      finish[firstDone](`/files/${firstDone}`);
      finish[firstDone === "one" ? "two" : "one"](`/files/${firstDone === "one" ? "two" : "one"}`);
      await Promise.all([one, two]);
      expect(markdownOf(editor)).toBe("AB\n\n![](/files/one)\n\n![](/files/two)\n\ntypedCD");
    }
  });

  test("a file the server won't take is refused before the selection is touched", async () => {
    const editor = editorWith("Keep me");
    const upload = vi.fn();
    const bmp = new File(["x"], "a.bmp", { type: "image/bmp" });
    const big = png("big.png");
    Object.defineProperty(big, "size", { value: 60 * 1024 * 1024 });

    await insertUploadedImages(editor, { from: 1, to: 8 }, [bmp, big], upload);

    expect(markdownOf(editor)).toBe("Keep me");
    expect(upload).not.toHaveBeenCalled();
    expect(toastMocks.error).toHaveBeenCalledWith("Only images can be added here", expect.anything());
  });

  test("a failed file doesn't strand the others: successes go in, in order, and the failure is named", async () => {
    const editor = editorWith("Text");
    const end = editor.state.doc.content.size;
    const upload = vi.fn(async (file: File) => {
      if (file.name === "big.png") throw new Error("Files are limited to 50 MB");
      return `/files/${file.name.slice(0, 1)}`;
    });

    await insertUploadedImages(editor, { from: end, to: end }, [png("a.png"), png("big.png"), png("c.png")], upload);

    expect(markdownOf(editor)).toBe("Text\n\n![](/files/a)\n\n![](/files/c)");
    expect(toastMocks.error).toHaveBeenCalledWith("Image upload failed", expect.objectContaining({ description: "big.png: Files are limited to 50 MB" }));
  });

  test("files that aren't images are skipped with a message", async () => {
    const editor = editorWith("Text");
    const upload = vi.fn();
    await insertUploadedImages(editor, { from: 1, to: 1 }, [new File(["%PDF"], "a.pdf", { type: "application/pdf" })], upload);
    expect(upload).not.toHaveBeenCalled();
    expect(toastMocks.error).toHaveBeenCalledWith("Only images can be added here", expect.anything());
  });
});
