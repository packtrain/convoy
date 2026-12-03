import { format, isThisYear, isToday, isTomorrow } from "date-fns";
import { Pause } from "lucide-react";
import type { RecurrenceReturn } from "@/convex/tasks/recurrences/lib/validators";
import { isClosedStatus } from "@/lib/tasks/status-policy";
import type { Task } from "@/lib/tasks/types";

/** Run now works only on an open, unarchived Recurring task. */
export function isRunnable(task: Pick<Task, "status" | "isArchived">): boolean {
  return !task.isArchived && !isClosedStatus(task.status);
}

/** "Today, 09:00", "Tomorrow, 09:00", else "Mon, Dec 7, 09:00" with the year when it is not this one, in local time. */
export function formatSlot(slot: number): string {
  const day = isToday(slot) ? "Today" : isTomorrow(slot) ? "Tomorrow" : format(slot, isThisYear(slot) ? "EEE, MMM d" : "EEE, MMM d, yyyy");
  return `${day}, ${format(slot, "HH:mm")}`;
}

/** The Next value: the next slot, Paused, or Stopped while the task is closed or archived. */
export function NextValue({ recurrence }: { recurrence: Pick<RecurrenceReturn, "paused" | "nextFireAt"> }) {
  if (recurrence.paused) {
    return (
      <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <Pause className="size-3.5" aria-hidden="true" /> Paused
      </span>
    );
  }
  if (recurrence.nextFireAt === null) return <span className="text-sm text-muted-foreground">Stopped</span>;
  return <span className="truncate text-sm">{formatSlot(recurrence.nextFireAt)}</span>;
}
