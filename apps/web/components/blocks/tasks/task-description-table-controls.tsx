"use client";

import { findParentNodeClosestToPos, type CommandProps, type Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { CellSelection, selectedRect } from "@tiptap/pm/tables";
import { autoUpdate, offset, useFloating } from "@floating-ui/react";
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

const TABLE_ACTIONS: Array<{ command: TableCommand; label: string; Icon: LucideIcon } | "separator"> = [
  { command: "addRowBefore", label: "Add row above", Icon: BetweenHorizontalStart },
  { command: "addRowAfter", label: "Add row below", Icon: BetweenHorizontalEnd },
  { command: "addColumnBefore", label: "Add column left", Icon: BetweenVerticalStart },
  { command: "addColumnAfter", label: "Add column right", Icon: BetweenVerticalEnd },
  "separator",
  { command: "deleteRow", label: "Delete row", Icon: Trash2 },
  { command: "deleteColumn", label: "Delete column", Icon: Trash2 },
  { command: "deleteTable", label: "Delete table", Icon: Trash2 },
];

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

/** A menu button on the edge of the cell holding the caret, while the editor is focused; Shift+F10 opens it. */
export function TableMenu({ editor }: { editor: Editor }) {
  const target = useEditorState({
    editor,
    selector: ({ editor: current }) => (current.isEditable ? menuTarget(current) : null),
    equalityFn: sameTarget,
  });
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(() => editor.isFocused);
  // The table the open menu acts on, mapped through every edit; the menu closes when it goes or the caret leaves it.
  const openTablePos = useRef<number | null>(null);
  useEffect(() => {
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "F10" || !event.shiftKey || !editor.isEditable || !menuTarget(editor)) return;
      event.preventDefault();
      setOpen(true);
    };
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (openTablePos.current === null) return;
      const { pos, deleted } = transaction.mapping.mapResult(openTablePos.current, 1);
      openTablePos.current = deleted ? null : pos;
      if (openTablePos.current === null || menuTarget(editor)?.tablePos !== pos) setOpen(false);
    };
    const dom = editor.view.dom;
    editor.on("focus", onFocus).on("blur", onBlur).on("transaction", onTransaction);
    dom.addEventListener("keydown", onKeyDown);
    return () => {
      editor.off("focus", onFocus).off("blur", onBlur).off("transaction", onTransaction);
      dom.removeEventListener("keydown", onKeyDown);
    };
  }, [editor]);
  useLayoutEffect(() => {
    openTablePos.current = open ? (menuTarget(editor)?.tablePos ?? null) : null;
  }, [editor, open]);
  // The caret left the table (Delete table, a click outside) or edit access went away: the menu closes.
  if (!target && open) setOpen(false);
  if (!target?.cell || !(focused || open)) return null;
  return <CellMenu editor={editor} target={{ ...target, cell: target.cell }} open={open} onOpenChange={setOpen} />;
}

function CellMenu(props: { editor: Editor; target: MenuTarget & { cell: HTMLElement }; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { editor, target, open, onOpenChange } = props;
  const { cell } = target;
  // A close by focus or a click elsewhere leaves focus there.
  const dismissedOutside = useRef(false);
  // Centered on the cell's right border, within the cell padding on both sides.
  const {
    refs: { setFloating, setReference },
    floatingStyles,
  } = useFloating({
    placement: "right",
    middleware: [offset(({ rects }) => -rects.floating.width / 2)],
    whileElementsMounted: autoUpdate,
  });
  // Not `elements.reference`: floating-ui keeps the first element passed there, so the button would stay on the first cell.
  useLayoutEffect(() => setReference(cell), [cell, setReference]);
  return (
    // The editor's padding handler would move the caret to the end on this mousedown.
    <div ref={setFloating} style={floatingStyles} className="z-10" onMouseDown={(event) => event.stopPropagation()}>
      <DropdownMenu open={open} onOpenChange={onOpenChange} modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="Table options"
            aria-keyshortcuts={TABLE_MENU_SHORTCUT}
            title={`Table options (${TABLE_MENU_SHORTCUT})`}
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
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            // Read once: a keyboard open doesn't pass through Radix, so nothing else resets it.
            const outside = dismissedOutside.current;
            dismissedOutside.current = false;
            if (!outside && !editor.isDestroyed) editor.commands.focus();
          }}
        >
          {TABLE_ACTIONS.map((action, index) =>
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
    </div>
  );
}
