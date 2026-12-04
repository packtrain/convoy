"use client";

import { useMemo } from "react";
import { useQuery } from "convex/react";
import { Info } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { KEEP_CLOSED_OCCURRENCES } from "@/convex/tasks/recurrences/lib/constants";
import { StatusIcon } from "@/components/blocks/tasks/task-table/badges";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { OccurrenceSummary } from "@/convex/tasks/recurrences/lib/validators";
import { AppLink, appRoute } from "@/lib/navigation";
import type { Task } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";
import { formatSlot } from "./recurrence-next";
import { AgentThreadWorkStatusDot } from "@/components/blocks/tasks/agent-thread-work/agent-thread-work-status";
import { THREAD_STATUS_META } from "@/lib/threads/status-meta";

const rowClass = "flex w-full items-center gap-2 rounded-sm px-1 py-1.5 text-left text-sm";

function OccurrenceRow({
  occurrence,
  onOpen,
  organizationSlug,
}: {
  occurrence: OccurrenceSummary;
  onOpen?: () => void;
  organizationSlug?: string;
}) {
  const content = (
    <>
      <StatusIcon status={occurrence.status} className="size-3.5 shrink-0" />
      <span className="sr-only">{occurrence.status}</span>
      <span className="w-16 shrink-0 text-muted-foreground">{occurrence.refId}</span>
      <span className="min-w-0 flex-1 truncate">{formatSlot(occurrence.slotAt)}</span>
      {occurrence.threadStatus ? (
        <span className={cn("flex shrink-0 items-center gap-1.5 text-xs", THREAD_STATUS_META[occurrence.threadStatus].className)}>
          <AgentThreadWorkStatusDot status={occurrence.threadStatus} />
          {THREAD_STATUS_META[occurrence.threadStatus].label}
        </span>
      ) : null}
    </>
  );
  if (onOpen) {
    return (
      <button type="button" onClick={onOpen} className={cn(rowClass, "cursor-pointer hover:bg-muted/50")}>
        {content}
      </button>
    );
  }
  if (organizationSlug) {
    return (
      <AppLink href={appRoute.task(organizationSlug, occurrence.refId)} className={cn(rowClass, "hover:bg-muted/50")}>
        {content}
      </AppLink>
    );
  }
  return <span className={rowClass}>{content}</span>;
}

/** A Recurring task's Occurrences section, newest first. Shares the sidebar's live `get`. */
export function RecurrenceOccurrences({
  task,
  listTasks = [],
  onOpenTask,
  organizationSlug,
}: {
  task: Pick<Task, "_id" | "recurrence">;
  /** The loaded tasks: an Occurrence among them opens in place through `onOpenTask`. */
  listTasks?: readonly Pick<Task, "_id">[];
  onOpenTask?: (clientId: string) => void;
  organizationSlug?: string;
}) {
  const recurrence = useQuery(api.tasks.recurrences.core.get, task.recurrence ? { taskId: task._id } : "skip");
  const loadedIds = useMemo(() => new Set<string>(listTasks.map((candidate) => candidate._id)), [listTasks]);
  if (!task.recurrence || !recurrence) return null;
  const { occurrences } = recurrence;

  return (
    <section className="mt-6">
      <h3 className="mb-2 flex items-center gap-2 text-sm font-medium text-foreground">
        Occurrences
        {occurrences.length > 0 ? (
          <Badge variant="secondary" shape="square">
            {occurrences.length}
          </Badge>
        ) : null}
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label="About older occurrences"
              className="flex size-5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Info className="size-3.5" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 p-3 text-xs text-muted-foreground">
            The {KEEP_CLOSED_OCCURRENCES} most recent closed occurrences are kept. When a new one is created, older ones move to
            Archived.
          </PopoverContent>
        </Popover>
      </h3>
      {occurrences.length === 0 ? (
        <p className="text-sm text-muted-foreground">No occurrences yet</p>
      ) : (
        <ul className="-mx-1">
          {occurrences.map((occurrence) => (
            <li key={occurrence._id}>
              <OccurrenceRow
                occurrence={occurrence}
                // Loaded ones open in place; one moved to another List opens through the URL.
                onOpen={onOpenTask && loadedIds.has(occurrence._id) ? () => onOpenTask(occurrence.clientId) : undefined}
                organizationSlug={organizationSlug}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
