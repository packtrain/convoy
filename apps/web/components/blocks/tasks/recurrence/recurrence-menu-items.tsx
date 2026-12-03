"use client";

import type { ComponentType, ReactNode } from "react";
import { CirclePlay, Pause, Play, Repeat } from "lucide-react";
import type { Task } from "@/lib/tasks/types";
import { isRunnable } from "./recurrence-next";
import { useRecurrenceMutations } from "./use-recurrence-mutations";

type MenuItem = ComponentType<{ onClick?: () => void; children: ReactNode }>;

/** Run now, Pause or Resume, and Remove repeat, for a Recurring task's action menu. Renders nothing for a plain task. */
export function RecurrenceMenuItems({ task, Item }: { task: Pick<Task, "_id" | "recurrence" | "status" | "isArchived">; Item: MenuItem }) {
  const { setPaused, remove, runNow } = useRecurrenceMutations(task._id);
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
      <Item onClick={() => void remove()}>
        <Repeat className="mr-2 h-4 w-4" />
        Remove repeat
      </Item>
    </>
  );
}
