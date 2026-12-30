"use client";

import type { ReactNode } from "react";
import {
  Archive,
  Eye,
  Pencil,
  RotateCcw,
  Star,
  Trash2,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { DefaultListSetting, SystemTaskListItem, TaskListItem } from "./task-list-types";
import { getTaskListPinAction } from "./task-list-pin-button";

export interface TaskListRowActions {
  onEdit: (list: TaskListItem) => void;
  onSetDefault: (list: TaskListItem | SystemTaskListItem, setting: DefaultListSetting) => void;
  // Pin actions are present only for users with the list:pin permission.
  onPin?: (list: TaskListItem | SystemTaskListItem) => void;
  onUnpin?: (list: TaskListItem | SystemTaskListItem) => void;
  onArchive: (list: TaskListItem) => void;
  onUnarchive: (list: TaskListItem) => void;
  onDelete: (list: TaskListItem) => void;
}

function stopAndRun(event: { stopPropagation: () => void }, handler: () => void) {
  event.stopPropagation();
  handler();
}

function stopDisabledAction(event: {
  preventDefault: () => void;
  stopPropagation: () => void;
}) {
  event.preventDefault();
  event.stopPropagation();
}

const DEFAULT_LIST_ARCHIVE_TITLE = "The default task list can't be archived.";
const DEFAULT_LIST_DELETE_TITLE = "The default task list can't be deleted.";

const DISABLED_ITEM_CLASS =
  "cursor-not-allowed data-[disabled]:pointer-events-auto";

/** One shortcut per default-list setting; a setting this List already holds shows disabled. */
function DefaultListItems({ list, actions }: { list: TaskListItem | SystemTaskListItem; actions: TaskListRowActions }) {
  const settings = [
    { setting: "task", Icon: Star, isHeld: list.isDefault, label: "Set as task default", heldLabel: "Default task list" },
    { setting: "view", Icon: Eye, isHeld: list.isDefaultView, label: "Set as view default", heldLabel: "Default view list" },
  ] as const;
  return settings.map(({ setting, Icon, isHeld, label, heldLabel }) => (
    <DropdownMenuItem
      key={setting}
      disabled={isHeld}
      className={isHeld ? DISABLED_ITEM_CLASS : undefined}
      onClick={(event) =>
        isHeld ? stopDisabledAction(event) : stopAndRun(event, () => actions.onSetDefault(list, setting))
      }
    >
      <Icon className="size-4" />
      {isHeld ? heldLabel : label}
    </DropdownMenuItem>
  ));
}

interface TaskListActionsMenuProps {
  list: TaskListItem | SystemTaskListItem;
  actions: TaskListRowActions;
  trigger: ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
}

// Canonical `...` actions menu for a task List row. Reused by List management
// rows (settings dialog, header picker) and sidebar pinned List items. Backlog
// has no List row to edit, archive, or delete, so it gets only the other items.
export function TaskListActionsMenu({
  list,
  actions,
  trigger,
  side,
  align = "end",
}: TaskListActionsMenuProps) {
  const persistedList = list.type === "list" ? list : null;
  const pinAction = getTaskListPinAction(list, actions);
  const PinIcon = pinAction?.Icon;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent side={side} align={align} className="min-w-46">
        {persistedList ? (
          <DropdownMenuItem
            onClick={(event) => stopAndRun(event, () => actions.onEdit(persistedList))}
          >
            <Pencil className="size-4" />
            Edit
          </DropdownMenuItem>
        ) : null}
        {persistedList?.isArchived ? null : (
          <DefaultListItems list={list} actions={actions} />
        )}
        {pinAction && PinIcon ? (
          <DropdownMenuItem
            onClick={(event) => stopAndRun(event, pinAction.run)}
          >
            <PinIcon className="size-4" />
            {pinAction.menuLabel}
          </DropdownMenuItem>
        ) : null}
        {persistedList ? (
          <RemoveListItems list={persistedList} actions={actions} />
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function RemoveListItems({ list, actions }: { list: TaskListItem; actions: TaskListRowActions }) {
  const isArchiveDisabled = list.isDefault && !list.isArchived;
  const isDeleteDisabled = list.isDefault;

  return (
    <>
      {list.isArchived ? (
        <DropdownMenuItem
          onClick={(event) =>
            stopAndRun(event, () => actions.onUnarchive(list))
          }
        >
          <RotateCcw className="size-4" />
          Unarchive
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem
          disabled={isArchiveDisabled}
          title={isArchiveDisabled ? DEFAULT_LIST_ARCHIVE_TITLE : undefined}
          className={isArchiveDisabled ? DISABLED_ITEM_CLASS : undefined}
          onClick={(event) => {
            if (isArchiveDisabled) {
              stopDisabledAction(event);
              return;
            }
            stopAndRun(event, () => actions.onArchive(list));
          }}
        >
          <Archive className="size-4" />
          Archive
        </DropdownMenuItem>
      )}
      <DropdownMenuItem
        variant="destructive"
        disabled={isDeleteDisabled}
        title={isDeleteDisabled ? DEFAULT_LIST_DELETE_TITLE : undefined}
        className={isDeleteDisabled ? DISABLED_ITEM_CLASS : undefined}
        onClick={(event) => {
          if (isDeleteDisabled) {
            stopDisabledAction(event);
            return;
          }
          stopAndRun(event, () => actions.onDelete(list));
        }}
      >
        <Trash2 className="size-4" />
        Delete
      </DropdownMenuItem>
    </>
  );
}
