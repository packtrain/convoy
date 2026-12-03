"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { Repeat } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { describeRule } from "@/lib/tasks/recurrence/rule";
import type { Task } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";
import { NextValue } from "./recurrence-next";
import { RecurrencePopover } from "./recurrence-popover";
import { useRecurrenceMutations } from "./use-recurrence-mutations";

const linkRowClass =
  "-ml-1 flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm px-1 py-0.5 text-left text-sm transition-opacity hover:opacity-80";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-4">
      <span className="w-24 shrink-0 text-sm text-muted-foreground">{label}</span>
      <div className="flex min-w-0 items-center gap-2">{children}</div>
    </div>
  );
}

/** The sidebar's Repeat and Next rows. Top-level tasks only; read-only viewers see the values without the popup. */
export function RecurrenceFields({
  task,
  readOnlyReason = null,
}: {
  task: Pick<Task, "_id" | "refId" | "parentId" | "recurrence">;
  readOnlyReason?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const summary = task.recurrence;
  // Live while the sidebar is open: Next changes with every save, pause and slot.
  const recurrence = useQuery(api.tasks.recurrences.core.get, summary ? { taskId: task._id } : "skip");
  const { setPaused } = useRecurrenceMutations(task._id);
  if (task.parentId !== null) return null;

  const value = summary ? (
    <>
      <Repeat className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      {/* The timezone gives way first; the title carries both in full. */}
      <span className="truncate">{describeRule(summary.rule)}</span>
      <span className="shrink-[100] truncate text-muted-foreground">{summary.timezone}</span>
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
      {summary && recurrence ? (
        <Field label="Next">
          <NextValue recurrence={recurrence} />
          {recurrence.paused && readOnlyReason === null ? (
            <Button variant="outline" size="xs" onClick={() => void setPaused(false)}>
              Resume
            </Button>
          ) : null}
        </Field>
      ) : null}
    </>
  );
}
