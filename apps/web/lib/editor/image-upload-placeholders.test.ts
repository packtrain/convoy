/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { ConvexError } from "convex/values";
import { ARTIFACT_SCHEMA_EXTENSIONS } from "@/lib/tasks/task-description-markdown";
import { artifactContentCodec } from "@/convex/lib/contracts/taskDescription";
import { insertUploadedImages } from "./image-upload-placeholders";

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
const placeholderTexts = (editor: Editor) => [...editor.view.dom.querySelectorAll("[data-image-upload-placeholder]")].map((el) => el.textContent);
const button = (editor: Editor, name: string) =>
  [...editor.view.dom.querySelectorAll<HTMLButtonElement>("[data-image-upload-placeholder] button")].find((el) => el.textContent === name);
// Images (by src) and placeholders (by file name), in document order.
const layout = (editor: Editor) =>
  [...editor.view.dom.querySelectorAll<HTMLElement>("img[src], [data-image-upload-placeholder]")].map((el) => el.dataset.imageUploadPlaceholder ?? el.getAttribute("src"));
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

  test("each file shows a placeholder where it will go until its image is in", async () => {
    const editor = editorWith("Text");
    const end = editor.state.doc.content.size;
    const finish: Record<string, (url: string) => void> = {};
    const done = insertUploadedImages(editor, { from: end, to: end }, [png("a.png"), png("b.png")], (file) => new Promise((resolve) => (finish[file.name] = resolve)));

    expect(placeholderTexts(editor)).toEqual(["Uploading a.png…", "Uploading b.png…"]);
    finish["b.png"]("/files/b");
    await vi.waitFor(() => expect(placeholderTexts(editor)).toEqual(["Uploading a.png…"]));
    finish["a.png"]("/files/a");
    await done;

    expect(placeholderTexts(editor)).toEqual([]);
    expect(markdownOf(editor)).toBe("Text\n\n![](/files/a)\n\n![](/files/b)");
  });

  test("a failed file keeps its placeholder, in place, with Retry and Remove; the others still go in", async () => {
    const editor = editorWith("Text");
    const end = editor.state.doc.content.size;
    let offline = true;
    const upload = vi.fn(async (file: File) => {
      if (file.name === "b.png" && offline) throw new TypeError("Failed to fetch");
      return `/files/${file.name.slice(0, 1)}`;
    });

    await insertUploadedImages(editor, { from: end, to: end }, [png("a.png"), png("b.png"), png("c.png")], upload);

    expect(markdownOf(editor)).toBe("Text\n\n![](/files/a)\n\n![](/files/c)");
    expect(placeholderTexts(editor)).toEqual(["b.png: Upload failed. Check your connection.RetryRemove"]);
    expect(toastMocks.error).not.toHaveBeenCalled();

    offline = false;
    button(editor, "Retry")!.click();
    await vi.waitFor(() => expect(placeholderTexts(editor)).toEqual([]));
    expect(markdownOf(editor)).toBe("Text\n\n![](/files/a)\n\n![](/files/b)\n\n![](/files/c)");
    expect(upload).toHaveBeenCalledTimes(4);
  });

  test("Remove drops a failed placeholder and leaves the document alone", async () => {
    const editor = editorWith("Text");
    await insertUploadedImages(editor, { from: 1, to: 1 }, [png("a.png")], async () => {
      throw new ConvexError("Files are limited to 50 MB");
    });
    expect(placeholderTexts(editor)).toEqual(["a.png: Upload failed. Files are limited to 50 MB.RetryRemove"]);

    button(editor, "Remove")!.click();

    expect(placeholderTexts(editor)).toEqual([]);
    expect(markdownOf(editor)).toBe("Text");
  });

  test("a paste's images keep their order at a paragraph's start and end, whichever finishes first, and on Retry", async () => {
    for (const at of [1, 5]) {
      for (const first of ["a.png", "b.png"]) {
        const editor = editorWith("ABCD");
        const finish: Record<string, (url: string) => void> = {};
        const done = insertUploadedImages(editor, { from: at, to: at }, [png("a.png"), png("b.png")], (file) => new Promise((resolve) => (finish[file.name] = resolve)));
        finish[first](`/files/${first[0]}`);
        await vi.waitFor(() => expect(layout(editor)).toEqual(first === "a.png" ? ["/files/a", "b.png"] : ["a.png", "/files/b"]));
        const second = first === "a.png" ? "b.png" : "a.png";
        finish[second](`/files/${second[0]}`);
        await done;
        expect(layout(editor), `at ${at}, ${first} first`).toEqual(["/files/a", "/files/b"]);
      }

      const editor = editorWith("ABCD");
      let offline = true;
      await insertUploadedImages(editor, { from: at, to: at }, [png("a.png"), png("b.png")], async (file) => {
        if (file.name === "a.png" && offline) throw new TypeError("Failed to fetch");
        return `/files/${file.name[0]}`;
      });
      expect(layout(editor), `failed a at ${at}`).toEqual(["a.png", "/files/b"]);
      offline = false;
      button(editor, "Retry")!.click();
      await vi.waitFor(() => expect(layout(editor), `retried a at ${at}`).toEqual(["/files/a", "/files/b"]));
    }
  });

  test("typing between a paste's completions in an empty doc keeps every image, before the text", async () => {
    for (const first of ["a.png", "b.png"]) {
      const editor = editorWith("");
      editor.commands.setTextSelection(1);
      const finish: Record<string, (url: string) => void> = {};
      const done = insertUploadedImages(editor, { from: 1, to: 1 }, [png("a.png"), png("b.png")], (file) => new Promise((resolve) => (finish[file.name] = resolve)));
      finish[first](`/files/${first[0]}`);
      await vi.waitFor(() => expect(layout(editor)).toHaveLength(2));
      editor.commands.insertContent("x"); // what a keystroke does at the selection
      const second = first === "a.png" ? "b.png" : "a.png";
      finish[second](`/files/${second[0]}`);
      await done;
      expect(markdownOf(editor), `${first} first`).toBe("![](/files/a)\n\n![](/files/b)\n\nx");
    }
  });

  test("at a list item's start, a paste's images sit together whichever finishes first", async () => {
    const results = [];
    for (const first of ["a.png", "b.png"]) {
      const editor = editorWith("- ABCD");
      const finish: Record<string, (url: string) => void> = {};
      const done = insertUploadedImages(editor, { from: 3, to: 3 }, [png("a.png"), png("b.png")], (file) => new Promise((resolve) => (finish[file.name] = resolve)));
      finish[first](`/files/${first[0]}`);
      await vi.waitFor(() => expect(layout(editor)).toHaveLength(2));
      finish[first === "a.png" ? "b.png" : "a.png"](`/files/${first === "a.png" ? "b" : "a"}`);
      await done;
      results.push(editor.getJSON());
    }
    expect(results[1]).toEqual(results[0]);
  });

  test("a read-only editor neither retries nor inserts a late upload, and its placeholders can still be removed", async () => {
    const editor = editorWith("Text");
    let finish!: (url: string) => void;
    const upload = vi.fn((file: File) => (file.name === "late.png" ? new Promise<string>((resolve) => (finish = resolve)) : Promise.reject(new TypeError("Failed to fetch"))));
    const done = insertUploadedImages(editor, { from: 1, to: 1 }, [png("late.png"), png("fail.png")], upload);
    await vi.waitFor(() => expect(button(editor, "Retry")).toBeDefined());

    editor.setEditable(false, false);
    editor.view.dispatch(editor.state.tr);
    expect(button(editor, "Retry")).toBeUndefined();
    finish("/files/late");
    await done;

    expect(markdownOf(editor)).toBe("Text");
    expect(placeholderTexts(editor)).toEqual(["late.png: You can't edit this document now.Remove", "fail.png: Upload failed. Check your connection.Remove"]);
    button(editor, "Remove")!.click();
    expect(placeholderTexts(editor)).toHaveLength(1);

    // An upload that starts read-only (a picker closing after the task is archived) touches nothing.
    const other = editorWith("ABCD");
    other.setEditable(false, false);
    await insertUploadedImages(other, { from: 2, to: 4 }, [png("a.png")], upload);
    expect(markdownOf(other)).toBe("ABCD");
    expect(placeholderTexts(other)).toEqual([]);
    expect(upload).toHaveBeenCalledTimes(2);
  });

  test("an HTTP or unknown failure reads as plain copy, not the response", async () => {
    const editor = editorWith("Text");
    await insertUploadedImages(editor, { from: 1, to: 1 }, [png("a.png")], async () => {
      throw new Error("Upload failed: 503 <html>Service Unavailable</html>");
    });
    expect(placeholderTexts(editor)).toEqual(["a.png: Upload failed. Try again.RetryRemove"]);
  });

  test("files that aren't images are skipped with a message", async () => {
    const editor = editorWith("Text");
    const upload = vi.fn();
    await insertUploadedImages(editor, { from: 1, to: 1 }, [new File(["%PDF"], "a.pdf", { type: "application/pdf" })], upload);
    expect(upload).not.toHaveBeenCalled();
    expect(toastMocks.error).toHaveBeenCalledWith("Only images can be added here", expect.anything());
  });
});
