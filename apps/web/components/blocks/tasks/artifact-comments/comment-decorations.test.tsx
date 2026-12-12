/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { Editor } from "@tiptap/react";
import { ARTIFACT_SCHEMA_EXTENSIONS } from "@/lib/tasks/task-description-markdown";
import { artifactContentCodec } from "@/convex/lib/contracts/taskDescription";

import { captureDocSelection, commentAtTarget, RELOCATE_DEBOUNCE_MS, useCommentDecorations } from "./comment-decorations";
import { captureAnchor } from "./lib/doc-anchor";
import type { CommentAnchor, AnchoredComment } from "./lib/locate-anchor";

const editors: Editor[] = [];
function editorWith(markdown: string, { editable = true } = {}) {
  const editor = new Editor({
    element: document.body.appendChild(document.createElement("div")),
    extensions: ARTIFACT_SCHEMA_EXTENSIONS,
    content: artifactContentCodec().parse(markdown),
    editable,
  });
  editors.push(editor);
  return editor;
}

afterEach(() => {
  cleanup();
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

/** Position of `text`'s first character, searching text nodes in doc order. */
function posOf(editor: Editor, text: string, occurrence = 1): number {
  let found = -1;
  let seen = 0;
  editor.state.doc.descendants((node, pos) => {
    if (found !== -1 || !node.isText) return;
    let at = node.text!.indexOf(text);
    while (at !== -1) {
      if (++seen === occurrence) return void (found = pos + at);
      at = node.text!.indexOf(text, at + 1);
    }
  });
  if (found === -1) throw new Error(`"${text}" is not in the doc`);
  return found;
}

function comment(id: string, anchor: Partial<CommentAnchor> & { text: string }, resolved = false): AnchoredComment {
  return { id, anchor: { prefix: "", suffix: "", startOffset: 0, ...anchor }, resolved };
}

function highlights(editor: Editor) {
  return [...editor.view.dom.querySelectorAll<HTMLElement>("[data-comment-id]")].map((el) => [el.dataset.commentId, el.textContent]);
}

function mount(editor: Editor, comments: AnchoredComment[], activeId: string | null = null) {
  const onDetachedChange = vi.fn();
  const hook = renderHook((props: { comments: AnchoredComment[]; activeId: string | null }) =>
    useCommentDecorations(editor, { ...props, onDetachedChange }),
    { initialProps: { comments, activeId } }
  );
  const lastReport = () => onDetachedChange.mock.lastCall as [string[], ReadonlyMap<string, number>];
  return { ...hook, onDetachedChange, lastReport };
}

describe("useCommentDecorations", () => {
  test("places each anchor on load and reports the ones with no home, plus each located one's doc-text offset", () => {
    const editor = editorWith("Intro paragraph.\n\nThe quick brown fox.");
    const { lastReport } = mount(editor, [comment("a", { text: "brown fox" }), comment("gone", { text: "nowhere" })]);

    expect(highlights(editor)).toEqual([["a", "brown fox"]]);
    const [detached, positions] = lastReport();
    expect(detached).toEqual(["gone"]);
    // Doc text has no block separators: "Intro paragraph." + "The quick brown fox."
    expect(positions.get("a")).toBe("Intro paragraph.The quick ".length);
  });

  test("a highlight moves when text is inserted before it, from any source, and its offset reaches the rail after a pause", () => {
    vi.useFakeTimers();
    const editor = editorWith("Alpha beta gamma.");
    const { onDetachedChange, lastReport } = mount(editor, [comment("a", { text: "gamma" })]);
    const reports = onDetachedChange.mock.calls.length;

    // A remote step arrives as a plain transaction; it maps like local typing.
    editor.view.dispatch(editor.state.tr.insertText("Remote words. ", 1));
    editor.view.dispatch(editor.state.tr.insertText("More. ", 1));
    expect(highlights(editor)).toEqual([["a", "gamma"]]);
    expect(editor.state.doc.textContent).toBe("More. Remote words. Alpha beta gamma.");
    // Same groups and order: no report, so the panel doesn't re-render per keystroke.
    expect(onDetachedChange.mock.calls.length).toBe(reports);

    vi.advanceTimersByTime(RELOCATE_DEBOUNCE_MS);
    expect(lastReport()[1].get("a")).toBe("More. Remote words. Alpha beta ".length);
  });

  test("an agent replace of exactly the quoted text detaches the comment, and retyping it re-attaches", () => {
    vi.useFakeTimers();
    const editor = editorWith("Keep this.\n\nThe quoted words stay here.");
    const { lastReport } = mount(editor, [comment("a", { text: "quoted words" })]);

    // `diffTopLevelBlocks` narrows a replace to the changed characters, so the step covers just the quote.
    const from = posOf(editor, "quoted words");
    editor.view.dispatch(editor.state.tr.insertText("other text", from, from + "quoted words".length));
    expect(highlights(editor)).toEqual([]);
    expect(lastReport()[0]).toEqual(["a"]);

    editor.view.dispatch(editor.state.tr.insertText(" The quoted words", editor.state.doc.content.size - 1));
    expect(highlights(editor)).toEqual([]);
    vi.advanceTimersByTime(RELOCATE_DEBOUNCE_MS);
    expect(highlights(editor)).toEqual([["a", "quoted words"]]);
    expect(lastReport()[0]).toEqual([]);
  });

  test("an edit inside the quote detaches it, so the live view matches a reload", () => {
    const editor = editorWith("Please fix teh typo.");
    const { lastReport } = mount(editor, [comment("a", { text: "fix teh typo" })]);

    const at = posOf(editor, "teh");
    editor.view.dispatch(editor.state.tr.insertText("the", at, at + 3));
    expect(highlights(editor)).toEqual([]);
    expect(lastReport()[0]).toEqual(["a"]);
  });

  test("a quote across blocks whose text is deleted detaches, even though the paragraphs stay", () => {
    vi.useFakeTimers();
    const editor = editorWith("abc\n\ndef");
    const { lastReport } = mount(editor, [comment("a", { text: "abcdef" })]);
    expect(lastReport()[0]).toEqual([]);

    editor.view.dispatch(editor.state.tr.delete(posOf(editor, "abc"), posOf(editor, "abc") + 3));
    editor.view.dispatch(editor.state.tr.delete(posOf(editor, "def"), posOf(editor, "def") + 3));
    expect(lastReport()[0]).toEqual(["a"]);

    editor.view.dispatch(editor.state.tr.insertText("abc", 1));
    editor.view.dispatch(editor.state.tr.insertText("def", editor.state.doc.content.size - 1));
    vi.advanceTimersByTime(RELOCATE_DEBOUNCE_MS);
    expect(highlights(editor)).toEqual([["a", "abc"], ["a", "def"]]);
  });

  test("a hidden comment keeps mapping, so showing it again keeps the copy it was on", () => {
    const editor = editorWith("Same quote one. Same quote two.");
    // On the second copy.
    const quote = comment("a", { text: "Same quote", prefix: "Same quote one. ", suffix: " two.", startOffset: 16 }, true);
    const { rerender, lastReport } = mount(editor, [quote]);
    const secondCopy = () => editor.view.dom.querySelector("[data-comment-id]")?.previousSibling?.textContent;
    expect(secondCopy()).toBe("Same quote one. ");

    rerender({ comments: [{ ...quote, hidden: true }], activeId: null });
    expect(highlights(editor)).toEqual([]);
    expect(lastReport()[0]).toEqual([]);
    // Breaks the stored context: a fresh search would now land on the first copy.
    const at = posOf(editor, "one");
    editor.view.dispatch(editor.state.tr.insertText("uno", at, at + 3));
    rerender({ comments: [quote], activeId: null });

    expect(secondCopy()).toBe("Same quote uno. ");
  });

  test("a whole-doc replace that keeps the quoted text (a newer read copy) keeps the highlight at once", () => {
    const editor = editorWith("The quoted words stay here.");
    mount(editor, [comment("a", { text: "quoted words" })]);

    const rewritten = editor.schema.nodes.paragraph.create(null, editor.schema.text("Now the quoted words moved."));
    editor.view.dispatch(editor.state.tr.replaceWith(0, editor.state.doc.content.size, rewritten));
    expect(highlights(editor)).toEqual([["a", "quoted words"]]);
  });

  test("places an anchor captured from MDX text, whose context runs across blocks with no separator", () => {
    const editor = editorWith("TODO first.\n\nSecond line.\n\nTODO again.");
    // MDX's DOM textContent joins blocks: "TODO first.Second line.TODO again."
    mount(editor, [comment("a", { text: "TODO", prefix: "Second line.", suffix: " again.", startOffset: 23 })]);

    expect(highlights(editor)).toEqual([["a", "TODO"]]);
    expect(editor.view.dom.querySelector("[data-comment-id]")?.closest("p")?.textContent).toBe("TODO again.");
  });

  test("highlights a read-only editor too", () => {
    const editor = editorWith("Read only text.", { editable: false });
    mount(editor, [comment("a", { text: "only" })]);
    expect(highlights(editor)).toEqual([["a", "only"]]);
  });

  test("overlapping comments get a span each, the active one emphasized and a resolved one dimmed", () => {
    const editor = editorWith("one two three four");
    const { rerender } = mount(editor, [comment("a", { text: "one two three" }), comment("b", { text: "two three four" }, true)]);

    const spans = () => [...editor.view.dom.querySelectorAll<HTMLElement>("[data-comment-id]")];
    // The overlap "two three" sits inside both spans.
    expect(spans().filter((span) => span.textContent?.includes("two three")).map((span) => span.dataset.commentId).sort()).toEqual(["a", "b"]);
    rerender({ comments: [comment("a", { text: "one two three" }), comment("b", { text: "two three four" }, true)], activeId: "a" });
    expect(spans().find((span) => span.dataset.commentId === "a")?.className).toContain("bg-highlight/60");
    expect(spans().find((span) => span.dataset.commentId === "b")?.className).toContain("bg-highlight/10");
  });
});

describe("capture", () => {
  test("captures text, ~40 characters of context and the offset in doc-text space", () => {
    const editor = editorWith("First block.\n\nThe quick **brown** fox jumps.");
    const from = posOf(editor, "quick");
    const to = posOf(editor, " jumps");

    expect(captureAnchor(editor.state.doc, from, to)).toEqual({
      text: "quick brown fox",
      prefix: "First block.The ",
      suffix: " jumps.",
      startOffset: "First block.The ".length,
    });
    expect(captureAnchor(editor.state.doc, from, from)).toBeNull();
  });

  test("a captured anchor places back on the same occurrence", () => {
    const editor = editorWith("Same words here.\n\nSame words here, again.");
    const from = posOf(editor, "words", 2);
    const anchor = captureAnchor(editor.state.doc, from, from + "words".length)!;
    mount(editor, [comment("a", anchor)]);

    expect(editor.view.dom.querySelector("[data-comment-id]")?.closest("p")?.textContent).toBe("Same words here, again.");
  });

  test("reads the DOM selection for the Comment button, and the clicked highlight for its comment", () => {
    const editor = editorWith("Pick these words.");
    mount(editor, [comment("a", { text: "these" })]);
    Range.prototype.getClientRects = () => [new DOMRect(10, 20, 30, 16)] as unknown as DOMRectList;

    const text = editor.view.dom.querySelector("p")!.firstChild!;
    const selection = window.getSelection()!;
    selection.setBaseAndExtent(text, 0, text, "Pick".length);
    expect(captureDocSelection(editor.view)?.anchor.text).toBe("Pick");
    selection.setBaseAndExtent(text, 2, text, 2);
    expect(captureDocSelection(editor.view)).toBeNull();

    expect(commentAtTarget(editor.view, editor.view.dom.querySelector("[data-comment-id]")!.firstChild!.parentElement)).toBe("a");
    expect(commentAtTarget(editor.view, editor.view.dom.querySelector("p"))).toBeNull();
  });
});
