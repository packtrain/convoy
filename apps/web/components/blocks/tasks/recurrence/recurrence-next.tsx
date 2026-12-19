import { useState } from "react";
import { format, isThisYear, isToday, isTomorrow } from "date-fns";
import { Pause } from "lucide-react";
import { AppLink, appRoute, useRouteParams } from "@/lib/navigation";
import type { LastRunReturn, RecurrenceMissing, RecurrenceSkipReason } from "@/convex/lib/contracts/recurrences";
import type { RecurrenceReturn } from "@/convex/tasks/recurrences/lib/validators";
import { actingUserGoneMessage } from "@/lib/tasks/recurrence/errors";
import { isClosedStatus } from "@/lib/tasks/status-policy";
import type { Task } from "@/lib/tasks/types";

/** Run now works only on an open, unarchived Recurring task. */
export function isRunnable(task: Pick<Task, "status" | "isArchived">): boolean {
  return !task.isArchived && !isClosedStatus(task.status);
}

const wallClock = (slot: number, timeZone?: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone, dateStyle: "short", timeStyle: "short" }).format(slot);

/** The viewer's zone, "PST", when the rule's zone shows another wall time at this slot; else null. */
export function localZoneLabel(slot: number, ruleTimezone: string): string | null {
  if (wallClock(slot) === wallClock(slot, ruleTimezone)) return null;
  return new Intl.DateTimeFormat(undefined, { timeZoneName: "short" }).formatToParts(slot).find((part) => part.type === "timeZoneName")?.value ?? null;
}

/**
 * "Today, 09:00", "Tomorrow, 09:00", else "Mon, Dec 7, 09:00" with the year when it is not this one, in local time.
 * With the rule's zone, the viewer's zone follows when the two differ: "Today, 00:00 PST".
 */
export function formatSlot(slot: number, ruleTimezone?: string): string {
  const day = isToday(slot) ? "Today" : isTomorrow(slot) ? "Tomorrow" : format(slot, isThisYear(slot) ? "EEE, MMM d" : "EEE, MMM d, yyyy");
  const zone = ruleTimezone ? localZoneLabel(slot, ruleTimezone) : null;
  return `${day}, ${format(slot, "HH:mm")}${zone ? ` ${zone}` : ""}`;
}

/** The Next value: the next slot, Paused, or Stopped while the task is closed or archived. */
export function NextValue({ recurrence }: { recurrence: Pick<RecurrenceReturn, "paused" | "pauseReason" | "nextFireAt" | "timezone"> }) {
  if (recurrence.paused) {
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
        <Pause className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">{recurrence.pauseReason === "inactive" ? "Paused after 60 days without a visit" : "Paused"}</span>
      </span>
    );
  }
  if (recurrence.nextFireAt === null) return <span className="text-sm text-muted-foreground">Stopped</span>;
  return <span className="truncate text-sm">{formatSlot(recurrence.nextFireAt, recurrence.timezone)}</span>;
}

type SkippedRun = Extract<LastRunReturn, { outcome: "skipped" }>;

type ActingUser = RecurrenceReturn["actingUser"];

// After a takeover the current Acting user is someone else, so the stored skip names nobody.
const MISSING_TEXT: Record<RecurrenceMissing, (actingUser: ActingUser) => string> = {
  acting_user: (actingUser) => (actingUser.isMember ? "Skipped, the Acting user had left" : `Skipped, ${actingUserGoneMessage(actingUser.name)}`),
  cli_profile: () => "Skipped, the CLI profile is gone",
  agent: () => "Skipped, the agent is gone",
  worktree: () => "Skipped, the path can no longer hold a worktree",
  workflow: () => "Skipped, the workflow is gone",
  workflow_invalid: () => "Skipped, the workflow cannot run",
};

// Mirrored by `formatLastRun` in apps/cli/src/commands/tasks/formatters.ts.
const SKIP_TEXT: Record<RecurrenceSkipReason, (lastRun: SkippedRun, actingUser: ActingUser) => string> = {
  late: () => "Skipped, spawner was late",
  previous_open: (lastRun) => `Skipped, ${lastRun.occurrenceRefId ?? "the last occurrence"} is still open`,
  // Skips stored before slice 7 name nothing, and meant the Acting user.
  unavailable: (lastRun, actingUser) => MISSING_TEXT[lastRun.missing ?? "acting_user"](actingUser),
};

/** "alice-macbook · ~/code/convoy · new worktree · workflow Release, as Alice": where the Recurrence starts its threads. */
export function formatRunsOn(thread: NonNullable<RecurrenceReturn["thread"]>, actingUser: ActingUser): string {
  const worktree = thread.workspace === "worktree" ? " · new worktree" : "";
  const workflow = thread.workflow ? ` · workflow ${thread.workflow.name ?? "that was deleted"}` : "";
  return `${thread.profileName ?? "A deleted CLI profile"} · ${thread.path ?? "a removed path"}${worktree}${workflow}, as ${actingUser.name}`;
}

/** "Created OS-12" or "Skipped, OS-12 is still open", then the slot (docs/specs/recurring-tasks.md#skipped-slots). */
export function LastRunValue({
  recurrence,
}: {
  recurrence: Pick<RecurrenceReturn, "lastRun" | "actingUser" | "skippedSinceSpawn" | "timezone">;
}) {
  const { organizationSlug } = useRouteParams<{ organizationSlug?: string }>() ?? {};
  const { lastRun, skippedSinceSpawn } = recurrence;
  if (!lastRun) return <span className="text-sm text-muted-foreground">None</span>;
  const refId = lastRun.outcome === "created" ? lastRun.occurrenceRefId : undefined;
  // A created Occurrence opens like the Occurrences rows do.
  const text = refId ? (
    <>
      Created{" "}
      {organizationSlug ? (
        <AppLink href={appRoute.task(organizationSlug, refId)} className="hover:underline">
          {refId}
        </AppLink>
      ) : (
        refId
      )}
    </>
  ) : lastRun.outcome === "created" ? (
    "Created an occurrence"
  ) : lastRun.outcome === "precheck" ? (
    lastRun.precheck === "pending" ? "Precheck pending" : `${lastRun.precheck === "skipped" ? "Skipped" : "Precheck failed"}: ${lastRun.message}`
  ) : (
    SKIP_TEXT[lastRun.reason](lastRun, recurrence.actingUser)
  );
  const skipped = skippedSinceSpawn > 0 ? `${skippedSinceSpawn} ${skippedSinceSpawn === 1 ? "slot" : "slots"} skipped since the last occurrence` : undefined;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-sm" title={skipped}>
      <span className="min-w-0 wrap-anywhere">{text}{lastRun.manual && " · Manual"}{lastRun.precheck === "bypassed" && " · Precheck bypassed"}</span>
      <span className="shrink-0 text-muted-foreground">{formatSlot(lastRun.slotAt, recurrence.timezone)}</span>
    </span>
  );
}

export function RecentRuns({ recurrence }: { recurrence: RecurrenceReturn }) {
  const [open, setOpen] = useState(false);
  if (!recurrence.recentRuns?.length) return null;
  return (
    <details className="min-w-0 text-sm" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-muted-foreground">Recent runs</summary>
      {open && recurrence.recentRuns.map((run) => (
        <div key={run.requestId ?? run.slotAt} className="border-b py-2">
          <LastRunValue recurrence={{ ...recurrence, lastRun: run, skippedSinceSpawn: 0 }} />
          {run.exitCode !== undefined && <span className="text-xs text-muted-foreground">Exit {run.exitCode}</span>}
        </div>
      ))}
    </details>
  );
}
