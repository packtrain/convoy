import { AlertTriangle } from "lucide-react";
import type { ReactNode } from "react";
import { actingUserGoneMessage, AGENT_GONE_MESSAGE, CLI_PROFILE_GONE_MESSAGE, WORKFLOW_GONE_MESSAGE } from "@/lib/tasks/recurrence/errors";
import { cn } from "@/lib/utils";

function RecurrenceWarning({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn("flex items-center gap-1.5 text-xs text-warning", className)}>
      <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
      {children}
    </p>
  );
}

/** "Alice is no longer in this project": the text Run now fails with (docs/specs/recurring-tasks.md#acting-user). */
export function ActingUserWarning({ name, className }: { name: string; className?: string }) {
  return <RecurrenceWarning className={className}>{actingUserGoneMessage(name)}</RecurrenceWarning>;
}

/** The thread's CLI profile or path is gone: slots skip and Run now fails until someone picks one. */
export function CliProfileWarning({ className }: { className?: string }) {
  return <RecurrenceWarning className={className}>{CLI_PROFILE_GONE_MESSAGE}</RecurrenceWarning>;
}

/** The task's delegated agent was deleted: slots skip and Run now fails until someone picks another or none. */
export function AgentWarning({ className }: { className?: string }) {
  return <RecurrenceWarning className={className}>{AGENT_GONE_MESSAGE}</RecurrenceWarning>;
}

/** The Recurrence's Workflow was deleted: slots skip and Run now fails until someone picks another or none. */
export function WorkflowWarning({ className }: { className?: string }) {
  return <RecurrenceWarning className={className}>{WORKFLOW_GONE_MESSAGE}</RecurrenceWarning>;
}

/** The "Create in" List is archived or deleted, so Occurrences go to the default List. */
export function TargetListWarning({ name, className }: { name: string | null; className?: string }) {
  return (
    <RecurrenceWarning className={className}>
      {name ? `${name} is archived` : "The List was deleted"}. Occurrences go to the default List.
    </RecurrenceWarning>
  );
}
