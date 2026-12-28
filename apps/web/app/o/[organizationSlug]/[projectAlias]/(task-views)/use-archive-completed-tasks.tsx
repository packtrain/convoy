"use client";

import { useState } from "react";
import { useHotkey } from "@tanstack/react-hotkeys";
import { ArchiveCompletedDialog } from "@/components/blocks/tasks/archive-completed-dialog";
import { ARCHIVE_COMPLETED_TASKS_HOTKEY, isEditableHotkeyTarget } from "@/lib/browser/hotkeys";
import { isClosedStatus } from "@/lib/tasks/status-policy";
import type { Task } from "@/lib/tasks/types";

export function useArchiveCompletedTasks(
  tasks: readonly Task[],
  enabled: boolean,
  bulkArchiveWithUndo: (ids: string[]) => void
) {
  const [open, setOpen] = useState(false);
  const completed = tasks.filter((task) => !task.parentId && isClosedStatus(task.status));
  const canArchive = enabled && completed.length > 0;

  useHotkey(
    ARCHIVE_COMPLETED_TASKS_HOTKEY,
    (event) => {
      if (isEditableHotkeyTarget(event.target) || isEditableHotkeyTarget(document.activeElement)) return;
      event.preventDefault();
      setOpen(true);
    },
    { enabled: canArchive }
  );

  return {
    count: completed.length,
    openDialog: () => setOpen(true),
    dialog: (
      <ArchiveCompletedDialog
        open={open && canArchive}
        onOpenChange={setOpen}
        completedTaskCount={completed.length}
        onConfirm={() => {
          if (canArchive) bulkArchiveWithUndo(completed.map((task) => task._id));
        }}
      />
    ),
  };
}
