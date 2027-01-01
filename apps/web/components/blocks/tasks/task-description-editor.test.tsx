/**
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { SyncedTaskDescriptionEditor, TaskDescriptionEditor } from "@/components/blocks/tasks/task-description-editor";

const toastMocks = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
}));

const markdownMocks = vi.hoisted(() => ({
  TASK_DESCRIPTION_SCHEMA_EXTENSIONS: [],
  serializeTaskDescriptionDocAsMarkdown: vi.fn(() => "# Copied description"),
}));

const editorMocks = vi.hoisted(() => {
  const run = vi.fn();
  const focus = vi.fn(() => ({ run }));
  const chain = vi.fn(() => ({ focus }));
  const doc = { type: { name: "doc" }, textBetween: vi.fn() };

  return {
    run,
    focus,
    chain,
    doc,
    /** Real Tiptap with `immediatelyRender: false` returns null on the first render. */
    nullOnFirstRender: false,
    options: null as null | { onFocus?: () => void; onBlur?: () => void; onUpdate?: (args: { editor: unknown }) => void; content?: unknown; extensions?: unknown[] },
    editor: {
      chain,
      can: vi.fn(() => ({
        redo: vi.fn(() => true),
        undo: vi.fn(() => true),
      })),
      commands: {
        setContent: vi.fn(),
      },
      getJSON: vi.fn(() => ({ type: "doc", content: [{ type: "paragraph" }] })),
      isActive: vi.fn(() => false),
      isEditable: true,
      isEmpty: true,
      off: vi.fn(),
      on: vi.fn(),
      setEditable: vi.fn(),
      view: { dispatch: vi.fn(), dom: document.createElement("div"), posAtCoords: vi.fn(), coordsAtPos: vi.fn() },
      state: {
        doc,
        tr: {},
        selection: {
          from: 0,
          to: 0,
        },
      },
    },
  };
});

vi.mock("sonner", () => ({
  toast: toastMocks,
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({
    query: vi.fn(),
  }),
  useMutation: () => vi.fn(),
}));

vi.mock("@tiptap/react", () => ({
  EditorContext: {
    Provider: ({ children }: { children: ReactNode }) => children,
  },
  EditorContent: ({
    className,
  }: {
    className?: string;
  }) => (
    <div
      data-testid="editor-content"
      className={className}
    >
      <div data-testid="prosemirror" className="ProseMirror" />
    </div>
  ),
  useCurrentEditor: () => ({ editor: editorMocks.editor }),
  useEditor: (options: NonNullable<typeof editorMocks.options>) => {
    editorMocks.options = options;
    if (editorMocks.nullOnFirstRender) {
      editorMocks.nullOnFirstRender = false;
      return null;
    }
    return editorMocks.editor;
  },
  useEditorState: () => ({
    editor: editorMocks.editor,
    editorState: editorMocks.editor.state,
    canCommand: editorMocks.editor.can,
  }),
}));

vi.mock("@/lib/tasks/task-description-markdown", () => markdownMocks);
// No live doc: CollaborativeDoc hands the editor null, as for a viewer or after a failed open.
vi.mock("@/components/blocks/collaboration", () => ({
  CollaborativeDoc: ({ children }: { children: (synced: null) => ReactNode }) => children(null),
}));

vi.mock("@/components/tiptap-ui/undo-redo-button", () => ({
  UndoRedoButton: ({ action }: { action: string }) => (
    <button type="button">Undo redo {action}</button>
  ),
}));

vi.mock("@/components/tiptap-ui/heading-dropdown-menu", () => ({
  HeadingDropdownMenu: () => <button type="button">Heading</button>,
}));

vi.mock("@/components/tiptap-ui/list-dropdown-menu", () => ({
  ListDropdownMenu: () => <button type="button">List</button>,
}));

vi.mock("@/components/tiptap-ui/blockquote-button", () => ({
  BlockquoteButton: () => <button type="button">Blockquote</button>,
}));

vi.mock("@/components/tiptap-ui/code-block-button", () => ({
  CodeBlockButton: () => <button type="button">Code block</button>,
}));

vi.mock("@/components/blocks/tasks/task-description-table-controls", () => ({
  InsertTableButton: () => <button type="button">Insert table</button>,
  TableMenu: () => null,
}));

vi.mock("@/components/tiptap-ui/link-popover", () => ({
  LinkPopover: () => <button type="button">Link</button>,
}));

vi.mock("@/components/tiptap-ui/mark-button", () => ({
  MarkButton: ({ type }: { type: string }) => <button type="button">{type}</button>,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

function mockToolbarWidth(width: number) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width } as DOMRect);
}

function mockContentHeight(scrollHeight: number) {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(scrollHeight);
}

describe("TaskDescriptionEditor", () => {
  test("keeps the toolbar in document flow at narrow widths", () => {
    render(
      <TaskDescriptionEditor
        value={null}
        onSave={vi.fn()}
      />
    );

    const toolbar = screen.getByRole("toolbar", { name: "Formatting" });
    expect(toolbar.className).toContain("!sticky");
    expect(toolbar.className).toContain("!border-b");
    expect(toolbar.className).toContain("!border-border");
  });

  test("moves secondary actions into a More menu when the toolbar is narrow", () => {
    mockToolbarWidth(360);
    render(<TaskDescriptionEditor value={null} onSave={vi.fn()} />);

    const toolbar = screen.getByRole("toolbar", { name: "Formatting" });
    expect(toolbar.className).not.toContain("flex-wrap");
    expect(screen.getByRole("button", { name: "More formatting" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "bold" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "strike" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Insert table" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy as markdown" })).toBeNull();
  });

  test("counts the toolbar's end content, such as the facepile, against the room for every action", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { width: this.hasAttribute("data-toolbar-end") ? 60 : 590 } as DOMRect;
    });
    render(<TaskDescriptionEditor value={null} onSave={vi.fn()} toolbarEnd={<span>Avatars</span>} />);

    expect(screen.getByRole("button", { name: "More formatting" })).toBeTruthy();
  });

  test("measures the toolbar once the editor exists, after a first render without it", () => {
    mockToolbarWidth(360);
    editorMocks.nullOnFirstRender = true;
    const { rerender } = render(<TaskDescriptionEditor value={null} onSave={vi.fn()} />);
    rerender(<TaskDescriptionEditor value={null} onSave={vi.fn()} />);

    expect(screen.getByRole("button", { name: "More formatting" })).toBeTruthy();
  });

  test("shows every action inline when the toolbar is wide", () => {
    mockToolbarWidth(800);
    render(<TaskDescriptionEditor value={null} onSave={vi.fn()} />);

    expect(screen.queryByRole("button", { name: "More formatting" })).toBeNull();
    expect(screen.getByRole("button", { name: "strike" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Insert table" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy as markdown" })).toBeTruthy();
  });

  test("copies the current description as markdown", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    render(
      <TaskDescriptionEditor
        value={null}
        onSave={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy as markdown" }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("# Copied description");
    });
    expect(markdownMocks.serializeTaskDescriptionDocAsMarkdown).toHaveBeenCalledWith(
      editorMocks.editor.getJSON()
    );
    expect(toastMocks.success).toHaveBeenCalledWith("Copied as Markdown");
  });

  test("reports unavailable clipboard support when copying markdown", () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    });

    render(
      <TaskDescriptionEditor
        value={null}
        onSave={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy as markdown" }));

    expect(toastMocks.error).toHaveBeenCalledWith("Clipboard is unavailable");
  });

  // The Show more test uses a collapsed description. Artifact margins surround an expanded editor.
  test("clicks in either margin focus the line at the pointer height without scrolling", () => {
    render(<TaskDescriptionEditor value={null} onSave={vi.fn()} borderless />);
    const { view } = editorMocks.editor;
    vi.spyOn(view.dom, "getBoundingClientRect").mockReturnValue(new DOMRect(200, 50, 600, 900));
    view.posAtCoords.mockReturnValueOnce({ pos: 12 }).mockReturnValueOnce({ pos: 83 });

    fireEvent.mouseDown(screen.getByTestId("prosemirror"), { clientX: 350, clientY: 100 });
    expect(editorMocks.focus).not.toHaveBeenCalled();

    fireEvent.mouseDown(screen.getByTestId("description-content"), { clientX: 30, clientY: 110 });
    expect(editorMocks.focus).toHaveBeenLastCalledWith(12, { scrollIntoView: false });
    expect(view.posAtCoords).toHaveBeenLastCalledWith({ left: 201, top: 110 });

    // A soft wrap shares a position with the start of the next line.
    editorMocks.doc.textBetween.mockReturnValueOnce(" ");
    view.coordsAtPos.mockReturnValueOnce({ top: 290 }).mockReturnValueOnce({ top: 260, bottom: 280 });
    fireEvent.mouseDown(screen.getByTestId("editor-content"), { clientX: 830, clientY: 270 });
    expect(editorMocks.focus).toHaveBeenLastCalledWith(82, { scrollIntoView: false });
    expect(view.posAtCoords).toHaveBeenLastCalledWith({ left: 799, top: 270 });

    fireEvent.mouseDown(screen.getByTestId("description-content"), { clientX: 30, clientY: 970 });
    expect(editorMocks.focus).toHaveBeenLastCalledWith("end");
  });

  describe("collapsible", () => {
    test("clips a long description until Show more is clicked, then stays open", () => {
      mockContentHeight(1000);
      render(<TaskDescriptionEditor value={null} onSave={vi.fn()} collapsible />);

      const content = screen.getByTestId("description-content");
      expect(content.style.maxHeight).toBe("240px");
      expect(editorMocks.focus).not.toHaveBeenCalled();

      fireEvent.mouseDown(screen.getByRole("button", { name: "Show more" }));
      fireEvent.click(screen.getByRole("button", { name: "Show more" }));

      expect(content.style.maxHeight).toBe("");
      expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
      expect(editorMocks.focus).not.toHaveBeenCalled();
    });

    test("expands when the editor gains focus", () => {
      mockContentHeight(1000);
      render(<TaskDescriptionEditor value={null} onSave={vi.fn()} collapsible />);
      expect(screen.getByTestId("description-content").style.maxHeight).toBe("240px");

      act(() => editorMocks.options?.onFocus?.());

      expect(screen.getByTestId("description-content").style.maxHeight).toBe("");
      expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    });

    test("does not clip a short description", () => {
      mockContentHeight(100);
      render(<TaskDescriptionEditor value={null} onSave={vi.fn()} collapsible />);

      expect(screen.getByTestId("description-content").style.maxHeight).toBe("");
      expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    });

    test("does not clip without the collapsible prop", () => {
      mockContentHeight(1000);
      render(<TaskDescriptionEditor value={null} onSave={vi.fn()} />);

      expect(screen.getByTestId("description-content").style.maxHeight).toBe("");
      expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    });
  });

  // Own test: the live-doc test above renders TaskDescriptionEditor with a doc; this is the wrapper without one.
  test("shows the read copy read-only while there is no live doc to edit", () => {
    render(<SyncedTaskDescriptionEditor taskId={"task_1" as never} value={null} disabled={false} loading={null} />);

    expect(editorMocks.options).toMatchObject({ editable: false });
  });

  // A whole-document setContent would move every upload placeholder to the top.
  test("an unfocused editor keeps its doc when the value echoes its own save, and takes an outside change", () => {
    editorMocks.editor.isEmpty = false;
    try {
      const own = JSON.stringify(editorMocks.editor.getJSON());
      const { rerender } = render(<TaskDescriptionEditor value={own} onSave={vi.fn()} />);
      expect(editorMocks.editor.commands.setContent).not.toHaveBeenCalled();

      rerender(<TaskDescriptionEditor value="Changed elsewhere" onSave={vi.fn()} />);
      expect(editorMocks.editor.commands.setContent).toHaveBeenCalledTimes(1);
    } finally {
      editorMocks.editor.isEmpty = true;
    }
  });

  // The props type rules out onSave beside sync, so this only checks the editor never overwrites the live doc.
  test("joins a live doc: starts from its content, adds its extensions, and never sets content", () => {
    vi.useFakeTimers();
    editorMocks.editor.isEmpty = false;
    try {
      const extension = { name: "convex-sync" };
      const content = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "live" }] }] };
      render(<TaskDescriptionEditor value={null} sync={{ extensions: [extension as never], content }} />);

      expect(editorMocks.options?.content).toBe(content);
      expect(editorMocks.options?.extensions).toContain(extension);
      act(() => editorMocks.options?.onUpdate?.({ editor: editorMocks.editor }));
      act(() => editorMocks.options?.onBlur?.());
      act(() => vi.runAllTimers());
      expect(editorMocks.editor.commands.setContent).not.toHaveBeenCalled();
    } finally {
      editorMocks.editor.isEmpty = true;
      vi.useRealTimers();
    }
  });
});
