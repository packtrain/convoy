import { format, isThisYear, isToday, isTomorrow } from "date-fns";
import { Pause } from "lucide-react";
import type { LastRunReturn, RecurrenceSkipReason } from "@/convex/lib/contracts/recurrences";
import type { RecurrenceReturn } from "@/convex/tasks/recurrences/lib/validators";
import { actingUserGoneMessage } from "@/lib/tasks/recurrence/errors";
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

type SkippedRun = Extract<LastRunReturn, { outcome: "skipped" }>;

type ActingUser = RecurrenceReturn["actingUser"];

// Mirrored by `formatLastRun` in apps/cli/src/commands/tasks/formatters.ts.
const SKIP_TEXT: Record<RecurrenceSkipReason, (lastRun: SkippedRun, actingUser: ActingUser) => string> = {
  late: () => "Skipped, spawner was late",
  previous_open: (lastRun) => `Skipped, ${lastRun.occurrenceRefId ?? "the last occurrence"} is still open`,
  // After a takeover the current Acting user is someone else, so the stored skip names nobody.
  unavailable: (lastRun, actingUser) =>
    lastRun.missing === "cli_profile"
      ? "Skipped, the CLI profile is gone"
      : actingUser.isMember
        ? "Skipped, the Acting user had left"
        : `Skipped, ${actingUserGoneMessage(actingUser.name)}`,
};

/** "alice-macbook · ~/code/convoy, as Alice": where the Recurrence starts its threads. */
export function formatRunsOn(thread: NonNullable<RecurrenceReturn["thread"]>, actingUser: ActingUser): string {
  return `${thread.profileName ?? "A deleted CLI profile"} · ${thread.path ?? "a removed path"}, as ${actingUser.name}`;
}

/** "Created OS-12" or "Skipped, OS-12 is still open", then the slot (docs/specs/recurring-tasks.md#skipped-slots). */
export function LastRunValue({ recurrence }: { recurrence: Pick<RecurrenceReturn, "lastRun" | "actingUser" | "skippedSinceSpawn"> }) {
  const { lastRun, skippedSinceSpawn } = recurrence;
  if (!lastRun) return <span className="text-sm text-muted-foreground">None</span>;
  const text =
    lastRun.outcome === "created"
      ? `Created ${lastRun.occurrenceRefId ?? "an occurrence"}`
      : SKIP_TEXT[lastRun.reason](lastRun, recurrence.actingUser);
  const skipped = skippedSinceSpawn > 0 ? `${skippedSinceSpawn} ${skippedSinceSpawn === 1 ? "slot" : "slots"} skipped since the last occurrence` : undefined;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-sm" title={skipped}>
      <span className="truncate">{text}</span>
      <span className="shrink-0 text-muted-foreground">{formatSlot(lastRun.slotAt)}</span>
    </span>
  );
}
