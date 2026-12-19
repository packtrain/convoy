"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { Repeat } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { describeRule } from "@/lib/tasks/recurrence/rule";
import type { Task } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";
import { StatusIcon } from "@/components/blocks/tasks/task-table/badges";
import { TaskRefWithType } from "@/components/blocks/tasks/task-ref-with-type";
import { AppLink, appRoute } from "@/lib/navigation";
import { formatRunsOn, formatSlot, isRunnable, LastRunValue, NextValue, RecentRuns } from "./recurrence-next";
import { RecurrencePopover } from "./recurrence-popover";
import { ActingUserWarning, AgentWarning, CliProfileWarning, TargetListWarning, WorkflowWarning } from "./recurrence-warning";
import { CreateInLabel } from "./recurrence-create-in";
import { useRecurrenceMutations } from "./use-recurrence-mutations";

type OccurrenceTask = Pick<Task, "_id" | "clientId" | "refId" | "status" | "createdAt" | "occurrenceOf">;

const linkRowClass =
  "-ml-1 flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm px-1 py-0.5 text-left text-sm transition-opacity hover:opacity-80";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-4">
      {/* "Last occurrence" runs a few px into the gap rather than wrapping. */}
      <span className="w-24 shrink-0 whitespace-nowrap text-sm text-muted-foreground">{label}</span>
      <div className="flex min-w-0 items-center gap-2">{children}</div>
    </div>
  );
}

/** Oldest first: by slot, then by creation for a duplicate that shares its slot. */
function compareOccurrences(a: OccurrenceTask, b: OccurrenceTask): number {
  return (a.occurrenceOf?.slotAt ?? 0) - (b.occurrenceOf?.slotAt ?? 0) || a.createdAt - b.createdAt;
}

/** The Occurrence before this one among the loaded tasks; archived ones are not loaded. */
function findPreviousOccurrence(task: OccurrenceTask, listTasks: readonly OccurrenceTask[]): OccurrenceTask | null {
  let previous: OccurrenceTask | null = null;
  for (const candidate of listTasks) {
    if (candidate._id === task._id || candidate.occurrenceOf?.taskId !== task.occurrenceOf?.taskId) continue;
    if (compareOccurrences(candidate, task) >= 0) continue;
    if (!previous || compareOccurrences(candidate, previous) > 0) previous = candidate;
  }
  return previous;
}

function LastOccurrenceRow({
  task,
  listTasks,
  onOpenTask,
}: {
  task: OccurrenceTask;
  listTasks: readonly OccurrenceTask[];
  onOpenTask?: (clientId: string) => void;
}) {
  const previous = findPreviousOccurrence(task, listTasks);
  // It may be in a List the view has not loaded, so "None" could be wrong.
  if (!previous) return null;
  const value = (
    <>
      <StatusIcon status={previous.status} className="size-3.5 shrink-0" />
      <span className="shrink-0 text-muted-foreground">{previous.refId}</span>
      <span className="truncate">{formatSlot(previous.occurrenceOf?.slotAt ?? previous.createdAt)}</span>
    </>
  );
  return (
    <Field label="Last occurrence">
      {onOpenTask ? (
        <button type="button" className={linkRowClass} onClick={() => onOpenTask(previous.clientId)}>
          {value}
        </button>
      ) : (
        <span className="flex min-w-0 items-center gap-1.5 text-sm">{value}</span>
      )}
    </Field>
  );
}

/**
 * "Recurring task" on an Occurrence in a List, where a subtask shows Parent. A loaded Recurring task opens
 * in place; otherwise one read gives its name and a link (docs/specs/recurring-tasks.md#ui).
 */
export function RecurringTaskRow({
  task,
  listTasks,
  onOpenTask,
  organizationSlug,
}: {
  task: Pick<Task, "occurrenceOf">;
  listTasks?: readonly Pick<Task, "_id" | "clientId" | "refId" | "name" | "taskType">[];
  onOpenTask?: (clientId: string) => void;
  organizationSlug?: string;
}) {
  const recurringTaskId = task.occurrenceOf?.taskId;
  const loaded = listTasks?.find((candidate) => candidate._id === recurringTaskId);
  const summaries = useQuery(api.tasks.core.getSummariesByIds, recurringTaskId && !loaded ? { taskIds: [recurringTaskId] } : "skip");
  const target = loaded ?? summaries?.[0];
  if (!recurringTaskId || (!target && summaries)) return null;

  const value = target ? (
    <>
      <TaskRefWithType
        refId={target.refId}
        taskType={target.taskType}
        refInteractive={false}
        className="shrink-0 gap-1.5"
        refClassName="text-muted-foreground"
        typeClassName="shrink-0"
      />
      <span className="max-w-[200px] truncate">{target.name}</span>
    </>
  ) : (
    <Skeleton className="h-5 w-40" />
  );
  const className = "flex min-w-0 cursor-pointer items-center gap-1.5 text-sm text-foreground transition-opacity hover:opacity-80";
  return (
    <Field label="Recurring task">
      {loaded && onOpenTask ? (
        <button type="button" className={className} onClick={() => onOpenTask(loaded.clientId)}>
          {value}
        </button>
      ) : target && organizationSlug ? (
        <AppLink href={appRoute.task(organizationSlug, target.refId)} className={className}>
          {value}
        </AppLink>
      ) : (
        <span className="flex min-w-0 items-center gap-1.5 text-sm">{value}</span>
      )}
    </Field>
  );
}

/**
 * The sidebar's Repeat, Next and Last run rows on a top-level task, and the "Last occurrence" row on an Occurrence.
 * Read-only viewers see the values without the popup.
 */
export function RecurrenceFields({
  task,
  readOnlyReason = null,
  listTasks,
  onOpenTask,
  projectId,
}: {
  task: Pick<Task, "_id" | "clientId" | "refId" | "parentId" | "recurrence" | "status" | "createdAt" | "occurrenceOf" | "isArchived" | "delegatedToAgent">;
  projectId?: Id<"projects">;
  readOnlyReason?: string | null;
  /** The loaded tasks, to find the Occurrence before this one. Without them the row is left out. */
  listTasks?: readonly OccurrenceTask[];
  onOpenTask?: (clientId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const summary = task.recurrence;
  // Live while the sidebar is open: Next changes with every save, pause and slot.
  const recurrence = useQuery(api.tasks.recurrences.core.get, summary ? { taskId: task._id } : "skip");
  const { setPaused } = useRecurrenceMutations(task._id);
  if (task.occurrenceOf) return listTasks ? <LastOccurrenceRow task={task} listTasks={listTasks} onOpenTask={onOpenTask} /> : null;
  if (task.parentId !== null) return null;

  const value = summary ? (
    <>
      <Repeat className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      {/* Wraps instead of cutting off the timezone. */}
      <span className="min-w-0">
        {describeRule(summary.rule)} <span className="text-muted-foreground">{summary.timezone}</span>
      </span>
    </>
  ) : (
    <>
      <Repeat className="size-3.5 shrink-0" aria-hidden="true" />
      Does not repeat
    </>
  );

  return (
    <>
      <div title={readOnlyReason ?? undefined}>
        <Field label="Repeat">
          {readOnlyReason !== null ? (
            <span className={cn("flex min-w-0 items-center gap-1.5 text-sm", !summary && "text-muted-foreground")}>{value}</span>
          ) : (
            <RecurrencePopover
              taskId={task._id}
              refId={task.refId}
              recurrence={summary ? recurrence : null}
              unit={summary?.rule.unit}
              canRun={isRunnable(task)}
              projectId={projectId}
              delegatedAgentId={task.delegatedToAgent?.projectAgentId}
              open={open}
              onOpenChange={setOpen}
            >
              <button
                type="button"
                title={summary ? `${describeRule(summary.rule)} · ${summary.timezone}` : undefined}
                className={cn(linkRowClass, !summary && "text-muted-foreground")}
              >
                {value}
              </button>
            </RecurrencePopover>
          )}
        </Field>
      </div>
      {recurrence?.targetList ? (
        <>
          <Field label="Create in">
            <span className="flex min-w-0 items-center gap-1.5 text-sm">
              <CreateInLabel value={recurrence.targetList} />
            </span>
          </Field>
          {recurrence.targetList.gone ? <TargetListWarning name={recurrence.targetList.name} className="pl-28" /> : null}
        </>
      ) : null}
      {/* Skeleton values while `get` loads; null means the row is gone. */}
      {summary && recurrence !== null ? (
        <>
          <Field label="Next">
            {recurrence ? <NextValue recurrence={recurrence} /> : <Skeleton className="h-5 w-32" />}
            {recurrence?.paused && readOnlyReason === null ? (
              <Button variant="outline" size="xs" onClick={() => void setPaused(false)}>
                Resume
              </Button>
            ) : null}
          </Field>
          <Field label="Last run">{recurrence ? <LastRunValue recurrence={recurrence} /> : <Skeleton className="h-5 w-40" />}</Field>
          {recurrence && <RecentRuns recurrence={recurrence} />}
        </>
      ) : null}
      {recurrence?.startThread && recurrence.thread ? (
        <>
          <Field label="Runs on">
            {/* A sentence, so it wraps: its end names the worktree, workflow and user. */}
            <span className="text-sm break-words">{formatRunsOn(recurrence.thread, recurrence.actingUser)}</span>
          </Field>
          {/* A gone Acting user's warning below covers it. */}
          {!recurrence.thread.available && recurrence.actingUser.isMember ? <CliProfileWarning className="pl-28" /> : null}
          {recurrence.agentGone && recurrence.thread.available && recurrence.actingUser.isMember ? <AgentWarning className="pl-28" /> : null}
          {recurrence.thread.workflow?.gone && recurrence.thread.available && recurrence.actingUser.isMember ? <WorkflowWarning className="pl-28" /> : null}
        </>
      ) : null}
      {/* Aligned with the values: label w-24 plus gap-4. */}
      {recurrence && !recurrence.actingUser.isMember ? <ActingUserWarning name={recurrence.actingUser.name} className="pl-28" /> : null}
    </>
  );
}
