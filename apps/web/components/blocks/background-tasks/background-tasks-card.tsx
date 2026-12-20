"use client";

import { useEffect, useState } from "react";
import { Activity, Bot, CircleDashed, Network, Terminal, Workflow } from "lucide-react";
import { useReducedMotion } from "motion/react";
import { Spinner } from "@/components/custom/spinner";
import type { CliThreadBackgroundTasks, CliStopConfirmation } from "@/convex/lib/contracts/validators";

function taskPresentation(type: string) {
  switch (type) {
    case "local_bash": return { Icon: Terminal, label: "Shell command" };
    case "local_agent": return { Icon: Bot, label: "Agent" };
    case "remote_agent": return { Icon: Bot, label: "Remote agent" };
    case "in_process_teammate": return { Icon: Bot, label: "Teammate" };
    case "local_workflow": return { Icon: Workflow, label: "Workflow" };
    case "mcp_task": return { Icon: Network, label: "MCP task" };
    case "monitor_mcp":
    case "monitor_ws": return { Icon: Activity, label: "Monitor" };
    default: return { Icon: CircleDashed, label: "Background task" };
  }
}

function JobList({ snapshot, stop }: { snapshot: CliThreadBackgroundTasks; stop?: CliStopConfirmation }) {
  const reducedMotion = useReducedMotion();
  const stopLabel = stop?.status === "stopping" ? "Stopping…"
    : stop?.status === "unconfirmed" ? "Couldn't confirm stopped" : "Runtime stopped";
  const label = stop ? stopLabel : `${snapshot.totalCount} ${snapshot.totalCount === 1 ? "job" : "jobs"} running`;
  return (
    <section className="overflow-hidden rounded-lg border" aria-label={label}>
      <div className="flex items-center gap-3 p-3">
        <div aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
          {!reducedMotion && (!stop || stop.status === "stopping")
            ? <Spinner />
            : <CircleDashed className="size-4.5" />}
        </div>
        <span className="text-sm font-medium" aria-live="polite">{label}</span>
      </div>
      {stop ? <div className="space-y-1 px-3 pb-3 text-xs text-muted-foreground">
        <p>{stop.status === "stopping" ? "Waiting for the CLI to confirm runtime shutdown."
          : stop.status === "unconfirmed" ? "The CLI did not confirm shutdown within 15 seconds. It may be disconnected."
          : "The CLI confirmed runtime shutdown."}</p>
        <p>Detached processes and remote jobs may still be running.</p>
        <p>{snapshot.totalCount > 0 ? `${snapshot.totalCount} last-known ${snapshot.totalCount === 1 ? "job" : "jobs"}.`
          : "No job details were reported."}</p>
      </div> : null}
      {snapshot.tasks.length > 0 && (
        <ul className="max-h-64 divide-y overflow-y-auto overscroll-contain border-t" aria-label={stop ? "Last-known background tasks" : "Running background tasks"} tabIndex={0}>
          {snapshot.tasks.map((task) => {
            const { Icon, label: typeLabel } = taskPresentation(task.type);
            const description = task.description.trim();
            return (
              <li key={task.id} className="flex items-start gap-2 px-3 py-2">
                <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <div className="min-w-0 text-sm">
                  <div className="line-clamp-3 whitespace-pre-wrap [overflow-wrap:anywhere]" title={description || undefined}>{description || typeLabel}</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">{typeLabel}</div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {snapshot.totalCount > snapshot.tasks.length ? (
        <p className="border-t px-3 py-2 text-xs text-muted-foreground">Showing {snapshot.tasks.length} of {snapshot.totalCount} jobs.</p>
      ) : null}
    </section>
  );
}

function StopConfirmationCard({ stop }: { stop: CliStopConfirmation }) {
  const expiresAt = stop.status === "stopped" ? (stop.acknowledgedAt ?? stop.requestedAt) + 5_000 : undefined;
  const [expiredAt, setExpiredAt] = useState<number | undefined>(() =>
    expiresAt !== undefined && expiresAt <= Date.now() ? expiresAt : undefined
  );

  useEffect(() => {
    if (expiresAt === undefined) return;
    const timer = setTimeout(() => setExpiredAt(expiresAt), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt]);

  if (expiresAt !== undefined && expiredAt === expiresAt) return null;
  return <JobList stop={stop} snapshot={stop.jobs ?? {
    messageId: stop.messageId, totalCount: 0, tasks: [],
  }} />;
}

export function BackgroundTasksCard({ snapshot, stopConfirmation }: {
  snapshot?: CliThreadBackgroundTasks;
  stopConfirmation?: CliStopConfirmation;
}) {
  if (snapshot && snapshot.totalCount > 0) {
    return <JobList key={`${snapshot.messageId}:${snapshot.sessionId ?? ""}`} snapshot={snapshot} />;
  }
  if (!stopConfirmation) return null;
  return <StopConfirmationCard key={`${stopConfirmation.runId}:${stopConfirmation.requestedAt}`} stop={stopConfirmation} />;
}
