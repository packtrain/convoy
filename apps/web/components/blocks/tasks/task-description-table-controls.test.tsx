/**
 * @vitest-environment jsdom
 */

import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Editor, JSONContent } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import { CellSelection, columnResizingPluginKey } from "@tiptap/pm/tables";
import { parseTaskDescriptionMarkdown, serializeTaskDescriptionDocAsMarkdown } from "@/lib/tasks/task-description-markdown";
import { TaskDescriptionEditor } from "@/components/blocks/tasks/task-description-editor";

vi.mock("convex/react", () => ({ useMutation: () => vi.fn() }));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.scrollIntoView ??= () => {};
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
});
afterEach(cleanup);

const GRID = [
  "| A1 | B1 | C1 | D1 |",
  "| --- | --- | --- | --- |",
  "| A2 | B2 | C2 | D2 |",
  "| A3 | B3 | C3 | D3 |",
  "| A4 | B4 | C4 | D4 |",
].join("\n");

async function renderEditor(content: string | JSONContent, disabled = false) {
  let editor: Editor | null = null;
  const doc = typeof content === "string" ? parseTaskDescriptionMarkdown(content) : content;
  render(
    <TaskDescriptionEditor
      value={JSON.stringify(doc)}
      onSave={vi.fn()}
      disabled={disabled}
      onEditor={(next) => (editor = next)}
    />
  );
  await waitFor(() => expect(editor).not.toBeNull());
  return editor!;
}

/** The position inside the cell whose text is `text`. */
function cellWith(editor: Editor, text: string) {
  let pos = -1;
  editor.state.doc.descendants((node, offset) => {
    if (node.type.spec.tableRole?.includes("cell") && node.textContent === text) pos = offset + 2;
  });
  return pos;
}

/** Puts the caret in the cell reading `text` and waits for the focus, which Tiptap applies a frame later. */
async function caretIn(editor: Editor, text: string) {
  act(() => void editor.chain().focus().setTextSelection(cellWith(editor, text)).run());
  await waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
}

/** The Markdown's non-blank lines, padding folded, so a table reads as its cell texts. */
const markdownRows = (editor: Editor) =>
  serializeTaskDescriptionDocAsMarkdown(editor.getJSON())
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => line.replace(/ +/g, " ").replace(/-+/g, "-"));

/** Opens the row menu from the keyboard, or the column menu with a second Shift+F10. */
async function openMenu(editor: Editor, menu: "row" | "column") {
  fireEvent.keyDown(editor.view.dom, { key: "F10", shiftKey: true });
  if (menu === "column") fireEvent.keyDown(await screen.findByRole("menu", { name: "Row options" }), { key: "F10", shiftKey: true });
  return screen.findByRole("menu", { name: menu === "row" ? "Row options" : "Column options" });
}

/** Opens the menu that holds `label`, then picks it. */
async function pick(editor: Editor, label: string) {
  await openMenu(editor, /column/.test(label) ? "column" : "row");
  const item = await screen.findByRole("menuitem", { name: label });
  fireEvent.click(item);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  // The close hands focus back to the editor a tick later; a menu opened before that would close.
  await waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
}

describe("table controls", () => {
  test("Insert table puts a 3×3 table with a header row at the caret, and is disabled inside a table or code block", async () => {
    const editor = await renderEditor("Intro\n\n```\ncode\n```");
    act(() => void editor.chain().focus().setTextSelection(6).run());
    const button = screen.getByRole("button", { name: "Insert table" });
    fireEvent.click(button);

    const table = () => editor.state.doc.child(1);
    const shape = () => table().content.content.map((row) => row.content.content.map((cell) => cell.type.name));
    expect(shape()).toEqual([
      ["tableHeader", "tableHeader", "tableHeader"],
      ["tableCell", "tableCell", "tableCell"],
      ["tableCell", "tableCell", "tableCell"],
    ]);
    expect(editor.isActive("tableHeader")).toBe(true);
    expect((button as HTMLButtonElement).disabled).toBe(true);

    let codePos = 0;
    editor.state.doc.forEach((node, offset) => node.type.name === "codeBlock" && (codePos = offset + 1));
    act(() => void editor.chain().focus().setTextSelection(codePos).run());
    expect(editor.isActive("codeBlock")).toBe(true);
    expect((button as HTMLButtonElement).disabled).toBe(true);

    // From nothing to 4×4.
    await waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
    act(() => void editor.commands.setTextSelection(table().firstChild!.firstChild!.content.size + 9));
    expect(editor.isActive("table")).toBe(true);
    await pick(editor, "Add row below");
    await pick(editor, "Add column right");
    expect(shape()).toEqual([
      ["tableHeader", "tableHeader", "tableHeader", "tableHeader"],
      ...Array(3).fill(["tableCell", "tableCell", "tableCell", "tableCell"]),
    ]);
  });

  test("a selection that leaves the table shows no menu and Shift+F10 does nothing; a cell selection gets it", async () => {
    const editor = await renderEditor(`${GRID}\n\nAfter`);
    await caretIn(editor, "B2");
    const after = editor.state.doc.content.size - 3;
    for (const [anchor, head] of [[cellWith(editor, "B2"), after], [after, cellWith(editor, "B2")]]) {
      act(() => void editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, anchor, head))));
      fireEvent.keyDown(editor.view.dom, { key: "F10", shiftKey: true });
      expect(screen.queryByRole("button", { name: "Row options" })).toBeNull();
      expect(screen.queryByRole("menu")).toBeNull();
      // A table there would land inside B2, and Markdown cells can't hold one.
      expect((screen.getByRole("button", { name: "Insert table" }) as HTMLButtonElement).disabled).toBe(true);
    }

    // A selection of cells is the menu's too: deleting rows takes every selected row.
    act(() => void editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, cellWith(editor, "B2") - 2, cellWith(editor, "C3") - 2))));
    await pick(editor, "Delete row");
    expect(markdownRows(editor)).toEqual(["| A1 | B1 | C1 | D1 |", "| - | - | - | - |", "| A4 | B4 | C4 | D4 |", "After"]);
  });

  test("closing the menu by focusing elsewhere leaves focus there", async () => {
    const editor = await renderEditor(GRID);
    render(<input aria-label="Elsewhere" />);
    await caretIn(editor, "B2");
    fireEvent.keyDown(editor.view.dom, { key: "F10", shiftKey: true });
    await screen.findByRole("menu");

    const input = screen.getByRole("textbox", { name: "Elsewhere" });
    act(() => input.focus());
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(input);

    // Dismissed by focusing the editor itself, the next keyboard open still hands focus back on Escape.
    await caretIn(editor, "B2");
    fireEvent.keyDown(editor.view.dom, { key: "F10", shiftKey: true });
    await screen.findByRole("menu");
    await caretIn(editor, "B2");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    fireEvent.keyDown(editor.view.dom, { key: "F10", shiftKey: true });
    fireEvent.keyDown(await screen.findByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
  });

  test("the outline and both buttons follow the caret to another cell, and their menus act on that cell", async () => {
    const editor = await renderEditor(GRID);
    // jsdom has no layout: each cell gets a box by its label, column A at x 0–100, row 1 at y 0–30; the table sits at 0, 0.
    for (const cell of editor.view.dom.querySelectorAll<HTMLElement>("th, td")) {
      const [column, row] = [cell.textContent!.charCodeAt(0) - 65, Number(cell.textContent!.slice(1)) - 1];
      cell.getBoundingClientRect = () => new DOMRect(column * 100, row * 30, 100, 30);
    }
    const outline = () => screen.getByRole("button", { name: "Row options" }).closest<HTMLElement>("[data-table-cell-outline]")!.style;
    const box = () => [outline().transform, outline().width, outline().height, outline().getPropertyValue("--table-top"), outline().getPropertyValue("--table-left")];
    await caretIn(editor, "A1");
    await waitFor(() => expect(box()).toEqual(["translate(0px, 0px)", "100px", "30px", "0px", "0px"]));

    await caretIn(editor, "C3");
    await waitFor(() => expect(box().join(" ")).toEqual(["translate(200px, 60px)", "100px", "30px", "-60px", "-200px"].join(" ")));
    fireEvent.keyDown(screen.getByRole("button", { name: "Column options" }), { key: "Enter" });
    const columnMenu = await screen.findByRole("menu", { name: "Column options" });
    expect([...columnMenu.querySelectorAll("[role=menuitem]")].map((item) => item.textContent)).toEqual([
      "Add column left",
      "Add column right",
      "Delete column",
      "Delete table",
    ]);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete column" }));
    expect(markdownRows(editor)[0]).toBe("| A1 | B1 | D1 |");

    await caretIn(editor, "D3");
    fireEvent.keyDown(screen.getByRole("button", { name: "Row options" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete row" }));
    expect(markdownRows(editor).map((row) => row.split(" ")[1])).toEqual(["A1", "-", "A2", "A4"]);
  });

  test("an open menu closes when its table is deleted by someone else", async () => {
    const editor = await renderEditor(`${GRID}\n\n| x |\n| --- |\n| y |`);
    await caretIn(editor, "B2");
    fireEvent.keyDown(editor.view.dom, { key: "F10", shiftKey: true });
    await screen.findByRole("menu");

    // The caret maps into the next table; the menu must not now act on that one.
    act(() => void editor.view.dispatch(editor.state.tr.delete(0, editor.state.doc.firstChild!.nodeSize)));
    expect(editor.isActive("table")).toBe(true);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  test("the cell menu adds rows and columns, and removes a middle row and column; the Markdown follows", async () => {
    const editor = await renderEditor(GRID);
    await caretIn(editor, "B2");
    expect(await screen.findByRole("button", { name: "Row options" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Column options" })).toBeTruthy();

    await pick(editor, "Delete row");
    await caretIn(editor, "C3");
    await pick(editor, "Delete column");
    expect(markdownRows(editor)).toEqual(["| A1 | B1 | D1 |", "| - | - | - |", "| A3 | B3 | D3 |", "| A4 | B4 | D4 |"]);

    await caretIn(editor, "D3");
    await pick(editor, "Add row below");
    await pick(editor, "Add column left");
    expect(markdownRows(editor)).toEqual([
      "| A1 | B1 | | D1 |",
      "| - | - | - | - |",
      "| A3 | B3 | | D3 |",
      "| | | | |",
      "| A4 | B4 | | D4 |",
    ]);
  });

  test("the first row stays the header, with the column widths, when it is deleted or a row goes above it", async () => {
    const editor = await renderEditor("<!-- table-widths: 120 -->\n| H |\n| --- |\n| a |\n| b |");
    const headerTexts = () => [...editor.view.dom.querySelectorAll("th")].map((cell) => cell.textContent);
    await caretIn(editor, "H");

    await pick(editor, "Delete row");
    expect(markdownRows(editor)).toEqual(["<!- table-widths: 120 ->", "| a |", "| - |", "| b |"]);
    expect(headerTexts()).toEqual(["a"]);

    await caretIn(editor, "a");
    await pick(editor, "Add row above");
    expect(markdownRows(editor)).toEqual(["<!- table-widths: 120 ->", "| |", "| - |", "| a |", "| b |"]);
    expect(headerTexts()).toEqual([""]);
  });

  test("Delete table removes it and leaves the next table alone", async () => {
    const plainCell = (text: string) => ({ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
    // Pasted HTML can give a table no header row.
    const headerless = { type: "table", content: [{ type: "tableRow", content: [plainCell("x")] }, { type: "tableRow", content: [plainCell("y")] }] };
    const parsed = parseTaskDescriptionMarkdown(`Intro\n\n${GRID}`);
    const editor = await renderEditor({ ...parsed, content: [...parsed.content!, headerless] });
    const tables = () => editor.getJSON().content!.filter((node) => node.type === "table");
    const neighbor = () => tables().at(-1);
    const before = neighbor();
    await caretIn(editor, "A2");

    await pick(editor, "Delete table");
    expect(tables()).toHaveLength(1);
    expect(neighbor()).toEqual(before);

    // The caret landed in the next table; deleting that one too leaves no table and no menu button.
    await pick(editor, "Delete table");
    expect(tables()).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Row options" })).toBeNull();
  });

  test("Shift+F10 opens the row menu and again switches to the column menu; each disables its delete on a table's only row or column", async () => {
    const editor = await renderEditor("| H |\n| --- |");
    await caretIn(editor, "H");
    const item = async (name: string) => (await screen.findByRole("menuitem", { name })).hasAttribute("data-disabled");

    const rowMenu = await openMenu(editor, "row");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Add row above" })));
    expect([...rowMenu.querySelectorAll("[role=menuitem]")].map((node) => node.textContent)).toEqual([
      "Add row above",
      "Add row below",
      "Delete row",
      "Delete table",
    ]);
    expect(await item("Delete row")).toBe(true);
    expect(await item("Delete table")).toBe(false);

    fireEvent.keyDown(rowMenu, { key: "F10", shiftKey: true });
    await screen.findByRole("menu", { name: "Column options" });
    await waitFor(() => expect(screen.queryByRole("menu", { name: "Row options" })).toBeNull());
    expect(await item("Delete column")).toBe(true);
    // The closing row menu must not pull focus back to the editor and so close this one.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Add column left" }));

    fireEvent.keyDown(screen.getByRole("menu", { name: "Column options" }), { key: "F10", shiftKey: true });
    await screen.findByRole("menu", { name: "Row options" });
    // A row added while the menu is open, by a collaborator say, enables Delete row.
    act(() => void editor.commands.addRowAfter());
    await waitFor(async () => expect(await item("Delete row")).toBe(false));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
  });

  test("a read-only editor shows neither the insert button nor the menu", async () => {
    const editor = await renderEditor(GRID, true);
    act(() => void editor.commands.setTextSelection(cellWith(editor, "B2")));
    fireEvent.keyDown(editor.view.dom, { key: "F10", shiftKey: true });

    expect(screen.queryByRole("button", { name: "Insert table" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Row options" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Column options" })).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  // Not the menu tests above: these drive prosemirror-tables' resize plugin, which has no menu.
  describe("column resizing", () => {
    const colWidths = (editor: Editor) => [...editor.view.dom.querySelectorAll("col")].map((col) => col.style.width);
    const resizeState = (editor: Editor) => columnResizingPluginKey.getState(editor.state)!;
    /** Puts the resize handle on the right border of the cell reading `text`, as hovering it does. */
    const hover = (editor: Editor, text: string) =>
      act(() => void editor.view.dispatch(editor.state.tr.setMeta(columnResizingPluginKey, { setHandle: cellWith(editor, text) - 2 })));
    const startDrag = (editor: Editor, text: string) => {
      hover(editor, text);
      fireEvent.mouseDown(editor.view.dom, { button: 0, clientX: 100 });
      expect(resizeState(editor).dragging).toBeTruthy();
    };

    test("a column that loses its width, by undo or a column added before it, shows no width", async () => {
      const editor = await renderEditor("<!-- table-widths: 180 auto -->\n| A | B |\n| --- | --- |\n| a | b |");
      expect(colWidths(editor)).toEqual(["180px", ""]);

      await caretIn(editor, "B");
      act(() => void editor.commands.setCellAttribute("colwidth", [230]));
      expect(colWidths(editor)).toEqual(["180px", "230px"]);
      act(() => void editor.commands.undo());
      expect(colWidths(editor)).toEqual(["180px", ""]);

      await caretIn(editor, "A");
      act(() => void editor.commands.addColumnBefore());
      expect(colWidths(editor)).toEqual(["", "180px", ""]);
    });

    // Not the read-only test below: a transaction there ends the drag; here it must not touch it.
    test("a drag keeps showing its width through a transaction that leaves the table as it was", async () => {
      const editor = await renderEditor("| A | B |\n| --- | --- |\n| a | b |");
      startDrag(editor, "A");
      fireEvent.mouseMove(window, { clientX: 200, buttons: 1, which: 1 });
      expect(colWidths(editor)).toEqual(["100px", ""]);
      // Presence and remote carets dispatch transactions like this one mid-drag.
      act(() => void editor.view.dispatch(editor.state.tr.setMeta("presence", true)));
      expect(colWidths(editor)).toEqual(["100px", ""]);
      fireEvent.mouseUp(window, { clientX: 200 });
    });

    test("a drag whose table is deleted ends, and the next table resizes", async () => {
      const editor = await renderEditor(`${GRID}\n\ntext\n\n| N1 | N2 |\n| --- | --- |\n| n1 | n2 |`);
      startDrag(editor, "A1");
      act(() => void editor.commands.deleteRange({ from: 0, to: editor.state.doc.firstChild!.nodeSize }));
      expect(resizeState(editor)).toMatchObject({ activeHandle: -1, dragging: false });

      fireEvent.mouseUp(window, { clientX: 150 });
      startDrag(editor, "N1");
      fireEvent.mouseUp(window, { clientX: 150 });
      expect(markdownRows(editor)).toContain("<!- table-widths: 50 auto ->");
    });

    test("turning read-only drops the handle and ends a drag without resizing", async () => {
      const editor = await renderEditor("| A | B |\n| --- | --- |\n| a | b |");
      const setEditable = (editable: boolean) =>
        act(() => {
          editor.setEditable(editable, false);
          editor.view.dispatch(editor.state.tr);
        });
      hover(editor, "A");
      setEditable(false);
      expect(resizeState(editor).activeHandle).toBe(-1);
      expect(editor.view.dom.classList.contains("resize-cursor")).toBe(false);

      setEditable(true);
      startDrag(editor, "A");
      fireEvent.mouseMove(window, { clientX: 200, buttons: 1, which: 1 });
      setEditable(false);
      fireEvent.mouseUp(window, { clientX: 200 });
      expect(resizeState(editor)).toMatchObject({ activeHandle: -1, dragging: false });
      expect(markdownRows(editor)[0]).toBe("| A | B |");
      expect(colWidths(editor)).toEqual(["", ""]);
    });

    test("a widths comment with no table under it stays text with a DOM too", () => {
      expect(parseTaskDescriptionMarkdown("<!-- table-widths: 150 -->\n\ntext").content?.[0]).toEqual({
        type: "paragraph",
        content: [{ type: "text", text: "<!-- table-widths: 150 -->" }],
      });
    });
  });
});
