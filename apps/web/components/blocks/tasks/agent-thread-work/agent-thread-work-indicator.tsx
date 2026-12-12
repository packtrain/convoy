"use client";

import { useState } from "react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { isCliType, renderCliIcon } from "@/lib/cli-runtime-ui/registry";
import type { TaskAgentThreadWorkEntry } from "@/lib/tasks/types";
import { THREAD_STATUS_META } from "@/lib/threads/status-meta";
import { AgentThreadWorkStatusDot } from "./agent-thread-work-status";
import { AgentThreadWorkBadges } from "./agent-thread-work-cell";

export function AgentThreadWorkIndicator({
  entries,
}: {
  entries: TaskAgentThreadWorkEntry[] | undefined;
}) {
  const [open, setOpen] = useState(false);
  if (!entries || entries.length === 0) {
    return null;
  }

  // Stored order is least-recently-updated first (sync re-appends); show newest first.
  const sorted = [...entries].sort((a, b) => b.updatedAt - a.updatedAt);
  const latest = sorted[0];

  return (
    <HoverCard open={open} onOpenChange={setOpen} openDelay={250} closeDelay={200}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          className="inline-flex h-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={`Agent thread work: ${THREAD_STATUS_META[latest.status].label}`}
          aria-expanded={open}
          onClick={(event) => {
            event.stopPropagation();
            setOpen(true);
          }}
        >
          <AgentThreadWorkBadges entries={sorted} />
        </button>
      </HoverCardTrigger>
      <HoverCardContent
        side="top"
        collisionPadding={8}
        className="w-88 max-w-[calc(100vw-16px)] max-h-[min(20rem,var(--radix-hover-card-content-available-height))] overflow-y-auto overscroll-contain p-0"
        onClick={(event) => event.stopPropagation()}
      >
        <ul className="divide-y">
          {sorted.map((entry) => (
            <li key={entry.threadId} className="space-y-1 px-3 py-2.5">
              <p className="font-medium leading-5 wrap-anywhere">{entry.threadTitle}</p>
              <div className="flex items-start gap-2 text-xs text-muted-foreground">
                {isCliType(entry.cliType) ? (
                  <span className="flex h-4 shrink-0 items-center">{renderCliIcon(entry.cliType, "size-3.5")}</span>
                ) : null}
                <span className="min-w-0 flex-1 truncate">
                  {entry.agentName ? `${entry.agentName} · ` : ""}
                  {entry.userName}
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  <AgentThreadWorkStatusDot status={entry.status} />
                  {THREAD_STATUS_META[entry.status].label}
                </span>
              </div>
            </li>
          ))}
        </ul>
      </HoverCardContent>
    </HoverCard>
  );
}
