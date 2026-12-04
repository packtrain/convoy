"use client";

import { useState } from "react";
import { useConvex } from "convex/react";
import { AlertTriangle, Pause, Repeat } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { AppLink, appRoute, useRouteParams } from "@/lib/navigation";
import type { RecurrenceReturn } from "@/convex/tasks/recurrences/lib/validators";
import { showConvexErrorToast } from "@/lib/errors";
import { describeRule } from "@/lib/tasks/recurrence/rule";
import type { Task } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";
import { isRunnable } from "./recurrence-next";
import { RecurrencePopover } from "./recurrence-popover";

const chipClass = "flex min-w-0 shrink items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground";
// The ref is the link label, so the card's other footer items give way first.
const occurrenceChipClass = cn(chipClass, "shrink-0");

type OccurrenceTask = Pick<Task, "refId" | "occurrenceOf">;

/** The Recurring task's ref from the number the spawn stored; tasks of one project share the alias. */
function storedRecurringRefId(task: OccurrenceTask): string | undefined {
  const refNumber = task.occurrenceOf?.refNumber;
  return refNumber === undefined ? undefined : `${task.refId.slice(0, task.refId.lastIndexOf("-") + 1)}${refNumber}`;
}

/** "↻ OS-12" on an Occurrence: its Recurring task's ref. It opens a loaded task in place and links to any other. */
function OccurrenceChip({ refId, onOpen }: { refId: string; onOpen?: () => void }) {
  const { organizationSlug } = useRouteParams<{ organizationSlug?: string }>() ?? {};
  const content = (
    <>
      <Repeat className="size-3 shrink-0" aria-hidden="true" />
      <span>{refId}</span>
    </>
  );
  if (!onOpen && organizationSlug) {
    return (
      <AppLink
        href={appRoute.task(organizationSlug, refId)}
        aria-label={`Open recurring task ${refId}`}
        title={`Occurrence of ${refId}`}
        className={cn(occurrenceChipClass, "transition-colors hover:text-foreground")}
        // The row or card around it opens the Occurrence; a native link drag would cancel a card drag.
        onClick={(event) => event.stopPropagation()}
        draggable={false}
      >
        {content}
      </AppLink>
    );
  }
  if (!onOpen) {
    return (
      <span className={occurrenceChipClass} title={`Occurrence of ${refId}`}>
        {content}
      </span>
    );
  }
  return (
    <button
      type="button"
      aria-label={`Open recurring task ${refId}`}
      title={`Occurrence of ${refId}`}
      className={cn(occurrenceChipClass, "cursor-pointer transition-colors hover:text-foreground")}
      onClick={(event) => {
        // The row or card around it opens the Occurrence.
        event.stopPropagation();
        onOpen();
      }}
    >
      {content}
    </button>
  );
}

/**
 * The repeat chip after a Recurring task's name, which opens the repeat popup, read once on open.
 * On an Occurrence it names the Recurring task, which the host finds among its loaded tasks.
 */
export function RecurrenceChip({
  task,
  readOnly = false,
  recurringTask,
  onOpenRecurringTask,
  projectId,
}: {
  task: Pick<Task, "_id" | "refId" | "recurrence" | "status" | "isArchived" | "occurrenceOf" | "delegatedToAgent">;
  readOnly?: boolean;
  /** The Recurring task, when the host loaded it. */
  recurringTask?: Pick<Task, "refId">;
  onOpenRecurringTask?: () => void;
  projectId?: Id<"projects">;
}) {
  const convex = useConvex();
  const [open, setOpen] = useState(false);
  const [recurrence, setRecurrence] = useState<RecurrenceReturn | null | undefined>(undefined);
  if (task.occurrenceOf) {
    const refId = recurringTask?.refId ?? storedRecurringRefId(task);
    return refId ? <OccurrenceChip refId={refId} onOpen={recurringTask && onOpenRecurringTask} /> : null;
  }
  const summary = task.recurrence;
  if (!summary) return null;

  const label = describeRule(summary.rule);
  // Written by a failed Run now; the popup names the cause (docs/specs/recurring-tasks.md#acting-user).
  const Icon = summary.needsAttention ? AlertTriangle : summary.paused ? Pause : Repeat;
  const name = summary.needsAttention ? `Repeat needs attention: ${label}` : summary.paused ? `Repeat paused: ${label}` : `Repeat: ${label}`;
  const content = (
    <>
      <Icon className={cn("size-3 shrink-0", summary.needsAttention && "text-warning")} aria-hidden="true" />
      <span className="truncate">{label}</span>
    </>
  );
  if (readOnly) {
    return (
      <span className={cn(chipClass, summary.paused && "opacity-60")} title={name}>
        {content}
      </span>
    );
  }

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) return;
    setRecurrence(undefined);
    convex.query(api.tasks.recurrences.core.get, { taskId: task._id }).then(setRecurrence, (error: unknown) => {
      showConvexErrorToast(error, "Could not load the repeat");
      setOpen(false);
    });
  };

  return (
    <RecurrencePopover
      taskId={task._id}
      refId={task.refId}
      recurrence={recurrence}
      unit={summary.rule.unit}
      canRun={isRunnable(task)}
      projectId={projectId}
      delegatedAgentId={task.delegatedToAgent?.projectAgentId}
      open={open}
      onOpenChange={handleOpenChange}
    >
      <button
        type="button"
        aria-label={name}
        // The cause is in the popup; the hover says so.
        title={summary.needsAttention ? `${name}. Open it to see why` : name}
        className={cn(
          chipClass,
          "cursor-pointer transition-colors hover:text-foreground data-[state=open]:text-foreground",
          summary.paused && "opacity-60"
        )}
      >
        {content}
      </button>
    </RecurrencePopover>
  );
}
