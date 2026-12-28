/**
 * @vitest-environment jsdom
 */

import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { getSchema } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { artifactContentCodec } from "@/convex/lib/contracts/taskDescription";
import { ARTIFACT_SCHEMA_EXTENSIONS } from "@/lib/tasks/task-description-markdown";
import { TaskDescriptionEditor } from "@/components/blocks/tasks/task-description-editor";
import { ARTIFACT_EDITOR_EXTENSIONS } from "./code-block-view";

const { renderDiagram, tokenize } = vi.hoisted(() => ({ renderDiagram: vi.fn(), tokenize: vi.fn() }));
vi.mock("convex/react", () => ({ useMutation: () => vi.fn() }));
vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "light" }) }));
vi.mock("@streamdown/mermaid", () => ({ mermaid: { getMermaid: () => ({ render: renderDiagram }) } }));
// The real Shiki, with its tokenizer watched.
vi.mock("shiki", async (importOriginal) => {
  const actual = await importOriginal<typeof import("shiki")>();
  return {
    ...actual,
    createHighlighter: async (...args: Parameters<typeof actual.createHighlighter>) => {
      const highlighter = await actual.createHighlighter(...args);
      const codeToTokens = highlighter.codeToTokens.bind(highlighter);
      highlighter.codeToTokens = (code, options) => {
        tokenize(code);
        return codeToTokens(code, options);
      };
      return highlighter;
    },
  };
});

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  // Radix Select uses pointer capture and scrollIntoView, which jsdom lacks.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.scrollIntoView ??= () => {};
  // focus() scrolls the caret into view, which measures it.
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
});
afterEach(() => {
  cleanup();
  renderDiagram.mockReset();
});

const MARKDOWN = "Intro\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\n```ts\nconst a = 1;\n```\n\n```\nplain\n```";

function renderEditor(editable = true, markdown = MARKDOWN) {
  const ref: { current: Editor | null } = { current: null };
  function Harness() {
    const editor = useEditor({ extensions: ARTIFACT_EDITOR_EXTENSIONS, content: artifactContentCodec().parse(markdown), editable, immediatelyRender: true });
    useEffect(() => void (ref.current = editor), [editor]);
    return <EditorContent editor={editor} />;
  }
  const view = render(<Harness />);
  return { ...view, editor: () => ref.current! };
}

/** The position just inside the n-th code block. */
function codeBlockStart(editor: Editor, index: number) {
  const starts: number[] = [];
  editor.state.doc.forEach((node, offset) => node.type.name === "codeBlock" && starts.push(offset + 1));
  return starts[index];
}

describe("artifact code blocks", () => {
  test("the editor's extensions build the server's schema", () => {
    const editorSchema = getSchema(ARTIFACT_EDITOR_EXTENSIONS);
    const serverSchema = getSchema(ARTIFACT_SCHEMA_EXTENSIONS);
    expect(Object.keys(editorSchema.nodes)).toEqual(Object.keys(serverSchema.nodes));
    expect(editorSchema.nodes.codeBlock.spec.attrs).toEqual(serverSchema.nodes.codeBlock.spec.attrs);
  });

  test.each(["mermaid", "Mermaid", "MERMAID"])("a %s fence shows its diagram with the source folded; the caret unfolds it, and leaving folds it back", async (language) => {
    renderDiagram.mockResolvedValue({ svg: '<svg data-testid="diagram"></svg>' });
    const markdown = MARKDOWN.replace("mermaid", language);
    const { container, editor } = renderEditor(true, markdown);

    expect(await screen.findByTestId("diagram")).toBeTruthy();
    expect(renderDiagram).toHaveBeenCalledWith(expect.any(String), "flowchart LR\n  A --> B");
    const mermaidSource = () => container.querySelectorAll("pre")[0].parentElement!;
    expect(mermaidSource().hidden).toBe(true);
    expect(container.querySelectorAll("pre")[1].parentElement!.hidden).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Edit diagram source" }));
    await waitFor(() => expect(mermaidSource().hidden).toBe(false));
    expect(editor().state.selection.from).toBeGreaterThan(codeBlockStart(editor(), 0));
    expect(screen.getByRole("combobox", { name: "Code block language" }).textContent).toBe("Mermaid");

    act(() => void editor().commands.setTextSelection(2));
    await waitFor(() => expect(mermaidSource().hidden).toBe(true));
    expect(editor().isFocused).toBe(true);
    expect(screen.queryByRole("combobox", { name: "Code block language" })).toBeNull();
    // Saving keeps the case the author typed.
    expect(artifactContentCodec().serialize(editor().getJSON())).toContain(`\`\`\`${language}\n`);
  });

  test("a diagram that opens the doc stays folded until the editor has focus, and folds again on blur", async () => {
    renderDiagram.mockResolvedValue({ svg: '<svg data-testid="diagram"></svg>' });
    const { container, editor } = renderEditor(true, "```mermaid\nflowchart LR\n  A --> B\n```");
    const mermaidSource = () => container.querySelector("pre")!.parentElement!;

    await screen.findByTestId("diagram");
    // ProseMirror puts the selection at the doc's start, inside the block, before anyone focuses it.
    expect(editor().state.selection.from).toBe(1);
    expect(mermaidSource().hidden).toBe(true);
    expect(screen.queryByRole("combobox", { name: "Code block language" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Edit diagram source" }));
    await waitFor(() => expect(mermaidSource().hidden).toBe(false));

    act(() => void editor().commands.blur());
    await waitFor(() => expect(mermaidSource().hidden).toBe(true));
  });

  test("an invalid diagram shows the parse error and its source", async () => {
    renderDiagram.mockRejectedValue(new Error("Parse error on line 2"));
    renderEditor();

    expect(await screen.findByText(/Parse error on line 2/)).toBeTruthy();
    expect(screen.getByText(/flowchart LR/, { selector: "code.mermaid-diagram-source" })).toBeTruthy();
  });

  test("the picker sets the language the fence is written with", async () => {
    renderDiagram.mockResolvedValue({ svg: "<svg></svg>" });
    const { editor } = renderEditor();
    act(() => void editor().chain().focus().setTextSelection(codeBlockStart(editor(), 1)).run());

    const picker = await screen.findByRole("combobox", { name: "Code block language" });
    expect(picker.textContent).toContain("TypeScript");
    fireEvent.keyDown(picker, { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "JSON" }));

    expect(artifactContentCodec().serialize(editor().getJSON())).toContain("```json\nconst a = 1;\n```");
  });

  test("the picker lists each language once, and names a fence it doesn't know by its tag", async () => {
    renderDiagram.mockResolvedValue({ svg: "<svg></svg>" });
    const { editor } = renderEditor(true, "```typescript\nconst a = 1;\n```\n\n```elixir\nIO.puts 1\n```\n\n```py\nx = 1\n```");
    const pickerAt = async (index: number) => {
      act(() => void editor().chain().focus().setTextSelection(codeBlockStart(editor(), index)).run());
      return screen.findByRole("combobox", { name: "Code block language" });
    };

    const picker = await pickerAt(0);
    expect(picker.textContent).toBe("TypeScript");
    fireEvent.keyDown(picker, { key: "Enter" });
    expect(await screen.findAllByRole("option", { name: "TypeScript" })).toHaveLength(1);
    expect(screen.getAllByRole("option", { name: "Shell" })).toHaveLength(1);
    expect(screen.getByRole("option", { name: "TypeScript" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });

    expect((await pickerAt(1)).textContent).toBe("elixir");
    expect((await pickerAt(2)).textContent).toBe("Python");
  });

  test("on an unlabeled fence, the picker can repeat a choice after undo", async () => {
    renderDiagram.mockResolvedValue({ svg: "<svg></svg>" });
    const { editor } = renderEditor();
    act(() => void editor().chain().focus().setTextSelection(codeBlockStart(editor(), 2)).run());
    const pickJson = async () => {
      fireEvent.keyDown(await screen.findByRole("combobox", { name: "Code block language" }), { key: "Enter" });
      fireEvent.click(await screen.findByRole("option", { name: "JSON" }));
    };

    await pickJson();
    expect(artifactContentCodec().serialize(editor().getJSON())).toContain("```json\nplain\n```");
    act(() => void editor().commands.undo());
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Code block language" }).textContent).toContain("Plain text"));
    await pickJson();
    expect(artifactContentCodec().serialize(editor().getJSON())).toContain("```json\nplain\n```");
  });

  test("keyboard: focus moves onto the picker, Enter opens it on the current option, and the choice returns focus to the editor", async () => {
    renderDiagram.mockResolvedValue({ svg: "<svg></svg>" });
    const { editor } = renderEditor();
    act(() => void editor().chain().focus().setTextSelection(codeBlockStart(editor(), 1)).run());

    const trigger = await screen.findByRole("combobox", { name: "Code block language" });
    act(() => trigger.focus());
    await act(async () => {});
    expect(trigger.isConnected).toBe(true);
    expect(document.activeElement).toBe(trigger);

    fireEvent.keyDown(trigger, { key: "Enter" });
    await waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("option"));
    expect(document.activeElement?.textContent).toBe("TypeScript");
    fireEvent.click(screen.getByRole("option", { name: "CSS" }));

    expect(artifactContentCodec().serialize(editor().getJSON())).toContain("```css\nconst a = 1;\n```");
    await waitFor(() => expect(editor().isFocused).toBe(true));
  });

  test("Tab from a block after a diagram focuses its picker, not the diagram's controls", async () => {
    renderDiagram.mockResolvedValue({ svg: "<svg></svg>" });
    const { editor } = renderEditor();
    act(() => void editor().chain().focus().setTextSelection(codeBlockStart(editor(), 1)).run());
    const trigger = await screen.findByRole("combobox", { name: "Code block language" });

    fireEvent.keyDown(editor().view.dom, { key: "Tab" });
    await act(async () => {});
    expect(document.activeElement).toBe(trigger);
    expect(trigger.isConnected).toBe(true);
  });

  test("in the artifact editor, choosing a language with the pointer keeps the caret in the block", async () => {
    renderDiagram.mockResolvedValue({ svg: "<svg></svg>" });
    let editor: Editor | null = null;
    render(
      <TaskDescriptionEditor
        value={JSON.stringify(artifactContentCodec().parse(`${MARKDOWN}\n\nend`))}
        onSave={vi.fn()}
        schemaExtensions={ARTIFACT_EDITOR_EXTENSIONS}
        onEditor={(next) => (editor = next)}
      />
    );
    await waitFor(() => expect(editor).not.toBeNull());
    const start = codeBlockStart(editor!, 1);
    act(() => void editor!.chain().focus().setTextSelection(start).run());

    fireEvent.keyDown(await screen.findByRole("combobox", { name: "Code block language" }), { key: "Enter" });
    const option = await screen.findByRole("option", { name: "CSS" });
    // The option is portaled, but React bubbles its mousedown to the editor's padding handler.
    fireEvent.mouseDown(option);
    fireEvent.click(option);
    await waitFor(() => expect(editor!.isFocused).toBe(true));

    expect(editor!.state.selection.from).toBe(start);
    expect(artifactContentCodec().serialize(editor!.getJSON())).toMatch(/```css\nconst a = 1;\n```[\s\S]*\nend$/);
  });

  test("closing the editor with the picker open throws nothing once the menu's deferred focus runs", async () => {
    renderDiagram.mockResolvedValue({ svg: "<svg></svg>" });
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => errors.push(event.error);
    window.addEventListener("error", onError);
    try {
      const { editor, unmount } = renderEditor();
      act(() => void editor().chain().focus().setTextSelection(codeBlockStart(editor(), 1)).run());
      fireEvent.keyDown(await screen.findByRole("combobox", { name: "Code block language" }), { key: "Enter" });
      await screen.findByRole("option", { name: "JSON" });

      unmount();
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(errors).toEqual([]);
    } finally {
      window.removeEventListener("error", onError);
    }
  });

  test("a read-only editor shows the diagram but never the picker or the source", async () => {
    renderDiagram.mockResolvedValue({ svg: '<svg data-testid="diagram"></svg>' });
    const { container, editor } = renderEditor(false);

    await screen.findByTestId("diagram");
    act(() => void editor().commands.setTextSelection(codeBlockStart(editor(), 0)));
    expect(container.querySelectorAll("pre")[0].parentElement!.hidden).toBe(true);
    expect(screen.queryByRole("combobox", { name: "Code block language" })).toBeNull();
  });

  test("highlights a picker language with the user's code theme", async () => {
    renderDiagram.mockResolvedValue({ svg: "<svg></svg>" });
    const { container } = renderEditor();

    await waitFor(() => expect(container.querySelector('pre code span[style*="--shiki-dark"]')).not.toBeNull(), { timeout: 10_000 });
    expect(container.querySelector('pre code span[style*="--shiki-dark"]')!.textContent).toBe("const");
  });

  test("typing keeps the highlight in place and re-tokenizes after the keystroke, not during it", async () => {
    renderDiagram.mockResolvedValue({ svg: "<svg></svg>" });
    const { container, editor } = renderEditor();
    await waitFor(() => expect(container.querySelector('pre code span[style*="--shiki-dark"]')).not.toBeNull(), { timeout: 10_000 });
    tokenize.mockClear();

    act(() => void editor().commands.insertContentAt(codeBlockStart(editor(), 1) + "const a = 1".length, "2"));
    expect(tokenize).not.toHaveBeenCalled();
    expect(container.querySelector('pre code span[style*="--shiki-dark"]')!.textContent).toBe("const");
    // A plugin registered in the pause (the first image upload's) recreates every plugin view; the pending re-tokenize survives.
    act(() => editor().registerPlugin(new Plugin({ key: new PluginKey("lateRegistered") })));
    await waitFor(() => expect(tokenize).toHaveBeenCalledWith("const a = 12;"));
  });

  test("typing outside code blocks dispatches no highlight transaction after the pause", async () => {
    renderDiagram.mockResolvedValue({ svg: "<svg></svg>" });
    const { container, editor } = renderEditor();
    await waitFor(() => expect(container.querySelector('pre code span[style*="--shiki-dark"]')).not.toBeNull(), { timeout: 10_000 });
    const transactions = vi.fn();
    editor().on("transaction", transactions);

    act(() => void editor().commands.insertContentAt(1 + "Intro".length, "!"));
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(transactions).toHaveBeenCalledTimes(1);
  });

  test("a code block deleted and undone before the pause gets its highlight back", async () => {
    renderDiagram.mockResolvedValue({ svg: "<svg></svg>" });
    const { container, editor } = renderEditor();
    const highlighted = () => container.querySelector('pre code span[style*="--shiki-dark"]');
    await waitFor(() => expect(highlighted()).not.toBeNull(), { timeout: 10_000 });

    const pos = codeBlockStart(editor(), 1) - 1;
    act(() => void editor().commands.deleteRange({ from: pos, to: pos + editor().state.doc.nodeAt(pos)!.nodeSize }));
    act(() => void editor().commands.undo());
    expect(editor().getText()).toContain("const a = 1;");
    await waitFor(() => expect(highlighted()).not.toBeNull());
  });

  test("a block past the highlight budget stays plain", async () => {
    renderDiagram.mockResolvedValue({ svg: "<svg></svg>" });
    const huge = "let x = 1;\n".repeat(2_500);
    const { container } = renderEditor(true, `\`\`\`ts\nconst a = 1;\n\`\`\`\n\n\`\`\`ts\n${huge}\`\`\``);

    await waitFor(() => expect(container.querySelector('pre code span[style*="--shiki-dark"]')).not.toBeNull(), { timeout: 10_000 });
    expect(container.querySelectorAll("pre")[1].querySelector("span[style]")).toBeNull();
    expect(tokenize).not.toHaveBeenCalledWith(expect.stringContaining("let x = 1;"));
  });
});
