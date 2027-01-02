"use client";

import { useEffect, useEffectEvent, useRef, useState, type MouseEvent, type DragEvent } from "react";
import { createPortal } from "react-dom";
import { useMutation } from "convex/react";
import { FolderInput, SquareCheck, SquareX, Trash2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { ArtifactBatchItem } from "@/convex/artifacts/lib/validators";
import { ARTIFACT_BATCH_MAX } from "@/convex/lib/constants";
import { SelectionToolbar } from "@/components/custom/selection-toolbar";
import { TooltipExt } from "@/components/custom/tooltip-ext";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { countItems, failureReasons } from "@/lib/artifacts/naming";
import { isEditableHotkeyTarget, isOverlayHotkeyTarget } from "@/lib/browser/hotkeys";
import { showConvexErrorToast } from "@/lib/errors";
import { useTaskSelection } from "@/lib/tasks/hooks/table/use-task-selection";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

// Selecting several files and folders on the Artifacts page (docs/specs/project-artifacts.md#selecting-several).

type Modifiers = Pick<MouseEvent, "metaKey" | "ctrlKey" | "shiftKey">;

/** An item's part in the selection; null for viewers, who can't select. */
export interface ItemSelect {
  isSelected: boolean;
  /** Something is selected, so every item shows its checkbox. */
  isSelecting: boolean;
  /** As on the task table: Cmd or Ctrl toggles, Shift selects the range from the first one. */
  select: (event: Modifiers) => void;
}

const TOGGLE: Modifiers = { metaKey: true, ctrlKey: false, shiftKey: false };
const STEPS: Partial<Record<string, -1 | 1>> = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 };
const focusItem = (id: string | undefined) => document.querySelector<HTMLElement>(`[data-item-id="${id}"] a`)?.focus();

/**
 * The page's selection and its keys: Escape clears, Cmd/Ctrl+Backspace deletes, Shift+arrow extends from the focused item.
 * `itemIds` is the page's order. An ID that is gone from it once `isLoading` ends leaves the selection, and another `scope` starts
 * with nothing selected.
 */
export function useArtifactSelection({ itemIds, isLoading, scope, enabled, onDelete }: { itemIds: string[]; isLoading: boolean; scope: string; enabled: boolean; onDelete: () => void }) {
  const { selectedIds, lastSelectedId, handleSelectRow, setSelectedIds, clearSelection } = useTaskSelection({ taskIds: itemIds });
  const [shownScope, setShownScope] = useState(scope);
  if (shownScope !== scope) {
    setShownScope(scope);
    clearSelection();
  }
  const isSelecting = enabled && selectedIds.size > 0;

  /** Clears, and gives focus back to the list when the toolbar's button that had it leaves. */
  const clear = () => {
    const last = lastSelectedId;
    clearSelection();
    setTimeout(() => {
      if (document.activeElement === document.body && last) focusItem(last);
    });
  };

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    // An open tooltip closes on Escape and marks it handled; the selection still clears.
    if ((event.defaultPrevented && event.key !== "Escape") || event.altKey || isEditableHotkeyTarget(event.target) || isOverlayHotkeyTarget(event.target)) return;
    const isMod = event.metaKey || event.ctrlKey;
    if (event.key === "Escape" && isSelecting) clear();
    else if (event.key === "Backspace" && isMod && isSelecting) onDelete();
    else if (event.shiftKey && !isMod && STEPS[event.key]) {
      const focused = event.target instanceof Element ? event.target.closest("a, [role=checkbox]")?.closest<HTMLElement>("[data-item-id]")?.dataset.itemId : undefined;
      // On the toolbar, an item's buttons or another control the keys are not the list's.
      if (!focused && document.activeElement !== document.body) return;
      const from = focused ?? lastSelectedId;
      const index = from ? itemIds.indexOf(from) : -1;
      const next = itemIds[index + STEPS[event.key]!];
      if (index === -1 || next === undefined) return;
      const anchor = lastSelectedId ?? itemIds[index];
      const [start, end] = [itemIds.indexOf(anchor), itemIds.indexOf(next)].sort((a, b) => a - b);
      // The anchor first: the range grows and shrinks from it.
      setSelectedIds(new Set([anchor, ...itemIds.slice(start, end + 1)]));
      focusItem(next);
    } else return;
    event.preventDefault();
  });
  useEffect(() => {
    if (!enabled) return;
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);

  // A move or delete answers later, so it reads the selection of that moment.
  const current = useRef(selectedIds);
  useEffect(() => {
    current.current = selectedIds;
  });
  // `useTaskSelection` hides an ID that left and would bring it back with the item, so what left is dropped here.
  // All IDs selected since the last answer count: the old items can still be picked while the next ones load.
  const settled = useRef(selectedIds);
  useEffect(() => {
    if (isLoading) {
      settled.current = new Set([...settled.current, ...selectedIds]);
      return;
    }
    if ([...settled.current].some((id) => !itemIds.includes(id))) setSelectedIds(new Set(selectedIds));
    settled.current = selectedIds;
  });
  return {
    isSelecting,
    isSelected: (id: string) => enabled && selectedIds.has(id),
    clear,
    deselect: (ids: string[]) => setSelectedIds(new Set([...current.current].filter((id) => !ids.includes(id)))),
    forItem: (id: string): ItemSelect | null =>
      enabled ? { isSelected: selectedIds.has(id), isSelecting, select: (event) => handleSelectRow(event, id) } : null,
  };
}

/** Selecting from the item's link: a modifier click anywhere, and a tap on touch while something is selected. A plain click still opens it. */
export function selectLinkProps(select: ItemSelect | null) {
  if (!select) return {};
  return {
    // A Shift-click would select the text between two items.
    onMouseDown: (event: MouseEvent) => event.shiftKey && event.preventDefault(),
    onClick: (event: MouseEvent) => {
      const isModified = event.metaKey || event.ctrlKey || event.shiftKey;
      if (!isModified && !(select.isSelecting && window.matchMedia("(hover: none)").matches)) return;
      event.preventDefault();
      select.select(isModified ? event : TOGGLE);
    },
  };
}

// The checkbox takes the icon's place on hover and focus, and everywhere while something is selected. Touch has no hover, so there it waits for a selection.
/** For the icon the checkbox covers. */
export const iconUnderCheckbox = (select: ItemSelect | null) =>
  select && (select.isSelecting ? "opacity-0" : "group-hover:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-0");

export function ItemCheckbox({ select, label, className }: { select: ItemSelect | null; label: string; className: string }) {
  if (!select) return null;
  return (
    <Checkbox
      checked={select.isSelected}
      aria-label={`Select ${label}`}
      onClick={(event) => select.select(event.shiftKey ? event : TOGGLE)}
      className={cn("absolute bg-background", !select.isSelecting && "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:hidden", className)}
    />
  );
}

/** The selected look of a row and of a card: the row's is the task table's. */
export const SELECTED_ITEM = {
  list: "bg-accent hover:bg-accent after:absolute after:inset-y-0 after:left-0 after:w-0.5 after:bg-info",
  grid: "bg-accent/40 hover:bg-accent/40 border-info",
} as const;

/** In the item's menu: how touch starts a selection. */
export function SelectMenuItem({ select }: { select: ItemSelect | null }) {
  if (!select) return null;
  const Icon = select.isSelected ? SquareX : SquareCheck;
  return (
    <DropdownMenuItem onSelect={() => select.select(TOGGLE)}>
      <Icon /> {select.isSelected ? "Deselect" : "Select"}
    </DropdownMenuItem>
  );
}

/** A drag of several shows their number instead of the one under the pointer. */
export function setSelectionDragImage(event: DragEvent, count: number) {
  const badge = document.createElement("div");
  badge.textContent = `${count} items`;
  badge.className = "fixed -top-[1000px] bg-background border border-border shadow-lg rounded px-3 py-2 text-sm";
  document.body.append(badge);
  event.dataTransfer.setDragImage(badge, 0, 0);
  // The browser has copied it by then.
  setTimeout(() => badge.remove());
}

/** A portal, so a focused item counts as left only when it does, not when focus goes to the toolbar. */
export function ArtifactSelectionToolbar({ count, onMove, onDelete, onClear }: { count: number; onMove: () => void; onDelete: () => void; onClear: () => void }) {
  const isTooMany = count > ARTIFACT_BATCH_MAX;
  const limit = `Up to ${ARTIFACT_BATCH_MAX} at a time`;
  return createPortal(
    <SelectionToolbar label={`${count} selected`} onClear={onClear} className="max-md:bottom-[calc(var(--mobile-nav-clearance)+0.5rem)]">
      <TooltipExt content={isTooMany ? limit : "Move selected"}>
        <span>
          <Button variant="ghost" size="sm" className="h-8 gap-1.5 px-2 text-muted-foreground hover:bg-muted rounded-full" disabled={isTooMany} onClick={onMove}>
            <FolderInput className="size-4" /> Move to…
          </Button>
        </span>
      </TooltipExt>
      <TooltipExt content={isTooMany ? limit : "Delete selected"}>
        <span>
          <Button variant="ghost" size="sm" className="h-8 w-8 p-0 hover:bg-destructive/10 rounded-full" disabled={isTooMany} onClick={onDelete} aria-label="Delete selected">
            <Trash2 className="size-4 text-destructive" />
          </Button>
        </span>
      </TooltipExt>
    </SelectionToolbar>,
    document.body
  );
}

/** One confirm for the whole selection. It waits for the answer; what couldn't go stays selected, and the toast says why. */
export function DeleteSelectionDialog({ items, onDeleted, onClose }: { items: ArtifactBatchItem[]; onDeleted: (ids: string[]) => void; onClose: () => void }) {
  const remove = useMutation(api.artifacts.batch.remove);
  const [isDeleting, setIsDeleting] = useState(false);
  const hasFiles = items.some((item) => item.kind === "artifact");
  const hasFolders = items.some((item) => item.kind === "folder");
  const confirm = async () => {
    setIsDeleting(true);
    try {
      const { removed, failed } = await remove({ items });
      onDeleted(removed.map((item) => item.id));
      if (failed.length === 0) toast.success(`${countItems(removed)} deleted`);
      else if (removed.length === 0) toast.error("Nothing deleted", { description: failureReasons(failed) });
      else toast.warning(`${removed.length} of ${items.length} deleted`, { description: failureReasons(failed) });
    } catch (error) {
      showConvexErrorToast(error, "Could not delete the selection");
    }
    onClose();
  };
  return (
    <AlertDialog open onOpenChange={(open) => !open && !isDeleting && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {countItems(items)}?</AlertDialogTitle>
          <AlertDialogDescription>
            {[
              hasFiles && "Files are permanently deleted with their version history and comments.",
              hasFolders && "Only empty folders are deleted; the others stay.",
              "This can't be undone.",
            ]
              .filter(Boolean)
              .join(" ")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isDeleting}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={isDeleting}
            onClick={(event) => {
              event.preventDefault();
              void confirm();
            }}
          >
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
