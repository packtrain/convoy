"use client";

import { findParentNodeClosestToPos, type CommandProps, type Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { CellSelection, selectedRect } from "@tiptap/pm/tables";
import { autoUpdate, offset, useFloating, type Middleware } from "@floating-ui/react";
import {
  BetweenHorizontalEnd,
  BetweenHorizontalStart,
  BetweenVerticalEnd,
  BetweenVerticalStart,
  ChevronDown,
  Table2,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { Button, type ButtonProps } from "@/components/tiptap-ui-primitive/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTiptapEditor } from "@/hooks/editor/use-tiptap-editor";
import { TABLE_MENU_SHORTCUT } from "@/lib/browser/hotkeys";


/** A table can't go in a table (a Markdown cell can't hold one) or in code: neither end of the selection may be inside one. */
function canInsertTable({ selection }: EditorState) {
  const blocks = (node: ProseMirrorNode) => node.type.name === "table" || !!node.type.spec.code;
  return !findParentNodeClosestToPos(selection.$from, blocks) && !findParentNodeClosestToPos(selection.$to, blocks);
}

/** Toolbar button: a 3×3 table with a header row at the caret. Hidden when read-only (docs/specs/task-description-editor.md#tables). */
export function InsertTableButton({ text, onClick, ...buttonProps }: ButtonProps & { text?: string }) {
  const { editor } = useTiptapEditor();
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      current?.isEditable ? { canInsert: canInsertTable(current.state) } : null,
  });
  if (!editor || !state) return null;
  return (
    <Button
      type="button"
      data-style="ghost"
      role="button"
      tabIndex={-1}
      aria-label="Insert table"
      tooltip={text ? undefined : "Table"}
      disabled={!state.canInsert}
      data-disabled={!state.canInsert}
      // Keep the editor's selection: the table goes at the caret.
      onPointerDown={(event) => event.preventDefault()}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented && canInsertTable(editor.state)) editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
      }}
      // A More menu item passes its menu props (role, ref) through here.
      {...buttonProps}
    >
      <Table2 className="tiptap-button-icon" />
      {text ? <span className="tiptap-button-text">{text}</span> : null}
    </Button>
  );
}

type TableCommand = "addRowBefore" | "addRowAfter" | "addColumnBefore" | "addColumnAfter" | "deleteRow" | "deleteColumn" | "deleteTable";

type TableAction = { command: TableCommand; label: string; Icon: LucideIcon } | "separator";
type Handle = "row" | "column";

const DELETE_TABLE: TableAction = { command: "deleteTable", label: "Delete table", Icon: Trash2 };
const HANDLE_ACTIONS: Record<Handle, TableAction[]> = {
  row: [
    { command: "addRowBefore", label: "Add row above", Icon: BetweenHorizontalStart },
    { command: "addRowAfter", label: "Add row below", Icon: BetweenHorizontalEnd },
    "separator",
    { command: "deleteRow", label: "Delete row", Icon: Trash2 },
    DELETE_TABLE,
  ],
  column: [
    { command: "addColumnBefore", label: "Add column left", Icon: BetweenVerticalStart },
    { command: "addColumnAfter", label: "Add column right", Icon: BetweenVerticalEnd },
    "separator",
    { command: "deleteColumn", label: "Delete column", Icon: Trash2 },
    DELETE_TABLE,
  ],
};
const OTHER_HANDLE: Record<Handle, Handle> = { row: "column", column: "row" };

/** GFM's only header row is the first: the table at `tablePos` gets header cells in its first row and plain cells in the rest. */
const keepFirstRowHeader =
  (tablePos: number) =>
  ({ tr }: CommandProps): boolean => {
    // A deleted table maps onto whatever followed it.
    const { pos, deleted } = tr.mapping.mapResult(tablePos, 1);
    const table = deleted ? null : tr.doc.nodeAt(pos);
    if (table?.type.name !== "table") return true;
    const { tableHeader, tableCell } = tr.doc.type.schema.nodes;
    table.forEach((row, rowOffset, rowIndex) => {
      const type = rowIndex === 0 ? tableHeader : tableCell;
      row.forEach((cell, cellOffset) => {
        if (cell.type !== type) tr.setNodeMarkup(pos + 1 + rowOffset + 1 + cellOffset, type, cell.attrs);
      });
    });
    return true;
  };

const isCell = (node: ProseMirrorNode) => node.type.spec.tableRole === "cell" || node.type.spec.tableRole === "header_cell";

/** What the menu acts on: the caret's cell, or a cell selection. Null for a range reaching outside one cell. */
function menuTarget(editor: Editor) {
  const { state } = editor;
  const { selection } = state;
  let cellPos: number;
  if (selection instanceof CellSelection) cellPos = selection.$headCell.pos;
  else {
    const from = findParentNodeClosestToPos(selection.$from, isCell);
    if (!from || from.pos !== findParentNodeClosestToPos(selection.$to, isCell)?.pos) return null;
    cellPos = from.pos;
  }
  // prosemirror-tables refuses removing the last row or column only on dispatch, so can() would say yes.
  const rect = selectedRect(state);
  return {
    // Read each time: a live edit can replace the cell's DOM at the same position.
    cell: editor.view.nodeDOM(cellPos) as HTMLElement | null,
    tablePos: rect.tableStart - 1,
    lastRow: rect.top === 0 && rect.bottom === rect.map.height,
    lastColumn: rect.left === 0 && rect.right === rect.map.width,
  };
}
type MenuTarget = NonNullable<ReturnType<typeof menuTarget>>;
const sameTarget = (a: MenuTarget | null, b: MenuTarget | null) =>
  a === b || (!!a && !!b && (Object.keys(a) as Array<keyof MenuTarget>).every((key) => a[key] === b[key]));

/** A blue outline on the caret's cell, with row and column menu buttons on the table's edges, while the editor is focused; Shift+F10 opens the row menu. */
export function TableMenu({ editor }: { editor: Editor }) {
  const target = useEditorState({
    editor,
    selector: ({ editor: current }) => (current.isEditable ? menuTarget(current) : null),
    equalityFn: sameTarget,
  });
  const [open, setOpen] = useState<Handle | null>(null);
  const [focused, setFocused] = useState(() => editor.isFocused);
  // The table the open menu acts on, mapped through every edit; the menu closes when it goes or the caret leaves it.
  const openTablePos = useRef<number | null>(null);
  useEffect(() => {
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "F10" || !event.shiftKey || !editor.isEditable || !menuTarget(editor)) return;
      event.preventDefault();
      setOpen("row");
    };
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (openTablePos.current === null) return;
      const { pos, deleted } = transaction.mapping.mapResult(openTablePos.current, 1);
      openTablePos.current = deleted ? null : pos;
      if (openTablePos.current === null || menuTarget(editor)?.tablePos !== pos) setOpen(null);
    };
    const dom = editor.view.dom;
    editor.on("focus", onFocus).on("blur", onBlur).on("transaction", onTransaction);
    dom.addEventListener("keydown", onKeyDown);
    return () => {
      editor.off("focus", onFocus).off("blur", onBlur).off("transaction", onTransaction);
      dom.removeEventListener("keydown", onKeyDown);
    };
  }, [editor]);
  const isOpen = open !== null;
  useLayoutEffect(() => {
    openTablePos.current = isOpen ? (menuTarget(editor)?.tablePos ?? null) : null;
  }, [editor, isOpen]);
  // The caret left the table (Delete table, a click outside) or edit access went away: the menu closes.
  if (!target && open) setOpen(null);
  if (!target?.cell || !(focused || open)) return null;
  return <CellControls editor={editor} target={{ ...target, cell: target.cell }} open={open} onOpenChange={setOpen} />;
}

/** Sizes the floating box to the cell and gives the table's top-left corner relative to it, for the buttons. */
const cellBox: Middleware = {
  name: "cellBox",
  // Not a closure over the cell: floating-ui compares middleware by source, so it would keep the first one.
  fn({ rects, elements }) {
    const cell = elements.reference as HTMLElement;
    const box = cell.getBoundingClientRect();
    const table = cell.closest("table")?.getBoundingClientRect() ?? box;
    const { style } = elements.floating;
    style.width = `${rects.reference.width}px`;
    style.height = `${rects.reference.height}px`;
    style.setProperty("--table-top", `${table.top - box.top}px`);
    style.setProperty("--table-left", `${table.left - box.left}px`);
    return {};
  },
};

type ControlsProps = {
  editor: Editor;
  target: MenuTarget & { cell: HTMLElement };
  open: Handle | null;
  onOpenChange: (update: (open: Handle | null) => Handle | null) => void;
};

function CellControls({ target, ...props }: ControlsProps) {
  const { cell } = target;
  // Laid over the cell: its top-left corner on the cell's, then sized to it.
  const {
    refs: { setFloating, setReference },
    floatingStyles,
  } = useFloating({
    placement: "bottom-start",
    middleware: [offset(({ rects }) => -rects.reference.height), cellBox],
    whileElementsMounted: autoUpdate,
  });
  // Not `elements.reference`: floating-ui keeps the first element passed there, so the controls would stay on the first cell.
  useLayoutEffect(() => setReference(cell), [cell, setReference]);
  return (
    <div
      ref={setFloating}
      style={floatingStyles}
      data-table-cell-outline=""
      className="pointer-events-none z-10 rounded-[3px] border-2 border-[var(--tt-brand-color-500)]"
      // The editor's padding handler would move the caret to the end on this mousedown.
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="pointer-events-auto absolute top-[var(--table-top)] left-1/2 -translate-x-1/2 -translate-y-1/2">
        <HandleMenu {...props} target={target} handle="column" />
      </div>
      <div className="pointer-events-auto absolute top-1/2 left-[var(--table-left)] -translate-x-1/2 -translate-y-1/2">
        <HandleMenu {...props} target={target} handle="row" />
      </div>
    </div>
  );
}

const HANDLE_LABEL: Record<Handle, string> = { row: "Row options", column: "Column options" };

function HandleMenu({ editor, target, open, onOpenChange, handle }: ControlsProps & { handle: Handle }) {
  // A close by focus or a click elsewhere leaves focus there.
  const dismissedOutside = useRef(false);
  // Shift+F10 handed over to the other menu, which takes focus.
  const switched = useRef(false);
  const label = HANDLE_LABEL[handle];
  return (
    <DropdownMenu
      open={open === handle}
      // Clicking the other button opens its menu before this one hears the outside click.
      onOpenChange={(next) => onOpenChange((current) => (next ? handle : current === handle ? null : current))}
      modal={false}
    >
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-keyshortcuts={handle === "row" ? TABLE_MENU_SHORTCUT : undefined}
          title={handle === "row" ? `${label} (${TABLE_MENU_SHORTCUT})` : label}
          data-table-menu-trigger=""
          className="flex size-4.5 cursor-pointer items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow-xs hover:text-foreground"
        >
          <ChevronDown className="size-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-max"
        onInteractOutside={() => (dismissedOutside.current = true)}
        onKeyDown={(event) => {
          if (event.key !== "F10" || !event.shiftKey) return;
          event.preventDefault();
          switched.current = true;
          onOpenChange(() => OTHER_HANDLE[handle]);
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // Read once: a keyboard open doesn't pass through Radix, so nothing else resets it.
          const outside = dismissedOutside.current || switched.current;
          dismissedOutside.current = switched.current = false;
          if (!outside && !editor.isDestroyed) editor.commands.focus();
        }}
      >
        {HANDLE_ACTIONS[handle].map((action, index) =>
          action === "separator" ? (
            <DropdownMenuSeparator key={index} />
          ) : (
            <DropdownMenuItem
              key={action.command}
              disabled={(action.command === "deleteRow" && target.lastRow) || (action.command === "deleteColumn" && target.lastColumn)}
              // The menu's close hands focus back to the editor.
              onSelect={() => editor.chain()[action.command]().command(keepFirstRowHeader(target.tablePos)).run()}
            >
              <action.Icon className="size-4" />
              {action.label}
            </DropdownMenuItem>
          )
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
