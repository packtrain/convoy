"use client";

import type { ComponentType, ReactNode } from "react";
import { CirclePlay, Pause, Play, Repeat } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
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
import type { Task } from "@/lib/tasks/types";
import { isRunnable } from "./recurrence-next";
import { useRecurrenceMutations } from "./use-recurrence-mutations";

type MenuItem = ComponentType<{ onClick?: () => void; children: ReactNode }>;

/** Why Remove repeat asks first: it deletes the stored composer too. */
export const REMOVE_REPEAT_DESCRIPTION = "No more occurrences are created, and its prompt and thread settings are deleted. Existing occurrences stay.";

/**
 * Run now, Pause or Resume, and Remove repeat, for a Recurring task's action menu. Renders nothing for a plain task.
 * `onRemove` opens the host's `RemoveRepeatDialog`, since a menu unmounts its items on close; without it, Remove repeat is left out.
 */
export function RecurrenceMenuItems({
  task,
  Item,
  onRemove,
}: {
  task: Pick<Task, "_id" | "recurrence" | "status" | "isArchived">;
  Item: MenuItem;
  onRemove?: () => void;
}) {
  const { setPaused, runNow } = useRecurrenceMutations(task._id);
  if (!task.recurrence) return null;
  const { paused } = task.recurrence;
  const PauseIcon = paused ? Play : Pause;
  return (
    <>
      {isRunnable(task) ? (
        <Item onClick={() => void runNow()}>
          <CirclePlay className="mr-2 h-4 w-4" />
          Run now
        </Item>
      ) : null}
      <Item onClick={() => void setPaused(!paused)}>
        <PauseIcon className="mr-2 h-4 w-4" />
        {paused ? "Resume repeat" : "Pause repeat"}
      </Item>
      {onRemove ? (
        <Item onClick={onRemove}>
          <Repeat className="mr-2 h-4 w-4" />
          Remove repeat
        </Item>
      ) : null}
    </>
  );
}

/** The confirmation for the menu's Remove repeat. */
export function RemoveRepeatDialog({
  taskId,
  refId,
  open,
  onOpenChange,
}: {
  taskId: Id<"tasks">;
  refId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { remove } = useRecurrenceMutations(taskId);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove repeat from {refId}?</AlertDialogTitle>
          <AlertDialogDescription>{REMOVE_REPEAT_DESCRIPTION}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => void remove()}>
            Remove repeat
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
