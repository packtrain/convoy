/**
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Editor, Extension, type JSONContent } from "@tiptap/core";
import { collab, receiveTransaction, sendableSteps } from "prosemirror-collab";
import { Step } from "@tiptap/pm/transform";
import { artifactContentCodec } from "@/convex/lib/contracts/taskDescription";
import { diffTopLevelBlocks } from "@/convex/lib/collaboration/blockDiff";
import { ARTIFACT_SCHEMA_EXTENSIONS } from "@/lib/tasks/task-description-markdown";
import { ArtifactSourceEditor } from "./artifact-source-editor";
import { startSourceSync } from "./source-sync";

const codec = artifactContentCodec();
const collabExtension = Extension.create({ name: "collab", addProseMirrorPlugins: () => [collab({ clientID: "me" })] });
const editors: Editor[] = [];
const markdownOf = (editor: Editor) => codec.serialize(editor.getJSON());
const blockTexts = (editor: Editor) => {
  const texts: string[] = [];
  editor.state.doc.forEach((block) => texts.push(block.textContent));
  return texts;
};

function liveEditor(markdown: string) {
  const editor = new Editor({ extensions: [...ARTIFACT_SCHEMA_EXTENSIONS, collabExtension], content: codec.parse(markdown) });
  editors.push(editor);
  return editor;
}

/** Another client's steps turning the doc into `markdown`, block by block, as a browser or agent sends them. */
function receiveRemote(editor: Editor, markdown: string) {
  const next = editor.schema.nodeFromJSON(codec.parse(markdown));
  const key = (block: { toJSON(): JSONContent }) => codec.serialize({ type: "doc", content: [block.toJSON()] });
  const tr = diffTopLevelBlocks(editor.state.doc, next, key)!;
  const steps = tr.steps.map((step) => Step.fromJSON(editor.schema, step.toJSON()));
  editor.view.dispatch(receiveTransaction(editor.state, steps, steps.map(() => "them")));
}

/** A second browser on the same doc; `deliver` sends its steps to `editor` as the server would. */
function peerOf(editor: Editor) {
  const peerCollab = Extension.create({ name: "collab", addProseMirrorPlugins: () => [collab({ clientID: "peer" })] });
  const peer = new Editor({ extensions: [...ARTIFACT_SCHEMA_EXTENSIONS, peerCollab], content: editor.getJSON() });
  editors.push(peer);
  return {
    peer,
    deliver() {
      const { steps } = sendableSteps(peer.state)!;
      const decoded = steps.map((step) => Step.fromJSON(editor.schema, step.toJSON()));
      editor.view.dispatch(receiveTransaction(editor.state, decoded, decoded.map(() => "peer")));
      return steps;
    },
    /** The peer gets its own steps confirmed, then `editor`'s. */
    catchUp(peerSteps: readonly Step[]) {
      const ours = sendableSteps(editor.state)?.steps ?? [];
      const all = [...peerSteps, ...ours.map((step) => Step.fromJSON(peer.schema, step.toJSON()))];
      peer.view.dispatch(receiveTransaction(peer.state, all, [...peerSteps.map(() => "peer"), ...ours.map(() => "me")]));
    },
  };
}

/** The server accepts this editor's sent steps. */
function confirmLocal(editor: Editor) {
  const { steps } = sendableSteps(editor.state)!;
  editor.view.dispatch(receiveTransaction(editor.state, steps, steps.map(() => "me")));
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  editors.splice(0).forEach((editor) => editor.destroy());
});

describe("startSourceSync", () => {
  test("an edit applies to the live doc as local steps after the pause", () => {
    const editor = liveEditor("# Plan\n\nOne.");
    const session = startSourceSync({ editor, onText: vi.fn() });
    expect(session.text).toBe("# Plan\n\nOne.");

    session.edit("# Plan v2\n\nOne.");
    vi.advanceTimersByTime(799);
    expect(markdownOf(editor)).toBe("# Plan\n\nOne.");
    vi.advanceTimersByTime(1);
    expect(markdownOf(editor)).toBe("# Plan v2\n\nOne.");
    // The sync extension sends them like typing.
    expect(sendableSteps(editor.state)?.steps.length).toBeGreaterThan(0);
    session.stop();
  });

  test("an edit that adds a data: image isn't applied; the text stays and a remote change doesn't replace it", () => {
    const editor = liveEditor("# Plan\n\nOne.");
    const onText = vi.fn();
    const onRefused = vi.fn();
    const session = startSourceSync({ editor, onText, onRefused });

    session.edit("# Plan\n\nOne.\n\n![dot](data:image/png;base64,AA==)");
    vi.advanceTimersByTime(800);

    expect(markdownOf(editor)).toBe("# Plan\n\nOne.");
    expect(sendableSteps(editor.state)).toBeNull();
    expect(onRefused).toHaveBeenCalledOnce();
    receiveRemote(editor, "# Plan\n\nTheirs.");
    expect(onText).not.toHaveBeenCalled();

    // Taking the image out applies the rest.
    session.edit("# Plan v2\n\nOne.");
    vi.advanceTimersByTime(800);
    expect(markdownOf(editor)).toBe("# Plan v2\n\nTheirs.");
    session.stop();
  });

  test("a paragraph another browser adds during the pause survives the edit, and the text then shows it", () => {
    const editor = liveEditor("# Plan\n\nOne.");
    const onText = vi.fn();
    const session = startSourceSync({ editor, onText });

    // Edits on both sides of where the new paragraph lands.
    session.edit("# Plan v2\n\nOne!");
    receiveRemote(editor, "# Plan\n\nTheirs.\n\nOne.");
    // The text isn't replaced under a pending edit.
    expect(onText).not.toHaveBeenCalled();

    vi.advanceTimersByTime(800);
    expect(markdownOf(editor)).toBe("# Plan v2\n\nTheirs.\n\nOne!");
    expect(onText).toHaveBeenLastCalledWith("# Plan v2\n\nTheirs.\n\nOne!");

    // Idle: the next remote change re-serializes at once.
    confirmLocal(editor);
    receiveRemote(editor, "# Plan v2\n\nTheirs!\n\nOne!");
    expect(onText).toHaveBeenLastCalledWith("# Plan v2\n\nTheirs!\n\nOne!");
    session.stop();
  });

  test.each([
    ["a suffix", "# Plan v2\n\nOne.", "# Plan v2\n\nTheirs.\n\nOne."],
    ["a level change", "## Plan\n\nOne.", "## Plan\n\nTheirs.\n\nOne."],
  ])("a peer pressing Enter after the heading and typing keeps their paragraph through %s to the heading", (_, edit, merged) => {
    const editor = liveEditor("# Plan\n\nOne.");
    const session = startSourceSync({ editor, onText: vi.fn() });
    const { peer, deliver, catchUp } = peerOf(editor);

    session.edit(edit);
    peer.chain().setTextSelection(5).splitBlock().insertContent("Theirs.").run();
    const peerSteps = deliver();
    vi.advanceTimersByTime(800);
    expect(markdownOf(editor)).toBe(merged);
    catchUp(peerSteps);
    expect(markdownOf(peer)).toBe(merged);
    session.stop();
  });

  test.each([
    ["two blocks into three", "# Plan v2\n\nAdded.\n\nOne!", ["# Plan v2", "Theirs.", "One!", "Added."]],
    ["two blocks into one", "# Plan v2", ["# Plan v2", "Theirs."]],
  ])("a paragraph a peer inserts survives an edit turning %s", (_, edit, blocks) => {
    const editor = liveEditor("# Plan\n\nOne.");
    const session = startSourceSync({ editor, onText: vi.fn() });

    session.edit(edit);
    receiveRemote(editor, "# Plan\n\nTheirs.\n\nOne.");
    vi.advanceTimersByTime(800);
    const result = markdownOf(editor).split("\n\n");
    expect(result.toSorted()).toEqual(blocks.toSorted());
    expect(result[0]).toBe("# Plan v2");
    session.stop();
  });

  test("typing back the text that was shown changes nothing, even where a reparse would reshape the doc", () => {
    const editor = liveEditor("Intro.");
    // Two adjacent bullet lists: their Markdown parses back as one list.
    editor.commands.setContent({
      type: "doc",
      content: [
        { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "a" }] }] }] },
        { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "b" }] }] }] },
        { type: "paragraph", content: [{ type: "text", text: "Done." }] },
      ],
    });
    confirmLocal(editor);
    const session = startSourceSync({ editor, onText: vi.fn() });

    session.edit(`${session.text}x`);
    session.edit(session.text);
    vi.advanceTimersByTime(800);
    expect(editor.state.doc.childCount).toBe(3);
    expect(sendableSteps(editor.state)).toBeNull();
    session.stop();
  });

  test("flush applies a pending edit now, for a reader of the doc such as Download", () => {
    const editor = liveEditor("One.");
    const session = startSourceSync({ editor, onText: vi.fn() });

    session.edit("One!");
    session.flush();
    expect(markdownOf(editor)).toBe("One!");
    session.stop();
  });

  test("a peer splitting at the start of a block keeps their new first paragraph when the text edits the original", () => {
    const editor = liveEditor("One.\n\nTwo.");
    const session = startSourceSync({ editor, onText: vi.fn() });
    const { peer, deliver, catchUp } = peerOf(editor);

    session.edit("One!\n\nTwo.");
    peer.chain().setTextSelection(1).splitBlock().setTextSelection(1).insertContent("Theirs.").run();
    peer.chain().setTextSelection({ from: 10, to: 13 }).toggleBold().run();
    expect(markdownOf(peer)).toBe("Theirs.\n\n**One**.\n\nTwo.");
    const peerSteps = deliver();
    vi.advanceTimersByTime(800);
    expect(markdownOf(editor)).toBe("Theirs.\n\nOne!\n\nTwo.");
    catchUp(peerSteps);
    expect(markdownOf(peer)).toBe("Theirs.\n\nOne!\n\nTwo.");
    session.stop();
  });

  test("a peer paragraph that reaches this editor after the edit applied, but before the server confirmed it, survives on both sides", () => {
    const editor = liveEditor("# Plan\n\nOne.");
    const session = startSourceSync({ editor, onText: vi.fn() });
    const { peer, deliver, catchUp } = peerOf(editor);

    session.edit("# Plan v2\n\nOne!");
    vi.advanceTimersByTime(800);
    // The server took the peer's steps first: ours are rebased over them.
    peer.commands.insertContentAt(6, { type: "paragraph", content: [{ type: "text", text: "Theirs." }] });
    const peerSteps = deliver();
    expect(markdownOf(editor)).toBe("# Plan v2\n\nTheirs.\n\nOne!");
    catchUp(peerSteps);
    expect(markdownOf(peer)).toBe("# Plan v2\n\nTheirs.\n\nOne!");
    session.stop();
  });

  test("a level change racing a peer's Enter in the heading keeps the peer's paragraph", () => {
    const editor = liveEditor("# Plan\n\nOne.");
    const session = startSourceSync({ editor, onText: vi.fn() });
    const { peer, deliver, catchUp } = peerOf(editor);

    session.edit("## Plan\n\nOne.");
    vi.advanceTimersByTime(800);
    peer.chain().setTextSelection(5).splitBlock().insertContent("Theirs.").run();
    const peerSteps = deliver();
    catchUp(peerSteps);
    expect(markdownOf(editor)).toContain("Theirs.");
    expect(markdownOf(peer)).toBe(markdownOf(editor));
    session.stop();
  });

  test("an internal blank paragraph stays one through repeated edits elsewhere", () => {
    const editor = liveEditor("A");
    editor.commands.setContent({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "A" }] },
        { type: "paragraph" },
        { type: "paragraph", content: [{ type: "text", text: "B" }] },
      ],
    });
    confirmLocal(editor);
    const onText = vi.fn();
    const session = startSourceSync({ editor, onText });
    const shown = session.text;

    for (const suffix of ["!", "!?", "!?x"]) {
      session.edit(shown.replace(/B$/, `B${suffix}`));
      vi.advanceTimersByTime(800);
      expect(blockTexts(editor)).toEqual(["A", "", `B${suffix}`]);
    }
    expect(onText).not.toHaveBeenCalled();
    session.stop();
  });

  test("clearing the text leaves one empty paragraph", () => {
    const editor = liveEditor("# Plan\n\nOne.");
    const session = startSourceSync({ editor, onText: vi.fn() });

    session.edit("");
    session.flush();
    expect(markdownOf(editor)).toBe("");
    expect(editor.state.doc.childCount).toBe(1);
    session.stop();
  });

  test("an edit coming back normalized leaves the text as typed", () => {
    const editor = liveEditor("One.");
    const onText = vi.fn();
    const session = startSourceSync({ editor, onText });

    session.edit("One.\n\n* item");
    vi.advanceTimersByTime(800);
    expect(markdownOf(editor)).not.toBe("One.\n\n* item");
    expect(onText).not.toHaveBeenCalled();
    session.stop();
  });

  test("leaving source mode with unconfirmed rich-text typing applies that typing once", () => {
    const editor = liveEditor("One.\n\nTwo.");
    editor.commands.insertContentAt(1, "Typed ");
    const session = startSourceSync({ editor, onText: vi.fn() });

    session.edit("Typed One.\n\nTwo!");
    session.stop();
    confirmLocal(editor);
    expect(markdownOf(editor)).toBe("Typed One.\n\nTwo!");
  });

  test("stop applies a pending edit at once and stops following the doc", () => {
    const editor = liveEditor("One.");
    const onText = vi.fn();
    const session = startSourceSync({ editor, onText });

    session.edit("One!");
    session.stop();
    expect(markdownOf(editor)).toBe("One!");
    receiveRemote(editor, "Two.");
    expect(onText).not.toHaveBeenCalled();
  });

  test("leaving the page with a pending edit applies it and asks to stay", () => {
    const editor = liveEditor("One.");
    const session = startSourceSync({ editor, onText: vi.fn() });
    const idle = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(idle);
    expect(idle.defaultPrevented).toBe(false);

    session.edit("One!");
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    expect(markdownOf(editor)).toBe("One!");
    session.stop();
  });
});

describe("ArtifactSourceEditor", () => {
  test("shows the doc as Markdown, keeps the caret on its text through a remote change above it, and can be read-only", () => {
    const editor = liveEditor("# Plan\n\nOne.");
    const flushRef = { current: null as (() => boolean) | null };
    const { rerender } = render(<ArtifactSourceEditor editor={editor} readOnly={false} flushRef={flushRef} />);
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Markdown source" });
    expect(textarea.value).toBe("# Plan\n\nOne.");

    // The host's Download reads the doc through flushRef, inside the pause.
    fireEvent.change(textarea, { target: { value: "# Plan\n\nOne!" } });
    act(() => flushRef.current?.());
    expect(markdownOf(editor)).toBe("# Plan\n\nOne!");
    confirmLocal(editor);

    textarea.focus();
    textarea.setSelectionRange(12, 12);
    act(() => receiveRemote(editor, "# Plan v2\n\nOne!"));
    expect(textarea.value).toBe("# Plan v2\n\nOne!");
    expect(textarea.selectionStart).toBe(15);

    // A change on both sides of the caret: it stays after the same text.
    textarea.setSelectionRange(14, 14);
    act(() => receiveRemote(editor, "Extra.\n\n# Plan v2\n\nOne! Done."));
    expect(textarea.value).toBe("Extra.\n\n# Plan v2\n\nOne! Done.");
    expect(textarea.selectionStart).toBe(22);

    // The paragraph before the caret replaced: it stays after the same text.
    textarea.setSelectionRange(22, 22);
    act(() => receiveRemote(editor, "Something else.\n\n# Plan v2\n\nOne! Done!"));
    expect(textarea.value).toBe("Something else.\n\n# Plan v2\n\nOne! Done!");
    expect(textarea.selectionStart).toBe(31);

    rerender(<ArtifactSourceEditor editor={editor} readOnly flushRef={flushRef} />);
    expect(textarea.readOnly).toBe(true);
  });
});
